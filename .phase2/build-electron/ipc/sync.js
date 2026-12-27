"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerSyncHandlers = registerSyncHandlers;
const database_1 = require("../database");
const companyWorkspace_1 = require("../services/companyWorkspace");
const cloudApi_1 = require("../services/cloudApi");
const settings_1 = require("./settings");
const ipcHandler_1 = require("./ipcHandler");
const syncQueue_1 = require("../services/syncQueue");
const store = (0, companyWorkspace_1.createCompanyStore)();
function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms))
    ]);
}
function registerSyncHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:status', () => {
        const db = (0, database_1.getDb)();
        const pending = db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get().c;
        const failed = db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status='failed'").get().c;
        const quarantined = db.prepare("SELECT COUNT(*) as c FROM sync_pull_quarantine WHERE status='pending'").get().c;
        const last = db.prepare("SELECT synced_at FROM sync_queue WHERE status='synced' ORDER BY synced_at DESC LIMIT 1").get();
        const parseToIso = (val) => {
            if (!val)
                return undefined;
            const trimmed = val.trim();
            if (!trimmed)
                return undefined;
            if (trimmed.includes('T')) {
                const withZ = trimmed.endsWith('Z') ? trimmed : trimmed + 'Z';
                const d = new Date(withZ);
                return isNaN(d.getTime()) ? undefined : d.toISOString();
            }
            // SQLite datetime('now') is UTC string 'YYYY-MM-DD HH:MM:SS'. Appending Z avoids local timezone skew.
            const withZ = trimmed.replace(' ', 'T') + 'Z';
            const d = new Date(withZ);
            return isNaN(d.getTime()) ? undefined : d.toISOString();
        };
        const latestIso = parseToIso(store.get('last_successful_sync_v2_at'));
        const pullErrors = (store.get('sync_pull_errors') || {});
        return { success: true, data: {
                pending, failed, last_sync: latestIso,
                running: Boolean(store.get('sync_running')),
                error: store.get('sync_cycle_error') || null,
                warning: store.get('sync_cycle_warning') || null,
                quarantined,
                pull_errors: pullErrors,
            } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:queueCount', () => {
        {
            const db = (0, database_1.getDb)();
            const row = db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get();
            return { success: true, data: row.c };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:trigger', async () => {
        {
            const { getSyncService } = await Promise.resolve().then(() => __importStar(require('../services/syncService')));
            const service = getSyncService();
            // Clicking the header sync button while the scheduled cycle is active
            // is a harmless duplicate request. Report the existing work as active
            // instead of showing a red failure toast.
            if (service.isBusy())
                return { success: true, data: { inProgress: true } };
            const complete = await service.runOnce();
            if (complete || service.isBusy())
                return { success: true, data: { inProgress: !complete } };
            return { success: false, error: String(store.get('sync_cycle_error') || 'Synchronization could not start; retry shortly') };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:getPendingDeletions', () => {
        const db = (0, database_1.getDb)();
        const rows = db.prepare(`
      SELECT * FROM pending_sync_deletions
      WHERE status = 'pending'
      ORDER BY detected_at DESC
    `).all();
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:dismissPendingDeletion', (_e, id) => {
        const db = (0, database_1.getDb)();
        db.prepare(`
      UPDATE pending_sync_deletions
      SET status = 'dismissed'
      WHERE id = ?
    `).run(id);
        return { success: true };
    });
    let isRefreshing = false;
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:refresh', async () => {
        if (isRefreshing) {
            return { success: false, error: 'Synchronization is already in progress.' };
        }
        isRefreshing = true;
        try {
            const db = (0, database_1.getDb)();
            const { getSyncService } = await Promise.resolve().then(() => __importStar(require('../services/syncService')));
            const service = getSyncService();
            // 1. Verify user session
            const caller = store.get('auth_user');
            if (!caller) {
                return { success: false, error: 'Authentication required. Please log in.' };
            }
            // 2. Verify server connectivity
            const settings = store.get('app_settings');
            const url = String(settings?.cloud_api_url || '').trim();
            const key = (0, settings_1.decryptSecret)(settings?.cloud_api_key).trim();
            if (!url || !key) {
                return { success: false, error: 'Cloud API is not configured.' };
            }
            const deviceId = store.get('device_id') ?? null;
            const cloud = new cloudApi_1.CloudApi({ baseUrl: url, apiKey: key, deviceId });
            try {
                const health = await withTimeout(cloud.health(), 5000, 'Cloud health check');
                if (health.status !== 'ok') {
                    return { success: false, error: 'Server health check failed. Please check network connectivity.' };
                }
            }
            catch (err) {
                return { success: false, error: 'Cannot connect to server. Please check your internet connection and try again.' };
            }
            // 3. Trigger full sync cycle to push offline items and pull latest updates
            const complete = await service.runOnce();
            if (!complete)
                return { success: false, error: String(store.get('sync_cycle_error') || 'Sync is already running or paused; try again shortly') };
            // 4. Apply all pending deletions and deactivations
            const pending = db.prepare(`
        SELECT * FROM pending_sync_deletions WHERE status = 'pending'
      `).all();
            let appliedCount = 0;
            let latestDeletedAt = store.get('last_deletion_pull_timestamp') || '1970-01-01T00:00:00.000Z';
            db.transaction(() => {
                for (const item of pending) {
                    if (item.table_name === 'products') {
                        const productId = item.record_id;
                        // Check if product has ANY historical or transactional references that must preserve data integrity
                        let hasReferences = item.action === 'deactivate';
                        if (!hasReferences) {
                            const checkTables = [
                                'invoice_items',
                                'stock_transfers',
                                'branch_transfer_items',
                                'purchase_items',
                                'damaged_items',
                                'stock_adjustments',
                                'customer_order_items',
                                'inventory_count_items',
                                'chit_schemes',
                                'chit_members',
                                'commission_rules',
                                'quotation_items',
                            ];
                            for (const tbl of checkTables) {
                                try {
                                    const check = db.prepare(`SELECT 1 FROM ${tbl} WHERE product_id = ? LIMIT 1`).get(productId);
                                    if (check) {
                                        hasReferences = true;
                                        break;
                                    }
                                }
                                catch {
                                    // Table might not exist in this environment, ignore
                                }
                            }
                            if (!hasReferences) {
                                try {
                                    const check = db.prepare(`
                    SELECT 1 FROM stock_movements 
                    WHERE product_id = ? 
                      AND (movement_type IN ('SALE', 'TRANSFER', 'RECEIVE') 
                           OR reference_order_id IS NOT NULL 
                           OR reference_transfer_id IS NOT NULL 
                           OR reference_branch_transfer_id IS NOT NULL) 
                    LIMIT 1
                  `).get(productId);
                                    if (check)
                                        hasReferences = true;
                                }
                                catch { }
                            }
                        }
                        if (hasReferences) {
                            // Soft-deactivate to protect financial and historical integrity
                            db.prepare(`
                UPDATE products
                SET is_active = 0, updated_at = datetime('now')
                WHERE id = ?
              `).run(productId);
                            // Zero out stock in active branches so no phantom inventory remains
                            try {
                                db.prepare(`UPDATE stocks SET quantity = 0, updated_at = datetime('now') WHERE product_id = ?`).run(productId);
                            }
                            catch {
                                // ignore
                            }
                        }
                        else {
                            // No historical references: safe to delete child records and product
                            try {
                                db.prepare('DELETE FROM discounts WHERE product_id = ?').run(productId);
                            }
                            catch { }
                            try {
                                db.prepare('DELETE FROM product_batches WHERE product_id = ?').run(productId);
                            }
                            catch { }
                            try {
                                db.prepare('DELETE FROM product_uom WHERE product_id = ?').run(productId);
                            }
                            catch { }
                            try {
                                db.prepare('DELETE FROM stock_movements WHERE product_id = ?').run(productId);
                            }
                            catch { }
                            try {
                                db.prepare('DELETE FROM stocks WHERE product_id = ?').run(productId);
                            }
                            catch { }
                            try {
                                db.prepare('DELETE FROM products WHERE id = ?').run(productId);
                            }
                            catch (delErr) {
                                // If ANY unforeseen foreign key reference exists, fallback gracefully to soft-deactivate!
                                console.warn(`[Sync:Refresh] Foreign key constraint on product delete (${productId}), soft-deactivating:`, delErr);
                                db.prepare(`
                  UPDATE products
                  SET is_active = 0, updated_at = datetime('now')
                  WHERE id = ?
                `).run(productId);
                                try {
                                    db.prepare(`UPDATE stocks SET quantity = 0, updated_at = datetime('now') WHERE product_id = ?`).run(productId);
                                }
                                catch { }
                            }
                        }
                        db.prepare(`
              UPDATE pending_sync_deletions
              SET status = 'applied'
              WHERE id = ?
            `).run(item.id);
                        appliedCount++;
                        if (item.deleted_at > latestDeletedAt) {
                            latestDeletedAt = item.deleted_at;
                        }
                    }
                    else {
                        // Non-product deletion
                        try {
                            db.prepare(`DELETE FROM ${item.table_name} WHERE id = ?`).run(item.record_id);
                        }
                        catch {
                            try {
                                db.prepare(`UPDATE ${item.table_name} SET is_active = 0 WHERE id = ?`).run(item.record_id);
                            }
                            catch { }
                        }
                        db.prepare(`
              UPDATE pending_sync_deletions
              SET status = 'applied'
              WHERE id = ?
            `).run(item.id);
                        appliedCount++;
                    }
                }
            })();
            // Applying staged deletions must not skip unrelated failed tombstones.
            try {
                const { BrowserWindow } = await Promise.resolve().then(() => __importStar(require('electron')));
                const wins = BrowserWindow?.getAllWindows ? BrowserWindow.getAllWindows() : [];
                for (const win of wins) {
                    if (!win.isDestroyed()) {
                        win.webContents.send('sync:pendingDeletionsUpdated');
                    }
                }
            }
            catch {
                // test/headless
            }
            return {
                success: true,
                message: 'Synchronization successful. Latest data applied.',
                appliedCount,
            };
        }
        finally {
            isRefreshing = false;
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:resetFailed', () => {
        {
            const db = (0, database_1.getDb)();
            const result = db.prepare(`
        UPDATE sync_queue SET status='pending', attempts=0, failure_cycles=0, next_retry_at=NULL, last_error=NULL
        WHERE status IN ('failed','processing')
      `).run();
            return { success: true, data: result.changes };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:diagnose', async () => {
        const steps = [];
        const settings = store.get('app_settings');
        const url = String(settings?.cloud_api_url || '').trim();
        const key = (0, settings_1.decryptSecret)(settings?.cloud_api_key).trim();
        const deviceId = store.get('device_id') ?? null;
        steps.push({
            step: 'Cloud API Config',
            ok: Boolean(url && key),
            detail: url ? `URL: ${url.slice(0, 60)}` : 'Cloud API URL is not configured',
        });
        let networkOk = false;
        let networkDetail = '';
        try {
            if (!url || !key)
                throw new Error('Cloud API URL/key is missing');
            const health = await withTimeout(new cloudApi_1.CloudApi({ baseUrl: url, apiKey: key, deviceId }).health(), 10000, 'Cloud API');
            networkOk = health.status === 'ok' && health.database === 'connected';
            networkDetail = `API: ${health.status}, database: ${health.database}`;
        }
        catch (error) {
            networkDetail = error.message;
        }
        steps.push({ step: 'Cloud API + MySQL', ok: networkOk, detail: networkDetail });
        let queryOk = false;
        let queryDetail = '';
        try {
            if (!networkOk)
                throw new Error('Skipped: cloud API is unreachable. Local data remains queued for automatic retry.');
            if (!url || !key)
                throw new Error('Cloud API URL/key is missing');
            const db = (0, database_1.getDb)();
            const activeQueue = db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get().c;
            if (activeQueue > 0) {
                queryOk = true;
                queryDetail = `Skipped while ${activeQueue} item(s) are syncing`;
            }
            else {
                const data = await withTimeout(new cloudApi_1.CloudApi({ baseUrl: url, apiKey: key, deviceId }).changes('categories', '1970-01-01T00:00:00.000Z'), 12000, 'Cloud query');
                queryOk = true;
                queryDetail = `OK (${data.length} rows)`;
            }
        }
        catch (error) {
            queryDetail = error.message;
        }
        steps.push({ step: 'Cloud Query (categories)', ok: queryOk, detail: queryDetail });
        let sqliteOk = false;
        let sqliteDetail = '';
        try {
            const db = (0, database_1.getDb)();
            const pending = db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get().c;
            sqliteOk = true;
            sqliteDetail = `${pending} pending item(s) in queue`;
        }
        catch (error) {
            sqliteDetail = error.message;
        }
        steps.push({ step: 'SQLite Queue', ok: sqliteOk, detail: sqliteDetail });
        return { success: true, data: steps };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:fixInvoices', () => {
        {
            const db = (0, database_1.getDb)();
            const user = store.get('auth_user');
            const cashierId = user?.id || 'u9999999-9999-4999-8999-999999999999';
            const items = db.prepare(`
        SELECT id, payload FROM sync_queue
        WHERE table_name='invoices' AND status IN ('pending','failed')
      `).all();
            for (const item of items) {
                try {
                    const payload = JSON.parse(item.payload);
                    if (!payload.cashier_id) {
                        payload.cashier_id = cashierId;
                        if (!payload.status)
                            payload.status = 'completed';
                        db.prepare(`
              UPDATE sync_queue
              SET payload=?, attempts=0, failure_cycles=0, next_retry_at=NULL, status='pending', last_error=NULL
              WHERE id=?
            `).run(JSON.stringify(payload), item.id);
                    }
                }
                catch {
                    // Skip malformed queue records.
                }
            }
            // Also repair edit_requests or items stuck on reason errors
            const editRequestItems = db.prepare(`
        SELECT id FROM sync_queue
        WHERE (table_name='edit_requests' OR last_error LIKE '%reason%') AND status IN ('pending','failed')
      `).all();
            for (const item of editRequestItems) {
                db.prepare(`
          UPDATE sync_queue
          SET attempts=0, failure_cycles=0, next_retry_at=NULL, status='pending', last_error=NULL
          WHERE id=?
        `).run(item.id);
            }
            return { success: true, data: items.length + editRequestItems.length };
        }
    });
    // A record created directly in local SQLite (e.g. by a one-off seeding
    // script, or any future code path that writes the table without going
    // through enqueuSync) can end up with sync_queue entries for its later
    // UPDATEs but no INSERT — the row was never actually created in the
    // cloud database. An UPDATE against a nonexistent row is a silent no-op
    // in MySQL (0 rows affected, no error), so those show as "synced" while
    // the row still doesn't exist there. Every child row that references it
    // by foreign key then fails permanently with a constraint error, no
    // matter how many times it's retried, because the parent it points to
    // was never really created.
    //
    // This detects that pattern from the failed items' own error text (MySQL
    // names the exact FK column and referenced table) and repairs it by
    // re-enqueuing a fresh INSERT for the missing parent from its current
    // local row, then resetting the dependent children so they retry after
    // the parent lands. Restricted to an explicit allow-list of tables (not
    // a dynamic `SELECT * FROM ${table}`) so this can never be pointed at an
    // arbitrary table name parsed out of a server-generated error string.
    const ORPHAN_FIX_PARENT_TABLES = {
        chit_schemes: 'SELECT * FROM chit_schemes WHERE id=?',
        chit_members: 'SELECT * FROM chit_members WHERE id=?',
        customers: 'SELECT * FROM customers WHERE id=?',
        agents: 'SELECT * FROM agents WHERE id=?',
    };
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:fixOrphanedParents', async () => {
        const db = (0, database_1.getDb)();
        const failed = db.prepare(`
      SELECT id, table_name, record_id, payload, last_error FROM sync_queue WHERE status='failed'
    `).all();
        const fixedParents = new Set();
        let parentsRepaired = 0;
        let childrenRequeued = 0;
        for (const item of failed) {
            const match = /FOREIGN KEY \(`(\w+)`\) REFERENCES `(\w+)`/.exec(item.last_error || '');
            if (!match)
                continue;
            const [, fkColumn, parentTable] = match;
            const parentQuery = ORPHAN_FIX_PARENT_TABLES[parentTable];
            if (!parentQuery)
                continue;
            let payload;
            try {
                payload = JSON.parse(item.payload);
            }
            catch {
                continue;
            }
            const parentId = payload[fkColumn];
            if (!parentId)
                continue;
            const parentKey = `${parentTable}:${parentId}`;
            if (!fixedParents.has(parentKey)) {
                fixedParents.add(parentKey);
                const alreadyInsertedToCloud = db.prepare(`
          SELECT 1 FROM sync_queue WHERE table_name=? AND record_id=? AND operation='INSERT' AND status='synced'
        `).get(parentTable, parentId);
                if (!alreadyInsertedToCloud) {
                    const parentRow = db.prepare(parentQuery).get(parentId);
                    if (parentRow) {
                        await (0, syncQueue_1.enqueuSync)(parentTable, parentId, 'INSERT', parentRow);
                        parentsRepaired++;
                    }
                }
            }
            // Fresh attempts, regardless of whether this specific parent needed
            // repair — a child can fail on ITS OWN missing parent while sharing
            // the queue with children of an already-fine parent.
            db.prepare(`UPDATE sync_queue SET status='pending', attempts=0, failure_cycles=0, next_retry_at=NULL, last_error=NULL WHERE id=?`).run(item.id);
            childrenRequeued++;
        }
        return { success: true, data: { parentsRepaired, childrenRequeued, scanned: failed.length } };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:discardItem', (_event, id) => {
        {
            (0, database_1.getDb)().prepare('DELETE FROM sync_queue WHERE id = ?').run(id);
            return { success: true };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:queue', () => {
        {
            const rows = (0, database_1.getDb)().prepare(`
        SELECT id, table_name, operation, status, attempts, last_error, created_at, synced_at
        FROM sync_queue
        WHERE status IN ('pending','failed','processing')
        ORDER BY created_at DESC
        LIMIT 100
      `).all();
            return { success: true, data: rows };
        }
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'sync:quarantine', () => {
        const rows = (0, database_1.getDb)().prepare(`
      SELECT id, table_name, record_id, operation, attempts, last_error,
             source_updated_at, first_seen_at, last_attempt_at
      FROM sync_pull_quarantine
      WHERE status='pending'
      ORDER BY last_attempt_at DESC
      LIMIT 100
    `).all();
        return { success: true, data: rows };
    });
}
