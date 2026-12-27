"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerBranchTransferHandlers = registerBranchTransferHandlers;
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const syncQueue_1 = require("../services/syncQueue");
const companyWorkspace_1 = require("../services/companyWorkspace");
const stockMovement_1 = require("../services/stockMovement");
const stockSync_1 = require("../services/stockSync");
const ipcHandler_1 = require("./ipcHandler");
const store = (0, companyWorkspace_1.createCompanyStore)();
const STATUS_TRANSITIONS = {
    draft: ['approved', 'rejected', 'cancelled'],
    approved: ['dispatched', 'cancelled'],
    dispatched: ['in_transit', 'cancelled'],
    in_transit: ['cancelled'],
    partially_received: ['cancelled'],
    discrepancy: ['corrected', 'cancelled'],
    under_admin_review: ['corrected', 'cancelled'],
};
function authUser() {
    return store.get('auth_user') || {};
}
function currentUserId() {
    return authUser().id || null;
}
function currentPerms(caller = authUser()) {
    return caller.role?.permissions
        || caller.permissions
        || {};
}
function currentBranchId(caller = authUser()) {
    const scope = caller.scope;
    const branch = caller.branch;
    return String(store.get('device_branch_id') || scope?.branchId || caller.branch_id || branch?.id || '');
}
// This whole module previously had ZERO access control — any authenticated
// renderer call could move real stock between branches. `requireBranch`
// checks the caller has inventory access and (unless global) belongs to one
// of the branches actually party to the transfer.
function requireBranch(...branchIds) {
    const caller = authUser();
    const perms = currentPerms(caller);
    if (!perms.all && !perms.inventory)
        return 'Inventory access required';
    if (perms.all)
        return null;
    const callerBranch = currentBranchId(caller);
    if (!callerBranch || !branchIds.some(b => String(b || '') === callerBranch)) {
        return 'You do not have access to this branch transfer';
    }
    return null;
}
function logTransferAction(db, transferId, action, oldValues = null, newValues = null, notes = null) {
    const logId = crypto_1.default.randomUUID();
    const record = {
        id: logId,
        transfer_id: transferId,
        user_id: currentUserId(),
        action,
        old_values: oldValues ? JSON.stringify(oldValues) : null,
        new_values: newValues ? JSON.stringify(newValues) : null,
        notes,
        created_at: new Date().toISOString()
    };
    db.prepare(`
    INSERT INTO branch_transfer_logs (id, transfer_id, user_id, action, old_values, new_values, notes, created_at)
    VALUES (@id, @transfer_id, @user_id, @action, @old_values, @new_values, @notes, @created_at)
  `).run(record);
    return record;
}
function registerBranchTransferHandlers(ipcMain) {
    // Create new branch transfer
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:create', 'stock_transfers', async (_e, payload) => {
        {
            const db = (0, database_1.getDb)();
            const transferId = crypto_1.default.randomUUID();
            const transferNumber = `BTR-${Date.now().toString(36).toUpperCase()}`;
            const { from_branch_id, to_branch_id, status, items, ...rest } = payload;
            if (!from_branch_id || !to_branch_id || !items || !items.length) {
                throw new Error('Missing required fields for transfer');
            }
            if (from_branch_id === to_branch_id)
                throw new Error('Source and destination branches must be different');
            if (!['draft', 'dispatched'].includes(String(status || 'draft'))) {
                throw new Error('A new transfer can only be saved as draft or dispatched');
            }
            for (const item of items) {
                const quantity = Number(item.quantity);
                if (!item.product_id || !Number.isInteger(quantity) || quantity <= 0) {
                    throw new Error('Transfer quantity must be a whole number greater than zero');
                }
            }
            if (rest.expected_delivery_at && new Date(String(rest.expected_delivery_at)).getTime() < Date.now()) {
                throw new Error('Expected delivery date and time cannot be in the past');
            }
            const branchErr = requireBranch(from_branch_id);
            if (branchErr)
                return { success: false, error: branchErr };
            const transfer = {
                id: transferId,
                transfer_number: transferNumber,
                from_branch_id,
                to_branch_id,
                status: status || 'draft',
                created_by: currentUserId(),
                ...rest
            };
            let dispatchedOnCreate = false;
            const movementRecords = [];
            let logRecord = null;
            db.transaction(() => {
                db.prepare(`
          INSERT INTO branch_transfers (
            id, transfer_number, from_branch_id, to_branch_id, status, driver_name, vehicle_number, driver_phone, issuing_officer_name, dispatch_at, expected_delivery_at, notes, created_by
          ) VALUES (
            @id, @transfer_number, @from_branch_id, @to_branch_id, @status, @driver_name, @vehicle_number, @driver_phone, @issuing_officer_name, @dispatch_at, @expected_delivery_at, @notes, @created_by
          )
        `).run({
                    id: transferId,
                    transfer_number: transferNumber,
                    from_branch_id,
                    to_branch_id,
                    status: transfer.status,
                    driver_name: transfer.driver_name || null,
                    vehicle_number: transfer.vehicle_number || null,
                    driver_phone: transfer.driver_phone || null,
                    issuing_officer_name: transfer.issuing_officer_name || null,
                    dispatch_at: transfer.status === 'dispatched' ? new Date().toISOString() : (transfer.dispatch_at || null),
                    expected_delivery_at: transfer.expected_delivery_at || null,
                    notes: transfer.notes || null,
                    created_by: transfer.created_by
                });
                const insertedItems = [];
                for (const item of items) {
                    const itemId = crypto_1.default.randomUUID();
                    const itemRecord = {
                        id: itemId,
                        transfer_id: transferId,
                        product_id: item.product_id,
                        quantity: Number(item.quantity),
                        unit: item.unit || null,
                        package_count: Number(item.package_count || 0),
                        serial_batch_no: item.serial_batch_no || null,
                        description: item.description || null
                    };
                    db.prepare(`
            INSERT INTO branch_transfer_items (
              id, transfer_id, product_id, quantity, unit, package_count, serial_batch_no, description
            ) VALUES (
              @id, @transfer_id, @product_id, @quantity, @unit, @package_count, @serial_batch_no, @description
            )
          `).run(itemRecord);
                    insertedItems.push(itemRecord);
                    // If directly dispatched, reserve/deduct stock immediately
                    if (transfer.status === 'dispatched') {
                        const qty = Number(item.quantity);
                        const changed = db.prepare(`
              UPDATE stocks SET quantity=quantity-?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?
            `).run(qty, item.product_id, from_branch_id, qty);
                        if (!changed.changes) {
                            const product = db.prepare('SELECT name FROM products WHERE id=?').get(item.product_id);
                            throw new Error(`Insufficient stock for ${product?.name || item.product_id} at the source branch`);
                        }
                        movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                            product_id: item.product_id,
                            from_branch_id,
                            to_branch_id,
                            quantity: qty,
                            movement_type: 'TRANSFER',
                            reference_branch_transfer_id: transferId,
                            notes: `Branch Transfer Out: ${transferNumber}`,
                            created_by: currentUserId()
                        }));
                        dispatchedOnCreate = true;
                    }
                }
                logRecord = logTransferAction(db, transferId, 'CREATED', null, { status: transfer.status, items: items.length });
            })();
            // Enqueue syncs after transaction
            const savedTransfer = db.prepare('SELECT * FROM branch_transfers WHERE id = ?').get(transferId);
            const savedItems = db.prepare('SELECT * FROM branch_transfer_items WHERE transfer_id = ?').all(transferId);
            await (0, syncQueue_1.enqueuSync)('branch_transfers', transferId, 'INSERT', savedTransfer);
            for (const item of savedItems) {
                await (0, syncQueue_1.enqueuSync)('branch_transfer_items', String(item.id), 'INSERT', item);
                if (dispatchedOnCreate)
                    await (0, stockSync_1.syncStockRow)(db, String(item.product_id), from_branch_id);
            }
            for (const movement of movementRecords) {
                await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            }
            if (logRecord)
                await (0, syncQueue_1.enqueuSync)('branch_transfer_logs', String(logRecord.id), 'INSERT', logRecord);
            return { success: true, data: { id: transferId, transfer_number: transferNumber } };
        }
    });
    // List branch transfers
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:list', 'stock_transfers', (_e, filters = {}) => {
        {
            const db = (0, database_1.getDb)();
            let sql = `
        SELECT bt.*, 
               fb.name as from_branch_name, 
               tb.name as to_branch_name,
               u.name as created_by_name
        FROM branch_transfers bt
        LEFT JOIN branches fb ON fb.id = bt.from_branch_id
        LEFT JOIN branches tb ON tb.id = bt.to_branch_id
        LEFT JOIN users u ON u.id = bt.created_by
        WHERE 1=1
      `;
            const params = [];
            const caller = authUser();
            const privileged = Boolean(currentPerms(caller).all);
            if (filters.status) {
                sql += ' AND bt.status = ?';
                params.push(filters.status);
            }
            const scopedBranchId = privileged ? filters.branch_id : currentBranchId(caller);
            if (!privileged && !scopedBranchId)
                return { success: false, error: 'Your account must be assigned to a branch' };
            if (scopedBranchId) {
                sql += ' AND (bt.from_branch_id = ? OR bt.to_branch_id = ?)';
                params.push(scopedBranchId, scopedBranchId);
            }
            sql += ' ORDER BY bt.created_at DESC LIMIT 200';
            const deviceBranchId = currentBranchId(caller);
            const rows = db.prepare(sql).all(...params).map(row => ({
                ...row,
                is_incoming_to_device: Boolean(deviceBranchId && String(row.to_branch_id) === deviceBranchId),
                is_outgoing_from_device: Boolean(deviceBranchId && String(row.from_branch_id) === deviceBranchId),
            }));
            return { success: true, data: rows };
        }
    });
    // Get transfer by ID with items, logs, mismatches
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:getById', 'stock_transfers', (_e, id) => {
        {
            const db = (0, database_1.getDb)();
            const transfer = db.prepare(`
        SELECT bt.*, 
               fb.name as from_branch_name, fb.address as from_branch_address, fb.phone as from_branch_phone,
               tb.name as to_branch_name, tb.address as to_branch_address, tb.phone as to_branch_phone,
               u.name as created_by_name
        FROM branch_transfers bt
        LEFT JOIN branches fb ON fb.id = bt.from_branch_id
        LEFT JOIN branches tb ON tb.id = bt.to_branch_id
        LEFT JOIN users u ON u.id = bt.created_by
        WHERE bt.id = ?
      `).get(id);
            if (!transfer)
                return { success: false, error: 'Transfer not found' };
            const branchErr = requireBranch(transfer.from_branch_id, transfer.to_branch_id);
            if (branchErr)
                return { success: false, error: branchErr };
            const items = db.prepare(`
        SELECT bti.*, p.name as product_name, p.sku, p.barcode
        FROM branch_transfer_items bti
        LEFT JOIN products p ON p.id = bti.product_id
        WHERE bti.transfer_id = ?
      `).all(id);
            const mismatches = db.prepare(`
        SELECT m.*, bti.product_id, p.name as product_name
        FROM branch_transfer_mismatches m
        LEFT JOIN branch_transfer_items bti ON bti.id = m.item_id
        LEFT JOIN products p ON p.id = bti.product_id
        WHERE m.transfer_id = ?
        ORDER BY m.created_at DESC
      `).all(id);
            const logs = db.prepare(`
        SELECT l.*, u.name as user_name
        FROM branch_transfer_logs l
        LEFT JOIN users u ON u.id = l.user_id
        WHERE l.transfer_id = ?
        ORDER BY l.created_at DESC
      `).all(id);
            const prints = db.prepare(`
        SELECT p.*, u.name as printed_by_name
        FROM branch_transfer_prints p
        LEFT JOIN users u ON u.id = p.printed_by
        WHERE p.transfer_id = ?
        ORDER BY p.created_at DESC
      `).all(id);
            const deviceBranchId = currentBranchId();
            const isSourceDevice = Boolean(deviceBranchId && deviceBranchId === String(transfer.from_branch_id));
            const isDestinationDevice = Boolean(deviceBranchId && deviceBranchId === String(transfer.to_branch_id));
            return {
                success: true,
                data: {
                    ...transfer, items, mismatches, logs, prints,
                    is_source_device: isSourceDevice,
                    is_destination_device: isDestinationDevice,
                    can_receive: isDestinationDevice && ['dispatched', 'in_transit', 'partially_received'].includes(String(transfer.status)),
                    can_print_delivery_note: isDestinationDevice && !['draft', 'approved'].includes(String(transfer.status)),
                },
            };
        }
    });
    // Update status (e.g. dispatch)
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:updateStatus', 'stock_transfers', async (_e, id, status, payload = {}) => {
        {
            const db = (0, database_1.getDb)();
            const transfer = db.prepare('SELECT * FROM branch_transfers WHERE id=?').get(id);
            if (!transfer)
                throw new Error('Transfer not found');
            if (['received', 'corrected', 'cancelled', 'rejected'].includes(String(transfer.status))) {
                throw new Error(`Transfer is already ${transfer.status} and cannot be updated again`);
            }
            if (!STATUS_TRANSITIONS[String(transfer.status)]?.includes(status)) {
                throw new Error(`Cannot move transfer from '${transfer.status}' to '${status}'`);
            }
            {
                const branchErr = requireBranch(transfer.from_branch_id, transfer.to_branch_id);
                if (branchErr)
                    return { success: false, error: branchErr };
            }
            const caller = authUser();
            const callerBranch = currentBranchId(caller);
            if (callerBranch !== String(transfer.from_branch_id)) {
                return { success: false, error: 'Only the source branch can approve or dispatch this transfer' };
            }
            const now = new Date().toISOString();
            const patch = { status };
            if (status === 'approved') {
                patch.approved_by = currentUserId();
            }
            if (status === 'dispatched') {
                if (payload.expected_delivery_at && new Date(String(payload.expected_delivery_at)).getTime() < Date.now()) {
                    throw new Error('Expected delivery date and time cannot be in the past');
                }
                patch.dispatch_at = now;
                if (!transfer.approved_by) {
                    patch.approved_by = currentUserId();
                }
                if (payload.driver_name)
                    patch.driver_name = payload.driver_name;
                if (payload.driver_phone)
                    patch.driver_phone = payload.driver_phone;
                if (payload.vehicle_number)
                    patch.vehicle_number = payload.vehicle_number;
                if (payload.issuing_officer_name)
                    patch.issuing_officer_name = payload.issuing_officer_name;
            }
            const dispatchedProductIds = [];
            const movementRecords = [];
            let logRecord = null;
            db.transaction(() => {
                // If dispatching, deduct stock
                if (status === 'dispatched') {
                    const items = db.prepare('SELECT * FROM branch_transfer_items WHERE transfer_id=?').all(id);
                    for (const item of items) {
                        const qty = Number(item.quantity);
                        const changed = db.prepare(`
              UPDATE stocks SET quantity=quantity-?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?
            `).run(qty, item.product_id, transfer.from_branch_id, qty);
                        if (!changed.changes) {
                            const product = db.prepare('SELECT name FROM products WHERE id=?').get(item.product_id);
                            throw new Error(`Insufficient stock for ${product?.name || item.product_id} at the source branch`);
                        }
                        movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                            product_id: item.product_id,
                            from_branch_id: String(transfer.from_branch_id),
                            to_branch_id: String(transfer.to_branch_id),
                            quantity: qty,
                            movement_type: 'TRANSFER',
                            reference_branch_transfer_id: id,
                            notes: `Branch Transfer Out: ${transfer.transfer_number}`,
                            created_by: currentUserId()
                        }));
                        dispatchedProductIds.push(item.product_id);
                    }
                }
                // Cancellation after dispatch returns only stock that has not already
                // been received (or recorded damaged) at the destination.
                if (status === 'cancelled' && ['dispatched', 'in_transit', 'partially_received'].includes(String(transfer.status))) {
                    const items = db.prepare('SELECT * FROM branch_transfer_items WHERE transfer_id=?').all(id);
                    for (const item of items) {
                        const restoreQty = Math.max(0, Number(item.quantity) - Number(item.received_qty || 0) - Number(item.damaged_qty || 0));
                        if (restoreQty <= 0)
                            continue;
                        const source = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=?')
                            .get(item.product_id, transfer.from_branch_id);
                        if (source) {
                            db.prepare(`UPDATE stocks SET quantity=quantity+?, updated_at=datetime('now') WHERE id=?`)
                                .run(restoreQty, source.id);
                        }
                        else {
                            db.prepare(`INSERT INTO stocks (id,product_id,branch_id,quantity,damaged_qty) VALUES (?,?,?,?,0)`)
                                .run(crypto_1.default.randomUUID(), item.product_id, transfer.from_branch_id, restoreQty);
                        }
                        movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                            product_id: item.product_id,
                            from_branch_id: null,
                            to_branch_id: String(transfer.from_branch_id),
                            quantity: restoreQty,
                            movement_type: 'RECEIVE',
                            reference_branch_transfer_id: id,
                            notes: `Branch transfer cancelled; in-transit stock restored: ${transfer.transfer_number}`,
                            created_by: currentUserId(),
                        }));
                        dispatchedProductIds.push(item.product_id);
                    }
                }
                const fields = Object.keys(patch).map(k => `${k}=@${k}`).join(',');
                db.prepare(`UPDATE branch_transfers SET ${fields}, updated_at=datetime('now') WHERE id=@id`)
                    .run({ id, ...patch });
                logRecord = logTransferAction(db, id, `STATUS_${status.toUpperCase()}`, { status: transfer.status }, patch);
            })();
            await (0, syncQueue_1.enqueuSync)('branch_transfers', id, 'UPDATE', { id, ...patch });
            for (const productId of dispatchedProductIds) {
                await (0, stockSync_1.syncStockRow)(db, productId, String(transfer.from_branch_id));
            }
            for (const movement of movementRecords) {
                await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            }
            if (logRecord)
                await (0, syncQueue_1.enqueuSync)('branch_transfer_logs', String(logRecord.id), 'INSERT', logRecord);
            return { success: true };
        }
    });
    // Receive transfer items
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:receive', 'stock_transfers', async (_e, id, payload) => {
        {
            const db = (0, database_1.getDb)();
            const transfer = db.prepare('SELECT * FROM branch_transfers WHERE id=?').get(id);
            if (!transfer)
                throw new Error('Transfer not found');
            if (['received', 'corrected', 'cancelled', 'rejected'].includes(String(transfer.status))) {
                throw new Error(`Transfer is already ${transfer.status} and cannot be received again`);
            }
            if (!['dispatched', 'in_transit', 'partially_received'].includes(String(transfer.status))) {
                throw new Error('Transfer must be dispatched before it can be received');
            }
            // Receipt is a physical destination-branch action. Global admin rights
            // must not let the source/HQ device confirm its own dispatch.
            if (currentBranchId() !== String(transfer.to_branch_id)) {
                return { success: false, error: 'Only the destination branch device can receive this transfer' };
            }
            const { items, received_by_name, received_designation, notes } = payload;
            // items should be [{ item_id, received_qty, damaged_qty }]
            if (!Array.isArray(items) || items.length === 0)
                throw new Error('At least one received item is required');
            const expectedItemIds = db.prepare('SELECT id FROM branch_transfer_items WHERE transfer_id=?').all(id).map(row => row.id);
            const receivedItemIds = items.map((item) => String(item.item_id));
            if (new Set(receivedItemIds).size !== receivedItemIds.length ||
                expectedItemIds.length !== receivedItemIds.length ||
                expectedItemIds.some(itemId => !receivedItemIds.includes(itemId))) {
                throw new Error('Receipt must include every transfer item exactly once');
            }
            const now = new Date().toISOString();
            let totalSent = 0;
            let totalReceived = 0;
            let hasMismatch = false;
            const newMismatches = [];
            const receivedProductIds = [];
            const movementRecords = [];
            let logRecord = null;
            db.transaction(() => {
                for (const input of items) {
                    const item = db.prepare('SELECT * FROM branch_transfer_items WHERE id=? AND transfer_id=?').get(input.item_id, id);
                    if (!item)
                        throw new Error('One of the received items does not belong to this transfer');
                    const sent = Number(item.quantity);
                    const rec = Number(input.received_qty || 0);
                    const dam = Number(input.damaged_qty || 0);
                    if (!Number.isFinite(rec) || !Number.isFinite(dam) || rec < 0 || dam < 0) {
                        throw new Error('Received and damaged quantities must be valid non-negative numbers');
                    }
                    const recDelta = rec - Number(item.received_qty || 0);
                    const damagedDelta = dam - Number(item.damaged_qty || 0);
                    if (recDelta < 0 || damagedDelta < 0 || rec + dam > sent) {
                        throw new Error('Received quantities cannot go backwards or exceed the sent quantity');
                    }
                    const missing = sent - rec - dam;
                    totalSent += sent;
                    totalReceived += rec;
                    if (missing !== 0 || dam > 0) {
                        hasMismatch = true;
                        const mismatchId = crypto_1.default.randomUUID();
                        const mismatchRecord = {
                            id: mismatchId,
                            transfer_id: id,
                            item_id: item.id,
                            missing_qty: missing,
                            damaged_qty: dam,
                            reason_category: missing > 0 ? 'Missing Quantity' : 'Damaged Goods',
                            detailed_reason: notes || 'Automated mismatch creation upon receipt.',
                            status: 'under_admin_review',
                            reported_by: currentUserId(),
                            created_at: now,
                            updated_at: now
                        };
                        db.prepare(`
              INSERT INTO branch_transfer_mismatches (
                id, transfer_id, item_id, missing_qty, damaged_qty, reason_category, detailed_reason, reported_by, status, created_at, updated_at
              ) VALUES (
                @id, @transfer_id, @item_id, @missing_qty, @damaged_qty, @reason_category, @detailed_reason, @reported_by, @status, @created_at, @updated_at
              )
            `).run(mismatchRecord);
                        newMismatches.push(mismatchRecord);
                    }
                    // Update item
                    db.prepare(`
            UPDATE branch_transfer_items 
            SET received_qty=?, damaged_qty=?, missing_qty=?, updated_at=datetime('now')
            WHERE id=?
          `).run(rec, dam, missing, item.id);
                    // Add to dest stock
                    if (recDelta > 0 || damagedDelta > 0) {
                        const dest = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=?')
                            .get(item.product_id, transfer.to_branch_id);
                        if (dest) {
                            db.prepare(`UPDATE stocks SET quantity=quantity+?, damaged_qty=damaged_qty+?, updated_at=datetime('now') WHERE id=?`)
                                .run(recDelta + damagedDelta, damagedDelta, dest.id);
                        }
                        else {
                            db.prepare(`INSERT INTO stocks (id,product_id,branch_id,quantity,damaged_qty) VALUES (?,?,?,?,?)`)
                                .run(crypto_1.default.randomUUID(), item.product_id, transfer.to_branch_id, recDelta + damagedDelta, damagedDelta);
                        }
                        movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                            product_id: item.product_id,
                            from_branch_id: String(transfer.from_branch_id),
                            to_branch_id: String(transfer.to_branch_id),
                            quantity: recDelta + damagedDelta,
                            movement_type: 'RECEIVE',
                            reference_branch_transfer_id: id,
                            notes: `Branch Transfer Received: ${transfer.transfer_number} (${recDelta} available, ${damagedDelta} damaged)`,
                            created_by: currentUserId()
                        }));
                        receivedProductIds.push(item.product_id);
                    }
                }
                const newStatus = hasMismatch ? 'discrepancy' : (totalReceived < totalSent ? 'partially_received' : 'received');
                db.prepare(`
          UPDATE branch_transfers
          SET status=?, actual_delivery_at=?, received_by=?, received_by_name=?, received_designation=?, notes=COALESCE(notes || '\n', '') || ?, updated_at=datetime('now')
          WHERE id=?
        `).run(newStatus, now, currentUserId(), received_by_name || null, received_designation || null, notes || '', id);
                logRecord = logTransferAction(db, id, 'RECEIVED', { status: transfer.status }, { status: newStatus, received_by_name });
            })();
            // sync updates
            const updatedTransfer = db.prepare('SELECT * FROM branch_transfers WHERE id=?').get(id);
            const updatedItems = db.prepare('SELECT * FROM branch_transfer_items WHERE transfer_id=?').all(id);
            await (0, syncQueue_1.enqueuSync)('branch_transfers', id, 'UPDATE', updatedTransfer);
            for (const item of updatedItems) {
                await (0, syncQueue_1.enqueuSync)('branch_transfer_items', String(item.id), 'UPDATE', item);
            }
            for (const m of newMismatches) {
                await (0, syncQueue_1.enqueuSync)('branch_transfer_mismatches', m.id, 'INSERT', m);
            }
            for (const productId of receivedProductIds) {
                await (0, stockSync_1.syncStockRow)(db, productId, String(transfer.to_branch_id));
            }
            for (const movement of movementRecords) {
                await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            }
            if (logRecord)
                await (0, syncQueue_1.enqueuSync)('branch_transfer_logs', String(logRecord.id), 'INSERT', logRecord);
            return { success: true };
        }
    });
    // Report mismatch specifically
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:reportMismatch', 'stock_transfers', async (_e, id, payload) => {
        {
            const db = (0, database_1.getDb)();
            const transfer = db.prepare('SELECT * FROM branch_transfers WHERE id=?').get(id);
            if (!transfer)
                throw new Error('Transfer not found');
            {
                const branchErr = requireBranch(transfer.from_branch_id, transfer.to_branch_id);
                if (branchErr)
                    return { success: false, error: branchErr };
            }
            const { item_id, reason_category, detailed_reason } = payload;
            const item = db.prepare('SELECT * FROM branch_transfer_items WHERE id=?').get(item_id);
            if (!item)
                throw new Error('Item not found');
            const mismatchId = crypto_1.default.randomUUID();
            const mismatch = {
                id: mismatchId,
                transfer_id: id,
                item_id,
                missing_qty: Number(item.missing_qty || 0),
                damaged_qty: Number(item.damaged_qty || 0),
                reason_category,
                detailed_reason,
                reported_by: currentUserId(),
                status: 'under_admin_review'
            };
            let logRecord = null;
            db.transaction(() => {
                db.prepare(`
          INSERT INTO branch_transfer_mismatches (
            id, transfer_id, item_id, missing_qty, damaged_qty, reason_category, detailed_reason, reported_by, status
          ) VALUES (
            @id, @transfer_id, @item_id, @missing_qty, @damaged_qty, @reason_category, @detailed_reason, @reported_by, @status
          )
        `).run(mismatch);
                db.prepare(`UPDATE branch_transfers SET status='under_admin_review', updated_at=datetime('now') WHERE id=?`).run(id);
                logRecord = logTransferAction(db, id, 'MISMATCH_REPORTED', null, mismatch);
            })();
            await (0, syncQueue_1.enqueuSync)('branch_transfer_mismatches', mismatchId, 'INSERT', mismatch);
            await (0, syncQueue_1.enqueuSync)('branch_transfers', id, 'UPDATE', { id, status: 'under_admin_review' });
            if (logRecord)
                await (0, syncQueue_1.enqueuSync)('branch_transfer_logs', String(logRecord.id), 'INSERT', logRecord);
            return { success: true };
        }
    });
    // Log print
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:logPrint', 'stock_transfers', async (_e, id) => {
        {
            const db = (0, database_1.getDb)();
            const transfer = db.prepare('SELECT to_branch_id, status FROM branch_transfers WHERE id=?').get(id);
            if (!transfer)
                throw new Error('Transfer not found');
            if (currentBranchId() !== String(transfer.to_branch_id)) {
                return { success: false, error: 'Only the destination branch device can print the delivery note' };
            }
            if (['draft', 'approved'].includes(String(transfer.status))) {
                return { success: false, error: 'Delivery note is available after dispatch' };
            }
            const logId = crypto_1.default.randomUUID();
            const log = {
                id: logId,
                transfer_id: id,
                printed_by: currentUserId(),
                print_type: 'print'
            };
            db.prepare(`INSERT INTO branch_transfer_prints (id, transfer_id, printed_by, print_type) VALUES (@id, @transfer_id, @printed_by, @print_type)`).run(log);
            await (0, syncQueue_1.enqueuSync)('branch_transfer_prints', logId, 'INSERT', log);
            return { success: true };
        }
    });
    // Resolve mismatch
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'branchTransfers:resolveMismatch', 'stock_transfers', async (_e, id, payload) => {
        {
            const db = (0, database_1.getDb)();
            const transfer = db.prepare('SELECT * FROM branch_transfers WHERE id=?').get(id);
            if (!transfer)
                throw new Error('Transfer not found');
            {
                // Reconciling a reported mismatch (short/damaged shipment) is a
                // Company-Admin call, not either branch's own — same reasoning as
                // stock_transfers' existing discrepancy-resolution flow.
                const perms = currentPerms();
                if (!perms.all)
                    return { success: false, error: 'Super Admin access required to resolve a transfer mismatch' };
            }
            const { admin_reason } = payload;
            let logRecord = null;
            db.transaction(() => {
                db.prepare(`
          UPDATE branch_transfer_mismatches
          SET status='resolved', admin_reason=?, resolved_by=?, updated_at=datetime('now')
          WHERE transfer_id=?
        `).run(admin_reason || 'Resolved by Administrator', currentUserId(), id);
                db.prepare(`
          UPDATE branch_transfers
          SET status='corrected', updated_at=datetime('now')
          WHERE id=?
        `).run(id);
                logRecord = logTransferAction(db, id, 'MISMATCH_RESOLVED', { status: transfer.status }, { status: 'corrected', admin_reason });
            })();
            const updatedTransfer = db.prepare('SELECT * FROM branch_transfers WHERE id=?').get(id);
            await (0, syncQueue_1.enqueuSync)('branch_transfers', id, 'UPDATE', updatedTransfer);
            const updatedMismatches = db.prepare('SELECT * FROM branch_transfer_mismatches WHERE transfer_id=?').all(id);
            for (const m of updatedMismatches) {
                await (0, syncQueue_1.enqueuSync)('branch_transfer_mismatches', m.id, 'UPDATE', m);
            }
            if (logRecord)
                await (0, syncQueue_1.enqueuSync)('branch_transfer_logs', String(logRecord.id), 'INSERT', logRecord);
            return { success: true };
        }
    });
}
