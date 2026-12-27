"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveSaleReturn = resolveSaleReturn;
const cents = (value) => Math.round(value * 100);
/** Call inside the same SQLite transaction as the return and stock writes. */
function resolveSaleReturn(db, data, caller) {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id=?').get(data.invoice_id);
    if (!invoice?.branch_id)
        throw new Error('Invoice not found');
    const perms = caller.role?.permissions || caller.permissions || {};
    if (!caller.id || (!perms.all && invoice.branch_id !== caller.branch_id))
        throw new Error('Cannot process a return against a bill from another branch');
    if (invoice.status !== 'completed' || invoice.bill_type === 'QUOTATION')
        throw new Error('Only completed sales can be returned');
    if (invoice.locked_at)
        throw new Error('This bill is locked; use the manager adjustment workflow');
    if (invoice.source_order_id || Number(invoice.due_amount) > 0)
        throw new Error('Settle or adjust this order through its original payment workflow before returning it');
    if (!['cash', 'card', 'bank_transfer', 'credit_note', 'exchange'].includes(data.refund_method))
        throw new Error('Invalid refund method');
    if (!String(data.reason || '').trim())
        throw new Error('A return reason is required');
    if (!Array.isArray(data.items) || !data.items.length)
        throw new Error('Select at least one item to return');
    const lines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY id').all(data.invoice_id);
    const lineMap = new Map(lines.map(line => [line.id, line]));
    const requested = new Map();
    for (const item of data.items) {
        const line = lineMap.get(item.invoice_item_id);
        if (!line)
            throw new Error('Every returned item must identify a line belonging to this invoice');
        if (item.product_id !== line.product_id)
            throw new Error('Returned product does not match the original sale line');
        const quantity = Number(item.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity * 1e6 - Math.round(quantity * 1e6)) > 0.00001)
            throw new Error('Enter a positive quantity with at most six decimal places');
        requested.set(line.id, (requested.get(line.id) || 0) + quantity);
    }
    const lineTotal = lines.reduce((sum, line) => sum + Number(line.line_total), 0);
    const refundable = Number(invoice.total_amount) - Number(invoice.delivery_fee || 0);
    if (![lineTotal, refundable].every(Number.isFinite) || lineTotal < 0 || refundable < 0 || refundable > lineTotal + 0.01)
        throw new Error('Invoice totals require accounting reconciliation before refund');
    // Distribute invoice-wide discounts in cents with a cumulative boundary,
    // so all line budgets add up to the original refundable total exactly.
    const budgets = new Map();
    let cumulative = 0, prior = 0;
    for (const line of lines) {
        if (!Number.isFinite(Number(line.line_total)) || Number(line.line_total) < 0)
            throw new Error('Invalid original invoice line amount');
        cumulative += Number(line.line_total);
        const boundary = lineTotal ? cents(refundable * cumulative / lineTotal) : 0;
        budgets.set(line.id, boundary - prior);
        prior = boundary;
    }
    let totalCents = 0;
    const items = [...requested].map(([id, quantity]) => {
        const line = lineMap.get(id);
        const sold = Number(line.quantity);
        const returned = db.prepare(`SELECT COALESCE(SUM(ri.quantity),0) quantity, COALESCE(SUM(ri.quantity*ri.unit_price),0) amount
      FROM return_items ri JOIN returns r ON r.id=ri.return_id WHERE ri.invoice_item_id=? AND r.status!='cancelled'`).get(id);
        const next = Math.round((Number(returned.quantity) + quantity) * 1e6) / 1e6;
        if (!Number.isFinite(sold) || sold <= 0 || next > sold)
            throw new Error('Cannot return more than was sold');
        const amount = Math.round((budgets.get(id) || 0) * next / sold) - cents(Number(returned.amount));
        if (amount < 0)
            throw new Error('Earlier refunds require accounting reconciliation');
        totalCents += amount;
        return { product_id: String(line.product_id), invoice_item_id: String(id), variant_id: line.variant_id || null, quantity, unit_price: amount / 100 / quantity };
    });
    return { invoice, items, total_refund: totalCents / 100 };
}
