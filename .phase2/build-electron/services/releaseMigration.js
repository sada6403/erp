"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.migrateRelease210 = migrateRelease210;
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const loginIdentity_1 = require("./loginIdentity");
async function migrateRelease210(db, directory, sql) {
    const table = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
    if (table('release_migration_receipts') && db.prepare("SELECT 1 FROM release_migration_receipts WHERE version='2.10.0'").get())
        return;
    const conflicts = db.prepare('SELECT LOWER(TRIM(email)) email,COUNT(*) n FROM users GROUP BY LOWER(TRIM(email)) HAVING COUNT(*)>1').all();
    if (conflicts.length)
        throw new Error('Case-insensitive duplicate emails require admin review before upgrading; no users were changed');
    fs_1.default.mkdirSync(directory, { recursive: true });
    const backup = path_1.default.join(directory, `pre-2.10-${(0, crypto_1.randomUUID)()}.db`);
    await db.backup(backup);
    const copy = new better_sqlite3_1.default(backup, { readonly: true, fileMustExist: true });
    try {
        if (copy.pragma('integrity_check', { simple: true }) !== 'ok')
            throw new Error('Release backup failed integrity verification');
    }
    finally {
        copy.close();
    }
    db.transaction(() => {
        const add = (table, name, definition) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === name))
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`); };
        add('users', 'login_id', 'TEXT');
        add('users', 'login_id_generated', 'INTEGER NOT NULL DEFAULT 1');
        (0, loginIdentity_1.backfillLoginIds)(db);
        db.exec(sql);
        if (table('product_batches')) {
            add('product_batches', 'batch_identity_id', 'TEXT REFERENCES product_batch_identities(id)');
            add('product_batches', 'batch_entry_mode', "TEXT NOT NULL DEFAULT 'new'");
            add('product_batches', 'batch_warning_ack', 'INTEGER NOT NULL DEFAULT 0');
            const rows = db.prepare("SELECT * FROM product_batches WHERE TRIM(COALESCE(batch_number,''))!='' ORDER BY created_at,id").all();
            for (const row of rows) {
                const no = String(row.batch_number).normalize('NFC').trim(), expiry = String(row.expiry_date || '');
                const id = (0, crypto_1.createHash)('sha256').update(JSON.stringify([row.product_id, no, expiry])).digest('hex').slice(0, 32), now = new Date().toISOString();
                const old = db.prepare('SELECT mfg_date FROM product_batch_identities WHERE id=?').get(id);
                db.prepare('INSERT OR IGNORE INTO product_batch_identities(id,product_id,batch_no,expiry_date,mfg_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id, row.product_id, no, expiry, row.mfg_date || null, now, now);
                if (old && String(old.mfg_date || '') !== String(row.mfg_date || ''))
                    db.prepare('UPDATE product_batch_identities SET needs_review=1 WHERE id=?').run(id);
                db.prepare('UPDATE product_batches SET batch_identity_id=? WHERE id=?').run(id, row.id);
            }
        }
        if (table('purchase_items'))
            add('purchase_items', 'mfg_date', 'TEXT');
        db.prepare("INSERT INTO release_migration_receipts VALUES('2.10.0',?,?)").run(backup, new Date().toISOString());
    }).immediate();
    return backup;
}
