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
exports.enqueueUserRow = enqueueUserRow;
exports.enqueuSync = enqueuSync;
exports.enqueueProductVariantRows = enqueueProductVariantRows;
const loginIdentity_1 = require("./loginIdentity");
const database_1 = require("../database");
const crypto_1 = require("crypto");
function wakeSyncService() {
    Promise.resolve().then(() => __importStar(require('./syncService'))).then(({ getSyncService }) => getSyncService().runSoon())
        .catch(() => undefined);
}
// Enqueue the full users row (cloud-safe columns only) so credential changes
// (password_hash / pin_hash) always reach the cloud without clobbering other
// pending fields of the same record. `operation` must be 'INSERT' at the
// call site that just created the row — the backend's UPDATE path also
// self-heals a mislabeled 'UPDATE' into an INSERT when the row doesn't exist
// yet (backend/lib/sync.ts), but labeling it correctly here keeps the queued
// operation truthful and avoids relying on that fallback alone.
async function enqueueUserRow(userId, operation = 'UPDATE') {
    try {
        const db = (0, database_1.getDb)();
        if ((0, loginIdentity_1.hasLoginIds)(db))
            (0, loginIdentity_1.backfillLoginIds)(db);
        const row = db.prepare(`
      SELECT id, branch_id, role_id, name, email, password_hash, pin_hash, ${(0, loginIdentity_1.hasLoginIds)(db) ? 'login_id,login_id_generated,' : ''}
             is_active, last_login_at, created_at, updated_at
      FROM users WHERE id = ?
    `).get(userId);
        if (!row)
            return;
        await enqueuSync('users', userId, operation, row);
    }
    catch {
        // Non-blocking: sync queue failure shouldn't interrupt main flow
    }
}
async function enqueuSync(table, recordId, operation, payload) {
    try {
        const db = (0, database_1.getDb)();
        if (table === 'stocks' && operation !== 'DELETE' && !payload._base_stock) {
            const baseline = db.prepare('SELECT quantity, damaged_qty FROM sync_stock_baselines WHERE record_id=?').get(recordId);
            if (baseline)
                payload = { ...payload, _base_stock: baseline };
        }
        const existing = db.prepare(`
      SELECT id, operation, payload, status FROM sync_queue
      WHERE table_name = ? AND record_id = ? AND status IN ('pending','processing','failed')
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(table, recordId);
        // Preserve an unsent create and all fields when an offline edit coalesces.
        // A processing event is immutable: its acknowledgement must not consume a newer edit.
        if (existing) {
            payload = { ...JSON.parse(existing.payload), ...payload };
            if (existing.operation === 'INSERT' && operation !== 'DELETE')
                operation = 'INSERT';
        }
        if (existing && existing.status !== 'processing') {
            db.prepare(`
        UPDATE sync_queue
        SET operation = ?,
            payload = ?,
            status = 'pending',
            attempts = 0,
            failure_cycles = 0,
            next_retry_at = NULL,
            last_error = NULL
        WHERE id = ?
      `).run(operation, JSON.stringify(payload), existing.id);
            wakeSyncService();
            return;
        }
        db.prepare(`
      INSERT INTO sync_queue (id, table_name, record_id, operation, payload)
      VALUES (?, ?, ?, ?, ?)
    `).run((0, crypto_1.randomUUID)(), table, recordId, operation, JSON.stringify(payload));
        wakeSyncService();
    }
    catch (error) {
        console.error('[SyncQueue] Failed to persist change', { table, recordId, operation, error });
        throw error;
    }
}
// Variant sync (mobile app prerequisite): product_variants and
// product_variant_stocks were written locally but never enqueued, so variants
// never reached the cloud. Push the current full rows for a product (or for a
// subset of variants) as INSERT; the backend treats INSERT as an upsert.
async function enqueueProductVariantRows(productId, variantIds) {
    try {
        const db = (0, database_1.getDb)();
        const variants = db.prepare('SELECT * FROM product_variants WHERE product_id = ?').all(productId)
            .filter(v => !variantIds || variantIds.includes(String(v.id)));
        for (const v of variants) {
            await enqueuSync('product_variants', String(v.id), 'INSERT', v);
        }
        const stocks = db.prepare('SELECT * FROM product_variant_stocks WHERE product_id = ?').all(productId)
            .filter(s => !variantIds || variantIds.includes(String(s.variant_id)));
        for (const s of stocks) {
            await enqueuSync('product_variant_stocks', String(s.id), 'INSERT', s);
        }
    }
    catch {
        // Non-blocking: sync queue failure shouldn't interrupt main flow
    }
}
