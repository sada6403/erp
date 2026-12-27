"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.queueSaleChanges = queueSaleChanges;
const inventoryOutbox_1 = require("./inventoryOutbox");
/** Caller owns the business transaction; delivery remains outside it. */
function queueSaleChanges(db, changes, stockProducts, branchId) {
    for (const change of changes)
        (0, inventoryOutbox_1.queueInventoryRecord)(db, change.table, change.row, change.op);
    for (const productId of new Set(stockProducts)) {
        const rows = db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=?').all(productId, branchId);
        for (const row of rows)
            (0, inventoryOutbox_1.queueInventoryRecord)(db, 'stocks', row, 'UPDATE');
    }
}
