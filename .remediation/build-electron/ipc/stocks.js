"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerStockHandlers = registerStockHandlers;
const electron_1 = require("electron");
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const companyWorkspace_1 = require("../services/companyWorkspace");
const fs_1 = __importDefault(require("fs"));
const stockMovement_1 = require("../services/stockMovement");
const stockSync_1 = require("../services/stockSync");
const notifications_1 = require("./notifications");
const ipcHandler_1 = require("./ipcHandler");
const branchAccess_1 = require("../services/branchAccess");
const store = (0, companyWorkspace_1.createCompanyStore)();
function isSuperAdmin(user) {
    if (!user)
        return false;
    const role = user.role;
    const perms = (role?.permissions || {});
    return Boolean(perms.all) || String(role?.name || '').toLowerCase() === 'admin' || String(role?.name || '').toLowerCase() === 'super admin';
}
function canManuallyEditBranchStock(db, user, branchId) {
    const targetBranchId = String(branchId || '');
    if (!targetBranchId || targetBranchId === 'all')
        return false;
    const targetExists = db.prepare('SELECT id FROM branches WHERE id=? AND is_active=1').get(targetBranchId);
    return Boolean(targetExists) && (0, branchAccess_1.canManageAllBranchStock)(db, user);
}
function isMainBranchManagerOrAdmin(user) {
    if (!user)
        return false;
    if (isSuperAdmin(user))
        return true;
    const role = user.role;
    const roleName = String(role?.name || '').toLowerCase();
    const perms = (role?.permissions || {});
    const userBranchId = String(user.branch_id || '');
    let isMain = !user.branch_id || userBranchId === 'b1111111-1111-4111-8111-111111111111';
    if (!isMain && userBranchId) {
        try {
            const db = (0, database_1.getDb)();
            const branch = db.prepare('SELECT code, name FROM branches WHERE id=?').get(userBranchId);
            if (branch) {
                const bCode = (branch.code || '').toUpperCase();
                const bName = (branch.name || '').toLowerCase();
                if (bCode === 'MAIN' || bCode === 'CMB' || bName.includes('main') || bName.includes('colombo') || bName.includes('hq') || bName.includes('head')) {
                    isMain = true;
                }
            }
        }
        catch {
            // ignore
        }
    }
    const isMgrOrAdmin = roleName.includes('admin') || roleName.includes('manager') || Boolean(perms.all) || Boolean(perms.inventory);
    return Boolean(isMain && isMgrOrAdmin);
}
function currentBranchId() {
    const user = store.get('auth_user');
    return user?.branch_id || 'b1111111-1111-4111-8111-111111111111';
}
function currentPerms() {
    const caller = store.get('auth_user') || {};
    return caller.role?.permissions
        || caller.permissions || {};
}
function csvCell(value) {
    const text = String(value ?? '');
    if (/[",\r\n]/.test(text))
        return `"${text.replace(/"/g, '""')}"`;
    return text;
}
function parseCsvLine(line) {
    const result = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"' && quoted && line[i + 1] === '"') {
            current += '"';
            i++;
            continue;
        }
        if (ch === '"') {
            quoted = !quoted;
            continue;
        }
        if (ch === ',' && !quoted) {
            result.push(current);
            current = '';
            continue;
        }
        current += ch;
    }
    result.push(current);
    return result;
}
function insertTransferHistory(db, transfer, status, actorId, notes) {
    const record = {
        id: crypto_1.default.randomUUID(),
        transfer_id: String(transfer.id),
        product_id: String(transfer.product_id),
        variant_id: transfer.variant_id ? String(transfer.variant_id) : null,
        quantity: Number(transfer.quantity || 0),
        from_branch_id: transfer.from_branch_id ? String(transfer.from_branch_id) : null,
        to_branch_id: transfer.to_branch_id ? String(transfer.to_branch_id) : null,
        requested_by: transfer.initiated_by ? String(transfer.initiated_by) : null,
        approved_by: transfer.approved_by ? String(transfer.approved_by) : null,
        status,
        notes: notes || null,
        created_by: actorId ? String(actorId) : null,
    };
    db.prepare(`
    INSERT INTO stock_transfer_history (
      id, transfer_id, product_id, variant_id, quantity, from_branch_id, to_branch_id,
      requested_by, approved_by, status, notes, created_by
    )
    VALUES (
      @id, @transfer_id, @product_id, @variant_id, @quantity, @from_branch_id, @to_branch_id,
      @requested_by, @approved_by, @status, @notes, @created_by
    )
  `).run(record);
    return record;
}
function auditTransferAction(db, action, transferId, user, branchId, oldValue, newValue, reason) {
    (0, auditLog_1.logAudit)(db, {
        userId: user?.id || null, branchId: branchId || null,
        action, tableName: 'stock_transfers', recordId: transferId,
        oldValues: oldValue ?? undefined,
        newValues: { ...newValue, reason: reason || null },
    });
}
function registerStockHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:list', (_e, targetBranchId) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const privileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        const userBranchId = String(user?.branch_id || '');
        if (!privileged && targetBranchId && targetBranchId !== userBranchId) {
            return { success: false, error: 'Cannot view stock for another branch' };
        }
        const isAll = privileged && (targetBranchId === 'all' || targetBranchId === '' || !targetBranchId);
        const bid = isAll ? null : (targetBranchId || user?.branch_id || 'b1111111-1111-4111-8111-111111111111');
        let rows;
        if (!bid) {
            rows = db.prepare(`
        SELECT
          MIN(s.id) AS id,
          p.id AS product_id,
          'all' AS branch_id,
          MIN(s.warehouse_id) AS warehouse_id,
          COALESCE(SUM(COALESCE(s.quantity, 0)), 0) AS quantity,
          COALESCE(SUM(COALESCE(s.damaged_qty, 0)), 0) AS damaged_qty,
          p.name AS product_name,
          COALESCE(p.sku, p.id) AS sku,
          p.min_stock_level,
          COALESCE(MAX(w.name), 'Main') AS warehouse_name,
          MAX(s.updated_at) AS updated_at
        FROM products p
        LEFT JOIN stocks s ON s.product_id = p.id
        LEFT JOIN warehouses w ON w.id = s.warehouse_id
        WHERE p.is_active = 1
        GROUP BY p.id, COALESCE(p.sku, p.id), p.name, p.min_stock_level
        ORDER BY p.name
      `).all();
        }
        else {
            rows = db.prepare(`
        SELECT
          MIN(s.id) AS id,
          p.id AS product_id,
          ? AS branch_id,
          MIN(s.warehouse_id) AS warehouse_id,
          COALESCE(SUM(COALESCE(s.quantity, 0)), 0) AS quantity,
          COALESCE(SUM(COALESCE(s.damaged_qty, 0)), 0) AS damaged_qty,
          p.name AS product_name,
          COALESCE(p.sku, p.id) AS sku,
          p.min_stock_level,
          COALESCE(MAX(w.name), 'Main') AS warehouse_name,
          MAX(s.updated_at) AS updated_at
        FROM products p
        LEFT JOIN stocks s
          ON s.product_id = p.id
         AND s.branch_id = ?
        LEFT JOIN warehouses w ON w.id = s.warehouse_id
        WHERE p.is_active = 1
          AND (p.branch_id = ? OR p.branch_id IS NULL)
        GROUP BY p.id, COALESCE(p.sku, p.id), p.name, p.min_stock_level
        ORDER BY p.name
      `).all(bid, bid, bid);
        }
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:lowStock', (_e, branchId) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const privileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        if (!privileged && branchId && branchId !== user?.branch_id) {
            return { success: false, error: 'Cannot view stock for another branch' };
        }
        const bid = branchId || user?.branch_id || 'b1111111-1111-4111-8111-111111111111';
        const rows = db.prepare(`
        SELECT
          MIN(s.id) AS id,
          p.id AS product_id,
          ? AS branch_id,
          COALESCE(SUM(COALESCE(s.quantity, 0)), 0) AS quantity,
          COALESCE(SUM(COALESCE(s.damaged_qty, 0)), 0) AS damaged_qty,
          p.name AS product_name,
          COALESCE(p.sku, p.id) AS sku,
          p.min_stock_level
        FROM products p
        LEFT JOIN stocks s
          ON s.product_id = p.id
         AND s.branch_id = ?
        WHERE p.is_active = 1
          AND (p.branch_id = ? OR p.branch_id IS NULL)
        GROUP BY p.id, COALESCE(p.sku, p.id), p.name, p.min_stock_level
        HAVING COALESCE(SUM(COALESCE(s.quantity, 0)), 0) <= COALESCE(p.min_stock_level, 5)
        ORDER BY COALESCE(SUM(COALESCE(s.quantity, 0)), 0) ASC, p.name
      `).all(bid, bid, bid);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:get', (_e, productId, targetBranchId) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const userBranchId = String(user?.branch_id || '');
        const privileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        const branchId = targetBranchId || userBranchId || 'b1111111-1111-4111-8111-111111111111';
        if (!privileged && userBranchId && branchId !== userBranchId) {
            return { success: false, error: 'Cannot view stock for another branch' };
        }
        const row = db.prepare(`
      SELECT MIN(id) AS id, product_id, branch_id, MIN(warehouse_id) AS warehouse_id,
             COALESCE(SUM(quantity), 0) AS quantity,
             COALESCE(SUM(damaged_qty), 0) AS damaged_qty,
             MAX(updated_at) AS updated_at
      FROM stocks
      WHERE product_id = ? AND branch_id = ?
      GROUP BY product_id, branch_id
    `).get(productId, branchId);
        return { success: true, data: row };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:adjust', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const { product_id, branch_id, warehouse_id, quantity, reason } = payload;
        const user = store.get('auth_user');
        if (!product_id || !branch_id)
            throw new Error('Product and branch are required');
        if (branch_id === 'all')
            throw new Error('All-branches stock is calculated and cannot be adjusted directly');
        if (!String(reason || '').trim())
            throw new Error('A reason is required for every stock adjustment');
        if (!Number.isFinite(Number(quantity)) || Number(quantity) < 0) {
            throw new Error('Stock quantity must be zero or greater');
        }
        if (!(0, branchAccess_1.canManageAllBranchStock)(db, user)) {
            return { success: false, error: 'Only an authorized Main Branch user can edit branch stock' };
        }
        const targetBranch = db.prepare('SELECT id, is_active FROM branches WHERE id=?').get(branch_id);
        if (!targetBranch)
            throw new Error('Selected branch no longer exists');
        if (!targetBranch.is_active)
            throw new Error('Selected branch is inactive. Activate it before changing stock.');
        if (!db.prepare('SELECT id FROM products WHERE id=? AND is_active=1').get(product_id)) {
            throw new Error('Product not found or inactive');
        }
        let previousQty = 0;
        let movement = null;
        db.transaction(() => {
            const existing = db.prepare(`
          SELECT * FROM stocks WHERE product_id = ? AND branch_id = ?
        `).get(product_id, branch_id);
            if (existing && Number(existing.quantity || 0) !== Number(quantity)) {
                throw new Error('Existing stock is calculated and cannot be overwritten; use Stock Adjustment with a reason');
            }
            previousQty = existing ? Number(existing.quantity || 0) : 0;
            if (existing && Number(quantity) < Number(existing.damaged_qty || 0)) {
                throw new Error('Stock quantity cannot be lower than the recorded damaged quantity');
            }
            if (!existing) {
                const stockId = crypto_1.default.randomUUID();
                db.prepare(`INSERT INTO stocks (id, product_id, branch_id, warehouse_id, quantity)
            VALUES (?, ?, ?, ?, ?)`).run(stockId, product_id, branch_id, warehouse_id || null, Number(quantity));
            }
            const delta = Number(quantity) - previousQty;
            if (delta !== 0) {
                movement = (0, stockMovement_1.insertStockMovement)(db, {
                    product_id,
                    from_branch_id: delta < 0 ? branch_id : null,
                    to_branch_id: delta > 0 ? branch_id : null,
                    quantity: Math.abs(delta),
                    movement_type: 'ADJUSTMENT',
                    notes: reason || `Stock adjusted from ${previousQty} to ${quantity}`,
                    created_by: user?.id || null,
                });
            }
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id || null, branchId: branch_id, action: 'STOCK_ADJUST',
                tableName: 'stocks', recordId: product_id, newValues: { quantity, previousQty, reason },
            });
        })();
        await (0, stockSync_1.syncStockRow)(db, product_id, branch_id, warehouse_id || null);
        if (movement)
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
        return { success: true };
    });
    // Ad-hoc "correct this stock number" action (InventoryPage's manual adjust
    // button, distinct from stocks:adjust which is also fired on every product
    // form save — that path must stay ungated). Non-admins must supply an
    // edit_request_id from an approved editRequests row; it's re-validated and
    // consumed inside this same transaction so there's no check-then-use race.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:adjustCorrection', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const { product_id, branch_id, warehouse_id, quantity, reason } = payload;
        const user = store.get('auth_user');
        const isAdmin = (0, branchAccess_1.canManageAllBranchStock)(db, user);
        if (!isAdmin) {
            return { success: false, error: 'Only an authorized Main Branch user can edit branch stock' };
        }
        if (!product_id || !branch_id || branch_id === 'all') {
            return { success: false, error: 'A specific branch and product are required' };
        }
        if (!Number.isFinite(Number(quantity)) || Number(quantity) < 0) {
            return { success: false, error: 'Stock quantity must be zero or greater' };
        }
        if (!String(reason || '').trim()) {
            return { success: false, error: 'A reason is required for every stock adjustment' };
        }
        const targetBranch = db.prepare('SELECT id, is_active FROM branches WHERE id=?').get(branch_id);
        if (!targetBranch)
            throw new Error('Selected branch no longer exists');
        if (!targetBranch.is_active)
            throw new Error('Selected branch is inactive. Activate it before changing stock.');
        if (!isAdmin && !payload.edit_request_id) {
            return { success: false, error: 'No approved edit request found — please request approval first' };
        }
        if (!isAdmin && String(user?.branch_id || '') !== branch_id) {
            return { success: false, error: 'Cannot adjust stock for another branch' };
        }
        let movement = null;
        let previousQty = 0;
        const changedStockIds = [];
        db.transaction(() => {
            if (!isAdmin) {
                const targetRecordId = `${product_id}-${branch_id}`;
                const request = db.prepare(`
            SELECT id FROM edit_requests
            WHERE id=? AND status='approved' AND approved_expires_at > datetime('now')
              AND requested_by=? AND target_table='stocks' AND target_record_id=?
          `).get(payload.edit_request_id, user?.id, targetRecordId);
                if (!request)
                    throw new Error('Edit request no longer valid — please request approval again');
                db.prepare(`UPDATE edit_requests SET status='consumed', consumed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`)
                    .run(request.id);
            }
            const existingRows = db.prepare(`
          SELECT id, warehouse_id, quantity, damaged_qty
          FROM stocks
          WHERE product_id = ? AND branch_id = ?
          ORDER BY CASE WHEN warehouse_id IS NULL THEN 0 ELSE 1 END, id
        `).all(product_id, branch_id);
            previousQty = existingRows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
            const damagedTotal = existingRows.reduce((sum, row) => sum + Number(row.damaged_qty || 0), 0);
            if (Number(quantity) < damagedTotal) {
                throw new Error('Stock quantity cannot be lower than the recorded damaged quantity');
            }
            const delta = Number(quantity) - previousQty;
            if (existingRows.length === 0) {
                const stockId = crypto_1.default.randomUUID();
                db.prepare(`INSERT INTO stocks (id, product_id, branch_id, warehouse_id, quantity)
            VALUES (?, ?, ?, ?, ?)`).run(stockId, product_id, branch_id, warehouse_id || null, quantity);
                changedStockIds.push(stockId);
            }
            else if (delta > 0) {
                const target = existingRows.find(row => row.warehouse_id === (warehouse_id || null)) || existingRows[0];
                db.prepare(`UPDATE stocks SET quantity = quantity + ?, updated_at = datetime('now') WHERE id = ?`)
                    .run(delta, target.id);
                changedStockIds.push(target.id);
            }
            else if (delta < 0) {
                let remaining = Math.abs(delta);
                for (const row of existingRows) {
                    if (remaining <= 0)
                        break;
                    const available = Math.max(0, Number(row.quantity || 0) - Number(row.damaged_qty || 0));
                    const reduction = Math.min(available, remaining);
                    if (reduction <= 0)
                        continue;
                    db.prepare(`UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now') WHERE id = ?`)
                        .run(reduction, row.id);
                    changedStockIds.push(row.id);
                    remaining -= reduction;
                }
            }
            else {
                // No stock change; the product details can still be saved.
            }
            if (delta !== 0) {
                movement = (0, stockMovement_1.insertStockMovement)(db, {
                    product_id,
                    from_branch_id: delta < 0 ? branch_id : null,
                    to_branch_id: delta > 0 ? branch_id : null,
                    quantity: Math.abs(delta),
                    movement_type: 'ADJUSTMENT',
                    notes: reason || `Stock corrected from ${previousQty} to ${quantity}`,
                    created_by: user?.id || null,
                });
            }
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id || null, branchId: branch_id, action: 'STOCK_ADJUST_CORRECTION',
                tableName: 'stocks', recordId: product_id, newValues: { quantity, reason, edit_request_id: payload.edit_request_id },
            });
        })();
        for (const stockId of changedStockIds) {
            const row = db.prepare('SELECT * FROM stocks WHERE id=?').get(stockId);
            if (row)
                await (0, syncQueue_1.enqueuSync)('stocks', stockId, 'UPDATE', row);
        }
        if (movement)
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
        if (!isAdmin && payload.edit_request_id) {
            await (0, syncQueue_1.enqueuSync)('edit_requests', payload.edit_request_id, 'UPDATE', { id: payload.edit_request_id, status: 'consumed' });
        }
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:transfer', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const id = crypto_1.default.randomUUID();
        const user = store.get('auth_user');
        const transferNumber = `TRF-${Date.now().toString(36).toUpperCase()}`;
        if (!payload.product_id || !payload.from_branch_id || !payload.to_branch_id) {
            throw new Error('Product, source branch and destination branch are required');
        }
        if (payload.from_branch_id === payload.to_branch_id)
            throw new Error('Branches must be different');
        if (Number(payload.quantity) <= 0)
            throw new Error('Quantity must be greater than zero');
        const privileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        if (!privileged) {
            const userBranchId = String(user?.branch_id || '');
            if (!userBranchId)
                throw new Error('Your account must be assigned to a branch before requesting stock');
            if (String(payload.to_branch_id) !== userBranchId) {
                throw new Error('You can only request stock to your own branch');
            }
        }
        const record = {
            id, transfer_number: transferNumber, product_id: payload.product_id,
            from_branch_id: payload.from_branch_id, to_branch_id: payload.to_branch_id,
            from_warehouse_id: payload.from_warehouse_id || null,
            to_warehouse_id: payload.to_warehouse_id || null,
            quantity: Number(payload.quantity), status: 'pending_approval',
            notes: payload.notes || null, initiated_by: user?.id || null,
            driver_name: payload.driver_name || null, driver_phone: payload.driver_phone || null,
            vehicle_number: payload.vehicle_number || null,
            package_count: Number(payload.package_count || 0),
            serial_batch_no: payload.serial_batch_no || null,
            item_description: payload.item_description || null,
            issuing_officer_name: payload.issuing_officer_name || null,
            expected_delivery_at: payload.expected_delivery_at || null,
        };
        db.transaction(() => {
            db.prepare(`INSERT INTO stock_transfers
          (id,transfer_number,product_id,from_branch_id,to_branch_id,from_warehouse_id,
           to_warehouse_id,quantity,status,notes,initiated_by,driver_name,driver_phone,
           vehicle_number,package_count,serial_batch_no,item_description,issuing_officer_name,expected_delivery_at)
          VALUES (@id,@transfer_number,@product_id,@from_branch_id,@to_branch_id,@from_warehouse_id,
           @to_warehouse_id,@quantity,@status,@notes,@initiated_by,@driver_name,@driver_phone,
           @vehicle_number,@package_count,@serial_batch_no,@item_description,@issuing_officer_name,@expected_delivery_at)`).run(record);
            insertTransferHistory(db, record, 'Pending', user?.id, record.notes);
            auditTransferAction(db, 'TRANSFER_REQUEST_CREATED', id, user, record.to_branch_id, null, record, String(record.notes || ''));
        })();
        const product = db.prepare('SELECT name FROM products WHERE id=?').get(payload.product_id);
        const fromBranch = db.prepare('SELECT name FROM branches WHERE id=?').get(payload.from_branch_id);
        (0, notifications_1.createNotification)('transfer_request', 'Stock request submitted', `${Number(payload.quantity)} x ${product?.name || 'product'} requested from ${fromBranch?.name || 'source branch'}.`, { event: 'request_submitted', transfer_id: id, transfer_number: transferNumber, from_branch_id: payload.from_branch_id, to_branch_id: payload.to_branch_id }, { branchId: String(payload.to_branch_id), requiredPermission: 'inventory' });
        await (0, syncQueue_1.enqueuSync)('stock_transfers', id, 'INSERT', record);
        return { success: true, data: { id, transfer_number: transferNumber } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:listTransfers', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const privileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        let sql = `
        SELECT st.*, p.name as product_name, p.sku,
               p.barcode, p.unit,
               fb.name as from_branch_name, tb.name as to_branch_name,
               iu.name as initiated_by_name, au.name as approved_by_name,
               ru.name as received_by_name
        FROM stock_transfers st
        LEFT JOIN products p ON p.id = st.product_id
        LEFT JOIN branches fb ON fb.id = st.from_branch_id
        LEFT JOIN branches tb ON tb.id = st.to_branch_id
        LEFT JOIN users iu ON iu.id = st.initiated_by
        LEFT JOIN users au ON au.id = st.approved_by
        LEFT JOIN users ru ON ru.id = st.received_by
        WHERE 1=1`;
        const params = [];
        if (filters.status) {
            sql += ' AND st.status=?';
            params.push(filters.status);
        }
        const scopedBranchId = privileged ? filters.branch_id : user?.branch_id;
        if (scopedBranchId) {
            sql += ' AND (st.from_branch_id = ? OR st.to_branch_id = ?)';
            params.push(scopedBranchId, scopedBranchId);
        }
        sql += ' ORDER BY st.initiated_at DESC LIMIT 200';
        const rows = db.prepare(sql).all(...params);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:getTransfer', (_e, id) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const transfer = db.prepare(`
        SELECT st.*, p.name as product_name, p.sku, p.barcode, p.unit,
               fb.name as from_branch_name, fb.address as from_branch_address,
               tb.name as to_branch_name, tb.address as to_branch_address,
               iu.name as initiated_by_name, au.name as approved_by_name,
               ru.name as received_by_user_name
        FROM stock_transfers st
        LEFT JOIN products p ON p.id = st.product_id
        LEFT JOIN branches fb ON fb.id = st.from_branch_id
        LEFT JOIN branches tb ON tb.id = st.to_branch_id
        LEFT JOIN users iu ON iu.id = st.initiated_by
        LEFT JOIN users au ON au.id = st.approved_by
        LEFT JOIN users ru ON ru.id = st.received_by
        WHERE st.id=?
      `).get(id);
        if (!transfer)
            return { success: false, error: 'Transfer not found' };
        if (!isSuperAdmin(user) && !isMainBranchManagerOrAdmin(user)) {
            const ownBranch = String(user?.branch_id || '');
            if (!ownBranch || (String(transfer.from_branch_id) !== ownBranch && String(transfer.to_branch_id) !== ownBranch)) {
                return { success: false, error: 'You do not have access to this transfer' };
            }
        }
        const printLogs = db.prepare(`
        SELECT pl.*, u.name as printed_by_name
        FROM stock_transfer_print_logs pl
        LEFT JOIN users u ON u.id = pl.printed_by
        WHERE pl.transfer_id=?
        ORDER BY pl.printed_at DESC
      `).all(id);
        const receiveLogs = db.prepare(`
        SELECT rl.*, u.name as received_by_user_name
        FROM stock_transfer_receive_logs rl
        LEFT JOIN users u ON u.id = rl.received_by_user
        WHERE rl.transfer_id=?
        ORDER BY rl.received_at DESC
      `).all(id);
        const mismatches = db.prepare(`
        SELECT m.*, p.name as product_name, u.name as reported_by_name
        FROM stock_transfer_mismatches m
        LEFT JOIN products p ON p.id = m.product_id
        LEFT JOIN users u ON u.id = m.reported_by
        WHERE m.transfer_id=?
        ORDER BY m.created_at DESC
      `).all(id);
        const history = db.prepare(`
        SELECT h.*, u.name as created_by_name
        FROM stock_transfer_history h
        LEFT JOIN users u ON u.id = h.created_by
        WHERE h.transfer_id=?
        ORDER BY h.created_at DESC
      `).all(id);
        return { success: true, data: { ...transfer, printLogs, receiveLogs, mismatches, history } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:logTransferPrint', async (_e, id, payload = {}) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const transfer = db.prepare('SELECT * FROM stock_transfers WHERE id=?').get(id);
        if (!transfer)
            throw new Error('Transfer not found');
        const copyNo = Number(transfer.print_count || 0) + 1;
        const log = {
            id: crypto_1.default.randomUUID(),
            transfer_id: id,
            printed_by: user?.id || null,
            print_type: payload.print_type || (copyNo > 1 ? 'reprint' : 'print'),
            copy_no: copyNo,
            device_name: payload.device_name || null,
        };
        db.transaction(() => {
            db.prepare(`
          INSERT INTO stock_transfer_print_logs (id, transfer_id, printed_by, print_type, copy_no, device_name)
          VALUES (@id, @transfer_id, @printed_by, @print_type, @copy_no, @device_name)
        `).run(log);
            db.prepare(`UPDATE stock_transfers SET print_count=?, last_printed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`)
                .run(copyNo, id);
            insertTransferHistory(db, transfer, copyNo > 1 ? 'Reprinted' : 'Printed', user?.id, `Delivery note copy ${copyNo}`);
            auditTransferAction(db, copyNo > 1 ? 'TRANSFER_REPRINTED' : 'TRANSFER_PRINTED', id, user, transfer.from_branch_id, null, log);
        })();
        await (0, syncQueue_1.enqueuSync)('stock_transfers', id, 'UPDATE', { id, print_count: copyNo });
        return { success: true, data: log };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:movements', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const privileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        let sql = `
        SELECT sm.*, p.name AS product_name, p.sku,
               fb.name AS from_branch_name, tb.name AS to_branch_name,
               u.name AS done_by_name,
               i.invoice_number,
               COALESCE(st.transfer_number, bt.transfer_number) AS transfer_number
        FROM stock_movements sm
        JOIN products p ON p.id = sm.product_id
        LEFT JOIN branches fb ON fb.id = sm.from_branch_id
        LEFT JOIN branches tb ON tb.id = sm.to_branch_id
        LEFT JOIN users u ON u.id = sm.created_by
        LEFT JOIN invoices i ON i.id = sm.reference_order_id
        LEFT JOIN stock_transfers st ON st.id = sm.reference_transfer_id
        LEFT JOIN branch_transfers bt ON bt.id = sm.reference_branch_transfer_id
        WHERE 1=1
      `;
        const params = [];
        if (filters.date_from) {
            sql += ' AND date(sm.created_at) >= ?';
            params.push(filters.date_from);
        }
        if (filters.date_to) {
            sql += ' AND date(sm.created_at) <= ?';
            params.push(filters.date_to);
        }
        const scopedBranchId = privileged ? filters.branch_id : user?.branch_id;
        if (!privileged && !scopedBranchId) {
            return { success: false, error: 'Your account must be assigned to a branch' };
        }
        if (scopedBranchId) {
            sql += ' AND (sm.from_branch_id = ? OR sm.to_branch_id = ?)';
            params.push(scopedBranchId, scopedBranchId);
        }
        if (filters.product_id) {
            sql += ' AND sm.product_id = ?';
            params.push(filters.product_id);
        }
        if (filters.movement_type) {
            sql += ' AND sm.movement_type = ?';
            params.push(filters.movement_type);
        }
        sql += ' ORDER BY sm.created_at DESC LIMIT 1000';
        return { success: true, data: db.prepare(sql).all(...params) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:availability', (_e, productId) => {
        const rows = (0, database_1.getDb)().prepare(`
        SELECT
          b.id AS id,
          p.id AS product_id,
          b.id AS branch_id,
          b.name AS branch_name,
          b.address AS branch_address,
          COALESCE(SUM(s.quantity), 0) AS quantity,
          COALESCE(SUM(s.damaged_qty), 0) AS damaged_qty,
          MAX(COALESCE(SUM(s.quantity), 0) - COALESCE(SUM(s.damaged_qty), 0), 0) AS available_quantity
        FROM branches b
        CROSS JOIN products p
        LEFT JOIN stocks s
          ON s.branch_id = b.id
         AND s.product_id = p.id
        WHERE p.id = ? AND b.is_active = 1
        GROUP BY b.id, p.id, b.name, b.address
        ORDER BY
          CASE
            WHEN b.id = 'b1111111-1111-4111-8111-111111111111'
              OR UPPER(COALESCE(b.code, '')) IN ('MAIN', 'CMB')
              OR LOWER(b.name) LIKE '%main%'
              OR LOWER(b.name) LIKE '%colombo%'
              OR LOWER(b.name) LIKE '%head office%'
              OR LOWER(b.name) LIKE '%hq%'
            THEN 0 ELSE 1
          END,
          available_quantity DESC, b.name
      `).all(productId);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:updateTransfer', async (_e, id, status, payload = {}) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const transfer = db.prepare('SELECT * FROM stock_transfers WHERE id=?').get(id);
        if (!transfer)
            throw new Error('Transfer not found');
        {
            // perms.employees alone is a global flag, not branch-scoped — without
            // this, any branch's manager could approve/receive/reject a transfer
            // between two completely different branches.
            const cperms = currentPerms();
            const callerBranch = String(user?.branch_id || '');
            if (!cperms.all && callerBranch && String(transfer.from_branch_id) !== callerBranch && String(transfer.to_branch_id) !== callerBranch) {
                throw new Error('You do not have access to this transfer');
            }
        }
        // Two supported flows:
        //  • Quick accept (dashboard): pending -> received (source deducted + dest
        //    credited in one step).
        //  • Full tracked flow: pending -> approved (source deducted, in transit)
        //    -> dispatched -> received (dest credited).
        // The receive handler deducts the source first if it wasn't already.
        const transitions = {
            pending: ['approved', 'rejected', 'cancelled'],
            pending_approval: ['approved', 'rejected', 'cancelled'],
            approved: ['ready_for_dispatch', 'dispatched', 'received', 'partially_received', 'cancelled'],
            ready_for_dispatch: ['dispatched', 'received', 'partially_received', 'cancelled'],
            dispatched: ['in_transit', 'received', 'partially_received', 'discrepancy', 'mismatch_reported', 'cancelled'],
            in_transit: ['received', 'partially_received', 'discrepancy', 'mismatch_reported', 'cancelled'],
            partially_received: ['received', 'partially_received', 'discrepancy', 'mismatch_reported', 'cancelled'],
            mismatch_reported: ['under_admin_review', 'cancelled'],
            under_admin_review: ['received', 'partially_received', 'cancelled', 'corrected'],
        };
        const allowed = transitions[String(transfer.status)];
        if (!allowed?.includes(status)) {
            throw new Error(`Cannot move transfer from '${transfer.status}' to '${status}'`);
        }
        const callerBranch = String(user?.branch_id || '');
        const isPrivileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        const isSourceBranch = callerBranch === String(transfer.from_branch_id);
        const isDestinationBranch = callerBranch === String(transfer.to_branch_id);
        if (!isPrivileged) {
            const sourceActions = ['approved', 'rejected', 'ready_for_dispatch', 'dispatched', 'in_transit'];
            const destinationActions = ['received', 'partially_received', 'discrepancy', 'mismatch_reported'];
            if (sourceActions.includes(status) && !isSourceBranch) {
                throw new Error('Only the source branch can approve or dispatch this transfer');
            }
            if (destinationActions.includes(status) && !isDestinationBranch) {
                throw new Error('Only the destination branch can receive this transfer');
            }
            if (status === 'cancelled' && ['dispatched', 'in_transit', 'partially_received'].includes(String(transfer.status)) && !isSourceBranch) {
                throw new Error('Only the source branch can cancel this transfer after dispatch');
            }
            if (status === 'under_admin_review' || status === 'corrected') {
                throw new Error('Only an administrator can review transfer discrepancies');
            }
        }
        // Only a Branch Manager or Admin may APPROVE a request — including the
        // dashboard quick-accept (pending -> received). Cashiers cannot approve.
        const isApprovalAction = status === 'approved' ||
            ((status === 'received' || status === 'partially_received') &&
                ['pending', 'pending_approval'].includes(String(transfer.status)));
        if (isApprovalAction) {
            const cperms = user?.role?.permissions
                || user?.permissions || {};
            if (!cperms.all && !cperms.employees && !cperms.inventory) {
                throw new Error('Only a Branch Manager or Admin can approve transfer requests');
            }
        }
        // Maker-checker: the person who initiated cannot approve
        if (status === 'approved') {
            if (String(transfer.initiated_by) === String(user?.id)) {
                throw new Error('You cannot approve a transfer you initiated (maker-checker rule)');
            }
            const source = db.prepare(`
          SELECT quantity - COALESCE(damaged_qty,0) AS quantity FROM stocks
          WHERE product_id=? AND branch_id=?
          LIMIT 1
        `).get(transfer.product_id, transfer.from_branch_id);
            if (!source || Number(source.quantity) < Number(transfer.quantity)) {
                throw new Error('Insufficient source stock at approval time');
            }
        }
        // Rejection requires a reason
        if (status === 'rejected' && !payload.reject_reason) {
            throw new Error('A reject_reason is required when rejecting a transfer');
        }
        // Discrepancy requires a note
        if (status === 'discrepancy' && !payload.discrepancy_note) {
            throw new Error('A discrepancy_note is required when flagging a discrepancy');
        }
        const now = new Date().toISOString();
        const effectiveStatus = status === 'mismatch_reported' ? 'under_admin_review' : status;
        const patch = { status: effectiveStatus };
        const movementRecords = [];
        const qty = Number(transfer.quantity);
        if (status === 'approved') {
            patch.approved_by = user?.id || null;
        }
        if (status === 'rejected') {
            patch.rejected_by = user?.id || null;
        }
        if (status === 'in_transit') {
            patch.dispatch_at = transfer.dispatch_at || now;
            if (payload.driver_name)
                patch.driver_name = payload.driver_name;
            if (payload.driver_phone)
                patch.driver_phone = payload.driver_phone;
            if (payload.vehicle_number)
                patch.vehicle_number = payload.vehicle_number;
            if (payload.expected_delivery_at)
                patch.expected_delivery_at = payload.expected_delivery_at;
        }
        if (status === 'received' || status === 'partially_received') {
            const damaged = Number(payload.damaged_quantity || 0);
            const received = status === 'received' ? qty - damaged : Number(payload.received_quantity || 0);
            const previousReceived = Number(transfer.received_quantity || 0);
            const previousDamaged = Number(transfer.damaged_quantity || 0);
            if (!Number.isFinite(received) || !Number.isFinite(damaged) || received < previousReceived || damaged < previousDamaged || received + damaged > qty) {
                throw new Error('Received and damaged quantities exceed the dispatched quantity');
            }
            patch.received_quantity = received;
            patch.damaged_quantity = damaged;
            patch.missing_quantity = qty - received - damaged;
            patch.received_by = user?.id || null;
            patch.received_at = now;
            patch.approved_by = patch.approved_by ?? user?.id ?? null;
            if (payload.received_by_name)
                patch.received_by_name = payload.received_by_name;
            if (payload.received_designation)
                patch.received_designation = payload.received_designation;
            if (payload.received_remarks || payload.notes)
                patch.received_remarks = payload.received_remarks || payload.notes;
        }
        if (status === 'discrepancy') {
            patch.discrepancy_note = payload.discrepancy_note;
            patch.discrepancy_by = user?.id || null;
            if (payload.received_quantity !== undefined) {
                const received = Number(payload.received_quantity);
                const damaged = Number(payload.damaged_quantity || 0);
                patch.received_quantity = received;
                patch.damaged_quantity = damaged;
                patch.missing_quantity = qty - received - damaged;
                patch.actual_delivery_at = now;
                patch.received_at = now;
                patch.received_by = user?.id || null;
            }
        }
        if (status === 'mismatch_reported') {
            patch.discrepancy_note = payload.detailed_reason || payload.discrepancy_note || null;
            patch.discrepancy_by = user?.id || null;
            patch.mismatch_reason_category = payload.reason_category || null;
            patch.mismatch_details = payload.detailed_reason || null;
        }
        db.transaction(() => {
            // Dispatch reserves stock in transit by deducting source branch only.
            const alreadyDeducted = db.prepare(`
          SELECT id FROM stock_movements
          WHERE reference_transfer_id=? AND movement_type='TRANSFER'
          LIMIT 1
        `).get(id);
            if (status === 'dispatched' && !alreadyDeducted) {
                const qty = Number(transfer.quantity);
                const changed = db.prepare(`
            UPDATE stocks SET quantity=quantity-?, updated_at=datetime('now')
            WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?`)
                    .run(qty, transfer.product_id, transfer.from_branch_id, qty);
                if (!changed.changes)
                    throw new Error('Insufficient source stock at confirmation time');
                movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                    product_id: String(transfer.product_id),
                    from_branch_id: String(transfer.from_branch_id),
                    to_branch_id: String(transfer.to_branch_id),
                    quantity: qty,
                    movement_type: 'TRANSFER',
                    reference_transfer_id: id,
                    notes: `Transfer confirmed - source deducted: ${transfer.transfer_number || id}`,
                    created_by: user?.id || null,
                }));
            }
            if ((status === 'received' || status === 'partially_received') && !alreadyDeducted) {
                const qty = Number(transfer.quantity);
                const changed = db.prepare(`
            UPDATE stocks SET quantity=quantity-?, updated_at=datetime('now')
            WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?`)
                    .run(qty, transfer.product_id, transfer.from_branch_id, qty);
                if (!changed.changes)
                    throw new Error('Insufficient source stock at approval time');
                movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                    product_id: String(transfer.product_id),
                    from_branch_id: String(transfer.from_branch_id),
                    to_branch_id: String(transfer.to_branch_id),
                    quantity: qty, movement_type: 'TRANSFER', reference_transfer_id: id,
                    notes: `Approved - dispatched from source (in transit): ${transfer.transfer_number || id}`,
                    created_by: user?.id || null,
                }));
            }
            // Restore source stock if rejected after dispatching (defensive: shouldn't happen with transitions, but safe)
            // Note: rejections happen before dispatch, so no stock restore needed here
            // Credit destination stock only when receiver confirms.
            if (status === 'received' || status === 'partially_received') {
                const received = Number(patch.received_quantity ?? qty);
                const damaged = Number(patch.damaged_quantity || 0);
                const receivedDelta = received - Number(transfer.received_quantity || 0);
                const damagedDelta = damaged - Number(transfer.damaged_quantity || 0);
                if (receivedDelta > 0 || damagedDelta > 0) {
                    const dest = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=?')
                        .get(transfer.product_id, transfer.to_branch_id);
                    if (dest) {
                        db.prepare(`UPDATE stocks SET quantity=quantity+?, damaged_qty=damaged_qty+?,
                updated_at=datetime('now') WHERE id=?`).run(receivedDelta + damagedDelta, damagedDelta, dest.id);
                    }
                    else {
                        db.prepare(`INSERT INTO stocks (id,product_id,branch_id,quantity,damaged_qty)
                VALUES (?,?,?,?,?)`)
                            .run(crypto_1.default.randomUUID(), transfer.product_id, transfer.to_branch_id, receivedDelta + damagedDelta, damagedDelta);
                    }
                    if (receivedDelta + damagedDelta > 0) {
                        movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                            product_id: String(transfer.product_id),
                            from_branch_id: String(transfer.from_branch_id),
                            to_branch_id: String(transfer.to_branch_id),
                            quantity: receivedDelta + damagedDelta, movement_type: 'RECEIVE', reference_transfer_id: id,
                            notes: `Received at destination: ${transfer.transfer_number || id} (${receivedDelta} available, ${damagedDelta} damaged)`,
                            created_by: user?.id || null,
                        }));
                    }
                }
            }
            // 3. CANCEL after source was deducted → return goods to source.
            if (status === 'cancelled' && alreadyDeducted) {
                const restoreQty = Math.max(0, qty - Number(transfer.received_quantity || 0) - Number(transfer.damaged_quantity || 0));
                const src = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=?')
                    .get(transfer.product_id, transfer.from_branch_id);
                if (src)
                    db.prepare(`UPDATE stocks SET quantity=quantity+?, updated_at=datetime('now') WHERE id=?`).run(restoreQty, src.id);
                else
                    db.prepare(`INSERT INTO stocks (id,product_id,branch_id,quantity) VALUES (?,?,?,?)`)
                        .run(crypto_1.default.randomUUID(), transfer.product_id, transfer.from_branch_id, restoreQty);
                if (restoreQty > 0) {
                    movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                        product_id: String(transfer.product_id),
                        from_branch_id: null,
                        to_branch_id: String(transfer.from_branch_id),
                        quantity: restoreQty, movement_type: 'RECEIVE', reference_transfer_id: id,
                        notes: `Cancelled - in-transit stock returned to source: ${transfer.transfer_number || id}`,
                        created_by: user?.id || null,
                    }));
                }
            }
            if (status === 'received' || status === 'partially_received') {
                db.prepare(`
            INSERT INTO stock_transfer_receive_logs (
              id, transfer_id, received_by_user, received_by_name, designation,
              received_quantity, missing_quantity, damaged_quantity, remarks
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(crypto_1.default.randomUUID(), id, user?.id || null, patch.received_by_name || null, patch.received_designation || null, Number(patch.received_quantity || 0), Number(patch.missing_quantity || 0), Number(patch.damaged_quantity || 0), patch.received_remarks || payload.notes || null);
            }
            const fields = Object.keys(patch).map(k => `${k}=@${k}`).join(',');
            db.prepare(`UPDATE stock_transfers SET ${fields}, updated_at=datetime('now') WHERE id=@id`)
                .run({ id, ...patch });
            const historyLabel = {
                approved: 'Approved by source branch',
                rejected: 'Rejected',
                ready_for_dispatch: 'Ready for dispatch',
                dispatched: 'Dispatched — in transit',
                in_transit: 'In transit',
                received: 'Received — completed',
                partially_received: 'Partially received',
                discrepancy: 'Discrepancy reported',
                cancelled: 'Cancelled',
            };
            insertTransferHistory(db, { ...transfer, ...patch }, (effectiveStatus === 'received' || effectiveStatus === 'partially_received') ? 'Completed' : effectiveStatus.replace(/_/g, ' '), user?.id, String(payload.notes || payload.reject_reason || payload.discrepancy_note || ''));
            // Audit log
            auditTransferAction(db, `TRANSFER_${effectiveStatus.toUpperCase()}`, id, user, transfer.from_branch_id, transfer, { from_status: transfer.status, to_status: effectiveStatus, ...patch }, String(payload.notes || payload.reject_reason || payload.discrepancy_note || ''));
        })();
        await (0, syncQueue_1.enqueuSync)('stock_transfers', id, 'UPDATE', { id, ...patch });
        if (status === 'dispatched' || status === 'received' || status === 'partially_received' || status === 'cancelled') {
            const source = db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=?')
                .get(transfer.product_id, transfer.from_branch_id);
            if (source)
                await (0, syncQueue_1.enqueuSync)('stocks', String(source.id), 'UPDATE', source);
        }
        if (status === 'received' || status === 'partially_received') {
            const destination = db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=?')
                .get(transfer.product_id, transfer.to_branch_id);
            if (destination)
                await (0, syncQueue_1.enqueuSync)('stocks', String(destination.id), 'UPDATE', destination);
        }
        for (const movement of movementRecords) {
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
        }
        const product = db.prepare('SELECT name FROM products WHERE id=?').get(transfer.product_id);
        const fromBranch = db.prepare('SELECT name FROM branches WHERE id=?').get(transfer.from_branch_id);
        const messageStatus = status.replace(/_/g, ' ');
        (0, notifications_1.createNotification)('transfer_request', `Stock transfer ${messageStatus}`, `${fromBranch?.name || 'Source branch'} — ${Number(transfer.quantity)} x ${product?.name || 'product'} is now ${messageStatus}.`, { event: `status_${status}`, transfer_id: id, transfer_number: transfer.transfer_number, status }, {
            branchId: ['received', 'partially_received', 'discrepancy'].includes(status)
                ? String(transfer.from_branch_id)
                : String(transfer.to_branch_id),
            requiredPermission: 'inventory',
        });
        return { success: true };
    });
    // Full handover timeline for one transfer (who did what, when) — read the audit trail
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:transferHistory', (_e, transferId) => {
        const db = (0, database_1.getDb)();
        const rows = db.prepare(`
        SELECT h.id, h.status, h.notes, h.quantity, h.created_at,
               u.name  AS actor_name,
               fb.name AS from_branch_name,
               tb.name AS to_branch_name
        FROM stock_transfer_history h
        LEFT JOIN users    u  ON u.id  = h.created_by
        LEFT JOIN branches fb ON fb.id = h.from_branch_id
        LEFT JOIN branches tb ON tb.id = h.to_branch_id
        WHERE h.transfer_id = ?
        ORDER BY h.created_at ASC, h.id ASC
      `).all(transferId);
        return { success: true, data: rows };
    });
    // Track a single transfer by tracking number (or id) — full detail + live timeline
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:trackTransfer', (_e, query) => {
        const db = (0, database_1.getDb)();
        const q = String(query || '').trim();
        if (!q)
            return { success: false, error: 'Enter a tracking number' };
        const t = db.prepare(`
        SELECT st.*, p.name AS product_name, p.sku,
               fb.name AS from_branch_name, tb.name AS to_branch_name,
               iu.name AS initiated_by_name, au.name AS approved_by_name,
               ru.name AS received_by_name, du.name AS dispatched_by_name
        FROM stock_transfers st
        LEFT JOIN products p  ON p.id  = st.product_id
        LEFT JOIN branches fb ON fb.id = st.from_branch_id
        LEFT JOIN branches tb ON tb.id = st.to_branch_id
        LEFT JOIN users iu ON iu.id = st.initiated_by
        LEFT JOIN users au ON au.id = st.approved_by
        LEFT JOIN users ru ON ru.id = st.received_by
        LEFT JOIN users du ON du.id = st.released_by
        WHERE st.transfer_number = ? OR st.id = ?
        LIMIT 1
      `).get(q, q);
        if (!t)
            return { success: false, error: `No transfer found for "${q}"` };
        const history = db.prepare(`
        SELECT h.status, h.notes, h.quantity, h.created_at, u.name AS actor_name
        FROM stock_transfer_history h
        LEFT JOIN users u ON u.id = h.created_by
        WHERE h.transfer_id = ? ORDER BY h.created_at ASC, h.id ASC
      `).all(t.id);
        return { success: true, data: { transfer: t, history } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:reportMismatch', async (_e, id, payload = {}) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const transfer = db.prepare('SELECT * FROM stock_transfers WHERE id=?').get(id);
        if (!transfer)
            throw new Error('Transfer not found');
        if (!payload.reason_category)
            throw new Error('Reason category is required');
        const sentQty = Number(transfer.quantity || 0);
        const receivedQty = Number(payload.received_quantity || 0);
        const damagedQty = Number(payload.damaged_quantity || 0);
        const missingQty = Math.max(0, Number(payload.missing_quantity ?? sentQty - receivedQty - damagedQty));
        const mismatch = {
            id: crypto_1.default.randomUUID(),
            transfer_id: id,
            product_id: transfer.product_id || null,
            sent_quantity: sentQty,
            received_quantity: receivedQty,
            missing_quantity: missingQty,
            damaged_quantity: damagedQty,
            reason_category: payload.reason_category,
            detailed_reason: payload.detailed_reason || null,
            reported_by: user?.id || null,
        };
        db.transaction(() => {
            db.prepare(`
          INSERT INTO stock_transfer_mismatches (
            id, transfer_id, product_id, sent_quantity, received_quantity,
            missing_quantity, damaged_quantity, reason_category, detailed_reason, reported_by
          ) VALUES (
            @id, @transfer_id, @product_id, @sent_quantity, @received_quantity,
            @missing_quantity, @damaged_quantity, @reason_category, @detailed_reason, @reported_by
          )
        `).run(mismatch);
            db.prepare(`
          UPDATE stock_transfers
          SET status='under_admin_review',
              discrepancy_note=@detailed_reason,
              discrepancy_by=@reported_by,
              mismatch_reason_category=@reason_category,
              mismatch_details=@detailed_reason,
              received_quantity=@received_quantity,
              missing_quantity=@missing_quantity,
              damaged_quantity=@damaged_quantity,
              updated_at=datetime('now')
          WHERE id=@transfer_id
        `).run(mismatch);
            insertTransferHistory(db, { ...transfer, ...mismatch }, 'Mismatch Reported', user?.id, String(payload.detailed_reason || payload.reason_category));
            auditTransferAction(db, 'TRANSFER_MISMATCH_REPORTED', id, user, transfer.to_branch_id, transfer, mismatch, String(payload.detailed_reason || ''));
        })();
        await (0, syncQueue_1.enqueuSync)('stock_transfers', id, 'UPDATE', { status: 'under_admin_review', ...mismatch, id });
        const product = db.prepare('SELECT name FROM products WHERE id=?').get(transfer.product_id);
        (0, notifications_1.createNotification)('transfer_request', 'Transfer mismatch reported', `${Number(transfer.quantity)} x ${product?.name || 'product'} has a receiving mismatch and needs admin review.`, { event: 'mismatch_reported', transfer_id: id, transfer_number: transfer.transfer_number, status: 'under_admin_review' }, { roleScope: 'owner', requiredPermission: 'inventory' });
        return { success: true, data: mismatch };
    });
    // Multi-branch summary for admin overview
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:branchSummary', () => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const isGlobal = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        const sql = `
        SELECT
          b.id, b.name, b.code, b.address, b.is_active,
          (
            SELECT COUNT(DISTINCT p.id)
            FROM products p
            WHERE p.is_active = 1
              AND (p.branch_id IS NULL OR p.branch_id = b.id)
          ) AS product_count,
          (
            SELECT COALESCE(SUM(COALESCE(s.quantity, 0)), 0)
            FROM products p
            LEFT JOIN (
              SELECT product_id, branch_id, SUM(COALESCE(quantity, 0)) AS quantity
              FROM stocks
              GROUP BY product_id, branch_id
            ) s ON s.product_id = p.id AND s.branch_id = b.id
            WHERE p.is_active = 1
              AND (p.branch_id IS NULL OR p.branch_id = b.id)
          ) AS total_units,
          (
            SELECT COALESCE(SUM(COALESCE(s.quantity, 0) * COALESCE(p.cost_price, 0)), 0)
            FROM products p
            LEFT JOIN (
              SELECT product_id, branch_id, SUM(COALESCE(quantity, 0)) AS quantity
              FROM stocks
              GROUP BY product_id, branch_id
            ) s ON s.product_id = p.id AND s.branch_id = b.id
            WHERE p.is_active = 1
              AND (p.branch_id IS NULL OR p.branch_id = b.id)
          ) AS total_value,
          (
            SELECT COUNT(DISTINCT CASE
              WHEN COALESCE(s.quantity, 0) > 0
               AND COALESCE(s.quantity, 0) <= COALESCE(p.min_stock_level, 5)
              THEN p.id
            END)
            FROM products p
            LEFT JOIN (
              SELECT product_id, branch_id, SUM(COALESCE(quantity, 0)) AS quantity
              FROM stocks
              GROUP BY product_id, branch_id
            ) s ON s.product_id = p.id AND s.branch_id = b.id
            WHERE p.is_active = 1
              AND (p.branch_id IS NULL OR p.branch_id = b.id)
          ) AS low_stock_count,
          (
            SELECT COUNT(DISTINCT CASE
              WHEN COALESCE(s.quantity, 0) = 0 THEN p.id
            END)
            FROM products p
            LEFT JOIN (
              SELECT product_id, branch_id, SUM(COALESCE(quantity, 0)) AS quantity
              FROM stocks
              GROUP BY product_id, branch_id
            ) s ON s.product_id = p.id AND s.branch_id = b.id
            WHERE p.is_active = 1
              AND (p.branch_id IS NULL OR p.branch_id = b.id)
          ) AS out_of_stock_count,
          (SELECT COUNT(*) FROM stock_transfers st
           WHERE st.from_branch_id = b.id AND st.status = 'pending_approval') AS pending_requests,
          (SELECT COUNT(*) FROM stock_transfers st
           WHERE st.to_branch_id = b.id AND st.status IN ('approved','dispatched','in_transit')) AS in_transit_count
        FROM branches b
        WHERE b.is_active = 1 ${isGlobal ? '' : 'AND b.id = ?'}
        ORDER BY b.name
      `;
        const rows = isGlobal ? db.prepare(sql).all() : db.prepare(sql).all(String(user?.branch_id || ''));
        return { success: true, data: rows };
    });
    // Branch stock with product details (low-stock items first)
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stocks:branchDetail', (_e, targetBranchId) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const privileged = isSuperAdmin(user) || isMainBranchManagerOrAdmin(user);
        const userBranchId = String(user?.branch_id || '');
        if (!privileged && targetBranchId && targetBranchId !== userBranchId) {
            return { success: false, error: 'Cannot view stock for another branch' };
        }
        const isAll = privileged && (!targetBranchId || targetBranchId === 'all' || targetBranchId === '');
        const effectiveTarget = targetBranchId || userBranchId;
        const bid = isAll ? null : effectiveTarget;
        let rows;
        if (!bid) {
            rows = db.prepare(`
        SELECT
          MIN(s.id) AS id,
          p.id AS product_id,
          COALESCE(p.sku, p.id) AS sku,
          SUM(COALESCE(s.quantity, 0)) AS quantity,
          SUM(COALESCE(s.damaged_qty, 0)) AS damaged_qty,
          p.name AS product_name, MAX(p.image_url) AS image_url, p.unit,
          p.min_stock_level, p.selling_price, p.cost_price,
          p.category_id, cat.name AS category_name,
          CASE
            WHEN SUM(COALESCE(s.quantity, 0)) = 0 THEN 'out'
            WHEN SUM(COALESCE(s.quantity, 0)) <= COALESCE(p.min_stock_level, 5) THEN 'low'
            ELSE 'ok'
          END AS stock_status
        FROM products p
        LEFT JOIN stocks s ON s.product_id = p.id
        LEFT JOIN categories cat ON cat.id = p.category_id
        WHERE p.is_active = 1
        GROUP BY p.id, COALESCE(p.sku, p.id), p.name, p.unit, p.min_stock_level, p.selling_price, p.cost_price, p.category_id, cat.name
        ORDER BY
          CASE WHEN SUM(COALESCE(s.quantity, 0)) = 0 THEN 0
               WHEN SUM(COALESCE(s.quantity, 0)) <= COALESCE(p.min_stock_level, 5) THEN 1
               ELSE 2 END,
          p.name
      `).all();
        }
        else {
            rows = db.prepare(`
        SELECT
          MIN(s.id) AS id,
          p.id AS product_id,
          COALESCE(p.sku, p.id) AS sku,
          SUM(COALESCE(s.quantity, 0)) AS quantity,
          SUM(COALESCE(s.damaged_qty, 0)) AS damaged_qty,
          p.name AS product_name, MAX(p.image_url) AS image_url, p.unit,
          p.min_stock_level, p.selling_price, p.cost_price,
          p.category_id, cat.name AS category_name,
          CASE
            WHEN SUM(COALESCE(s.quantity, 0)) = 0 THEN 'out'
            WHEN SUM(COALESCE(s.quantity, 0)) <= COALESCE(p.min_stock_level, 5) THEN 'low'
            ELSE 'ok'
          END AS stock_status
        FROM products p
        LEFT JOIN stocks s
          ON s.product_id = p.id
         AND s.branch_id = ?
        LEFT JOIN categories cat ON cat.id = p.category_id
        WHERE p.is_active = 1
          AND (p.branch_id = ? OR p.branch_id IS NULL)
        GROUP BY p.id, COALESCE(p.sku, p.id), p.name, p.unit, p.min_stock_level, p.selling_price, p.cost_price, p.category_id, cat.name
        ORDER BY
          CASE WHEN SUM(COALESCE(s.quantity, 0)) = 0 THEN 0
               WHEN SUM(COALESCE(s.quantity, 0)) <= COALESCE(p.min_stock_level, 5) THEN 1
               ELSE 2 END,
          p.name
      `).all(bid, bid);
        }
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:list', () => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const isGlobal = Boolean(currentPerms().all) || isMainBranchManagerOrAdmin(user);
        const branchId = currentBranchId();
        const rows = isGlobal
            ? db.prepare(`
            SELECT scs.*, b.name as branch_name, w.name as warehouse_name,
              COUNT(sci.id) as item_count,
              SUM(CASE WHEN sci.counted_qty IS NOT NULL AND sci.counted_qty != sci.system_qty THEN 1 ELSE 0 END) as variance_count
            FROM stock_count_sessions scs
            LEFT JOIN branches b ON b.id = scs.branch_id
            LEFT JOIN warehouses w ON w.id = scs.warehouse_id
            LEFT JOIN stock_count_items sci ON sci.session_id = scs.id
            GROUP BY scs.id
            ORDER BY scs.created_at DESC
          `).all()
            : db.prepare(`
            SELECT scs.*, b.name as branch_name, w.name as warehouse_name,
              COUNT(sci.id) as item_count,
              SUM(CASE WHEN sci.counted_qty IS NOT NULL AND sci.counted_qty != sci.system_qty THEN 1 ELSE 0 END) as variance_count
            FROM stock_count_sessions scs
            LEFT JOIN branches b ON b.id = scs.branch_id
            LEFT JOIN warehouses w ON w.id = scs.warehouse_id
            LEFT JOIN stock_count_items sci ON sci.session_id = scs.id
            WHERE scs.branch_id = ?
            GROUP BY scs.id
            ORDER BY scs.created_at DESC
          `).all(branchId);
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:create', async (_e, payload = {}) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const branchId = payload.branch_id ? String(payload.branch_id) : currentBranchId();
        if (!canManuallyEditBranchStock(db, user, branchId)) {
            return { success: false, error: 'Only an authorized Main Branch user can create a branch stock count' };
        }
        const id = crypto_1.default.randomUUID();
        db.transaction(() => {
            db.prepare(`
          INSERT INTO stock_count_sessions (id, branch_id, warehouse_id, notes, created_by)
          VALUES (?, ?, ?, ?, ?)
        `).run(id, branchId, payload.warehouse_id || null, payload.notes || null, user?.id || null);
            const products = db.prepare(`
          SELECT p.id, COALESCE(SUM(s.quantity), 0) as quantity
          FROM products p
          LEFT JOIN stocks s ON s.product_id = p.id AND s.branch_id = ?
          WHERE p.is_active = 1 AND (p.branch_id = ? OR p.branch_id IS NULL)
          GROUP BY p.id
          ORDER BY p.name
        `).all(branchId, branchId);
            for (const product of products) {
                db.prepare(`
            INSERT INTO stock_count_items (id, session_id, product_id, system_qty)
            VALUES (?, ?, ?, ?)
          `).run(crypto_1.default.randomUUID(), id, product.id, product.quantity || 0);
            }
        })();
        await (0, syncQueue_1.enqueuSync)('stock_count_sessions', id, 'INSERT', { id, branch_id: branchId, notes: payload.notes || null });
        return { success: true, data: { id } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:get', (_e, id) => {
        const db = (0, database_1.getDb)();
        const session = db.prepare(`
        SELECT scs.*, b.name as branch_name, w.name as warehouse_name
        FROM stock_count_sessions scs
        LEFT JOIN branches b ON b.id = scs.branch_id
        LEFT JOIN warehouses w ON w.id = scs.warehouse_id
        WHERE scs.id = ?
      `).get(id);
        if (!session)
            return { success: false, error: 'Stock count not found' };
        const user = store.get('auth_user');
        const isPrivileged = Boolean(currentPerms().all) || isMainBranchManagerOrAdmin(user);
        if (!isPrivileged && String(session.branch_id) !== String(user?.branch_id || '')) {
            return { success: false, error: 'Cannot view a stock count from another branch' };
        }
        // pack_uom_name/pack_conversion_factor: the product's own configured
        // box/pack unit (product_uom, is_base=0), if any — lets the count
        // screen accept "N boxes + M pcs" instead of forcing everything into
        // one raw piece count. The scalar subquery caps it at one pack tier
        // per product even if more than one non-base UOM row exists.
        const items = db.prepare(`
        SELECT sci.*, p.name as product_name, p.sku, p.unit,
          pu.uom_name as pack_uom_name, pu.conversion_factor as pack_conversion_factor
        FROM stock_count_items sci
        LEFT JOIN products p ON p.id = sci.product_id
        LEFT JOIN product_uom pu ON pu.id = (
          SELECT id FROM product_uom
          WHERE product_id = sci.product_id AND is_base = 0 AND conversion_factor > 1
          ORDER BY sort_order LIMIT 1
        )
        WHERE sci.session_id = ?
        ORDER BY p.name
      `).all(id);
        return { success: true, data: { ...session, items } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:updateItem', async (_e, sessionId, itemId, countedQty) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const session = db.prepare('SELECT branch_id FROM stock_count_sessions WHERE id=?').get(sessionId);
        if (!session)
            return { success: false, error: 'Stock count not found' };
        if (!Number.isFinite(Number(countedQty)) || Number(countedQty) < 0) {
            return { success: false, error: 'Counted quantity must be zero or greater' };
        }
        if (!canManuallyEditBranchStock(db, user, session.branch_id)) {
            return { success: false, error: 'Only an authorized Main Branch user can edit a branch stock count' };
        }
        db.prepare(`
        UPDATE stock_count_items SET counted_qty = ?, updated_at = datetime('now')
        WHERE id = ? AND session_id = ?
      `).run(countedQty, itemId, sessionId);
        await (0, syncQueue_1.enqueuSync)('stock_count_items', itemId, 'UPDATE', { id: itemId, session_id: sessionId, counted_qty: countedQty });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:finalize', async (_e, id) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const session = db.prepare('SELECT * FROM stock_count_sessions WHERE id=?').get(id);
        if (!session)
            return { success: false, error: 'Stock count not found' };
        if (session.status === 'completed')
            return { success: false, error: 'Stock count already completed' };
        if (!canManuallyEditBranchStock(db, user, session.branch_id)) {
            return { success: false, error: 'Only an authorized Main Branch user can finalize a branch stock count' };
        }
        const items = db.prepare('SELECT * FROM stock_count_items WHERE session_id=? AND counted_qty IS NOT NULL').all(id);
        const movementRecords = [];
        db.transaction(() => {
            for (const item of items) {
                const existing = db.prepare('SELECT id, quantity, damaged_qty FROM stocks WHERE product_id=? AND branch_id=?')
                    .get(item.product_id, session.branch_id);
                const previousQty = existing
                    ? Number(db.prepare('SELECT quantity FROM stocks WHERE id=?').get(existing.id)?.quantity || 0)
                    : 0;
                const countedQty = Number(item.counted_qty || 0);
                if (existing && countedQty < Number(existing.damaged_qty || 0)) {
                    throw new Error('Counted stock cannot be lower than the recorded damaged quantity');
                }
                if (existing) {
                    db.prepare("UPDATE stocks SET quantity=?, updated_at=datetime('now') WHERE id=?")
                        .run(countedQty, existing.id);
                }
                else {
                    db.prepare('INSERT INTO stocks (id, product_id, branch_id, quantity) VALUES (?,?,?,?)')
                        .run(crypto_1.default.randomUUID(), item.product_id, session.branch_id, countedQty);
                }
                const delta = countedQty - previousQty;
                if (delta !== 0) {
                    movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                        product_id: String(item.product_id),
                        from_branch_id: delta < 0 ? String(session.branch_id) : null,
                        to_branch_id: delta > 0 ? String(session.branch_id) : null,
                        quantity: Math.abs(delta),
                        movement_type: 'ADJUSTMENT',
                        notes: `Stock count finalized: ${previousQty} to ${countedQty}`,
                        created_by: user?.id || null,
                    }));
                }
            }
            db.prepare(`
          UPDATE stock_count_sessions
          SET status='completed', completed_by=?, completed_at=datetime('now'), updated_at=datetime('now')
          WHERE id=?
        `).run(user?.id || null, id);
        })();
        await (0, syncQueue_1.enqueuSync)('stock_count_sessions', id, 'UPDATE', { id, status: 'completed' });
        for (const movement of movementRecords) {
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            await (0, stockSync_1.syncStockRow)(db, String(movement.product_id), String(movement.from_branch_id || movement.to_branch_id));
        }
        (0, auditLog_1.logAudit)(db, {
            userId: user?.id || null, branchId: session.branch_id || null,
            action: 'STOCK_COUNT_FINALIZED', tableName: 'stock_count_sessions', recordId: id,
            newValues: { itemsAdjusted: movementRecords.length },
        });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:cancel', async (_e, id) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const session = db.prepare('SELECT branch_id FROM stock_count_sessions WHERE id=?').get(id);
        if (!session)
            return { success: false, error: 'Stock count not found' };
        if (!canManuallyEditBranchStock(db, user, session.branch_id)) {
            return { success: false, error: 'Only an authorized Main Branch user can cancel a branch stock count' };
        }
        db.prepare(`UPDATE stock_count_sessions SET status='cancelled', updated_at=datetime('now') WHERE id=?`).run(id);
        await (0, syncQueue_1.enqueuSync)('stock_count_sessions', id, 'UPDATE', { id, status: 'cancelled' });
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:exportCsv', async (_e, sessionId) => {
        const result = await electron_1.dialog.showSaveDialog({
            title: 'Export Stock Count CSV',
            defaultPath: `stock-count-${new Date().toISOString().slice(0, 10)}.csv`,
            filters: [{ name: 'CSV', extensions: ['csv'] }]
        });
        if (result.canceled || !result.filePath)
            return { success: false, error: 'Cancelled' };
        const rows = (0, database_1.getDb)().prepare(`
        SELECT sci.id as item_id, sci.product_id, p.sku, p.name as product_name, p.unit,
               sci.system_qty, COALESCE(sci.counted_qty, '') as counted_qty, COALESCE(sci.notes, '') as notes
        FROM stock_count_items sci
        LEFT JOIN products p ON p.id = sci.product_id
        WHERE sci.session_id = ?
        ORDER BY p.name
      `).all(sessionId);
        const headers = ['item_id', 'product_id', 'sku', 'product_name', 'unit', 'system_qty', 'counted_qty', 'notes'];
        const csv = [headers.join(','), ...rows.map(row => headers.map(h => csvCell(row[h])).join(','))].join('\r\n');
        fs_1.default.writeFileSync(result.filePath, csv, 'utf8');
        return { success: true, data: { exported: rows.length, path: result.filePath } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'stockCounts:importCsv', async (_e, sessionId) => {
        const db = (0, database_1.getDb)();
        const user = store.get('auth_user');
        const session = db.prepare('SELECT branch_id FROM stock_count_sessions WHERE id=?').get(sessionId);
        if (!session)
            return { success: false, error: 'Stock count not found' };
        if (!canManuallyEditBranchStock(db, user, session.branch_id)) {
            return { success: false, error: 'Only an authorized Main Branch user can import a branch stock count' };
        }
        const { filePaths } = await electron_1.dialog.showOpenDialog({
            title: 'Import Stock Count CSV',
            filters: [{ name: 'CSV', extensions: ['csv'] }],
            properties: ['openFile']
        });
        if (!filePaths || filePaths.length === 0)
            return { success: false, error: 'Cancelled' };
        const text = fs_1.default.readFileSync(filePaths[0], 'utf8');
        const lines = text.split(/\r?\n/).filter(Boolean);
        if (lines.length < 2)
            return { success: false, error: 'CSV has no rows' };
        const headers = parseCsvLine(lines[0]).map(h => h.trim().toLowerCase());
        const idx = (name) => headers.indexOf(name);
        const itemIdx = idx('item_id');
        const skuIdx = idx('sku');
        const countIdx = idx('counted_qty');
        if (countIdx < 0)
            return { success: false, error: 'CSV must include counted_qty column' };
        let imported = 0;
        db.transaction(() => {
            for (const line of lines.slice(1)) {
                const cols = parseCsvLine(line);
                const counted = parseInt(cols[countIdx]);
                if (Number.isNaN(counted) || counted < 0)
                    continue;
                let item;
                if (itemIdx >= 0 && cols[itemIdx]) {
                    item = db.prepare('SELECT id FROM stock_count_items WHERE id=? AND session_id=?')
                        .get(cols[itemIdx], sessionId);
                }
                if (!item && skuIdx >= 0 && cols[skuIdx]) {
                    item = db.prepare(`
              SELECT sci.id FROM stock_count_items sci
              JOIN products p ON p.id = sci.product_id
              WHERE sci.session_id=? AND p.sku=?
            `).get(sessionId, cols[skuIdx]);
                }
                if (!item)
                    continue;
                db.prepare('UPDATE stock_count_items SET counted_qty=?, updated_at=datetime(\x27now\x27) WHERE id=?')
                    .run(counted, item.id);
                imported++;
            }
        })();
        return { success: true, data: { imported } };
    });
}
