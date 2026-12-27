"use strict";
// Pure helpers for the App Access feature (no electron imports so they are unit-testable).
Object.defineProperty(exports, "__esModule", { value: true });
exports.PendingChatStore = exports.PENDING_TTL_MS = void 0;
exports.normalizePhone = normalizePhone;
exports.isSafeWhatsAppUrl = isSafeWhatsAppUrl;
exports.matchAppUser = matchAppUser;
/** Mirrors backend/lib/app/security.ts normalizePhone: Sri Lankan mobile -> 07XXXXXXXX or null. */
function normalizePhone(raw) {
    let d = String(raw ?? '').replace(/[^\d+]/g, '');
    d = d.replace(/^\+/, '');
    if (d.startsWith('0094'))
        d = d.slice(4);
    else if (d.startsWith('94') && d.length === 11)
        d = d.slice(2);
    if (d.length === 9)
        d = '0' + d;
    return /^07\d{8}$/.test(d) ? d : null;
}
/** Only https://wa.me/<digits>?text=... may be handed to the OS shell. */
function isSafeWhatsAppUrl(raw) {
    try {
        const u = new URL(String(raw));
        return u.protocol === 'https:' && u.hostname === 'wa.me' && u.username === '' && u.password === '' && u.port === ''
            && /^\/\d{8,15}$/.test(u.pathname);
    }
    catch {
        return false;
    }
}
/** Find the app account that belongs to a local candidate (agent by code, customer by phone). */
function matchAppUser(users, cand) {
    if (cand.kind === 'agent') {
        const code = String(cand.code || '').trim().toUpperCase();
        if (!code)
            return null;
        return users.find(u => u.agent_code && u.agent_code.toUpperCase() === code) || null;
    }
    const phone = normalizePhone(cand.phone);
    if (!phone)
        return null;
    return users.find(u => !u.agent_code && normalizePhone(u.phone) === phone)
        || users.find(u => normalizePhone(u.phone) === phone) || null;
}
exports.PENDING_TTL_MS = 30 * 60 * 1000;
/**
 * Holds click-to-chat URLs (which embed a temporary password) in main-process memory only.
 * The renderer receives an opaque dispatch id, never the password or the URL.
 */
class PendingChatStore {
    constructor(now = Date.now) {
        this.now = now;
        this.map = new Map();
    }
    put(id, url) {
        this.sweep();
        this.map.set(id, { url, at: this.now() });
    }
    /** One-shot: returns the URL and forgets it. */
    take(id) {
        this.sweep();
        const v = this.map.get(id);
        if (!v)
            return null;
        this.map.delete(id);
        return v.url;
    }
    size() { this.sweep(); return this.map.size; }
    sweep() {
        const t = this.now();
        for (const [k, v] of this.map)
            if (t - v.at > exports.PENDING_TTL_MS)
                this.map.delete(k);
    }
}
exports.PendingChatStore = PendingChatStore;
