"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assertBarcodeAvailable = assertBarcodeAvailable;
exports.normalizeBarcode = normalizeBarcode;
exports.barcodeOwner = barcodeOwner;
exports.addProductBarcode = addProductBarcode;
exports.generateInternalBarcode = generateInternalBarcode;
const crypto_1 = require("crypto");
const inventoryOutbox_1 = require("./inventoryOutbox");
const PATTERN = /^[A-Za-z0-9-]{3,64}$/;
function assertBarcodeAvailable(db, value, productId, variantId) {
    const code = normalizeBarcode(value);
    if (!code)
        return;
    const primary = db.prepare('SELECT id FROM products WHERE LOWER(TRIM(barcode))=LOWER(?) AND (? IS NOT NULL OR id<>?) LIMIT 1').get(code, variantId || null, productId);
    if (primary)
        throw new Error('Barcode already belongs to another product or option');
    const exists = (table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
    if (exists('product_barcodes') && db.prepare('SELECT id FROM product_barcodes WHERE LOWER(TRIM(barcode))=LOWER(?) AND product_id<>? LIMIT 1').get(code, productId))
        throw new Error('Barcode already belongs to another product');
    if (exists('product_variants') && db.prepare('SELECT id FROM product_variants WHERE LOWER(TRIM(barcode))=LOWER(?) AND id<>? LIMIT 1').get(code, variantId || ''))
        throw new Error('Barcode already belongs to another product option');
}
function normalizeBarcode(value) {
    return String(value ?? '').trim();
}
/** Which product (if any) already owns this code, as primary or additional barcode. */
function barcodeOwner(db, barcode) {
    const code = normalizeBarcode(barcode);
    if (!code)
        return undefined;
    const primary = db.prepare('SELECT id,name FROM products WHERE barcode=? LIMIT 1').get(code);
    if (primary)
        return primary;
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_barcodes'").get();
    if (!hasTable)
        return undefined;
    return db.prepare(`SELECT p.id,p.name FROM product_barcodes b JOIN products p ON p.id=b.product_id
    WHERE b.barcode=? AND b.is_active=1 LIMIT 1`).get(code);
}
/**
 * Gives a product a barcode. A product without a primary barcode gets it as the
 * primary; otherwise it is stored as an additional barcode. Both are queued for
 * sync in the same transaction.
 */
function addProductBarcode(db, input) {
    const code = normalizeBarcode(input.barcode);
    if (!PATTERN.test(code))
        throw new Error('Barcode must be 3-64 letters, digits or dashes');
    return db.transaction(() => {
        assertBarcodeAvailable(db, code, input.productId);
        const product = db.prepare('SELECT * FROM products WHERE id=?').get(input.productId);
        if (!product)
            throw new Error('Product not found');
        const owner = barcodeOwner(db, code);
        if (owner && owner.id !== input.productId)
            throw new Error(`Barcode already belongs to ${owner.name}`);
        if (owner)
            return { product_id: input.productId, barcode: code, kind: 'existing' };
        if (!normalizeBarcode(product.barcode)) {
            db.prepare("UPDATE products SET barcode=?,updated_at=datetime('now') WHERE id=?").run(code, input.productId);
            (0, inventoryOutbox_1.queueInventoryRecord)(db, 'products', db.prepare('SELECT * FROM products WHERE id=?').get(input.productId), 'UPDATE');
            return { product_id: input.productId, barcode: code, kind: 'primary' };
        }
        const row = { id: (0, crypto_1.randomUUID)(), product_id: input.productId, barcode: code, is_active: 1, created_by: input.userId || null };
        db.prepare('INSERT INTO product_barcodes(id,product_id,barcode,is_active,created_by) VALUES(@id,@product_id,@barcode,@is_active,@created_by)').run(row);
        (0, inventoryOutbox_1.queueInventoryRecord)(db, 'product_barcodes', db.prepare('SELECT * FROM product_barcodes WHERE id=?').get(row.id));
        return { product_id: input.productId, barcode: code, kind: 'additional' };
    }).immediate();
}
/** EAN-13 in the in-store 28xxxxx range (outside the 20-24 weighing-scale prefixes). */
function generateInternalBarcode(db) {
    for (let attempt = 0; attempt < 20; attempt++) {
        const base = '28' + String(Date.now()).slice(-7) + String(Math.floor(Math.random() * 1000)).padStart(3, '0');
        let sum = 0;
        for (let i = 0; i < 12; i++)
            sum += Number(base[i]) * (i % 2 === 0 ? 1 : 3);
        const code = base + ((10 - (sum % 10)) % 10);
        if (!barcodeOwner(db, code))
            return code;
    }
    throw new Error('Could not generate a unique barcode; try again');
}
