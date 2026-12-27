"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerPrinterHandlers = registerPrinterHandlers;
const electron_1 = require("electron");
const companyWorkspace_1 = require("../services/companyWorkspace");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const net_1 = __importDefault(require("net"));
const ipcHandler_1 = require("./ipcHandler");
const database_1 = require("../database");
const auditLog_1 = require("../services/auditLog");
const printerService_1 = require("../services/printerService");
const kitchenTemplates_1 = require("../templates/kitchenTemplates");
const labelTemplates_1 = require("../templates/labelTemplates");
const invoiceTemplates_1 = require("../templates/invoiceTemplates");
const deliveryNoteTemplates_1 = require("../templates/deliveryNoteTemplates");
const installmentTemplates_1 = require("../templates/installmentTemplates");
const couponTemplates_1 = require("../templates/couponTemplates");
const receiptTemplates_1 = require("../templates/receiptTemplates");
const store = (0, companyWorkspace_1.createCompanyStore)();
function registerPrinterHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printReceipt', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const lines = (0, receiptTemplates_1.buildReceiptText)(payload, settings);
        console.log('[PRINTER - text]', lines);
        return { success: true, data: { receipt_text: lines } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printInvoice', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        // Never trust the renderer for a SmartBuy balance printed on a bill.
        // Resolve it from the committed invoice/redemption rows so reprints show
        // the same current voucher and no sale can invent a balance.
        const voucher = (0, database_1.getDb)().prepare(`
      SELECT cp.code, cp.balance, cp.smartbuy_entitlement_value,
        cr.amount as amount_used, cs.name as scheme_name
      FROM invoices i
      JOIN coupon_redemptions cr ON cr.invoice_id = i.id AND cr.type = 'redeem'
      JOIN coupons cp ON cp.id = cr.coupon_id AND cp.source_type = 'smartbuy_redemption'
      LEFT JOIN chit_schemes cs ON cs.id = cp.smartbuy_scheme_id
      WHERE i.invoice_number = ?
      ORDER BY cr.created_at DESC LIMIT 1
    `).get(String(payload.invoice_number || ''));
        const trustedPayload = voucher ? {
            ...payload,
            smartbuy_voucher: {
                code: String(voucher.code), amount_used: Number(voucher.amount_used || 0),
                balance: Number(voucher.balance || 0),
                entitlement_value: Number(voucher.smartbuy_entitlement_value || 0),
                scheme_name: voucher.scheme_name ? String(voucher.scheme_name) : undefined,
            },
        } : payload;
        const design = (0, invoiceTemplates_1.normalizeInvoiceDesign)(trustedPayload.invoice_design || settings.invoice_active_design || 'thermal');
        let html = await (0, invoiceTemplates_1.resolveInvoiceHtml)(trustedPayload, settings, design);
        // Advanced/pre-printed layouts do not render the built-in invoice's
        // SmartBuy block. Append a compact fallback so every invoice design still
        // hands the winner written proof of the balance owed.
        if (voucher && !html.includes('data-smartbuy-voucher="true"')) {
            const safe = (value) => String(value ?? '')
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
            const currency = safe(settings.currency_symbol || 'Rs.');
            const fmt = (value) => `${currency}${Number(value || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            const slip = `<div data-smartbuy-voucher="true" style="margin:12px;padding:12px;border:2px solid #d97706;background:#fffbeb;color:#78350f;text-align:center;font-family:Arial,sans-serif">
        <div style="font-size:11px;font-weight:800;text-transform:uppercase">Smart Buy Voucher Balance</div>
        <div style="font-size:15px;font-weight:800;margin-top:5px">${safe(voucher.code)}</div>
        ${voucher.scheme_name ? `<div style="font-size:10px;margin-top:3px">${safe(voucher.scheme_name)}</div>` : ''}
        <div style="font-size:12px;margin-top:5px">Used on this bill: <strong>${fmt(voucher.amount_used)}</strong></div>
        <div style="font-size:18px;font-weight:900;margin-top:3px">Remaining: ${fmt(voucher.balance)}</div>
        <div style="font-size:9px;margin-top:5px">Keep this bill and voucher number for the next purchase.</div>
      </div>`;
            html = html.includes('</body>') ? html.replace('</body>', `${slip}</body>`) : `${html}${slip}`;
        }
        const branchId = (0, printerService_1.getCurrentBranchId)();
        if (branchId) {
            await (0, printerService_1.printHtmlForModule)(html, 'invoice', { design, paperType: (0, invoiceTemplates_1.selectedPaperType)(settings, design), branchId, deviceId: (0, printerService_1.getCurrentDeviceId)() });
        }
        else {
            await (0, printerService_1.printHtml)(html, design, (0, invoiceTemplates_1.selectedPaperType)(settings, design));
        }
        return { success: true };
    });
    // Kitchen order ticket — resolves the 'kitchen' purpose assignment the same
    // way printInvoice resolves 'invoice': windows-driver printers go through
    // the hidden-BrowserWindow HTML path (silent + deviceName), network
    // ESC/POS printers get a raw ticket over TCP. Falls back to the OS default
    // printer (dialog) if nothing is assigned yet, same as every other purpose.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printKitchenTicket', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const branchId = (0, printerService_1.getCurrentBranchId)();
        const deviceId = (0, printerService_1.getCurrentDeviceId)();
        const row = branchId ? (0, printerService_1.resolvePrinterForModule)('kitchen', { branchId, deviceId }) : null;
        if (row && row.connection_type === 'network_escpos' && row.ip_address) {
            const buffer = buildKitchenTicketEscPos(payload, settings);
            return sendRawToPrinter(row.ip_address, row.port || 9100, buffer);
        }
        const html = (0, kitchenTemplates_1.buildKitchenTicketHtml)(payload, settings);
        if (row && row.connection_type === 'windows_driver' && row.printer_name) {
            await (0, printerService_1.printHtml)(html, 'thermal', row.paper_size || '80mm', { deviceName: row.printer_name, silent: true, copies: row.copies });
        }
        else {
            await (0, printerService_1.printHtml)(html, 'thermal', '80mm');
        }
        return { success: true };
    });
    // Barcode/product label — always routed through the Windows-driver print
    // path (webContents.print), since label printers are essentially never
    // driverless raw-ESC/POS-over-9100 devices in practice.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printLabel', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const html = (0, labelTemplates_1.buildLabelHtml)(payload, settings);
        const branchId = (0, printerService_1.getCurrentBranchId)();
        const row = branchId ? (0, printerService_1.resolvePrinterForModule)('label', { branchId, deviceId: (0, printerService_1.getCurrentDeviceId)() }) : null;
        if (row && row.connection_type === 'windows_driver' && row.printer_name) {
            await (0, printerService_1.printHtml)(html, 'label', row.paper_size || 'default', { deviceName: row.printer_name, silent: true, copies: row.copies });
        }
        else {
            await (0, printerService_1.printHtml)(html, 'label', 'default');
        }
        return { success: true };
    });
    // Renders the exact same HTML that printer:printInvoice would send to the
    // printer, but returns it as a string instead of printing it — the designer
    // page (src/pages/admin/InvoiceDesignerPage.tsx) shows this in an
    // <iframe srcDoc>. Same function, same settings lookup, same output either
    // way, so the live preview can never drift from what actually prints.
    // `draftLayout` (optional) lets the Advanced Layout Designer preview
    // unsaved edits live, as-you-type — it renders through the exact same
    // buildCustomLayoutHtml() used for real printing, just fed draft data
    // instead of the saved settings blob. Once saved, printing and preview
    // read the identical persisted layout, so there's no drift either way.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:renderInvoiceHtml', async (_e, payload, draftLayout) => {
        const savedSettings = store.get('app_settings') || {};
        const settings = payload.overrideSettings ? { ...savedSettings, ...payload.overrideSettings } : savedSettings;
        if (draftLayout) {
            const html = await (0, invoiceTemplates_1.buildCustomLayoutHtml)(payload, settings, draftLayout, { includeBackground: true });
            return { success: true, html };
        }
        const design = (0, invoiceTemplates_1.normalizeInvoiceDesign)(payload.invoice_design || settings.invoice_active_design || 'thermal');
        const html = await (0, invoiceTemplates_1.resolveInvoiceHtml)(payload, settings, design);
        return { success: true, html };
    });
    // Raw ESC/POS bill — sent directly to a network thermal printer over TCP
    // (port 9100, the standard "raw print" port), bypassing the OS print
    // spooler entirely. Requires Thermal Printer IP/Port to be set in Settings.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:sendEscPos', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const legacyHost = String(settings.thermal_printer_ip || '').trim();
        const legacyPort = Number(settings.thermal_printer_port) || 9100;
        const branchId = (0, printerService_1.getCurrentBranchId)();
        const target = branchId
            ? (0, printerService_1.resolveEscPosTarget)('receipt', { branchId, deviceId: (0, printerService_1.getCurrentDeviceId)() }, legacyHost ? { host: legacyHost, port: legacyPort } : undefined)
            : (legacyHost ? { host: legacyHost, port: legacyPort, copies: 1 } : null);
        if (!target)
            return { success: false, error: 'Thermal printer IP address is not configured (Settings → Printers)' };
        const buffer = buildEscPos(payload, settings);
        return sendRawToPrinter(target.host, target.port, buffer);
    });
    // Same as above but with built-in sample data, for testing the network
    // connection and receipt formatting without needing a real sale.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:sendEscPosTest', async () => {
        const settings = store.get('app_settings') || {};
        const legacyHost = String(settings.thermal_printer_ip || '').trim();
        const legacyPort = Number(settings.thermal_printer_port) || 9100;
        const branchId = (0, printerService_1.getCurrentBranchId)();
        const target = branchId
            ? (0, printerService_1.resolveEscPosTarget)('receipt', { branchId, deviceId: (0, printerService_1.getCurrentDeviceId)() }, legacyHost ? { host: legacyHost, port: legacyPort } : undefined)
            : (legacyHost ? { host: legacyHost, port: legacyPort, copies: 1 } : null);
        if (!target)
            return { success: false, error: 'Thermal printer IP address is not configured (Settings → Printers)' };
        const samplePayload = {
            invoice_number: 'SAMPLE-0001',
            invoice_date: new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            cashier_name: 'Test Cashier',
            customer_name: 'Sample Customer',
            items: [
                { product_name: 'Sample Product A', sku: 'SKU-0001', quantity: 2, unit_price: 1500, line_total: 3000 },
                { product_name: 'Sample Product B', sku: 'SKU-0002', quantity: 1, unit_price: 750, line_total: 750 },
            ],
            subtotal: 3750, discount_amount: 0, tax_amount: 0, total_amount: 3750,
            paid_amount: 3750, change_amount: 0, payment_method: 'cash',
        };
        const buffer = buildEscPos(samplePayload, settings);
        return sendRawToPrinter(target.host, target.port, buffer);
    });
    // Prints a sample invoice through the pre-printed-mode renderer regardless
    // of the toggle, plus a small crosshair at the calibration origin, so the
    // company can measure the offset against their pre-printed stationery and
    // correct invoice_dot_preprinted_offset_x/_y in Settings.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printCalibrationSheet', async () => {
        const settings = store.get('app_settings') || {};
        const offsetX = Number(settings.invoice_dot_preprinted_offset_x) || 0;
        const offsetY = Number(settings.invoice_dot_preprinted_offset_y) || 0;
        const samplePayload = {
            invoice_number: 'SAMPLE-0001',
            invoice_date: new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            cashier_name: 'Test Cashier',
            customer_name: 'Sample Customer',
            customer_address: 'Sample Address Line 1, Sample Town',
            items: [
                { product_name: 'Sample Product A', sku: 'SKU-0001', quantity: 2, unit_price: 1500, line_total: 3000 },
                { product_name: 'Sample Product B', sku: 'SKU-0002', quantity: 1, unit_price: 750, line_total: 750 },
            ],
            subtotal: 3750, discount_amount: 0, tax_amount: 0, total_amount: 3750,
            paid_amount: 3750, change_amount: 0, payment_method: 'cash',
        };
        // Prefer a saved Advanced Layout Designer layout for the dot-matrix
        // profile if one exists and is enabled; otherwise fall back to the
        // built-in pre-printed-mode LAYOUT constant, exactly as before.
        const customLayoutRaw = settings['invoice_dot_custom_layout_json'];
        let html;
        if (customLayoutRaw) {
            try {
                const layout = JSON.parse(customLayoutRaw);
                if (layout.enabled) {
                    const crossX = layout.calibration.offsetX;
                    const crossY = layout.calibration.offsetY;
                    const crosshair = `<div style="position:absolute;left:${crossX}mm;top:${crossY - 3}mm;width:0;height:6mm;border-left:0.3mm solid #999"></div>
            <div style="position:absolute;left:${crossX - 3}mm;top:${crossY}mm;width:6mm;height:0;border-top:0.3mm solid #999"></div>`;
                    html = await (0, invoiceTemplates_1.buildCustomLayoutHtml)(samplePayload, settings, layout, { includeBackground: true, extraHtml: crosshair });
                    await (0, printerService_1.printHtml)(html, 'dot', 'dot_matrix');
                    return { success: true };
                }
            }
            catch { /* fall through to the built-in layout below on malformed JSON */ }
        }
        const crossX = invoiceTemplates_1.LAYOUT.globalOffset.x + offsetX;
        const crossY = invoiceTemplates_1.LAYOUT.globalOffset.y + offsetY;
        const crosshair = `<div style="position:absolute;left:${crossX}mm;top:${crossY - 3}mm;width:0;height:6mm;border-left:0.3mm solid #999"></div>
      <div style="position:absolute;left:${crossX - 3}mm;top:${crossY}mm;width:6mm;height:0;border-top:0.3mm solid #999"></div>`;
        html = (0, invoiceTemplates_1.buildPreprintedInvoiceHtml)(samplePayload, settings, offsetX, offsetY, crosshair);
        await (0, printerService_1.printHtml)(html, 'dot', 'dot_matrix');
        return { success: true };
    });
    // Save the same letterhead invoice/quotation document (logo, company
    // name, items, totals, footer) as a PDF file instead of sending it to a
    // printer — mirrors reports:exportPdf's exact save-dialog + hidden-window
    // + printToPDF pattern, just fed buildInvoiceHtml's richer document layout.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:exportInvoicePdf', async (_e, payload) => {
        let tmpPath;
        let pdfWin;
        try {
            const win = electron_1.BrowserWindow.getFocusedWindow();
            if (!win)
                return { success: false, error: 'No window' };
            const docWord = payload.bill_type === 'QUOTATION' ? 'Quotation' : 'Invoice';
            const saveResult = await electron_1.dialog.showSaveDialog(win, {
                title: `Save ${docWord} PDF`,
                defaultPath: `${docWord}-${payload.invoice_number}.pdf`,
                filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
            });
            if (saveResult.canceled || !saveResult.filePath)
                return { success: false, cancelled: true };
            const settings = store.get('app_settings') || {};
            const design = (0, invoiceTemplates_1.normalizeInvoiceDesign)(payload.invoice_design || settings.invoice_active_design || 'thermal');
            const html = await (0, invoiceTemplates_1.resolveInvoiceHtml)(payload, settings, design);
            tmpPath = path_1.default.join(electron_1.app.getPath('temp'), `${docWord.toLowerCase()}-${Date.now()}.html`);
            fs_1.default.writeFileSync(tmpPath, html, 'utf-8');
            pdfWin = new electron_1.BrowserWindow({
                width: 900,
                height: 1200,
                show: false,
                webPreferences: { contextIsolation: true, nodeIntegration: false },
            });
            const loadedPdfWin = pdfWin;
            await loadedPdfWin.loadFile(tmpPath);
            // Exact page size for the resolved design (matches printer:printInvoice's
            // sizing exactly) instead of always forcing A4 — a dot-matrix/B5/A5
            // custom layout now exports at its own true dimensions, no scaling.
            const paperType = (0, invoiceTemplates_1.selectedPaperType)(settings, design);
            const pdfPageSize = paperType === 'dot_matrix' ? { width: 241000, height: 279000 }
                : paperType === 'B5' ? { width: 176000, height: 250000 }
                    : paperType === 'A5' ? 'A5'
                        : 'A4';
            const pdfMargins = paperType === 'dot_matrix' || paperType === 'B5'
                ? { top: 0, bottom: 0, left: 0, right: 0 }
                : { top: 0.3, bottom: 0.3, left: 0.3, right: 0.3 };
            const pdfBuffer = await loadedPdfWin.webContents.printToPDF({
                printBackground: true,
                pageSize: pdfPageSize,
                margins: pdfMargins,
            });
            fs_1.default.writeFileSync(saveResult.filePath, pdfBuffer);
            return { success: true, filePath: saveResult.filePath };
        }
        catch (err) {
            return { success: false, error: err.message };
        }
        finally {
            if (pdfWin)
                pdfWin.close();
            if (tmpPath) {
                try {
                    fs_1.default.unlinkSync(tmpPath);
                }
                catch { /* best effort */ }
            }
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printTransfer', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const html = await (0, deliveryNoteTemplates_1.buildTransferNoteHtml)(payload, settings);
        await (0, printerService_1.printHtml)(html, 'a4', 'A4');
        return { success: true };
    });
    // Branch-transfer delivery note. Previously built in the renderer and sent
    // to a popup via window.open() — Electron's main-window setWindowOpenHandler
    // denies every window.open() call, so that popup was always null and the
    // print button always failed with "Popup blocked". Building + printing it
    // here (same hidden-BrowserWindow pattern as every other print job) fixes
    // that, and lets "Download PDF" actually save a file instead of just
    // re-opening the print dialog.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printDeliveryNote', async (_e, payload) => {
        await (0, printerService_1.printHtml)((0, deliveryNoteTemplates_1.buildDeliveryNoteHtml)(payload), 'a4', 'A4');
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:exportDeliveryNotePdf', async (_e, payload) => {
        let tmpPath;
        let pdfWin;
        try {
            const win = electron_1.BrowserWindow.getFocusedWindow();
            if (!win)
                return { success: false, error: 'No window' };
            const transferNumber = String(payload.transfer_number || payload.id || 'delivery-note');
            const saveResult = await electron_1.dialog.showSaveDialog(win, {
                title: 'Save Delivery Note PDF',
                defaultPath: `DeliveryNote-${transferNumber}.pdf`,
                filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
            });
            if (saveResult.canceled || !saveResult.filePath)
                return { success: false, cancelled: true };
            const html = (0, deliveryNoteTemplates_1.buildDeliveryNoteHtml)(payload);
            tmpPath = path_1.default.join(electron_1.app.getPath('temp'), `delivery-note-${Date.now()}.html`);
            fs_1.default.writeFileSync(tmpPath, html, 'utf-8');
            pdfWin = new electron_1.BrowserWindow({
                width: 900, height: 1200, show: false,
                webPreferences: { contextIsolation: true, nodeIntegration: false },
            });
            const loadedPdfWin = pdfWin;
            await loadedPdfWin.loadFile(tmpPath);
            const pdfBuffer = await loadedPdfWin.webContents.printToPDF({
                printBackground: true,
                pageSize: 'A4',
                margins: { top: 0.3, bottom: 0.3, left: 0.3, right: 0.3 },
            });
            fs_1.default.writeFileSync(saveResult.filePath, pdfBuffer);
            return { success: true, filePath: saveResult.filePath };
        }
        catch (err) {
            return { success: false, error: err.message };
        }
        finally {
            if (pdfWin)
                pdfWin.close();
            if (tmpPath) {
                try {
                    fs_1.default.unlinkSync(tmpPath);
                }
                catch { /* best effort */ }
            }
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printInstallmentCard', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const html = await (0, installmentTemplates_1.buildInstallmentCardHtml)(payload, settings);
        await (0, printerService_1.printHtml)(html, 'a4', 'A4');
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printCoupon', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const html = await (0, couponTemplates_1.buildCouponHtml)(payload, settings);
        await (0, printerService_1.printHtml)(html, 'a4', 'A4');
        return { success: true };
    });
    // SmartBuy / Chit Fund voucher — 1-4 vouchers laid out 4-up on a single A4
    // sheet (spec §31-33). Re-fetches the coupon rows fresh from the DB by id
    // (never trusts client-supplied voucher data for what gets printed) and
    // ALWAYS reprints the same existing coupons row — no id/code/balance is
    // ever created or mutated here, so calling this again for the same
    // voucher(s) is a safe, unlimited reprint. Every call is audited.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:printSmartBuyVouchers', async (_e, couponIds) => {
        // Unlike printer:printCoupon (which just renders whatever payload the
        // renderer already fetched through a permission-gated read), this reads
        // full voucher rows straight from the DB by id — so it needs its own
        // server-side gate, matching coupons:get/coupons:list's 'coupons'/'all'
        // requirement, rather than relying on the menu being hidden client-side.
        const user = store.get('auth_user');
        const perms = (user?.role?.permissions
            || user?.permissions || {});
        if (!perms.all && !perms.coupons && !perms.chits) {
            return { success: false, error: 'You do not have permission to print SmartBuy vouchers' };
        }
        const ids = Array.from(new Set((couponIds || []).filter(Boolean))).slice(0, 4);
        if (ids.length === 0)
            return { success: false, error: 'No voucher selected to print' };
        const db = (0, database_1.getDb)();
        const placeholders = ids.map(() => '?').join(',');
        const coupons = db.prepare(`
      SELECT cp.*, cu.name as customer_name
      FROM coupons cp
      LEFT JOIN customers cu ON cu.id = cp.customer_id
      WHERE cp.id IN (${placeholders}) AND cp.source_type = 'smartbuy_redemption'
    `).all(...ids);
        if (coupons.length === 0)
            return { success: false, error: 'Voucher(s) not found' };
        const settings = store.get('app_settings') || {};
        const html = await (0, couponTemplates_1.buildSmartBuyVoucherGridHtml)(coupons, settings);
        await (0, printerService_1.printHtml)(html, 'a4', 'A4');
        for (const c of coupons) {
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id || null, branchId: user?.branch_id || null,
                action: 'REPRINT_SMARTBUY_VOUCHER', tableName: 'coupons', recordId: String(c.id),
                newValues: { code: c.code },
            });
        }
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:emailInvoice', async (_e, payload) => {
        const settings = store.get('app_settings') || {};
        const companyName = settings.company_name || 'Nature Plantation';
        const toEmail = payload.customer_email || '';
        const subject = `Invoice ${payload.invoice_number} - ${companyName}`;
        const body = (0, invoiceTemplates_1.buildEmailBody)(payload, settings);
        const mailtoUrl = `mailto:${encodeURIComponent(toEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        await electron_1.shell.openExternal(mailtoUrl);
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:test', async () => {
        return { success: true, data: 'Test print queued' };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:listDevices', async () => {
        return { success: true, data: await (0, printerService_1.listSystemPrinters)() };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:listSystemPrinters', async () => {
        return { success: true, data: await (0, printerService_1.listSystemPrinters)() };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:listPrinterConfigs', async (_e, branchId) => {
        const bId = branchId || (0, printerService_1.getCurrentBranchId)();
        if (!bId)
            return { success: true, data: [] };
        return { success: true, data: (0, printerService_1.listPrinterConfigs)(bId) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:savePrinterConfig', async (_e, payload) => {
        const user = store.get('auth_user');
        const branchId = String(payload.branchId || (0, printerService_1.getCurrentBranchId)() || '');
        if (!branchId)
            return { success: false, error: 'No branch context — please log in again' };
        if (!payload.printerName)
            return { success: false, error: 'Printer name is required' };
        if (!payload.assignedModule)
            return { success: false, error: 'A purpose (receipt/invoice/label/kitchen) is required' };
        const row = (0, printerService_1.upsertPrinterConfig)({
            id: payload.id,
            branchId,
            deviceId: payload.deviceId,
            printerName: String(payload.printerName),
            printerType: String(payload.printerType || 'thermal'),
            connectionType: payload.connectionType || 'windows_driver',
            ipAddress: payload.ipAddress || null,
            port: payload.port != null ? Number(payload.port) : null,
            paperSize: payload.paperSize || null,
            assignedModule: payload.assignedModule,
            copies: payload.copies != null ? Number(payload.copies) : undefined,
            createdBy: user?.id || null,
        });
        try {
            (0, auditLog_1.logAudit)((0, database_1.getDb)(), {
                userId: user?.id || null, branchId,
                action: 'PRINTER_CONFIG_UPDATE', tableName: 'printers', recordId: row.id, newValues: row,
            });
        }
        catch {
            // Config must still save if audit logging is unavailable.
        }
        for (const win of electron_1.BrowserWindow.getAllWindows()) {
            try {
                win.webContents.send('printer:configUpdated', { reason: 'save', id: row.id });
            }
            catch { /* ignore */ }
        }
        return { success: true, data: row };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:deletePrinterConfig', async (_e, id) => {
        const user = store.get('auth_user');
        (0, printerService_1.deletePrinterConfig)(id);
        try {
            (0, auditLog_1.logAudit)((0, database_1.getDb)(), {
                userId: user?.id || null, branchId: user?.branch_id || null,
                action: 'PRINTER_CONFIG_UPDATE', tableName: 'printers', recordId: id, newValues: { deleted: true },
            });
        }
        catch {
            // Config must still delete if audit logging is unavailable.
        }
        for (const win of electron_1.BrowserWindow.getAllWindows()) {
            try {
                win.webContents.send('printer:configUpdated', { reason: 'delete', id });
            }
            catch { /* ignore */ }
        }
        return { success: true };
    });
    // Sends a tiny sample job through a saved assignment row, so an admin can
    // confirm a purpose is wired to the right physical printer without doing
    // a real sale/order first.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'printer:testPrinterConfig', async (_e, id) => {
        const row = (0, printerService_1.getPrinterConfigById)(id);
        if (!row)
            return { success: false, error: 'Printer assignment not found' };
        if (row.connection_type === 'windows_driver') {
            const html = `<html><body style="font-family:monospace;padding:8px;">
        <p>TEST PRINT</p><p>${row.assigned_module.toUpperCase()}</p><p>${row.printer_name}</p>
        <p>${new Date().toLocaleString()}</p></body></html>`;
            await (0, printerService_1.printHtml)(html, 'thermal', row.paper_size || '80mm', {
                deviceName: row.printer_name, silent: true, copies: 1,
            });
            return { success: true };
        }
        if (!row.ip_address)
            return { success: false, error: 'No IP address saved for this printer' };
        const settings = store.get('app_settings') || {};
        const samplePayload = {
            invoice_number: 'TEST-0001',
            invoice_date: new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            cashier_name: 'Test',
            customer_name: `${row.assigned_module.toUpperCase()} test`,
            items: [{ product_name: 'Test Item', sku: 'TEST', quantity: 1, unit_price: 0, line_total: 0 }],
            subtotal: 0, discount_amount: 0, tax_amount: 0, total_amount: 0,
            paid_amount: 0, change_amount: 0, payment_method: 'cash',
        };
        const buffer = buildEscPos(samplePayload, settings);
        return sendRawToPrinter(row.ip_address, row.port || 9100, buffer);
    });
}
// ─── ESC/POS raw thermal printing ──────────────────────────────────────────
// Thermal printers speak a line-based command protocol, not the X/Y-mm model
// the HTML/PDF renderers above use — there's no meaningful way to project a
// mm-positioned layout onto a 42-character-wide receipt, so this walks the
// same logical sections (header → meta → items → totals → footer) as the
// thermal HTML template and emits raw ESC/POS bytes instead. Delivered via a
// raw TCP socket to the printer's configured IP:port (standard "raw print"
// port 9100 on nearly all network thermal printers) — no native/serial
// dependency needed.
const ESC = 0x1B;
const GS = 0x1D;
function escInit() { return Buffer.from([ESC, 0x40]); }
function escAlign(n) { return Buffer.from([ESC, 0x61, n]); }
function escBold(on) { return Buffer.from([ESC, 0x45, on ? 1 : 0]); }
function escFontSize(w, h) {
    const n = ((Math.max(0, Math.min(7, w))) << 4) | Math.max(0, Math.min(7, h));
    return Buffer.from([GS, 0x21, n]);
}
function escFeed(lines = 1) { return Buffer.from(new Array(lines).fill(0x0A)); }
function escCut() { return Buffer.from([GS, 0x56, 0x00]); }
// ESC/POS printers generally only render the default codepage's ASCII/Latin
// range reliably without a codepage-switch command — strip anything outside
// it so unsupported characters don't come out as garbage instead of failing loudly.
function escSafe(s) { return s.replace(/[^\x20-\x7E]/g, ''); }
function escText(s) { return Buffer.from(escSafe(s), 'ascii'); }
function padLine(left, right, width = 42) {
    const l = left.length > width ? left.slice(0, width) : left;
    const space = Math.max(1, width - l.length - right.length);
    return l + ' '.repeat(space) + right;
}
function buildEscPos(payload, settings) {
    const W = 42;
    const currency = String(settings.currency_symbol || 'Rs.');
    const fmt = (n) => `${currency}${Number(n || 0).toFixed(2)}`;
    const companyName = escSafe(String(settings.company_name || 'Nature Plantation'));
    const parts = [escInit(), escAlign(1), escBold(true), escFontSize(1, 1), escText(companyName + '\n'), escFontSize(0, 0), escBold(false)];
    if (settings.company_address)
        parts.push(escText(String(settings.company_address) + '\n'));
    if (settings.company_phone)
        parts.push(escText(String(settings.company_phone) + '\n'));
    parts.push(escText('-'.repeat(W) + '\n'), escAlign(0));
    parts.push(escText(`Invoice: ${payload.invoice_number}\n`));
    parts.push(escText(`Date: ${payload.invoice_date || ''}\n`));
    if (payload.cashier_name)
        parts.push(escText(`Cashier: ${payload.cashier_name}\n`));
    if (payload.customer_name && payload.customer_name !== 'Walk-in')
        parts.push(escText(`Customer: ${payload.customer_name}\n`));
    parts.push(escText('-'.repeat(W) + '\n'));
    for (const item of payload.items) {
        parts.push(escText(item.product_name.slice(0, W) + '\n'));
        parts.push(escText(padLine(`  ${item.quantity} x ${fmt(item.unit_price)}`, fmt(item.line_total), W) + '\n'));
    }
    parts.push(escText('-'.repeat(W) + '\n'));
    parts.push(escText(padLine('Subtotal', fmt(payload.subtotal), W) + '\n'));
    if (payload.discount_amount > 0)
        parts.push(escText(padLine('Discount', '-' + fmt(payload.discount_amount), W) + '\n'));
    if (payload.tax_amount > 0)
        parts.push(escText(padLine('Tax', fmt(payload.tax_amount), W) + '\n'));
    parts.push(escBold(true), escText(padLine('TOTAL', fmt(payload.total_amount), W) + '\n'), escBold(false));
    parts.push(escText('-'.repeat(W) + '\n'), escAlign(1));
    parts.push(escText(String(settings.invoice_thermal_footer_message || 'Thank you for shopping with us!') + '\n'));
    parts.push(escFeed(3), escCut());
    return Buffer.concat(parts);
}
// Kitchen ticket over raw ESC/POS — no prices, bigger font for kitchen-floor
// readability, reuses the same byte-command helpers as buildEscPos above.
function buildKitchenTicketEscPos(payload, settings) {
    const W = 42;
    const parts = [escInit(), escAlign(1), escBold(true), escFontSize(1, 1), escText('KITCHEN ORDER\n'), escFontSize(0, 0), escBold(false)];
    if (payload.invoice_number)
        parts.push(escText(`#${payload.invoice_number}\n`));
    parts.push(escText(String(payload.invoice_date || new Date().toLocaleString()) + '\n'));
    if (payload.customer_name && payload.customer_name !== 'Walk-in')
        parts.push(escText(`Customer: ${payload.customer_name}\n`));
    parts.push(escText('-'.repeat(W) + '\n'), escAlign(0));
    for (const item of payload.items) {
        parts.push(escBold(true), escFontSize(0, 1), escText(`${item.quantity} x ${item.product_name}\n`), escFontSize(0, 0), escBold(false));
        if (item.notes)
            parts.push(escText(`  Note: ${item.notes}\n`));
    }
    parts.push(escText('-'.repeat(W) + '\n'));
    if (payload.notes)
        parts.push(escText(payload.notes + '\n'));
    parts.push(escFeed(3), escCut());
    return Buffer.concat(parts);
}
function sendRawToPrinter(host, port, buffer) {
    return new Promise(resolve => {
        const socket = new net_1.default.Socket();
        const timer = setTimeout(() => { socket.destroy(); resolve({ success: false, error: 'Connection to printer timed out' }); }, 5000);
        socket.once('error', (err) => { clearTimeout(timer); resolve({ success: false, error: err.message }); });
        socket.connect(port, host, () => {
            socket.write(buffer, () => {
                clearTimeout(timer);
                socket.end();
                resolve({ success: true });
            });
        });
    });
}
