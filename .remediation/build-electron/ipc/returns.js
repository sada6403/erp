"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerReturnHandlers = registerReturnHandlers;
const saleOutbox_1 = require("../services/saleOutbox");
const electron_1 = require("electron");
const saleReturnValidation_1 = require("../services/saleReturnValidation");
const crypto_1 = __importDefault(require("crypto"));
const database_1 = require("../database");
const syncQueue_1 = require("../services/syncQueue");
const stockMovement_1 = require("../services/stockMovement");
const stockSync_1 = require("../services/stockSync");
const batchInventory_1 = require("../services/batchInventory");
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
function registerReturnHandlers() {
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'returns:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        let sql = `
      SELECT r.*,
        u.name  AS created_by_name,
        i.invoice_number,
        c.name  AS customer_name
      FROM returns r
      LEFT JOIN users     u ON u.id = r.created_by
      LEFT JOIN invoices  i ON i.id = r.invoice_id
      LEFT JOIN customers c ON c.id = r.customer_id
      WHERE 1=1
    `;
        const params = [];
        if (filters.from_date) {
            sql += ` AND date(r.return_date) >= ?`;
            params.push(filters.from_date);
        }
        if (filters.to_date) {
            sql += ` AND date(r.return_date) <= ?`;
            params.push(filters.to_date);
        }
        if (filters.status) {
            sql += ` AND r.status = ?`;
            params.push(filters.status);
        }
        sql += ` ORDER BY r.created_at DESC LIMIT 200`;
        return { success: true, data: db.prepare(sql).all(...params) };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'returns:get', (_e, id) => {
        const db = (0, database_1.getDb)();
        const ret = db.prepare(`
      SELECT r.*, i.invoice_number, c.name AS customer_name, u.name AS created_by_name
      FROM returns r
      LEFT JOIN invoices  i ON i.id = r.invoice_id
      LEFT JOIN customers c ON c.id = r.customer_id
      LEFT JOIN users     u ON u.id = r.created_by
      WHERE r.id = ?
    `).get(id);
        const items = db.prepare(`
      SELECT ri.*, p.name AS product_name, p.sku
      FROM return_items ri
      LEFT JOIN products p ON p.id = ri.product_id
      WHERE ri.return_id = ?
    `).all(id);
        return { success: true, data: { ...ret, items } };
    });
    // Get invoice items that can be returned
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'returns:getInvoiceItems', (_e, invoiceId) => {
        const db = (0, database_1.getDb)();
        const invoice = db.prepare(`
      SELECT i.*, c.name AS customer_name
      FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
      WHERE i.id = ?
    `).get(invoiceId);
        const items = db.prepare(`
      SELECT ii.*, p.name AS product_name, p.sku, p.image_url
      FROM invoice_items ii LEFT JOIN products p ON p.id = ii.product_id
      WHERE ii.invoice_id = ?
    `).all(invoiceId);
        // How many of each item have already been returned
        const alreadyReturned = db.prepare(`
      SELECT ri.invoice_item_id, COALESCE(SUM(ri.quantity),0) AS returned_qty
      FROM return_items ri
      JOIN returns r ON r.id = ri.return_id
      WHERE r.invoice_id = ? AND r.status != 'cancelled'
      GROUP BY ri.invoice_item_id
    `).all(invoiceId);
        const returnedMap = Object.fromEntries(alreadyReturned.map(x => [x.invoice_item_id, x.returned_qty]));
        const enriched = items.map(it => ({
            ...it,
            max_return: Math.max(0, Number(it.quantity) - (returnedMap[it.id] || 0))
        }));
        return { success: true, data: { invoice, items: enriched } };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'returns:create', async (_e, data) => {
        const perms = currentPerms();
        if (!perms.all && !perms.employees && !perms.pos)
            return { success: false, error: 'Access required to process a return' };
        const caller = authUser();
        const db = (0, database_1.getDb)();
        const id = String(data.request_id || crypto_1.default.randomUUID()).toLowerCase();
        if (!/^[a-z0-9_-]{8,36}$/.test(id))
            throw new Error('Invalid return operation identity');
        const existingReturn = db.prepare('SELECT * FROM returns WHERE id=?').get(id);
        if (existingReturn) {
            const originalInvoice = db.prepare('SELECT branch_id FROM invoices WHERE id=?').get(existingReturn.invoice_id);
            if (!caller.id || (!perms.all && originalInvoice?.branch_id !== caller.branch_id))
                throw new Error('Return access denied');
            const normalize = (items) => {
                const totals = new Map();
                for (const item of items) {
                    const key = JSON.stringify([item.invoice_item_id, item.product_id]);
                    totals.set(key, (totals.get(key) || 0) + Number(item.quantity));
                }
                return JSON.stringify([...totals].sort(([a], [b]) => a.localeCompare(b)));
            };
            const saved = db.prepare('SELECT invoice_item_id,product_id,quantity FROM return_items WHERE return_id=?').all(id);
            if (existingReturn.status !== 'completed' || existingReturn.invoice_id !== data.invoice_id || existingReturn.reason !== data.reason || existingReturn.refund_method !== data.refund_method || String(existingReturn.notes || '') !== String(data.notes || '') || normalize(saved) !== normalize(data.items || []))
                throw new Error('Return operation identity was reused with different details');
            return { success: true, data: { id, total_refund: Number(existingReturn.total_refund) } };
        }
        const itemRecords = [];
        const movementRecords = [];
        const batchReturnRecords = [];
        const variantRecords = [];
        let branchId = '', total_refund = 0;
        let customerId = null;
        db.transaction(() => {
            const resolved = (0, saleReturnValidation_1.resolveSaleReturn)(db, data, caller);
            branchId = String(resolved.invoice.branch_id);
            customerId = resolved.invoice.customer_id || null;
            total_refund = resolved.total_refund;
            const resolvedItems = resolved.items;
            db.prepare(`
        INSERT INTO returns (id, invoice_id, customer_id, reason, total_refund, refund_method, notes, created_by, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed')
      `).run(id, data.invoice_id, customerId, data.reason, total_refund, data.refund_method, data.notes ?? null, caller.id || null);
            for (const item of resolvedItems) {
                const itemId = crypto_1.default.randomUUID();
                db.prepare(`
          INSERT INTO return_items (id, return_id, product_id, invoice_item_id, quantity, unit_price)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(itemId, id, item.product_id, item.invoice_item_id, item.quantity, item.unit_price);
                itemRecords.push({
                    id: itemId, return_id: id, product_id: item.product_id,
                    invoice_item_id: item.invoice_item_id, quantity: item.quantity, unit_price: item.unit_price,
                });
                if (item.invoice_item_id) {
                    const hasBatchAllocations = Boolean(db.prepare('SELECT 1 FROM sale_batch_allocations WHERE invoice_item_id=? LIMIT 1').get(item.invoice_item_id));
                    if (hasBatchAllocations) {
                        batchReturnRecords.push(...(0, batchInventory_1.restoreReturnedSaleBatches)(db, {
                            returnId: id,
                            returnItemId: itemId,
                            invoiceItemId: item.invoice_item_id,
                            quantity: item.quantity,
                        }));
                    }
                }
                // Restore stock in the branch the sale actually happened in.
                const existing = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=?')
                    .get(item.product_id, branchId);
                if (existing) {
                    db.prepare(`UPDATE stocks SET quantity = quantity + ?, updated_at=datetime('now') WHERE id = ?`)
                        .run(item.quantity, existing.id);
                }
                else {
                    db.prepare(`INSERT INTO stocks (id, product_id, branch_id, quantity) VALUES (?,?,?,?)`)
                        .run(crypto_1.default.randomUUID(), item.product_id, branchId, item.quantity);
                }
                if (item.variant_id) {
                    const stock = db.prepare('SELECT id FROM product_variant_stocks WHERE variant_id=? AND product_id=? AND branch_id=?').get(item.variant_id, item.product_id, branchId);
                    if (stock)
                        db.prepare("UPDATE product_variant_stocks SET quantity=quantity+?,updated_at=datetime('now') WHERE id=?").run(item.quantity, stock.id);
                    else
                        db.prepare('INSERT INTO product_variant_stocks(id,variant_id,product_id,branch_id,quantity) VALUES(?,?,?,?,?)').run(crypto_1.default.randomUUID(), item.variant_id, item.product_id, branchId, item.quantity);
                    variantRecords.push(db.prepare('SELECT * FROM product_variant_stocks WHERE variant_id=? AND branch_id=?').get(item.variant_id, branchId));
                }
                movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                    product_id: item.product_id,
                    from_branch_id: null,
                    to_branch_id: branchId,
                    quantity: item.quantity,
                    movement_type: 'ADJUSTMENT',
                    reference_order_id: data.invoice_id,
                    notes: `Sale return received: ${data.reason}`,
                    created_by: caller.id || null,
                }));
            }
            const changes = [
                { table: 'returns', row: db.prepare('SELECT * FROM returns WHERE id=?').get(id), op: 'INSERT' },
                ...itemRecords.map(row => ({ table: 'return_items', row, op: 'INSERT' })),
                ...movementRecords.map(row => ({ table: 'stock_movements', row, op: 'INSERT' })),
                ...variantRecords.map(row => ({ table: 'product_variant_stocks', row, op: 'UPDATE' })),
            ];
            for (const allocation of batchReturnRecords) {
                changes.push({ table: 'return_batch_allocations', row: { ...allocation }, op: 'INSERT' });
                changes.push({ table: 'sale_batch_allocations', row: db.prepare('SELECT * FROM sale_batch_allocations WHERE id=?').get(allocation.sale_allocation_id), op: 'UPDATE' });
                changes.push({ table: 'product_batches', row: db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id), op: 'UPDATE' });
            }
            (0, saleOutbox_1.queueSaleChanges)(db, changes, movementRecords.map(row => String(row.product_id)), branchId);
            (0, auditLog_1.logAudit)(db, {
                userId: caller.id || null, branchId: branchId,
                action: 'RETURN_CREATED', tableName: 'returns', recordId: id,
                newValues: { invoiceId: data.invoice_id, totalRefund: total_refund, itemCount: resolvedItems.length },
            });
        })();
        for (const variant of variantRecords)
            await (0, syncQueue_1.enqueuSync)('product_variant_stocks', String(variant.id), 'UPDATE', variant);
        await (0, syncQueue_1.enqueuSync)('returns', id, 'INSERT', { id, invoice_id: data.invoice_id, customer_id: customerId, reason: data.reason, refund_method: data.refund_method, notes: data.notes ?? null, created_by: caller.id || null, total_refund });
        for (const itemRow of itemRecords) {
            await (0, syncQueue_1.enqueuSync)('return_items', String(itemRow.id), 'INSERT', itemRow);
        }
        for (const allocation of batchReturnRecords) {
            await (0, syncQueue_1.enqueuSync)('return_batch_allocations', allocation.id, 'INSERT', { ...allocation });
            const saleAllocation = db.prepare('SELECT * FROM sale_batch_allocations WHERE id=?').get(allocation.sale_allocation_id);
            const batch = db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id);
            await (0, syncQueue_1.enqueuSync)('sale_batch_allocations', allocation.sale_allocation_id, 'UPDATE', saleAllocation);
            await (0, syncQueue_1.enqueuSync)('product_batches', allocation.batch_id, 'UPDATE', batch);
        }
        for (const movement of movementRecords) {
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            await (0, stockSync_1.syncStockRow)(db, String(movement.product_id), branchId);
        }
        return { success: true, data: { id, total_refund } };
    });
    (0, ipcHandler_1.safeHandle)(electron_1.ipcMain, 'returns:cancel', async (_e, id) => {
        const perms = currentPerms();
        if (!perms.all && !perms.employees)
            return { success: false, error: 'Manager access required to cancel a return' };
        const caller = authUser();
        const db = (0, database_1.getDb)();
        const ret = db.prepare(`
      SELECT r.id, r.status, r.invoice_id, i.branch_id FROM returns r LEFT JOIN invoices i ON i.id = r.invoice_id WHERE r.id=?
    `).get(id);
        if (!ret)
            return { success: false, error: 'Return not found' };
        if (!perms.all && caller.branch_id && ret.branch_id && ret.branch_id !== caller.branch_id) {
            return { success: false, error: 'Cannot cancel a return from another branch' };
        }
        if (ret.status === 'cancelled')
            return { success: false, error: 'This return is already cancelled' };
        const branchId = String(ret.branch_id || '');
        if (!branchId)
            return { success: false, error: 'Cannot determine the branch for this return' };
        const items = db.prepare('SELECT ri.product_id,ri.quantity,ii.variant_id FROM return_items ri LEFT JOIN invoice_items ii ON ii.id=ri.invoice_item_id WHERE ri.return_id=?').all(id);
        const movementRecords = [];
        const variantRecords = [];
        let cancelledBatchReturns = [];
        db.transaction(() => {
            if (db.prepare('SELECT 1 FROM return_batch_allocations WHERE return_id=? LIMIT 1').get(id)) {
                cancelledBatchReturns = (0, batchInventory_1.cancelReturnedSaleBatches)(db, id);
            }
            for (const item of items) {
                const qty = Number(item.quantity);
                const changed = db.prepare(`
          UPDATE stocks SET quantity=quantity-?, updated_at=datetime('now')
          WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?
        `).run(qty, item.product_id, branchId, qty);
                if (!changed.changes) {
                    throw new Error('Cannot cancel this return because some returned stock has already been sold or moved');
                }
                if (item.variant_id) {
                    const result = db.prepare("UPDATE product_variant_stocks SET quantity=quantity-?,updated_at=datetime('now') WHERE variant_id=? AND product_id=? AND branch_id=? AND quantity-COALESCE(damaged_qty,0)>=?").run(qty, item.variant_id, item.product_id, branchId, qty);
                    if (result.changes !== 1)
                        throw new Error('Cannot cancel this return because the returned variant stock has been consumed');
                    variantRecords.push(db.prepare('SELECT * FROM product_variant_stocks WHERE variant_id=? AND branch_id=?').get(item.variant_id, branchId));
                }
                movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                    product_id: item.product_id,
                    from_branch_id: branchId,
                    to_branch_id: null,
                    quantity: qty,
                    movement_type: 'ADJUSTMENT',
                    reference_order_id: ret.invoice_id,
                    notes: `Return cancelled: ${id}`,
                    created_by: caller.id || null,
                }));
            }
            db.prepare(`UPDATE returns SET status='cancelled', updated_at=datetime('now') WHERE id=? AND status<>'cancelled'`).run(id);
            const changes = [
                { table: 'returns', row: db.prepare('SELECT * FROM returns WHERE id=?').get(id), op: 'UPDATE' },
                ...movementRecords.map(row => ({ table: 'stock_movements', row, op: 'INSERT' })),
                ...variantRecords.map(row => ({ table: 'product_variant_stocks', row, op: 'UPDATE' })),
            ];
            for (const allocation of cancelledBatchReturns) {
                changes.push({ table: 'sale_batch_allocations', row: db.prepare('SELECT * FROM sale_batch_allocations WHERE id=?').get(allocation.sale_allocation_id), op: 'UPDATE' });
                changes.push({ table: 'product_batches', row: db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id), op: 'UPDATE' });
            }
            (0, saleOutbox_1.queueSaleChanges)(db, changes, movementRecords.map(row => String(row.product_id)), branchId);
            (0, auditLog_1.logAudit)(db, { userId: caller.id || null, branchId, action: 'RETURN_CANCELLED', tableName: 'returns', recordId: id });
        })();
        for (const variant of variantRecords)
            await (0, syncQueue_1.enqueuSync)('product_variant_stocks', String(variant.id), 'UPDATE', variant);
        await (0, syncQueue_1.enqueuSync)('returns', id, 'UPDATE', { id, status: 'cancelled' });
        for (const movement of movementRecords) {
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            await (0, stockSync_1.syncStockRow)(db, String(movement.product_id), branchId);
        }
        for (const allocation of cancelledBatchReturns) {
            const saleAllocation = db.prepare('SELECT * FROM sale_batch_allocations WHERE id=?').get(allocation.sale_allocation_id);
            const batch = db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id);
            await (0, syncQueue_1.enqueuSync)('sale_batch_allocations', allocation.sale_allocation_id, 'UPDATE', saleAllocation);
            await (0, syncQueue_1.enqueuSync)('product_batches', allocation.batch_id, 'UPDATE', batch);
        }
        return { success: true };
    });
}
