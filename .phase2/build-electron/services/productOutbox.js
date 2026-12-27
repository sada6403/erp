"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.queueProductChanges = queueProductChanges;
const inventoryOutbox_1 = require("./inventoryOutbox");
function queueProductChanges(db, id, branchId, operation, includeStock, editRequestId) {
    const product = db.prepare('SELECT * FROM products WHERE id=?').get(id);
    (0, inventoryOutbox_1.queueInventoryRecord)(db, 'products', product, operation);
    for (const row of db.prepare('SELECT * FROM product_variants WHERE product_id=?').all(id))
        (0, inventoryOutbox_1.queueInventoryRecord)(db, 'product_variants', row, 'INSERT');
    if (includeStock) {
        for (const row of db.prepare('SELECT * FROM product_variant_stocks WHERE product_id=? AND branch_id=?').all(id, branchId))
            (0, inventoryOutbox_1.queueInventoryRecord)(db, 'product_variant_stocks', row, 'INSERT');
        for (const row of db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=?').all(id, branchId))
            (0, inventoryOutbox_1.queueInventoryRecord)(db, 'stocks', row, 'UPDATE');
    }
    if (editRequestId)
        (0, inventoryOutbox_1.queueInventoryRecord)(db, 'edit_requests', db.prepare('SELECT * FROM edit_requests WHERE id=?').get(editRequestId), 'UPDATE');
}
