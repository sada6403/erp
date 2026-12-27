"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ImportEffects = exports.stableImportRow = void 0;
const crypto_1 = require("crypto");
const TABLES = new Set(['products', 'categories', 'suppliers', 'stocks', 'product_batches', 'stock_movements', 'purchase_orders', 'purchase_items', 'purchase_attachments', 'product_search_keywords']);
const stableImportRow = (row) => row ? JSON.stringify(Object.keys(row).filter(key => !['updated_at', 'synced_at'].includes(key)).sort().map(key => [key, row[key]])) : 'null';
exports.stableImportRow = stableImportRow;
class ImportEffects {
    dependOnPurchase(id) { this.purchaseIds.add(id); }
    constructor(db) {
        this.db = db;
        this.effects = new Map();
        this.queued = new Map();
        this.purchaseIds = new Set();
    }
    row(table, id) { if (!TABLES.has(table))
        throw new Error('Unsupported import write target'); return this.db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id); }
    capture(table, id, before) { const key = table + ':' + id; const previous = this.effects.get(key), after = this.row(table, id) || null; this.effects.set(key, { table, id, before: previous ? previous.before : before, after, ...(table === 'stocks' && after ? { movementGuard: this.movementGuard(after.product_id) } : {}) }); }
    movementGuard(productId) { return JSON.stringify(this.db.prepare("SELECT COUNT(*) n,COALESCE(MAX(rowid),0) latest,COALESCE(SUM(quantity),0) quantity,COALESCE(SUM(CASE WHEN status='VOID' THEN 1 ELSE 0 END),0) voids FROM stock_movements WHERE product_id=?").get(productId)); }
    put(table, id, values) {
        const before = this.row(table, id) || null;
        const columns = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
        const data = Object.fromEntries(Object.entries(values).filter(([key, value]) => columns.has(key) && value !== undefined && !['id', 'created_at', 'synced_at'].includes(key)));
        if (columns.has('updated_at'))
            data.updated_at = new Date().toISOString();
        if (before) {
            if (Object.keys(data).length)
                this.db.prepare(`UPDATE ${table} SET ${Object.keys(data).map(key => `"${key}"=@${key}`).join(',')} WHERE id=@id`).run({ ...data, id });
        }
        else {
            const row = { id, ...data };
            this.db.prepare(`INSERT INTO ${table} (${Object.keys(row).map(key => '"' + key + '"').join(',')}) VALUES (${Object.keys(row).map(key => '@' + key).join(',')})`).run(row);
        }
        this.capture(table, id, before);
        return this.row(table, id);
    }
    observe(tables, write) {
        const before = new Map();
        for (const [table, read] of Object.entries(tables))
            for (const row of read())
                before.set(table + ':' + row.id, row);
        write();
        for (const [table, read] of Object.entries(tables))
            for (const row of read()) {
                const prior = before.get(table + ':' + row.id) || null;
                if ((0, exports.stableImportRow)(prior) !== (0, exports.stableImportRow)(row))
                    this.capture(table, row.id, prior);
            }
    }
    acknowledge(table) { for (const [key, effect] of this.effects)
        if (effect.table === table)
            this.queued.set(key, (0, exports.stableImportRow)(effect.after)); }
    queue(uniqueCodes = true, preserveOrder = false) {
        const order = ['categories', 'suppliers', 'products', 'purchase_orders', 'purchase_items', 'purchase_attachments', 'stocks', 'product_batches', 'stock_movements', 'product_search_keywords'];
        const effects = [...this.effects.values()];
        if (!preserveOrder)
            effects.sort((a, b) => order.indexOf(a.table) - order.indexOf(b.table));
        for (const effect of effects) {
            if (!effect.after)
                continue;
            const key = effect.table + ':' + effect.id, version = (0, exports.stableImportRow)(effect.after);
            if (this.queued.get(key) === version)
                continue;
            if (effect.table === 'product_search_keywords' && !['global', 'branch'].includes(effect.after.scope_type))
                continue;
            const row = effect.table === 'stocks' && effect.before ? { ...effect.after, _base_stock: { quantity: effect.before.quantity, damaged_qty: effect.before.damaged_qty } } : effect.table === 'product_search_keywords' ? { ...effect.after, _enforce_unique_codes: uniqueCodes } : effect.after;
            const payload = this.purchaseIds.size && ['products', 'stocks', 'product_batches', 'stock_movements'].includes(effect.table) ? { ...row, _purchase_ids: [...this.purchaseIds] } : row;
            this.db.prepare('INSERT INTO sync_queue(id,table_name,record_id,operation,payload) VALUES (?,?,?,?,?)').run((0, crypto_1.randomUUID)(), effect.table, effect.id, effect.before ? 'UPDATE' : 'INSERT', JSON.stringify(payload));
            this.queued.set(key, version);
        }
    }
}
exports.ImportEffects = ImportEffects;
