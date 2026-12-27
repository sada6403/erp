"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.titleCase = titleCase;
exports.normalizeCategoryPath = normalizeCategoryPath;
exports.sanitizeCode = sanitizeCode;
exports.categoryCodeFromName = categoryCodeFromName;
exports.brandCodeFromName = brandCodeFromName;
exports.nextSkuSequence = nextSkuSequence;
exports.buildSku = buildSku;
function clean(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}
function titleCase(value) {
    return clean(value)
        .split(' ')
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
        .join(' ');
}
function normalizeCategoryPath(value) {
    return clean(value)
        .split('>')
        .map(titleCase)
        .filter(Boolean)
        .join(' > ');
}
function sanitizeCode(value, fallback = 'X') {
    const text = clean(value).toUpperCase().replace(/[^A-Z0-9]+/g, '');
    return text || fallback;
}
function categoryCodeFromName(name) {
    const cleanName = titleCase(name);
    if (!cleanName)
        return 'CAT';
    const tokens = cleanName.split(' ').filter(Boolean);
    if (!tokens.length)
        return 'CAT';
    const code = tokens.map(t => t[0]).join('').slice(0, 3);
    return sanitizeCode(code, 'CAT').slice(0, 3).padEnd(3, 'X');
}
function brandCodeFromName(name) {
    const cleanName = titleCase(name);
    if (!cleanName)
        return 'GEN';
    const tokens = cleanName.split(' ').filter(Boolean);
    if (!tokens.length)
        return 'GEN';
    const code = tokens.map(t => t[0]).join('').slice(0, 3);
    return sanitizeCode(code, 'GEN').slice(0, 3).padEnd(3, 'X');
}
function nextSkuSequence(db, brandCode, categoryCode) {
    const prefix = `${brandCode}-${categoryCode}-`;
    const rows = db.prepare(`
    SELECT sku FROM products
    WHERE sku LIKE ?
  `).all(`${prefix}%`);
    let max = 0;
    for (const row of rows) {
        const match = String(row.sku || '').match(/-(\d{3,})$/);
        if (match)
            max = Math.max(max, Number(match[1]) || 0);
    }
    return String(max + 1).padStart(3, '0');
}
function buildSku(db, brand, categoryName, existingSku) {
    const sku = clean(existingSku);
    if (sku)
        return sku;
    const brandCode = brandCodeFromName(brand);
    const categoryCode = categoryCodeFromName(categoryName);
    const sequence = nextSkuSequence(db, brandCode, categoryCode);
    return `${brandCode}-${categoryCode}-${sequence}`;
}
