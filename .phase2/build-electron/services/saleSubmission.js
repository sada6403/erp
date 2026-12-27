"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.initializeSaleSubmissions = initializeSaleSubmissions;
exports.saleSubmissionIdentity = saleSubmissionIdentity;
exports.replaySaleSubmission = replaySaleSubmission;
exports.recordSaleSubmission = recordSaleSubmission;
const crypto_1 = require("crypto");
/** Local transport receipts are not cloud balance snapshots. Retain them for
 * the lifetime of the accepted sale, including after outbox acknowledgement. */
function initializeSaleSubmissions(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_sale_submissions (
    id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, actor_id TEXT NOT NULL,
    request_hash TEXT NOT NULL, response TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}
function canonical(value) {
    if (Array.isArray(value))
        return value.map(item => canonical(item));
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).filter(([key, item]) => key !== 'request_id' && item !== undefined)
            .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
    return value;
}
function saleSubmissionIdentity(payload, branchId, actorId) {
    if (payload.request_id == null)
        return undefined; // Legacy callers remain compatible.
    const id = String(payload.request_id).trim().toLowerCase();
    if (!/^[a-z0-9_-]{8,36}$/.test(id))
        throw new Error('Invalid sale request ID');
    const hash = (0, crypto_1.createHash)('sha256').update(JSON.stringify(canonical({ ...payload, branch_id: branchId }))).digest('hex');
    return { id, branchId, actorId, hash };
}
function replaySaleSubmission(db, identity) {
    const row = db.prepare('SELECT * FROM local_sale_submissions WHERE id=?').get(identity.id);
    if (!row)
        return undefined;
    if (row.branch_id !== identity.branchId || row.actor_id !== identity.actorId || row.request_hash !== identity.hash) {
        throw new Error('Sale request ID was reused with different content or ownership');
    }
    return JSON.parse(row.response);
}
function recordSaleSubmission(db, identity, response) {
    if (!db.inTransaction)
        throw new Error('Sale receipt must commit inside the business transaction');
    db.prepare('INSERT INTO local_sale_submissions(id,branch_id,actor_id,request_hash,response) VALUES(?,?,?,?,?)')
        .run(identity.id, identity.branchId, identity.actorId, identity.hash, JSON.stringify(response));
}
