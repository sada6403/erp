"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.syncStockRow = syncStockRow;
exports.syncCustomerRow = syncCustomerRow;
const syncQueue_1 = require("./syncQueue");
// Every stock-mutating flow (sales, transfers, purchases, counts, returns,
// imports) already writes to the local `stocks` table and logs a
// `stock_movements` audit row, but historically only the audit row was ever
// pushed to the cloud — not the resulting quantity itself. Call this right
// after any `stocks.quantity` write so the row's current truth actually syncs.
async function syncStockRow(db, productId, branchId, warehouseId = null) {
    const row = db.prepare(`
    SELECT * FROM stocks WHERE product_id = ? AND branch_id = ? AND warehouse_id IS ?
  `).get(productId, branchId, warehouseId);
    if (row)
        await (0, syncQueue_1.enqueuSync)('stocks', String(row.id), 'UPDATE', row);
}
// Same idea for customers.outstanding_due, which several invoice flows
// mutate directly without ever enqueuing the customer row for sync.
async function syncCustomerRow(db, customerId) {
    const row = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(customerId);
    if (row)
        await (0, syncQueue_1.enqueuSync)('customers', String(row.id), 'UPDATE', row);
}
