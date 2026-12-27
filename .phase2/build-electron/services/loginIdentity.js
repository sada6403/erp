"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.hasLoginIds = hasLoginIds;
exports.allocateLoginId = allocateLoginId;
exports.backfillLoginIds = backfillLoginIds;
const loginIdentity_1 = require("../lib/loginIdentity");
function hasLoginIds(db) { return db.prepare('PRAGMA table_info(users)').all().some(row => row.name === 'login_id'); }
function allocateLoginId(db, value, email, id) {
    if (!hasLoginIds(db))
        throw new Error('Install the User ID migration before editing login accounts');
    const requested = String(value ?? '').trim();
    const used = new Set(db.prepare('SELECT login_id FROM users WHERE id!=?').all(id || '').map(row => (0, loginIdentity_1.normalizeLogin)(row.login_id)));
    const loginId = requested ? (0, loginIdentity_1.validateLoginId)(requested) : (0, loginIdentity_1.suggestLoginId)(email, used);
    if (used.has(loginId))
        throw new Error('Indha User ID already irukku — this User ID is already in use');
    return loginId;
}
function backfillLoginIds(db) {
    const rows = db.prepare('SELECT id,email,login_id FROM users ORDER BY LOWER(email),id').all();
    const used = new Set(rows.filter(row => row.login_id).map(row => (0, loginIdentity_1.normalizeLogin)(row.login_id)));
    for (const row of rows)
        if (!row.login_id) {
            const loginId = (0, loginIdentity_1.suggestLoginId)(row.email, used);
            used.add(loginId);
            db.prepare('UPDATE users SET login_id=?,login_id_generated=1 WHERE id=?').run(loginId, row.id);
        }
}
