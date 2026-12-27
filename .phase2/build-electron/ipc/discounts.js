"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveApplicableDiscount = resolveApplicableDiscount;
exports.registerDiscountHandlers = registerDiscountHandlers;
const electron_1 = require("electron");
const database_1 = require("../database");
const crypto_1 = require("crypto");
const companyWorkspace_1 = require("../services/companyWorkspace");
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const ipcHandler_1 = require("./ipcHandler");
const store = (0, companyWorkspace_1.createCompanyStore)();
function authUser() {
    return store.get('auth_user') || {};
}
function currentPerms(caller = authUser()) {
    return caller.role?.permissions
        || caller.permissions
        || {};
}
function requireAdmin() {
    if (!currentPerms().all)
        return { ok: false, error: 'Company Admin access required for discount management' };
    return { ok: true };
}
function audit(db, action, recordId, values) {
    try {
        const user = authUser();
        (0, auditLog_1.logAudit)(db, {
            userId: user?.id || null, branchId: user?.branch_id || null,
            action, tableName: 'discounts', recordId, newValues: values,
        });
    }
    catch { /* audit failure must not break the operation */ }
}
// How specific a matched rule is for a given product/branch — the most
// specific rule wins (product+branch > product+global > all-products+branch
// > all-products+global). No stacking of multiple rules on one item.
function specificity(row, branchId) {
    const productMatch = row.scope === 'product';
    const branchMatch = branchId != null && row.branch_id === branchId;
    if (productMatch && branchMatch)
        return 4;
    if (productMatch && row.branch_id == null)
        return 3;
    if (!productMatch && branchMatch)
        return 2;
    return 1;
}
// Converts a rule (percentage or flat Rs) into an equivalent percentage of
// this specific product's current unit price, clamped by max_discount_amount.
function effectivePct(row, unitPrice) {
    if (unitPrice <= 0)
        return 0;
    let pct = row.type === 'percentage' ? row.value : (row.value / unitPrice) * 100;
    pct = Math.max(0, Math.min(100, pct));
    if (row.max_discount_amount != null) {
        const capPct = Math.max(0, (row.max_discount_amount / unitPrice) * 100);
        pct = Math.min(pct, capPct);
    }
    return pct;
}
// Shared resolver — used both for POS auto-apply (client asks) and server-side
// re-validation in invoices:create, so the two can never disagree.
function resolveApplicableDiscount(db, productId, unitPrice, branchId) {
    const rows = db.prepare(`
    SELECT * FROM discounts
    WHERE is_active = 1
      AND (branch_id = ? OR branch_id IS NULL)
      AND (scope = 'all' OR (scope = 'product' AND product_id = ?))
      AND (valid_from IS NULL OR date(valid_from) <= date('now','+330 minutes'))
      AND (valid_until IS NULL OR date(valid_until) >= date('now','+330 minutes'))
  `).all(branchId, productId);
    if (!rows.length)
        return null;
    let best = null;
    let bestSpec = -1;
    let bestPct = 0;
    for (const row of rows) {
        const spec = specificity(row, branchId);
        const pct = effectivePct(row, unitPrice);
        if (spec > bestSpec || (spec === bestSpec && pct > bestPct)) {
            best = row;
            bestSpec = spec;
            bestPct = pct;
        }
    }
    if (!best || bestPct <= 0)
        return null;
    return { id: best.id, name: best.name, pct: bestPct };
}
function registerDiscountHandlers() {
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'discounts:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const wheres = ['1=1'];
        const params = [];
        if (filters.branchId) {
            wheres.push('d.branch_id = ?');
            params.push(filters.branchId);
        }
        if (filters.productId) {
            wheres.push('d.product_id = ?');
            params.push(filters.productId);
        }
        if (filters.activeOnly) {
            wheres.push('d.is_active = 1');
        }
        if (filters.search) {
            wheres.push('d.name LIKE ?');
            params.push(`%${filters.search}%`);
        }
        const rows = db.prepare(`
      SELECT d.*, p.name as product_name, p.sku as product_sku, b.name as branch_name
      FROM discounts d
      LEFT JOIN products p ON p.id = d.product_id
      LEFT JOIN branches b ON b.id = d.branch_id
      WHERE ${wheres.join(' AND ')}
      ORDER BY d.created_at DESC
    `).all(...params);
        return { success: true, data: rows };
    });
    // POS-facing: every active, date-valid rule visible to this branch (own +
    // global), resolved client-side per product via the same precedence logic.
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'discounts:activeMap', (_e, branchId) => {
        const db = (0, database_1.getDb)();
        const caller = authUser();
        const scopeBranch = branchId || caller.branch_id || null;
        const rows = db.prepare(`
      SELECT * FROM discounts
      WHERE is_active = 1
        AND (branch_id = ? OR branch_id IS NULL)
        AND (valid_from IS NULL OR date(valid_from) <= date('now','+330 minutes'))
        AND (valid_until IS NULL OR date(valid_until) >= date('now','+330 minutes'))
    `).all(scopeBranch);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'discounts:create', async (_e, p) => {
        const gate = requireAdmin();
        if (!gate.ok)
            return { success: false, error: gate.error };
        const db = (0, database_1.getDb)();
        const id = (0, crypto_1.randomUUID)();
        const row = {
            id,
            name: String(p.name || '').trim(),
            type: p.type === 'flat' ? 'flat' : 'percentage',
            value: Number(p.value || 0),
            max_discount_amount: p.max_discount_amount != null && p.max_discount_amount !== '' ? Number(p.max_discount_amount) : null,
            scope: p.scope === 'product' ? 'product' : 'all',
            product_id: p.scope === 'product' ? String(p.product_id || '') || null : null,
            branch_id: p.branch_id ? String(p.branch_id) : null,
            is_active: p.is_active === false ? 0 : 1,
            valid_from: p.valid_from ? String(p.valid_from) : null,
            valid_until: p.valid_until ? String(p.valid_until) : null,
            created_by: authUser().id || null,
        };
        if (!row.name)
            return { success: false, error: 'Discount name is required' };
        if (row.scope === 'product' && !row.product_id)
            return { success: false, error: 'Select a product for a product-specific discount' };
        if (row.value <= 0)
            return { success: false, error: 'Discount value must be greater than 0' };
        db.prepare(`
      INSERT INTO discounts (id, name, type, value, max_discount_amount, scope, product_id, branch_id,
        is_active, valid_from, valid_until, created_by)
      VALUES (@id, @name, @type, @value, @max_discount_amount, @scope, @product_id, @branch_id,
        @is_active, @valid_from, @valid_until, @created_by)
    `).run(row);
        audit(db, 'CREATE_DISCOUNT', id, row);
        await (0, syncQueue_1.enqueuSync)('discounts', id, 'INSERT', row);
        return { success: true, data: { id } };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'discounts:update', async (_e, id, p) => {
        const gate = requireAdmin();
        if (!gate.ok)
            return { success: false, error: gate.error };
        const db = (0, database_1.getDb)();
        const existing = db.prepare('SELECT * FROM discounts WHERE id=?').get(id);
        if (!existing)
            return { success: false, error: 'Discount not found' };
        const row = {
            id,
            name: String(p.name ?? existing.name).trim(),
            type: p.type === 'flat' || p.type === 'percentage' ? p.type : existing.type,
            value: p.value != null ? Number(p.value) : existing.value,
            max_discount_amount: p.max_discount_amount != null && p.max_discount_amount !== '' ? Number(p.max_discount_amount) : null,
            scope: p.scope === 'product' || p.scope === 'all' ? p.scope : existing.scope,
            product_id: (p.scope ?? existing.scope) === 'product' ? String(p.product_id ?? existing.product_id ?? '') || null : null,
            branch_id: p.branch_id !== undefined ? (p.branch_id ? String(p.branch_id) : null) : existing.branch_id,
            is_active: p.is_active !== undefined ? (p.is_active ? 1 : 0) : existing.is_active,
            valid_from: p.valid_from !== undefined ? (p.valid_from ? String(p.valid_from) : null) : existing.valid_from,
            valid_until: p.valid_until !== undefined ? (p.valid_until ? String(p.valid_until) : null) : existing.valid_until,
        };
        if (!row.name)
            return { success: false, error: 'Discount name is required' };
        if (row.scope === 'product' && !row.product_id)
            return { success: false, error: 'Select a product for a product-specific discount' };
        db.prepare(`
      UPDATE discounts SET name=@name, type=@type, value=@value, max_discount_amount=@max_discount_amount,
        scope=@scope, product_id=@product_id, branch_id=@branch_id, is_active=@is_active,
        valid_from=@valid_from, valid_until=@valid_until, updated_at=datetime('now')
      WHERE id=@id
    `).run(row);
        audit(db, 'UPDATE_DISCOUNT', id, row);
        await (0, syncQueue_1.enqueuSync)('discounts', id, 'UPDATE', row);
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'discounts:toggleActive', async (_e, id, active) => {
        const gate = requireAdmin();
        if (!gate.ok)
            return { success: false, error: gate.error };
        const db = (0, database_1.getDb)();
        db.prepare(`UPDATE discounts SET is_active=?, updated_at=datetime('now') WHERE id=?`).run(active ? 1 : 0, id);
        audit(db, active ? 'ACTIVATE_DISCOUNT' : 'DEACTIVATE_DISCOUNT', id, { is_active: active });
        await (0, syncQueue_1.enqueuSync)('discounts', id, 'UPDATE', { id, is_active: active });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'discounts:delete', async (_e, id) => {
        const gate = requireAdmin();
        if (!gate.ok)
            return { success: false, error: gate.error };
        const db = (0, database_1.getDb)();
        db.prepare('DELETE FROM discounts WHERE id=?').run(id);
        audit(db, 'DELETE_DISCOUNT', id, {});
        await (0, syncQueue_1.enqueuSync)('discounts', id, 'DELETE', { id });
        return { success: true };
    });
}
