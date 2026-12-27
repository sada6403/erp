"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LocalNumberedHolds = void 0;
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
const crypto_1 = require("crypto");
const holdNumber_1 = require("../lib/holdNumber");
/** Numbered local holds use a new sidecar; legacy POS tables stay untouched. */
class LocalNumberedHolds {
    constructor(filename) {
        this.db = new better_sqlite3_1.default(filename);
        const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
        if (tables.length && !tables.some(table => table.name === 'manual_local_holds')) {
            this.db.close();
            throw new Error('Not a numbered-hold sidecar database');
        }
        this.db.pragma('journal_mode = WAL');
        this.db.pragma('synchronous = FULL');
        this.db.exec(`CREATE TABLE IF NOT EXISTS manual_local_holds (
      id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, number TEXT NOT NULL,
      payload TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS manual_local_hold_active ON manual_local_holds(branch_id,number) WHERE state='available';`);
    }
    has(branch, key) {
        return Boolean(this.db.prepare("SELECT id FROM manual_local_holds WHERE branch_id=? AND state='available' AND (id=? OR number=?)").get(branch, key.replace(/^local-manual:/, ''), key));
    }
    create(branch, payload) {
        const number = (0, holdNumber_1.manualHoldNumber)(payload.hold_number);
        if (!Array.isArray(payload.items) || !payload.items.length)
            throw new Error('Cannot hold an empty cart');
        return this.db.transaction(() => {
            if (this.has(branch, number))
                throw new Error('Hold number is already in use; choose another number');
            const id = (0, crypto_1.randomUUID)();
            this.db.prepare("INSERT INTO manual_local_holds VALUES (?,?,?,?,'available',?)").run(id, branch, number, JSON.stringify(payload), new Date().toISOString());
            return { id: `local-manual:${id}`, hold_number: number };
        }).immediate();
    }
    list(branch) {
        return this.db.prepare("SELECT * FROM manual_local_holds WHERE branch_id=? AND state='available' ORDER BY created_at DESC,rowid DESC").all(branch)
            .map(row => { const payload = JSON.parse(String(row.payload)); return { ...payload, id: `local-manual:${row.id}`, hold_number: row.number, source: 'manual-local', item_count: payload.items.length, created_at: row.created_at }; });
    }
    recall(branch, key) {
        return this.db.transaction(() => {
            const row = this.db.prepare("SELECT * FROM manual_local_holds WHERE branch_id=? AND state='available' AND (id=? OR number=?)").get(branch, key.replace(/^local-manual:/, ''), key);
            if (!row)
                throw new Error('Held bill not found');
            this.db.prepare("UPDATE manual_local_holds SET state='consumed' WHERE id=?").run(row.id);
            return JSON.parse(String(row.payload));
        }).immediate();
    }
    close() { this.db.close(); }
}
exports.LocalNumberedHolds = LocalNumberedHolds;
