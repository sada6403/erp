"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deductVariantStock = deductVariantStock;
/** Must run in the caller's invoice transaction, alongside parent stock. */
function deductVariantStock(db, productId, variantId, branchId, quantity) {
    if (!Number.isFinite(quantity) || quantity <= 0)
        throw new Error('Invalid variant quantity');
    const variant = db.prepare('SELECT id FROM product_variants WHERE id=? AND product_id=? AND is_active=1').get(variantId, productId);
    if (!variant)
        throw new Error('Product variant is unavailable');
    const result = db.prepare(`UPDATE product_variant_stocks SET quantity=quantity-?,updated_at=datetime('now')
    WHERE variant_id=? AND product_id=? AND branch_id=? AND quantity-COALESCE(damaged_qty,0)>=?`)
        .run(quantity, variantId, productId, branchId, quantity);
    if (result.changes !== 1)
        throw new Error('Insufficient variant stock');
    return db.prepare('SELECT * FROM product_variant_stocks WHERE variant_id=? AND branch_id=?').get(variantId, branchId);
}
