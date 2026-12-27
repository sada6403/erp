"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerProductReviewHandlers = registerProductReviewHandlers;
const database_1 = require("../database");
const companyWorkspace_1 = require("../services/companyWorkspace");
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const ipcHandler_1 = require("./ipcHandler");
const store = (0, companyWorkspace_1.createCompanyStore)();
function requireAdmin() {
    const caller = store.get('auth_user') || {};
    const perms = caller.role?.permissions || caller.permissions || {};
    if (!caller.id || !perms.all)
        throw new Error('Only Super Admin can moderate reviews');
    return caller;
}
function registerProductReviewHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'productReviews:list', (_e, f = {}) => {
        requireAdmin();
        let sql = `SELECT r.id, r.product_id, p.name AS product_name, p.sku AS product_sku, r.customer_id,
        COALESCE(c.name, r.author_name) AS customer_name, r.author_name, r.rating, r.comment, r.is_hidden,
        r.hidden_by, r.hidden_at, r.hidden_reason, r.created_at
      FROM product_reviews r LEFT JOIN products p ON p.id = r.product_id LEFT JOIN customers c ON c.id = r.customer_id WHERE 1=1`;
        const params = [];
        if (f.state === 'visible')
            sql += ' AND r.is_hidden = 0';
        if (f.state === 'hidden')
            sql += ' AND r.is_hidden = 1';
        const q = String(f.search || '').trim();
        if (q) {
            sql += ' AND (p.name LIKE ? OR r.comment LIKE ? OR c.name LIKE ?)';
            params.push(`%${q}%`, `%${q}%`, `%${q}%`);
        }
        sql += ' ORDER BY r.created_at DESC LIMIT 500';
        return { success: true, data: (0, database_1.getDb)().prepare(sql).all(...params) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'productReviews:setHidden', async (_e, id, hidden, reason) => {
        const caller = requireAdmin();
        const db = (0, database_1.getDb)();
        const row = db.prepare('SELECT * FROM product_reviews WHERE id = ?').get(String(id));
        if (!row)
            throw new Error('Review not found');
        const isHidden = hidden ? 1 : 0;
        const why = hidden ? (String(reason ?? '').trim().slice(0, 255) || null) : null;
        const by = hidden ? String(caller.name || caller.email || caller.id) : null;
        const at = hidden ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null;
        db.prepare(`UPDATE product_reviews SET is_hidden=?, hidden_by=?, hidden_at=?, hidden_reason=?, updated_at=datetime('now') WHERE id=?`)
            .run(isHidden, by, at, why, String(id));
        const next = { ...row, is_hidden: isHidden, hidden_by: by, hidden_at: at, hidden_reason: why };
        delete next.synced_at;
        await (0, syncQueue_1.enqueuSync)('product_reviews', String(id), 'UPDATE', next);
        (0, auditLog_1.logAudit)(db, { userId: caller.id, branchId: caller.branch_id || null, action: hidden ? 'REVIEW_HIDDEN' : 'REVIEW_UNHIDDEN', tableName: 'product_reviews', recordId: String(id), newValues: { is_hidden: isHidden, reason: why } });
        return { success: true };
    });
}
