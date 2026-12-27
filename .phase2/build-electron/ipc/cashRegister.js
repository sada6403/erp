"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerCashRegisterHandlers = registerCashRegisterHandlers;
const electron_1 = require("electron");
const crypto_1 = __importDefault(require("crypto"));
const database_1 = require("../database");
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
function registerCashRegisterHandlers() {
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'cash:getOpen', (_e, branchId) => {
        const db = (0, database_1.getDb)();
        const session = db.prepare(`
      SELECT cs.*, u.name AS opened_by_name
      FROM cash_sessions cs
      LEFT JOIN users u ON u.id = cs.opened_by
      WHERE cs.branch_id = ? AND cs.status = 'open'
      ORDER BY cs.opened_at DESC LIMIT 1
    `).get(branchId);
        return { success: true, data: session };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'cash:open', async (_e, data) => {
        const caller = authUser();
        const perms = currentPerms(caller);
        if (!perms.all && caller.branch_id && data.branch_id !== caller.branch_id) {
            return { success: false, error: 'Cannot open a cash register for another branch' };
        }
        const db = (0, database_1.getDb)();
        const forceClosed = db.prepare(`SELECT id FROM cash_sessions WHERE branch_id=? AND status='open'`).all(data.branch_id);
        db.prepare(`UPDATE cash_sessions SET status='force_closed', closed_at=datetime('now') WHERE branch_id=? AND status='open'`).run(data.branch_id);
        for (const row of forceClosed) {
            const updated = db.prepare(`SELECT * FROM cash_sessions WHERE id=?`).get(row.id);
            await (0, syncQueue_1.enqueuSync)('cash_sessions', row.id, 'UPDATE', updated);
        }
        const id = crypto_1.default.randomUUID();
        // opened_by is always the AUTHENTICATED caller — a client-supplied
        // opened_by would let one cashier's session open a drawer under
        // another cashier's name.
        const openRow = {
            id, branch_id: data.branch_id, opened_by: caller.id || null, opening_cash: data.opening_cash,
            denominations: JSON.stringify(data.denominations), notes: data.notes ?? null, status: 'open',
        };
        db.prepare(`
      INSERT INTO cash_sessions (id, branch_id, opened_by, opening_cash, denominations, notes, status)
      VALUES (@id, @branch_id, @opened_by, @opening_cash, @denominations, @notes, @status)
    `).run(openRow);
        await (0, syncQueue_1.enqueuSync)('cash_sessions', id, 'INSERT', openRow);
        (0, auditLog_1.logAudit)(db, { userId: caller.id || null, branchId: data.branch_id, action: 'CASH_REGISTER_OPENED', tableName: 'cash_sessions', recordId: id, newValues: { opening_cash: data.opening_cash } });
        return { success: true, data: id };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'cash:close', async (_e, data) => {
        const caller = authUser();
        const perms = currentPerms(caller);
        const db = (0, database_1.getDb)();
        const session = db.prepare('SELECT * FROM cash_sessions WHERE id=?').get(data.session_id);
        if (!session)
            return { success: false, error: 'Session not found' };
        if (!perms.all && caller.branch_id && session.branch_id !== caller.branch_id) {
            return { success: false, error: 'Cannot close a cash register from another branch' };
        }
        // Only the cashier who opened it, or a manager, may close it — otherwise
        // any cashier could close (and thus tamper with the reconciliation of)
        // a colleague's still-open drawer.
        if (!perms.all && !perms.employees && session.opened_by !== caller.id) {
            return { success: false, error: 'Only the cashier who opened this register (or a manager) can close it' };
        }
        const sales = db.prepare(`
      SELECT COALESCE(SUM(total_amount),0) AS total, COUNT(*) AS count
      FROM invoices
      WHERE branch_id=? AND created_at >= ? AND bill_type='RETAIL' AND status='paid'
    `).get(session.branch_id, session.opened_at);
        const difference = data.closing_cash - (Number(session.opening_cash) + sales.total);
        db.prepare(`
      UPDATE cash_sessions SET
        status='closed', closed_at=datetime('now'), closed_by=?,
        closing_cash=?, closing_denominations=?, closing_notes=?,
        sales_total=?, sales_count=?, difference=?
      WHERE id=?
    `).run(caller.id || null, data.closing_cash, JSON.stringify(data.denominations), data.notes ?? null, sales.total, sales.count, difference, data.session_id);
        const updated = db.prepare('SELECT * FROM cash_sessions WHERE id=?').get(data.session_id);
        await (0, syncQueue_1.enqueuSync)('cash_sessions', data.session_id, 'UPDATE', updated);
        (0, auditLog_1.logAudit)(db, {
            userId: caller.id || null, branchId: session.branch_id || null,
            action: 'CASH_REGISTER_CLOSED', tableName: 'cash_sessions', recordId: data.session_id,
            newValues: { closing_cash: data.closing_cash, difference },
        });
        return { success: true, data: { ...session, closing_cash: data.closing_cash, sales, difference } };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'cash:history', (_e, branchId) => {
        const db = (0, database_1.getDb)();
        return {
            success: true,
            data: db.prepare(`
        SELECT cs.*, u1.name AS opened_by_name, u2.name AS closed_by_name
        FROM cash_sessions cs
        LEFT JOIN users u1 ON u1.id = cs.opened_by
        LEFT JOIN users u2 ON u2.id = cs.closed_by
        WHERE cs.branch_id = ?
        ORDER BY cs.opened_at DESC LIMIT 60
      `).all(branchId)
        };
    });
}
