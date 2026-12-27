"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withStatementCache = withStatementCache;
const ACTIVE = Symbol('statementCache');
/**
 * Reuses compiled statements for the duration of one synchronous operation.
 * Large receipts run the same few dozen SQL strings for every line; compiling
 * them once instead of per line removes most of the save time. The cache is
 * removed again before returning, so no statement outlives the operation.
 */
function withStatementCache(db, fn) {
    const target = db;
    if (target[ACTIVE])
        return fn();
    const hadOwn = Object.prototype.hasOwnProperty.call(target, 'prepare');
    const original = db.prepare;
    const cache = new Map();
    target[ACTIVE] = true;
    target.prepare = (sql) => {
        let statement = cache.get(sql);
        if (!statement) {
            statement = original.call(db, sql);
            cache.set(sql, statement);
        }
        return statement;
    };
    try {
        return fn();
    }
    finally {
        if (hadOwn)
            target.prepare = original;
        else
            delete target.prepare;
        delete target[ACTIVE];
    }
}
