"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BranchStockAuthority = void 0;
const crypto_1 = require("crypto");
const store_1 = require("./store");
function ordered(value) {
    if (Array.isArray(value))
        return value.map(ordered);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value)
            .filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, ordered(v)]));
    return value;
}
const hash = (value) => (0, crypto_1.createHash)('sha256').update(JSON.stringify(ordered(value))).digest('hex');
function units(value) {
    const scaled = value * 1e6, result = Math.round(scaled);
    if (!Number.isFinite(value) || value <= 0 || !Number.isSafeInteger(result) || result <= 0 || Math.abs(scaled - result) > 0.001) {
        throw new store_1.HubError('Quantity must be positive with at most six decimal places');
    }
    return result;
}
const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
/** Additive, isolated authority ledger. Not enabled by the legacy hub routes or
 * cashier yet: those must migrate through the pending-intent recovery protocol.
 * Bootstrap is an operator-only API, never a terminal-supplied stock snapshot. */
class BranchStockAuthority {
    constructor(store, now = () => new Date()) {
        this.store = store;
        this.now = now;
        store.db.exec(`
      CREATE TABLE IF NOT EXISTS authority_inventory_state (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), opening_hash TEXT, version INTEGER NOT NULL DEFAULT 0);
      INSERT OR IGNORE INTO authority_inventory_state(singleton) VALUES(1);
      CREATE TABLE IF NOT EXISTS authority_inventory_batches (
        receipt_sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        product_id TEXT NOT NULL, variant_id TEXT NOT NULL DEFAULT '',
        remaining_units INTEGER NOT NULL CHECK(remaining_units>=0),
        received_date TEXT NOT NULL, expiry_date TEXT, metadata TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS authority_batch_selection ON authority_inventory_batches(product_id,variant_id,expiry_date,received_date,receipt_sequence);
      CREATE TABLE IF NOT EXISTS authority_sale_receipts (
        operation_id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, request_hash TEXT NOT NULL, response TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS authority_inventory_events (
        version INTEGER PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE,
        terminal_id TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS authority_inventory_outbox (
        version INTEGER PRIMARY KEY REFERENCES authority_inventory_events(version),
        acknowledged_at TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT);
    `);
    }
    initializeOpening(batches) {
        if (!Array.isArray(batches) || !batches.length)
            throw new store_1.HubError('Reviewed opening batches are required');
        const fingerprint = hash(batches);
        return this.store.db.transaction(() => {
            const state = this.store.db.prepare('SELECT opening_hash FROM authority_inventory_state WHERE singleton=1').get();
            if (state.opening_hash) {
                if (state.opening_hash !== fingerprint)
                    throw new store_1.HubError('Authority already has a different opening baseline', 409);
                return;
            }
            const insert = this.store.db.prepare('INSERT INTO authority_inventory_batches(id,product_id,variant_id,remaining_units,received_date,expiry_date,metadata) VALUES(?,?,?,?,?,?,?)');
            for (const batch of batches) {
                if (!batch.id || !batch.product_id || !validDate(batch.received_date) ||
                    (batch.expiry_date != null && !validDate(batch.expiry_date)) ||
                    (batch.manufacturing_date != null && !validDate(batch.manufacturing_date)) ||
                    (batch.unit_cost !== null && (!Number.isFinite(batch.unit_cost) || batch.unit_cost < 0)))
                    throw new store_1.HubError('Invalid opening batch identity, date or cost');
                insert.run(batch.id, batch.product_id, batch.variant_id || '', units(batch.quantity), batch.received_date, batch.expiry_date || null, JSON.stringify(batch));
            }
            this.store.db.prepare('UPDATE authority_inventory_state SET opening_hash=? WHERE singleton=1').run(fingerprint);
        }).immediate();
    }
    acceptSale(terminalId, sale) {
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(terminalId) || !/^[a-z0-9_-]{8,36}$/.test(sale?.operation_id || '') ||
            !Array.isArray(sale.items) || !sale.items.length || sale.items.length > 500 || !sale.invoice || typeof sale.invoice !== 'object' || Array.isArray(sale.invoice))
            throw new store_1.HubError('Invalid authority sale');
        const fingerprint = hash(sale);
        return this.store.db.transaction(() => {
            const replay = this.store.db.prepare('SELECT terminal_id,request_hash,response FROM authority_sale_receipts WHERE operation_id=?').get(sale.operation_id);
            if (replay) {
                if (replay.terminal_id !== terminalId || replay.request_hash !== fingerprint)
                    throw new store_1.HubError('Sale identity reused with different ownership or content', 409);
                return JSON.parse(replay.response);
            }
            const state = this.store.db.prepare('SELECT opening_hash,version FROM authority_inventory_state WHERE singleton=1').get();
            if (!state.opening_hash)
                throw new store_1.HubError('Authority opening reconciliation is required', 409);
            const requirements = new Map();
            for (const item of sale.items) {
                if (typeof item.product_id !== 'string' || !item.product_id || (item.variant_id != null && typeof item.variant_id !== 'string'))
                    throw new store_1.HubError('Invalid sale product identity');
                const key = JSON.stringify([item.product_id, item.variant_id || '']);
                const count = (requirements.get(key)?.units || 0) + units(item.quantity);
                if (!Number.isSafeInteger(count))
                    throw new store_1.HubError('Sale quantity exceeds safe range');
                requirements.set(key, { product_id: item.product_id, variant_id: item.variant_id || '', units: count });
            }
            const allocations = [];
            const today = (0, store_1.businessDay)(this.now(), this.store.timezone);
            for (const item of requirements.values()) {
                const batches = this.store.db.prepare(`SELECT id,remaining_units,metadata FROM authority_inventory_batches
          WHERE product_id=? AND variant_id=? AND remaining_units>0 AND (expiry_date IS NULL OR expiry_date>=?)
          ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END,expiry_date,received_date,receipt_sequence`).all(item.product_id, item.variant_id, today);
                let needed = item.units;
                for (const batch of batches) {
                    const allocated = Math.min(needed, batch.remaining_units);
                    const changed = this.store.db.prepare('UPDATE authority_inventory_batches SET remaining_units=remaining_units-? WHERE id=? AND remaining_units>=?').run(allocated, batch.id, allocated);
                    if (changed.changes !== 1)
                        throw new store_1.HubError('Batch availability changed', 409);
                    allocations.push({ batch_id: batch.id, product_id: item.product_id, variant_id: item.variant_id, quantity: allocated / 1e6, metadata: JSON.parse(batch.metadata) });
                    needed -= allocated;
                    if (!needed)
                        break;
                }
                if (needed)
                    throw new store_1.HubError('Insufficient authoritative branch stock', 409);
            }
            const receipt = { operation_id: sale.operation_id, terminal_id: terminalId, branch_id: this.store.branchId, version: state.version + 1, allocations };
            this.store.db.prepare('INSERT INTO authority_sale_receipts VALUES(?,?,?,?)').run(sale.operation_id, terminalId, fingerprint, JSON.stringify(receipt));
            this.store.db.prepare('INSERT INTO authority_inventory_events VALUES(?,?,?,?,?)').run(receipt.version, sale.operation_id, terminalId, JSON.stringify({ sale, receipt }), this.now().toISOString());
            this.store.db.prepare('INSERT INTO authority_inventory_outbox(version) VALUES(?)').run(receipt.version);
            this.store.db.prepare('UPDATE authority_inventory_state SET version=? WHERE singleton=1').run(receipt.version);
            return receipt;
        }).immediate();
    }
    changes(after) {
        if (!Number.isSafeInteger(after) || after < 0)
            throw new store_1.HubError('Invalid authority cursor');
        return this.store.db.prepare('SELECT * FROM authority_inventory_events WHERE version>? ORDER BY version LIMIT 500').all(after);
    }
}
exports.BranchStockAuthority = BranchStockAuthority;
