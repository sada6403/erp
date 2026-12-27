"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getCurrentDeviceId = getCurrentDeviceId;
exports.getCurrentBranchId = getCurrentBranchId;
exports.listSystemPrinters = listSystemPrinters;
exports.listPrinterConfigs = listPrinterConfigs;
exports.upsertPrinterConfig = upsertPrinterConfig;
exports.deletePrinterConfig = deletePrinterConfig;
exports.getPrinterConfigById = getPrinterConfigById;
exports.resolvePrinterForModule = resolvePrinterForModule;
exports.printHtml = printHtml;
exports.printHtmlForModule = printHtmlForModule;
exports.resolveEscPosTarget = resolveEscPosTarget;
const crypto_1 = require("crypto");
const electron_1 = require("electron");
const companyWorkspace_1 = require("./companyWorkspace");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const database_1 = require("../database");
const activation_1 = require("../ipc/activation");
const store = (0, companyWorkspace_1.createCompanyStore)();
// ─── Identity helpers — thin wrappers over primitives that already exist elsewhere ───
function getCurrentDeviceId() {
    return (0, activation_1.getOrCreateDeviceId)();
}
function getCurrentBranchId() {
    const user = store.get('auth_user');
    return user?.branch_id || null;
}
// ─── Detection — replaces the printer:listDevices stub ────────────────────
async function listSystemPrinters() {
    const win = electron_1.BrowserWindow.getFocusedWindow() || electron_1.BrowserWindow.getAllWindows()[0];
    if (!win)
        return [];
    return win.webContents.getPrintersAsync();
}
// ─── CRUD ──────────────────────────────────────────────────────────────────
function listPrinterConfigs(branchId) {
    const db = (0, database_1.getDb)();
    return db.prepare(`
    SELECT * FROM printers WHERE branch_id = ? ORDER BY assigned_module, device_id
  `).all(branchId);
}
function upsertPrinterConfig(input) {
    const db = (0, database_1.getDb)();
    const id = input.id || (0, crypto_1.randomUUID)();
    const deviceId = input.deviceId || '';
    const copies = Math.max(1, Math.trunc(Number(input.copies) || 1));
    db.prepare(`
    INSERT INTO printers (
      id, branch_id, device_id, printer_name, printer_type, connection_type,
      ip_address, port, paper_size, assigned_module, copies, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(branch_id, device_id, assigned_module) DO UPDATE SET
      printer_name    = excluded.printer_name,
      printer_type    = excluded.printer_type,
      connection_type = excluded.connection_type,
      ip_address      = excluded.ip_address,
      port            = excluded.port,
      paper_size      = excluded.paper_size,
      copies          = excluded.copies,
      is_active       = 1,
      updated_at      = datetime('now')
  `).run(id, input.branchId, deviceId, input.printerName, input.printerType, input.connectionType, input.ipAddress ?? null, input.port ?? null, input.paperSize ?? null, input.assignedModule, copies, input.createdBy ?? null);
    const row = db.prepare(`
    SELECT * FROM printers WHERE branch_id = ? AND device_id = ? AND assigned_module = ?
  `).get(input.branchId, deviceId, input.assignedModule);
    return row;
}
function deletePrinterConfig(id) {
    (0, database_1.getDb)().prepare(`DELETE FROM printers WHERE id = ?`).run(id);
}
function getPrinterConfigById(id) {
    return (0, database_1.getDb)().prepare(`SELECT * FROM printers WHERE id = ?`).get(id) || null;
}
// ─── Resolution: device-specific override → branch-level default → null ──────
function resolvePrinterForModule(module, opts) {
    const db = (0, database_1.getDb)();
    const deviceRow = db.prepare(`
    SELECT * FROM printers
    WHERE branch_id = ? AND device_id = ? AND assigned_module = ? AND is_active = 1
  `).get(opts.branchId, opts.deviceId, module);
    if (deviceRow)
        return deviceRow;
    const branchDefault = db.prepare(`
    SELECT * FROM printers
    WHERE branch_id = ? AND device_id = '' AND assigned_module = ? AND is_active = 1
  `).get(opts.branchId, module);
    return branchDefault || null;
}
async function printHtml(html, design = 'thermal', paperType = '80mm', opts = {}) {
    const tmpPath = path_1.default.join(electron_1.app.getPath('temp'), `invoice-${Date.now()}.html`);
    fs_1.default.writeFileSync(tmpPath, html, 'utf-8');
    const windowSize = design === 'thermal'
        ? { width: paperType === '58mm' ? 320 : 420, height: 900 }
        : design === 'dot'
            ? { width: 1000, height: 720 }
            : { width: 860, height: 1200 };
    return new Promise((resolve, reject) => {
        const win = new electron_1.BrowserWindow({
            width: windowSize.width, height: windowSize.height,
            show: false,
            webPreferences: { contextIsolation: true, nodeIntegration: false }
        });
        win.loadFile(tmpPath);
        win.webContents.on('did-finish-load', () => {
            win.webContents.print(printOptionsForDesign(design, paperType, opts), (success, errorType) => {
                win.close();
                try {
                    fs_1.default.unlinkSync(tmpPath);
                }
                catch { /* ignore */ }
                if (success)
                    resolve();
                else
                    reject(new Error(errorType || 'Print cancelled'));
            });
        });
        win.on('closed', () => {
            try {
                fs_1.default.unlinkSync(tmpPath);
            }
            catch { /* ignore */ }
            resolve();
        });
    });
}
function printOptionsForDesign(design, paperType = '80mm', opts = {}) {
    const base = {
        silent: opts.silent ?? false,
        printBackground: true,
        landscape: false,
        scaleFactor: 100,
        copies: opts.copies ?? 1,
        ...(opts.deviceName ? { deviceName: opts.deviceName } : {}),
    };
    if (design === 'thermal') {
        return {
            ...base,
            margins: { marginType: 'none' },
            pageSize: { width: paperType === '58mm' ? 58000 : 80000, height: 297000 },
        };
    }
    if (design === 'dot') {
        return {
            ...base,
            margins: { marginType: 'none' },
            pageSize: { width: 241000, height: 279000 },
        };
    }
    if (design === 'label') {
        return {
            ...base,
            margins: { marginType: 'none' },
            pageSize: LABEL_SIZES[paperType] ?? LABEL_SIZES.default,
        };
    }
    if (paperType === 'B5') {
        return {
            ...base,
            margins: { marginType: 'none' },
            // Electron's named pageSize enum has no 'B5' entry — use the ISO B5
            // dimensions (176mm x 250mm) in microns instead.
            pageSize: { width: 176000, height: 250000 },
        };
    }
    return {
        ...base,
        margins: { marginType: 'none' },
        pageSize: paperType === 'A5' ? 'A5' : 'A4',
    };
}
// Common thermal label roll sizes, in microns (width x height).
const LABEL_SIZES = {
    default: { width: 50000, height: 30000 },
    '40x30': { width: 40000, height: 30000 },
    '50x30': { width: 50000, height: 30000 },
    '58mm': { width: 58000, height: 40000 },
};
// ─── Convenience wrapper: resolve the assignment, then print through it.
// Falls back to today's unconfigured dialog-print behavior when nothing is
// assigned for this branch/device/module — so an un-configured install
// behaves byte-identically to before this service existed. ──────────────────
async function printHtmlForModule(html, module, opts) {
    const row = resolvePrinterForModule(module, { branchId: opts.branchId, deviceId: opts.deviceId });
    if (row && row.connection_type === 'windows_driver' && row.printer_name) {
        return printHtml(html, opts.design, opts.paperType, {
            deviceName: row.printer_name, silent: true, copies: row.copies,
        });
    }
    return printHtml(html, opts.design, opts.paperType);
}
// ─── ESC/POS target resolution only — never touches buildEscPos/sendRawToPrinter.
// 'receipt'/'kitchen' are the only two purposes that make sense over raw
// ESC/POS; legacyFallback preserves today's flat-settings thermal_printer_ip
// behavior for 'receipt' when nothing has been assigned in the new table. ──
function resolveEscPosTarget(module, opts, legacyFallback) {
    const row = resolvePrinterForModule(module, opts);
    if (row && row.connection_type === 'network_escpos' && row.ip_address) {
        return { host: row.ip_address, port: row.port ?? 9100, copies: row.copies };
    }
    if (legacyFallback?.host)
        return { ...legacyFallback, copies: 1 };
    return null;
}
