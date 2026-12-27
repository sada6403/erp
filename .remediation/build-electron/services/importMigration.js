"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.importsInstalled = importsInstalled;
exports.migrateImports = migrateImports;
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
const crypto_1 = require("crypto");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const pending = new WeakMap();
function importsInstalled(db) { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='import_jobs'").get()); }
function migrateImports(db, backupDir, sql, direction = 'up') {
    if (pending.has(db))
        return pending.get(db);
    const task = (async () => {
        if (db.inTransaction)
            throw new Error('Import migration cannot run during a transaction');
        const exists = importsInstalled(db);
        if (direction === 'up' && exists || direction === 'down' && !exists)
            return undefined;
        if (direction === 'down')
            for (const table of ['import_jobs', 'import_job_rows', 'import_mapping_templates'])
                if (db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n)
                    throw new Error('Disable bulk import instead; populated import history cannot be dropped');
        fs_1.default.mkdirSync(backupDir, { recursive: true });
        const backup = path_1.default.join(backupDir, `pre-imports-${direction}-${(0, crypto_1.randomUUID)()}.db`);
        await db.backup(backup);
        const copy = new better_sqlite3_1.default(backup, { readonly: true, fileMustExist: true });
        try {
            if (copy.pragma('integrity_check', { simple: true }) !== 'ok')
                throw new Error('Import backup verification failed');
        }
        finally {
            copy.close();
        }
        db.transaction(() => db.exec(sql)).immediate();
        return backup;
    })();
    pending.set(db, task);
    void task.finally(() => pending.delete(db)).catch(() => { });
    return task;
}
