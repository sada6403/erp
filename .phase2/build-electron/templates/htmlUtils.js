"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.esc = esc;
// Shared HTML-escaping helper used by every relocated print template
// (byte-identical to the original ipc/printer.ts implementation).
function esc(s) {
    if (!s)
        return '';
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
