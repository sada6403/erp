"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeLogin = void 0;
exports.validateLoginId = validateLoginId;
exports.suggestLoginId = suggestLoginId;
const normalizeLogin = (value) => String(value ?? '').normalize('NFC').trim().toLowerCase();
exports.normalizeLogin = normalizeLogin;
function validateLoginId(value) {
    const id = (0, exports.normalizeLogin)(value);
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id))
        throw new Error('User ID: use 2–64 letters, numbers, dots, underscores or hyphens');
    return id;
}
function suggestLoginId(email, used = new Set()) {
    let base = (0, exports.normalizeLogin)(email).split('@')[0].replace(/[^a-z0-9._-]/g, '').replace(/^[^a-z0-9]+/, '').slice(0, 48) || 'user';
    if (base.length < 2)
        base += 'user';
    let id = base, n = 1;
    while (used.has(id))
        id = base + ++n;
    return id;
}
