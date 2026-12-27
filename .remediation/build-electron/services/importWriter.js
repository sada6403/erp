"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.writeImportRow = writeImportRow;
exports.writeImportReceipt = writeImportReceipt;
const crypto_1 = require("crypto");
const importEffects_1 = require("./importEffects");
const keywords_1 = require("./keywords");
const importRegistry_1 = require("../lib/importRegistry");
const batchInventory_1 = require("./batchInventory");
const stockMovement_1 = require("./stockMovement");
const purchaseEntry_1 = require("./purchaseEntry");
const batchIdentity_1 = require("./batchIdentity");
function writeImportRow(db, type, data, target, options, actor, jobId, uniqueCodes) {
    const effects = new importEffects_1.ImportEffects(db);
    const reference = (field) => {
        if (!data[field])
            return undefined;
        const table = field === 'category' ? 'categories' : 'suppliers';
        const existing = db.prepare(`SELECT id FROM ${table} WHERE LOWER(TRIM(name))=LOWER(?) AND is_active=1`).get(data[field]);
        if (existing)
            return existing.id;
        if (options.unknown !== 'create' || !actor.permissions.all)
            throw new Error(`Unknown ${field}`);
        const id = (0, crypto_1.randomUUID)();
        effects.put(table, id, { name: data[field], is_active: 1 });
        return id;
    };
    const writeNamedMaster = (table) => {
        const values = Object.fromEntries(Object.entries(data).filter(([key, value]) => !key.startsWith('_') && value !== ''));
        target = effects.put(table, target?.id || (0, crypto_1.randomUUID)(), { ...values, ...(!target ? { is_active: 1 } : {}) });
    };
    const handlers = {
        products: () => {
            const values = { name: data.name, sku: data.sku };
            for (const key of ['barcode', 'brand', 'unit', 'cost_price', 'selling_price', 'tax_rate', 'min_stock_level'])
                if (data[key] !== undefined && data[key] !== '')
                    values[key] = data[key];
            if (data.category)
                values.category_id = reference('category');
            if (data.supplier)
                values.supplier_id = reference('supplier');
            if (!target)
                Object.assign(values, { branch_id: null, unit: values.unit || 'pcs', cost_price: values.cost_price ?? 0, selling_price: values.selling_price ?? 0, is_active: 1 });
            target = effects.put('products', target?.id || (0, crypto_1.randomUUID)(), values);
        },
        prices: () => { effects.put('products', target.id, { cost_price: data.cost_price, selling_price: data.selling_price }); },
        brands: () => { effects.put('products', target.id, { brand: data.brand }); },
        categories: () => writeNamedMaster('categories'),
        suppliers: () => writeNamedMaster('suppliers'),
        opening_stock: () => {
            const productId = target.id;
            const read = { stocks: () => db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS NULL').all(productId, actor.branchId), product_batches: () => db.prepare('SELECT * FROM product_batches WHERE product_id=? AND branch_id=?').all(productId, actor.branchId), stock_movements: () => db.prepare('SELECT * FROM stock_movements WHERE product_id=? AND reference_order_id=?').all(productId, jobId) };
            effects.observe(read, () => {
                const identity = (0, batchIdentity_1.claimBatch)(db, { product_id: productId, batch_number: data.batch_no || `IMPORT-${jobId.slice(0, 8)}`, expiry_date: data.expiry_date, mfg_date: data.mfg_date, batch_resolution: data.batch_resolution, existing_batch_id: data.existing_batch_id, acknowledge_dates: data.acknowledge_dates });
                (0, batchInventory_1.ensureLegacyOpeningLayer)(db, productId, actor.branchId);
                const stocks = read.stocks();
                if (stocks.length > 1)
                    throw new Error('Duplicate stock balances require reconciliation before import');
                if (stocks.length)
                    db.prepare("UPDATE stocks SET quantity=quantity+?,updated_at=datetime('now') WHERE id=?").run(data.quantity, stocks[0].id);
                else
                    db.prepare('INSERT INTO stocks(id,product_id,branch_id,quantity,damaged_qty) VALUES(?,?,?,?,0)').run((0, crypto_1.randomUUID)(), productId, actor.branchId, data.quantity);
                effects.put('product_batches', (0, crypto_1.randomUUID)(), { product_id: productId, branch_id: actor.branchId, batch_number: identity.no, expiry_date: identity.expiry || null, mfg_date: identity.mfg || null, batch_identity_id: identity.id, batch_entry_mode: data.batch_resolution === 'add_existing' ? 'add_existing' : 'new', batch_warning_ack: data.acknowledge_dates ? 1 : 0, quantity: data.quantity, cost_price: data.cost_price, original_quantity: data.quantity, sold_quantity: 0, returned_quantity: 0, damaged_quantity: 0, historical_cost_known: 1, status: 'available', purchase_date: data.purchase_date, created_by: actor.userId, notes: `Opening stock import ${jobId}` });
                (0, stockMovement_1.insertStockMovement)(db, { product_id: productId, to_branch_id: actor.branchId, quantity: data.quantity, movement_type: 'ADJUSTMENT', reference_order_id: jobId, created_by: actor.userId, notes: `Opening stock import ${jobId}` });
            });
        },
        keywords: () => { },
        stock_in: () => { throw new Error('Stock-in requires the grouped receipt handler'); }
    };
    const handler = handlers[(0, importRegistry_1.importType)(type).id];
    handler();
    if ((type === 'products' || type === 'keywords') && data._aliases?.length) {
        effects.queue(uniqueCodes); // Parent master/reference events precede alias events in the existing outbox.
        const id = target.id;
        effects.observe({ product_search_keywords: () => db.prepare('SELECT * FROM product_search_keywords WHERE product_id=?').all(id) }, () => {
            const service = new keywords_1.KeywordService(db, actor, uniqueCodes);
            for (const keyword of data._aliases)
                service.save({ id: type === 'keywords' ? data._keyword_id : undefined, version: type === 'keywords' ? data._keyword_version : undefined, product_id: id, keyword, scope_type: type === 'keywords' ? data.scope : 'global', keyword_type: type === 'keywords' ? data.keyword_type || undefined : keyword === data.quick_code ? 'code' : undefined, source: 'import' });
        });
        effects.acknowledge('product_search_keywords'); // KeywordService already queued these atomically.
    }
    return effects;
}
function writeImportReceipt(db, rows, actor, jobId, saveBills, allowCreate = false) {
    const effects = new importEffects_1.ImportEffects(db), first = rows[0];
    effects.dependOnPurchase(jobId);
    const reference = (table, name) => {
        const existing = db.prepare(`SELECT id FROM ${table} WHERE LOWER(TRIM(name))=LOWER(?) AND is_active=1`).get(name);
        if (existing)
            return existing.id;
        if (!allowCreate || !actor.permissions.all)
            throw new Error(`Unknown ${table}: create or map this master first`);
        const id = (0, crypto_1.randomUUID)();
        effects.put(table, id, { name, is_active: 1 });
        return id;
    };
    const supplierId = reference('suppliers', first.supplier);
    const created = new Map();
    for (const row of rows) {
        row.supplier_id = supplierId;
        if (!row.product_id) {
            if (created.has(row.sku)) {
                row.product_id = created.get(row.sku);
                continue;
            }
            if (!allowCreate || !actor.permissions.all || !row._create_product)
                throw new Error('Create or map the product before importing this invoice');
            if (db.prepare('SELECT 1 FROM products WHERE sku=? OR (barcode IS NOT NULL AND barcode=?)').get(row.sku, row.barcode || ''))
                throw new Error('Product identity changed since validation; review this import again');
            const id = (0, crypto_1.randomUUID)();
            effects.put('products', id, { sku: row.sku, barcode: row.barcode || null, name: row.name, unit: row.unit || 'pcs', supplier_id: supplierId, category_id: row.category ? reference('categories', row.category) : null, cost_price: row.cost_price, selling_price: row.selling_price, is_active: 1, branch_id: null, track_batches: 1, track_expiry: row.expiry_date ? 1 : 0 });
            row.product_id = id;
            created.set(row.sku, id);
        }
    }
    const products = [...new Set(rows.map(row => row.product_id))];
    const placeholders = products.map(() => '?').join(',');
    const reads = {};
    reads.suppliers = () => db.prepare('SELECT * FROM suppliers WHERE id=?').all(supplierId);
    for (const table of ['products', 'stocks', 'product_batches'])
        reads[table] = () => db.prepare(`SELECT * FROM ${table} WHERE ${table === 'products' ? 'id' : 'product_id'} IN (${placeholders})`).all(...products);
    reads.purchase_orders = () => db.prepare('SELECT * FROM purchase_orders WHERE id=?').all(jobId);
    reads.purchase_items = () => db.prepare('SELECT * FROM purchase_items WHERE po_id=?').all(jobId);
    reads.purchase_attachments = () => db.prepare('SELECT * FROM purchase_attachments WHERE purchase_id=?').all(jobId);
    reads.stock_movements = () => db.prepare('SELECT * FROM stock_movements WHERE reference_order_id=?').all(jobId);
    // ImportEffects captures and queues the complete receipt within its owning transaction.
    effects.observe(reads, () => (0, purchaseEntry_1.createStockPurchase)(db, { id: jobId, poNumber: `IMP-${jobId}`, branchId: actor.branchId, userId: actor.userId, supplierId: first.supplier_id, purchaseType: 'direct', purchaseDate: first.purchase_date, invoiceNumber: first.invoice_no, notes: `Stock-in import ${jobId}`, items: rows.map(row => ({ ...row, product_id: row.product_id, quantity: row.quantity, unit_cost: row.cost_price, free_quantity: row.free_quantity ?? 0, discount_amount: row.discount_amount ?? 0, mrp: row.mrp ?? null, entry_unit: row.unit || undefined, selling_price: row.selling_price, batch_number: row.batch_no, expiry_date: row.expiry_date })) }, saveBills, false));
    return effects;
}
