"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reconcileIncomingProduct = reconcileIncomingProduct;
/** A matching code is not proof that two products represent the same stock.
 * Throw into SyncService's existing durable pull-quarantine boundary. Resolving
 * identity requires an explicit reviewed mapping, never automatic history edits.
 */
function reconcileIncomingProduct(db, incomingProductId, incomingSku) {
    const sku = String(incomingSku || '').trim();
    if (!incomingProductId || !sku)
        return;
    const conflict = db.prepare('SELECT id FROM products WHERE UPPER(TRIM(sku))=UPPER(TRIM(?)) AND id<>? LIMIT 1')
        .get(sku, incomingProductId);
    if (conflict)
        throw new Error('Product identity conflict: SKU belongs to local product ' + conflict.id + '; review the quarantined cloud product ' + incomingProductId + ' before merging');
}
