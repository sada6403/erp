"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.keywordTableExists = keywordTableExists;
exports.migrateKeywords = migrateKeywords;
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
function keywordTableExists(db) {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_search_keywords'").get());
}
const running = new WeakMap();
function migrateKeywords(db, backupDirectory, sql, direction = 'up') {
    if (running.has(db))
        return running.get(db);
    const task = (async () => {
        if (db.inTransaction)
            throw new Error('Keyword migration cannot run inside a billing transaction');
        const exists = keywordTableExists(db);
        if ((direction === 'up' && exists) || (direction === 'down' && !exists))
            return undefined;
        if (direction === 'down' && db.prepare('SELECT count(*) AS n FROM product_search_keywords').get().n)
            throw new Error('Disable the feature instead; populated keyword data cannot be dropped');
        fs_1.default.mkdirSync(backupDirectory, { recursive: true });
        const backup = path_1.default.join(backupDirectory, `pre-keywords-${direction}-${(0, crypto_1.randomUUID)()}.db`);
        await db.backup(backup);
        const verify = new better_sqlite3_1.default(backup, { readonly: true, fileMustExist: true });
        try {
            if (verify.pragma('integrity_check', { simple: true }) !== 'ok')
                throw new Error('Keyword migration backup verification failed');
        }
        finally {
            verify.close();
        }
        db.transaction(() => db.exec(sql)).immediate();
        return backup;
    })();
    running.set(db, task);
    void task.finally(() => running.delete(db)).catch(() => { });
    return task;
}
