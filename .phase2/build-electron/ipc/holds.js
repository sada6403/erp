"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerHoldHandlers = registerHoldHandlers;
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const companyWorkspace_1 = require("../services/companyWorkspace");
const syncQueue_1 = require("../services/syncQueue");
const ipcHandler_1 = require("./ipcHandler");
const branchHubRuntime_1 = require("../services/branchHubRuntime");
const numberedHoldsRuntime_1 = require("../services/numberedHoldsRuntime");
const holdNumber_1 = require("../lib/holdNumber");
const fs_1 = __importDefault(require("fs"));
const companyWorkspace_2 = require("../services/companyWorkspace");
const store = (0, companyWorkspace_1.createCompanyStore)();
function getAuthUser() {
    return store.get('auth_user');
}
function defaultBranchId() {
    return 'b1111111-1111-4111-8111-111111111111';
}
function currentPerms(user) {
    return user?.role?.permissions
        || user?.permissions || {};
}
// POS "Hold" — see the held_carts table comment in electron/database.ts for
// why this is kept entirely separate from invoices:create.
function registerHoldHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'holds:hubStatus', () => {
        const hub = (0, branchHubRuntime_1.getTerminalHub)();
        if (!hub)
            return { success: true, data: { configured: false, hub_online: false, pending: 0 } };
        const queued = (0, database_1.getDb)().prepare('SELECT count(*) AS n FROM branch_billing_outbox').get();
        return { success: true, data: { ...hub.status(), server_url: hub.config.url, billing_pending: queued.n } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'holds:updateHubUrl', (_e, address) => {
        if (!currentPerms(getAuthUser()).all)
            return { success: false, error: 'Admin permission required' };
        const url = new URL(String(address));
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
            throw new Error('Enter a server URL such as http://BRANCH-SERVER:4781');
        const filename = (0, companyWorkspace_2.getWorkspaceDataPath)('branch-hub-terminal.json');
        if (!fs_1.default.existsSync(filename))
            throw new Error('Enroll this terminal before changing its server address');
        const original = fs_1.default.readFileSync(filename, 'utf8'), config = JSON.parse(original);
        fs_1.default.writeFileSync(`${filename}.backup-${Date.now()}`, original, { flag: 'wx', mode: 0o600 });
        const pending = `${filename}.pending-${process.pid}`;
        fs_1.default.writeFileSync(pending, JSON.stringify({ ...config, url: url.origin }, null, 2), { mode: 0o600 });
        fs_1.default.renameSync(pending, filename);
        return { success: true, data: { restart_required: true } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'holds:acknowledgeRecall', (_e, token) => {
        (0, branchHubRuntime_1.getTerminalHub)()?.acknowledgeRecall(token);
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'holds:create', async (_e, payload) => {
        if (!payload.items || payload.items.length === 0) {
            return { success: false, error: 'Cannot hold an empty cart' };
        }
        const hub = (0, branchHubRuntime_1.getTerminalHub)();
        if (payload.hold_number !== undefined) {
            payload.hold_number = (0, holdNumber_1.manualHoldNumber)(payload.hold_number);
            const branch = String(getAuthUser()?.branch_id || defaultBranchId());
            if ((0, numberedHoldsRuntime_1.localNumberedHolds)()?.has(branch, payload.hold_number))
                return { success: false, error: 'Hold number is already in use; choose another number' };
            return { success: true, data: hub ? hub.createHold(payload) : (0, numberedHoldsRuntime_1.localNumberedHolds)(true).create(branch, payload) };
        }
        if (hub)
            return { success: true, data: hub.createHold(payload) };
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const id = crypto_1.default.randomUUID();
        const row = {
            id,
            branch_id: user?.branch_id || defaultBranchId(),
            cashier_id: user?.id || null,
            bill_type: payload.bill_type || 'RETAIL',
            customer_id: payload.customer_id || null,
            customer_name: payload.customer_name || null,
            items_json: JSON.stringify(payload.items),
            global_discount: Number(payload.global_discount || 0),
            notes: payload.notes || null,
            valid_until: payload.valid_until || null,
            due_date: payload.due_date || null,
            item_count: payload.items.length,
            total_amount: Number(payload.total_amount || 0),
        };
        db.prepare(`
      INSERT INTO held_carts (id, branch_id, cashier_id, bill_type, customer_id, customer_name,
        items_json, global_discount, notes, valid_until, due_date, item_count, total_amount)
      VALUES (@id, @branch_id, @cashier_id, @bill_type, @customer_id, @customer_name,
        @items_json, @global_discount, @notes, @valid_until, @due_date, @item_count, @total_amount)
    `).run(row);
        await (0, syncQueue_1.enqueuSync)('held_carts', id, 'INSERT', row);
        return { success: true, data: { id } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'holds:list', (_e) => {
        const hub = (0, branchHubRuntime_1.getTerminalHub)();
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const perms = currentPerms(user);
        const cols = 'id, branch_id, bill_type, customer_name, item_count, total_amount, created_at';
        const rows = perms.all
            ? db.prepare(`SELECT ${cols} FROM held_carts ORDER BY created_at DESC LIMIT 20`).all()
            : db.prepare(`SELECT ${cols} FROM held_carts WHERE branch_id=? ORDER BY created_at DESC LIMIT 20`)
                .all(user?.branch_id || defaultBranchId());
        // Existing legacy holds remain recoverable, but are never uploaded to the
        // new Hub without a deliberate ownership migration.
        return { success: true, data: [...(hub?.listHolds() || []), ...((0, numberedHoldsRuntime_1.localNumberedHolds)()?.list(String(user?.branch_id || defaultBranchId())) || []), ...rows.map(row => ({ ...row, source: 'legacy' }))] };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'holds:recall', async (_e, id) => {
        const branch = String(getAuthUser()?.branch_id || defaultBranchId());
        const numbered = (0, numberedHoldsRuntime_1.localNumberedHolds)();
        if (numbered?.has(branch, id))
            return { success: true, data: numbered.recall(branch, id) };
        const db = (0, database_1.getDb)();
        const hub = (0, branchHubRuntime_1.getTerminalHub)();
        if (hub) {
            const legacy = db.prepare('SELECT id FROM held_carts WHERE id=?').get(id);
            if (!legacy)
                return { success: true, data: await hub.recallHold(id) };
        }
        const user = getAuthUser();
        const perms = currentPerms(user);
        const row = db.prepare('SELECT * FROM held_carts WHERE id=?').get(id);
        if (!row)
            return { success: false, error: 'Held bill not found — it may have already been recalled elsewhere' };
        if (!perms.all && user?.branch_id && row.branch_id !== user.branch_id) {
            return { success: false, error: 'Cannot recall a held bill from another branch' };
        }
        // Consumed on recall — removed immediately so it can never be double-recalled.
        db.prepare('DELETE FROM held_carts WHERE id=?').run(id);
        await (0, syncQueue_1.enqueuSync)('held_carts', id, 'DELETE', { id });
        return {
            success: true,
            data: {
                bill_type: row.bill_type,
                customer_id: row.customer_id,
                customer_name: row.customer_name,
                customer: row.customer_id ? db.prepare('SELECT * FROM customers WHERE id=?').get(row.customer_id) || null : null,
                items: JSON.parse(String(row.items_json)),
                global_discount: row.global_discount,
                notes: row.notes,
                valid_until: row.valid_until,
                due_date: row.due_date,
            },
        };
    });
}
