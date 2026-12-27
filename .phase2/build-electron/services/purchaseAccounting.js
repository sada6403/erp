"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.applyPurchaseBalance = applyPurchaseBalance;
exports.allocateSupplierPayment = allocateSupplierPayment;
const purchaseMath_1 = require("../lib/purchaseMath");
const inventoryOutbox_1 = require("./inventoryOutbox");
/** Called inside the receipt transaction. Draft orders create no supplier debt. */
function applyPurchaseBalance(db, purchaseId, persistOutbox = true, forceInvoice = false) {
    const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(purchaseId);
    if (!po)
        throw new Error('Purchase not found');
    // Compatibility with pre-upgrade databases is read-only until migrated.
    if (po.outstanding_amount === undefined)
        return;
    const received = db.prepare('SELECT 1 FROM purchase_items WHERE po_id=? AND received_qty>0 LIMIT 1').get(purchaseId);
    if (!received && po.status !== 'RECEIVED' && !forceInvoice)
        return;
    const total = Number(po.total_amount), paid = Number(po.paid_amount || 0);
    if (!Number.isFinite(total) || total < 0 || !Number.isFinite(paid) || paid < 0 || paid > total)
        throw new Error('Invalid purchase payment balance');
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id=?').get(po.supplier_id);
    const cancelledValue = po.status === 'CANCELLED' ? Number(db.prepare('SELECT COALESCE(SUM(received_qty*unit_cost),0) value FROM purchase_items WHERE po_id=?').get(purchaseId).value) : total;
    const liability = (0, purchaseMath_1.purchaseMoney)(Math.max(0, cancelledValue - Number(po.returned_amount || 0)));
    const refund = (0, purchaseMath_1.purchaseMoney)(Math.max(0, paid - liability));
    const credit = (0, purchaseMath_1.purchaseMoney)(Number(supplier.credit_balance || 0) + Number(po.applied_supplier_credit || 0) + refund - Number(po.refund_credit_amount || 0));
    if (credit < 0)
        throw new Error('Supplier credit was used by a later purchase; reconcile the credit before reducing this payment');
    const applied = (0, purchaseMath_1.purchaseMoney)(Math.min(credit, Math.max(0, liability - paid)));
    const outstanding = (0, purchaseMath_1.purchaseMoney)(Math.max(0, liability - paid - applied)), delta = (0, purchaseMath_1.purchaseMoney)(outstanding - Number(po.outstanding_amount || 0));
    db.prepare("UPDATE purchase_orders SET outstanding_amount=?,payment_status=?,applied_supplier_credit=?,refund_credit_amount=?,updated_at=datetime('now') WHERE id=?").run(outstanding, outstanding === 0 ? 'paid' : paid > 0 || applied > 0 ? 'partial' : 'unpaid', applied, refund, purchaseId);
    db.prepare('UPDATE suppliers SET credit_balance=? WHERE id=?').run((0, purchaseMath_1.purchaseMoney)(credit - applied), po.supplier_id);
    db.prepare("UPDATE suppliers SET due_balance=ROUND(MAX(0,COALESCE(due_balance,0)+?),2),updated_at=datetime('now') WHERE id=?").run(delta, po.supplier_id);
    if (persistOutbox)
        (0, inventoryOutbox_1.queueInventoryRecord)(db, 'suppliers', db.prepare('SELECT * FROM suppliers WHERE id=?').get(po.supplier_id), 'UPDATE');
}
/** Allocate the existing supplier-payment flow FIFO without deducting its balance twice. */
function allocateSupplierPayment(db, supplierId, amount) {
    if (!Number.isFinite(amount) || amount <= 0)
        throw new Error('Invalid supplier payment');
    let remaining = (0, purchaseMath_1.purchaseMoney)(amount);
    const purchases = db.prepare("SELECT * FROM purchase_orders WHERE supplier_id=? AND outstanding_amount>0 ORDER BY COALESCE(purchase_date,created_at),created_at,id").all(supplierId);
    for (const po of purchases) {
        if (remaining <= 0)
            break;
        const applied = (0, purchaseMath_1.purchaseMoney)(Math.min(remaining, Number(po.outstanding_amount))), outstanding = (0, purchaseMath_1.purchaseMoney)(Number(po.outstanding_amount) - applied);
        db.prepare("UPDATE purchase_orders SET paid_amount=ROUND(paid_amount+?,2),outstanding_amount=?,payment_status=?,updated_at=datetime('now') WHERE id=?").run(applied, outstanding, outstanding === 0 ? 'paid' : 'partial', po.id);
        (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_orders', db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(po.id), 'UPDATE');
        remaining = (0, purchaseMath_1.purchaseMoney)(remaining - applied);
    }
    return { allocated: (0, purchaseMath_1.purchaseMoney)(amount - remaining), legacy_balance_payment: remaining };
}
