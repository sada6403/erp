"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveProductSku = resolveProductSku;
function resolveProductSku(db, id, sku, barcode) {
    const rawSku = String(sku || '').trim(), scanned = String(barcode || '').trim();
    // Imported placeholders are not deliberate product codes. Once a barcode
    // is supplied, promote it to SKU while preserving genuine custom SKUs.
    const entered = scanned && /^(NO-SKU-|PENDING-)/i.test(rawSku) ? '' : rawSku;
    const generated = !entered && !scanned;
    let candidate = entered || scanned || `NO-SKU-${id.slice(0, 8).toUpperCase()}`;
    const conflict = (value) => db.prepare('SELECT id,name,is_active FROM products WHERE LOWER(TRIM(sku))=LOWER(?) AND id<>? LIMIT 1').get(value, id);
    let owner = conflict(candidate);
    if (owner && generated) {
        candidate = `NO-SKU-${id.toUpperCase()}`;
        owner = conflict(candidate);
    }
    if (owner)
        throw new Error(`SKU "${candidate}" is already used by "${owner.name}"${owner.is_active ? '' : ' (inactive product)'}. Edit the existing product or use a different SKU.`);
    return candidate;
}
