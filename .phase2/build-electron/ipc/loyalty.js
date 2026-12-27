"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.earnPoints = earnPoints;
exports.registerLoyaltyHandlers = registerLoyaltyHandlers;
const electron_1 = require("electron");
const database_1 = require("../database");
const crypto_1 = require("crypto");
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const ipcHandler_1 = require("./ipcHandler");
const companyWorkspace_1 = require("../services/companyWorkspace");
const store = (0, companyWorkspace_1.createCompanyStore)();
function authUser() {
    return store.get('auth_user') || {};
}
function currentPerms(caller = authUser()) {
    return caller.role?.permissions
        || caller.permissions
        || {};
}
function getConfig() {
    const db = (0, database_1.getDb)();
    return db.prepare(`SELECT * FROM loyalty_config WHERE id = 'default'`).get();
}
function earnPoints(customerId, invoiceAmount, invoiceId, createdBy) {
    try {
        const db = (0, database_1.getDb)();
        const cfg = getConfig();
        if (!cfg.enabled)
            return 0;
        const points = Math.floor((invoiceAmount / cfg.earn_per_amount) * cfg.earn_points);
        if (points <= 0)
            return 0;
        const newBalance = Number(db.prepare(`SELECT loyalty_points FROM customers WHERE id = ?`).get(customerId)?.loyalty_points ?? 0) + points;
        db.prepare(`UPDATE customers SET loyalty_points = ? WHERE id = ?`).run(newBalance, customerId);
        const txId = (0, crypto_1.randomUUID)();
        const txRow = {
            id: txId, customer_id: customerId, invoice_id: invoiceId, type: 'earn',
            points, balance: newBalance, note: 'Earned from invoice', created_by: createdBy ?? null,
        };
        db.prepare(`
      INSERT INTO loyalty_transactions (id, customer_id, invoice_id, type, points, balance, note, created_by)
      VALUES (@id, @customer_id, @invoice_id, @type, @points, @balance, @note, @created_by)
    `).run(txRow);
        void (0, syncQueue_1.enqueuSync)('loyalty_transactions', txId, 'INSERT', txRow);
        void (0, syncQueue_1.enqueuSync)('customers', customerId, 'UPDATE', { id: customerId, loyalty_points: newBalance });
        return points;
    }
    catch {
        return 0;
    }
}
function registerLoyaltyHandlers() {
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'loyalty:config:get', () => {
        return { success: true, data: getConfig() };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'loyalty:config:save', async (_e, cfg) => {
        const perms = currentPerms();
        if (!perms.all && !perms.settings)
            return { success: false, error: 'Settings access required' };
        const db = (0, database_1.getDb)();
        const sets = Object.entries(cfg).map(([k]) => `${k} = ?`).join(', ');
        db.prepare(`UPDATE loyalty_config SET ${sets}, updated_at = datetime('now') WHERE id = 'default'`).run(...Object.values(cfg));
        const updated = db.prepare(`SELECT * FROM loyalty_config WHERE id = 'default'`).get();
        await (0, syncQueue_1.enqueuSync)('loyalty_config', 'default', 'UPDATE', updated);
        (0, auditLog_1.logAudit)(db, { userId: authUser().id || null, action: 'LOYALTY_CONFIG_UPDATED', tableName: 'loyalty_config', recordId: 'default', newValues: cfg });
        return { success: true };
    });
    electron_1.ipcMain.handle('loyalty:getBalance', (_e, customerId) => {
        try {
            const db = (0, database_1.getDb)();
            const cfg = getConfig();
            const row = db.prepare(`SELECT loyalty_points FROM customers WHERE id = ?`).get(customerId);
            const pts = row?.loyalty_points ?? 0;
            const value = cfg.enabled ? ((pts / cfg.redeem_points) * cfg.redeem_value) : 0;
            return { success: true, points: pts, redeem_value: value, config: cfg };
        }
        catch (err) {
            return { success: false, points: 0, error: String(err) };
        }
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'loyalty:earn', (_e, payload) => {
        const earned = earnPoints(payload.customer_id, payload.amount, payload.invoice_id, payload.created_by);
        return { success: true, points_earned: earned };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'loyalty:redeem', (_e, payload) => {
        const db = (0, database_1.getDb)();
        const cfg = getConfig();
        if (!cfg.enabled)
            return { success: false, error: 'Loyalty program is disabled' };
        if (payload.points < cfg.min_redeem)
            return { success: false, error: `Minimum ${cfg.min_redeem} points required to redeem` };
        const row = db.prepare(`SELECT loyalty_points FROM customers WHERE id = ?`).get(payload.customer_id);
        const current = row?.loyalty_points ?? 0;
        if (current < payload.points)
            return { success: false, error: `Insufficient points (available: ${current})` };
        const discount = (payload.points / cfg.redeem_points) * cfg.redeem_value;
        const newBalance = current - payload.points;
        db.prepare(`UPDATE customers SET loyalty_points = ? WHERE id = ?`).run(newBalance, payload.customer_id);
        const txId = (0, crypto_1.randomUUID)();
        const txRow = {
            id: txId, customer_id: payload.customer_id, invoice_id: payload.invoice_id ?? null, type: 'redeem',
            points: -payload.points, balance: newBalance,
            note: `Redeemed for Rs.${discount.toFixed(2)} discount`, created_by: payload.created_by ?? null,
        };
        db.prepare(`
      INSERT INTO loyalty_transactions (id, customer_id, invoice_id, type, points, balance, note, created_by)
      VALUES (@id, @customer_id, @invoice_id, @type, @points, @balance, @note, @created_by)
    `).run(txRow);
        void (0, syncQueue_1.enqueuSync)('loyalty_transactions', txId, 'INSERT', txRow);
        void (0, syncQueue_1.enqueuSync)('customers', payload.customer_id, 'UPDATE', { id: payload.customer_id, loyalty_points: newBalance });
        return { success: true, discount, points_used: payload.points, new_balance: newBalance };
    });
    // Free-form points adjustment (not tied to an actual sale/redemption) —
    // a manual override, so it needs the same access level as any other
    // direct financial-balance override (customer management), a real reason,
    // an audit trail, and the ACTING user rather than whatever `created_by`
    // the renderer happens to send (that field is trivially spoofable).
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'loyalty:adjust', (_e, payload) => {
        const perms = currentPerms();
        if (!perms.all && !perms.customers)
            return { success: false, error: 'Customer management access required' };
        if (!Number.isFinite(payload.points) || payload.points === 0)
            return { success: false, error: 'Enter a non-zero point adjustment' };
        if (!payload.note || !payload.note.trim())
            return { success: false, error: 'A reason is required for a manual points adjustment' };
        const caller = authUser();
        const db = (0, database_1.getDb)();
        const row = db.prepare(`SELECT loyalty_points FROM customers WHERE id = ?`).get(payload.customer_id);
        if (!row)
            return { success: false, error: 'Customer not found' };
        const current = row.loyalty_points ?? 0;
        const newBalance = Math.max(0, current + payload.points);
        db.prepare(`UPDATE customers SET loyalty_points = ? WHERE id = ?`).run(newBalance, payload.customer_id);
        const txId = (0, crypto_1.randomUUID)();
        const txRow = {
            id: txId, customer_id: payload.customer_id, type: 'adjust',
            points: payload.points, balance: newBalance, note: payload.note, created_by: caller.id || null,
        };
        db.prepare(`
      INSERT INTO loyalty_transactions (id, customer_id, type, points, balance, note, created_by)
      VALUES (@id, @customer_id, @type, @points, @balance, @note, @created_by)
    `).run(txRow);
        void (0, syncQueue_1.enqueuSync)('loyalty_transactions', txId, 'INSERT', txRow);
        void (0, syncQueue_1.enqueuSync)('customers', payload.customer_id, 'UPDATE', { id: payload.customer_id, loyalty_points: newBalance });
        (0, auditLog_1.logAudit)(db, {
            userId: caller.id || null, action: 'LOYALTY_POINTS_ADJUSTED', tableName: 'customers', recordId: payload.customer_id,
            newValues: { points: payload.points, newBalance, note: payload.note },
        });
        return { success: true, new_balance: newBalance };
    });
    electron_1.ipcMain.handle('loyalty:history', (_e, customerId) => {
        try {
            const db = (0, database_1.getDb)();
            const rows = db.prepare(`
        SELECT lt.*, i.invoice_number
        FROM loyalty_transactions lt
        LEFT JOIN invoices i ON i.id = lt.invoice_id
        WHERE lt.customer_id = ?
        ORDER BY lt.created_at DESC
        LIMIT 50
      `).all(customerId);
            return { success: true, data: rows };
        }
        catch (err) {
            return { success: false, data: [], error: String(err) };
        }
    });
}
