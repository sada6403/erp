"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.supplierReorderPlan = supplierReorderPlan;
exports.planRow = planRow;
exports.saveSupplierQuotation = saveSupplierQuotation;
exports.confirmQuotationPrices = confirmQuotationPrices;
exports.assertQuotationReady = assertQuotationReady;
exports.quotationWhatsAppText = quotationWhatsAppText;
const purchaseEntry_1 = require("./purchaseEntry");
const inventoryOutbox_1 = require("./inventoryOutbox");
const statementCache_1 = require("./statementCache");
const MEASURED = new Set(['kg', 'g', 'ltr', 'l', 'ml']);
const round = (value, unit) => MEASURED.has(unit.toLowerCase()) ? Math.ceil(value * 1000) / 1000 : Math.ceil(value);
/**
 * Products this supplier provides (explicit mapping or purchase history) with the
 * numbers needed to decide how much to order. Stock/incoming are for one branch.
 */
function supplierReorderPlan(db, input) {
    const salesDays = input.salesDays ?? 30, coverDays = input.coverDays ?? 14;
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id=?').get(input.supplierId);
    if (!supplier)
        throw new Error('Supplier not found');
    const products = db.prepare(`SELECT p.* FROM products p WHERE p.is_active=1 AND (p.supplier_id=? OR p.id IN (
      SELECT pi.product_id FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.po_id WHERE po.supplier_id=? AND po.status!='CANCELLED'))
    ORDER BY p.name`).all(input.supplierId, input.supplierId);
    const rows = products.map(product => planRow(db, product, input.supplierId, input.branchId, salesDays, coverDays, input.excludePurchaseId));
    return { supplier, sales_days: salesDays, cover_days: coverDays, rows };
}
function planRow(db, product, supplierId, branchId, salesDays = 30, coverDays = 14, excludePurchaseId) {
    const unit = String(product.unit || 'pcs');
    const physical = Number(db.prepare(`SELECT COALESCE(SUM(MAX(0,quantity-COALESCE(damaged_qty,0))),0) q FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS NULL`).get(product.id, branchId).q);
    const batches = db.prepare(`SELECT COALESCE(SUM(MAX(0,quantity)),0) total,
    COALESCE(SUM(CASE WHEN expiry_date IS NULL OR date(expiry_date)>=date('now','+5 hours','+30 minutes') THEN MAX(0,quantity) ELSE 0 END),0) saleable
    FROM product_batches WHERE product_id=? AND branch_id=?`).get(product.id, branchId);
    // Preserve unlayered legacy stock while excluding known expired units.
    const stock = Math.min(physical, Number(batches.saleable) + Math.max(0, physical - Number(batches.total)));
    const incoming = db.prepare(`SELECT po.po_number, SUM(MAX(0, pi.quantity-COALESCE(pi.received_qty,0))) q FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.po_id
    WHERE pi.product_id=? AND po.branch_id=? AND po.status IN ('DRAFT','SENT','PARTIAL') AND po.id<>? GROUP BY po.id HAVING q>0`).all(product.id, branchId, excludePurchaseId || '');
    const incomingQuantity = incoming.reduce((sum, row) => sum + Number(row.q), 0);
    const sold = Number(db.prepare(`SELECT COALESCE(SUM(ii.quantity),0) q FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id
    WHERE ii.product_id=? AND i.branch_id=? AND i.status='completed' AND COALESCE(i.bill_type,'RETAIL')<>'QUOTATION'
    AND datetime(i.created_at) >= datetime('now', ?)`).get(product.id, branchId, `-${salesDays} days`).q);
    const last = db.prepare(`SELECT pi.unit_cost FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.po_id
    WHERE pi.product_id=? AND po.supplier_id=? AND po.status IN ('RECEIVED','PARTIAL') AND COALESCE(pi.price_confirmed,1)=1
    ORDER BY COALESCE(po.received_at, po.purchase_date, po.created_at) DESC LIMIT 1`).get(product.id, supplierId);
    const min = Number(product.min_stock_level ?? 0);
    const max = product.max_stock_level == null || Number(product.max_stock_level) <= 0 ? null : Number(product.max_stock_level);
    const daily = sold / salesDays;
    const target = max ?? Math.max(min * 2, min + daily * coverDays, min > 0 ? min + 1 : 0);
    const available = stock + incomingQuantity;
    const needs = stock <= 0 || stock <= min;
    const recommended = needs ? Math.max(0, round(target - available, unit)) : 0;
    const status = stock <= 0 ? 'out' : stock <= min ? 'low' : available <= min ? 'reorder' : 'ok';
    const lastPrice = last ? Number(last.unit_cost) : null;
    return {
        product_id: String(product.id), name: String(product.name), sku: String(product.sku || ''), barcode: String(product.barcode || ''), unit,
        current_stock: stock, min_stock_level: min, max_stock_level: max,
        incoming_quantity: incomingQuantity, incoming_orders: incoming.map(row => row.po_number),
        sold_quantity: sold, sales_days: salesDays,
        last_purchase_price: lastPrice, estimated_cost: lastPrice ?? Number(product.cost_price || 0),
        recommended_quantity: recommended, status,
        auto_selected: status !== 'ok' && recommended > 0,
    };
}
/** Creates or updates a supplier quotation request, stored as a DRAFT purchase order. Stock never changes here. */
function saveSupplierQuotation(db, input) {
    return (0, statementCache_1.withStatementCache)(db, () => db.transaction(() => {
        if (!input.lines.length && !input.requestedItems?.length)
            throw new Error('Add at least one product to the quotation');
        const existing = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(input.id);
        if (existing && (existing.status !== 'DRAFT' || !existing.is_quotation))
            throw new Error('Only a draft quotation can be edited');
        const seen = new Set();
        const duplicates = [];
        for (const line of input.lines) {
            if (seen.has(line.product_id))
                throw new Error('A product appears twice in the quotation');
            seen.add(line.product_id);
            if (!(Number(line.quantity) > 0))
                throw new Error('Every quotation line needs a quantity above zero');
            const product = db.prepare('SELECT * FROM products WHERE id=?').get(line.product_id);
            if (!product)
                throw new Error('Product not found');
            const pending = planRow(db, product, input.supplierId, input.branchId, 30, 14, input.id);
            if (pending.incoming_quantity > 0 && !line.override_pending)
                duplicates.push(`${product.name} (${pending.incoming_quantity} ${pending.unit} on ${pending.incoming_orders.join(', ')})`);
            if (line.override_pending && pending.incoming_quantity > 0 && !input.canOverride)
                throw new Error('Manager permission is required to order a product that is already on a pending order');
        }
        if (duplicates.length)
            throw new Error(JSON.stringify({ code: 'PENDING_ORDER', message: 'Already on pending orders', items: duplicates }));
        const items = input.lines.map(line => {
            const product = db.prepare('SELECT cost_price FROM products WHERE id=?').get(line.product_id);
            const estimate = Number(line.estimated_cost) > 0 ? Number(line.estimated_cost) : Number(product?.cost_price || 0);
            if (!(estimate > 0))
                throw new Error('Enter an estimated price for every line (it is not sent to the supplier)');
            return { product_id: line.product_id, quantity: Number(line.quantity), unit_cost: estimate, remarks: line.remarks?.trim() || null, price_confirmed: 0 };
        });
        if (existing) {
            (0, purchaseEntry_1.replaceDraftPurchase)(db, input.id, input.branchId, { supplier_id: input.supplierId, notes: input.notes, expected_date: input.expectedDate, items: items });
        }
        else if (items.length) {
            (0, purchaseEntry_1.createStockPurchase)(db, { id: input.id, poNumber: input.poNumber, branchId: input.branchId, userId: input.userId, supplierId: input.supplierId, purchaseType: 'order', purchaseDate: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), expectedDate: input.expectedDate, notes: input.notes, items });
        }
        else {
            db.prepare(`INSERT INTO purchase_orders (id,po_number,branch_id,supplier_id,purchase_type,status,purchase_date,expected_date,notes,total_amount,created_by)
        VALUES (?,?,?,?,'order','DRAFT',?,?,?,0,?)`).run(input.id, input.poNumber, input.branchId, input.supplierId, new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), input.expectedDate || null, input.notes || null, input.userId || null);
        }
        for (const line of input.lines) {
            db.prepare("UPDATE purchase_items SET remarks=?,price_confirmed=0,updated_at=datetime('now') WHERE po_id=? AND product_id=?").run(line.remarks?.trim() || null, input.id, line.product_id);
            if (line.link_supplier) {
                const product = db.prepare('SELECT supplier_id FROM products WHERE id=?').get(line.product_id);
                if (!product.supplier_id) {
                    db.prepare("UPDATE products SET supplier_id=?,updated_at=datetime('now') WHERE id=?").run(input.supplierId, line.product_id);
                    (0, inventoryOutbox_1.queueInventoryRecord)(db, 'products', db.prepare('SELECT * FROM products WHERE id=?').get(line.product_id), 'UPDATE');
                }
            }
        }
        const number = existing?.quotation_number || `RFQ-${input.poNumber}`;
        db.prepare(`UPDATE purchase_orders SET is_quotation=1,quotation_number=?,delivery_requirements=?,requested_items=?,updated_at=datetime('now') WHERE id=?`)
            .run(number, input.deliveryRequirements?.trim() || null, input.requestedItems?.length ? JSON.stringify(input.requestedItems) : null, input.id);
        const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(input.id);
        (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_orders', po, 'UPDATE');
        for (const item of db.prepare('SELECT * FROM purchase_items WHERE po_id=?').all(input.id))
            (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_items', item, 'UPDATE');
        return po;
    }).immediate());
}
/** Records the prices and offers the supplier confirmed. Still a draft: stock does not change. */
function confirmQuotationPrices(db, input) {
    return (0, statementCache_1.withStatementCache)(db, () => db.transaction(() => {
        const po = db.prepare('SELECT * FROM purchase_orders WHERE id=? AND branch_id=?').get(input.id, input.branchId);
        if (!po || po.status !== 'DRAFT' || !po.is_quotation)
            throw new Error('Only a draft quotation can take supplier prices');
        if (!input.lines.length)
            throw new Error('The quotation has no lines');
        for (const line of input.lines)
            if (!(Number(line.unit_cost) > 0))
                throw new Error('Enter the supplier-confirmed price for every line');
        (0, purchaseEntry_1.replaceDraftPurchase)(db, input.id, input.branchId, { items: input.lines.map(line => ({ product_id: line.product_id, quantity: Number(line.quantity), unit_cost: Number(line.unit_cost), free_quantity: Number(line.free_quantity || 0), discount_amount: Number(line.discount_amount || 0), remarks: line.remarks ?? null, price_confirmed: 1 })) });
        db.prepare("UPDATE purchase_items SET price_confirmed=1,updated_at=datetime('now') WHERE po_id=?").run(input.id);
        for (const item of db.prepare('SELECT * FROM purchase_items WHERE po_id=?').all(input.id))
            (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_items', item, 'UPDATE');
        return db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(input.id);
    }).immediate());
}
/** A quotation becomes a purchase order only after every price was confirmed by the supplier. */
function assertQuotationReady(db, id) {
    const po = db.prepare('SELECT is_quotation FROM purchase_orders WHERE id=?').get(id);
    if (!po?.is_quotation)
        return;
    const open = db.prepare('SELECT COUNT(*) n FROM purchase_items WHERE po_id=? AND COALESCE(price_confirmed,1)=0').get(id);
    if (open.n > 0)
        throw new Error('Record the supplier-confirmed prices before converting this quotation into a purchase order');
    const lines = db.prepare('SELECT COUNT(*) n FROM purchase_items WHERE po_id=?').get(id);
    if (!lines.n)
        throw new Error('Add products before converting this quotation into a purchase order');
}
/** Supplier-facing WhatsApp text: quantities only, no costs, margins or selling prices. */
function quotationWhatsAppText(db, id, companyName) {
    const po = db.prepare(`SELECT po.*, s.name supplier_name, b.name branch_name FROM purchase_orders po
    LEFT JOIN suppliers s ON s.id=po.supplier_id LEFT JOIN branches b ON b.id=po.branch_id WHERE po.id=?`).get(id);
    if (!po?.is_quotation)
        throw new Error('Quotation not found');
    const items = db.prepare(`SELECT pi.quantity, pi.remarks, p.name, p.sku, p.unit FROM purchase_items pi JOIN products p ON p.id=pi.product_id WHERE pi.po_id=? ORDER BY p.name`).all(id);
    const requested = po.requested_items ? JSON.parse(po.requested_items) : [];
    const lines = [
        ...items.map((it, i) => `${i + 1}. ${it.name}${it.sku ? ` (${it.sku})` : ''} - ${it.quantity} ${it.unit || ''}${it.remarks ? ` - ${it.remarks}` : ''}`),
        ...requested.map((it, i) => `${items.length + i + 1}. ${it.name} (new item) - ${it.quantity} ${it.unit || ''}${it.remarks ? ` - ${it.remarks}` : ''}`),
    ];
    return [
        `*REQUEST FOR QUOTATION - ${companyName}*`,
        `RFQ No: ${po.quotation_number}`,
        `Date: ${String(po.purchase_date || '').slice(0, 10)}`,
        `To: ${po.supplier_name}`,
        `Deliver to: ${po.branch_name || 'Main branch'}`,
        po.expected_date ? `Required by: ${po.expected_date}` : '',
        '',
        '*Items requested:*',
        ...lines,
        '',
        po.delivery_requirements ? `Delivery: ${po.delivery_requirements}` : '',
        'Please reply with your unit price, discount and any free quantity for each item.',
    ].filter((line, index, all) => line !== '' || (all[index - 1] !== '' && index > 0)).join('\n');
}
