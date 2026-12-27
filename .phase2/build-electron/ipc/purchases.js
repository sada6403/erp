"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendSupplierOrderNotification = sendSupplierOrderNotification;
exports.registerPurchaseHandlers = registerPurchaseHandlers;
const purchaseBillHistory_1 = require("../services/purchaseBillHistory");
const receiptProductPricing_1 = require("../services/receiptProductPricing");
const purchaseEntry_1 = require("../services/purchaseEntry");
const purchaseBills_1 = require("../services/purchaseBills");
const supermarketModule_1 = require("../services/supermarketModule");
const electron_1 = require("electron");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const companyWorkspace_1 = require("../services/companyWorkspace");
const stockSync_1 = require("../services/stockSync");
const stockMovement_1 = require("../services/stockMovement");
const ipcHandler_1 = require("./ipcHandler");
const emailService_1 = require("../services/emailService");
const whatsappService_1 = require("../services/whatsappService");
const branchAccess_1 = require("../services/branchAccess");
const purchaseImportExport_1 = require("../services/purchaseImportExport");
const batchInventory_1 = require("../services/batchInventory");
const statementCache_1 = require("../services/statementCache");
const supplierQuotations_1 = require("../services/supplierQuotations");
const purchaseReceiving_1 = require("../services/purchaseReceiving");
const batchIdentity_1 = require("../services/batchIdentity");
const inventoryOutbox_1 = require("../services/inventoryOutbox");
const inventoryPricing_1 = require("../services/inventoryPricing");
const purchaseAccounting_1 = require("../services/purchaseAccounting");
const purchaseReturns_1 = require("../services/purchaseReturns");
const purchaseReports_1 = require("../services/purchaseReports");
const store = (0, companyWorkspace_1.createCompanyStore)();
async function publishProductPrices(productIds) {
    const db = (0, database_1.getDb)();
    for (const id of new Set(productIds)) {
        const row = db.prepare('SELECT * FROM products WHERE id=?').get(id);
        if (row)
            await (0, syncQueue_1.enqueuSync)('products', id, 'UPDATE', row);
    }
    for (const win of electron_1.BrowserWindow.getAllWindows())
        win.webContents.send('products:updated', { product_ids: productIds });
}
function requireMainBranchProcurement() {
    const db = (0, database_1.getDb)();
    const user = store.get('auth_user') || {};
    if (!(0, branchAccess_1.canManageProcurement)(db, user)) {
        throw new Error('Purchase orders and supplier procurement are available only at the main branch');
    }
    return { user, mainBranchId: (0, branchAccess_1.resolveMainBranchId)(db) };
}
const PO_TRANSITIONS = {
    DRAFT: ['SENT', 'CANCELLED'],
    SENT: ['PARTIAL', 'RECEIVED', 'CANCELLED'],
    PARTIAL: ['PARTIAL', 'RECEIVED', 'CANCELLED'],
};
function getNextPONumber(branchId) {
    const db = (0, database_1.getDb)();
    const year = new Date().getFullYear();
    const branch = db.prepare('SELECT code, name FROM branches WHERE id=?').get(branchId);
    const branchCode = (branch?.code || branch?.name?.slice(0, 4) || 'BR').toUpperCase().replace(/\s+/g, '');
    // Re-use bill_sequences for PO as well (type = 'PO')
    let row = db.prepare('SELECT last_seq FROM bill_sequences WHERE branch_id=? AND bill_type=? AND year=?')
        .get(branchId, 'PO', year);
    if (!row) {
        db.prepare('INSERT OR IGNORE INTO bill_sequences (branch_id, bill_type, year, last_seq) VALUES (?,?,?,0)')
            .run(branchId, 'PO', year);
        row = { last_seq: 0 };
    }
    db.prepare('UPDATE bill_sequences SET last_seq=last_seq+1 WHERE branch_id=? AND bill_type=? AND year=?')
        .run(branchId, 'PO', year);
    const updated = db.prepare('SELECT last_seq FROM bill_sequences WHERE branch_id=? AND bill_type=? AND year=?')
        .get(branchId, 'PO', year);
    return `${branchCode}-PO-${year}-${String(updated.last_seq).padStart(4, '0')}`;
}
function escapeHtml(value) {
    return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
async function sendSupplierOrderNotification(poId, options) {
    const db = (0, database_1.getDb)();
    const po = db.prepare(`
    SELECT po.*, s.name as supplier_name, s.business_name as supplier_business_name,
           s.email as supplier_email, s.mobile_number as supplier_mobile, s.phone as supplier_phone,
           b.name as branch_name, b.code as branch_code
    FROM purchase_orders po
    LEFT JOIN suppliers s ON s.id = po.supplier_id
    LEFT JOIN branches b  ON b.id  = po.branch_id
    WHERE po.id=?
  `).get(poId);
    if (!po)
        throw new Error('Purchase order not found');
    const items = db.prepare(`
    SELECT pi.*, p.name as product_name, p.sku, p.unit
    FROM purchase_items pi
    LEFT JOIN products p ON p.id = pi.product_id
    WHERE pi.po_id=?
  `).all(poId);
    const supplierName = String(po.supplier_business_name || po.supplier_name || 'Valued Supplier');
    const branchName = String(po.branch_name || 'Main Plantation Facility');
    const poNumber = String(po.po_number || po.id);
    const totalAmount = Number(po.total_amount || 0);
    const orderDate = new Date().toLocaleDateString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric'
    });
    const expectedDate = po.expected_date ? new Date(String(po.expected_date)).toLocaleDateString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric'
    }) : null;
    // Click-to-chat requires an international number without `+`, spaces, or a
    // local trunk prefix. Supplier records in this installation commonly store
    // Sri Lankan mobiles as 07XXXXXXXX, so convert only that local form to 94...
    // Numbers already entered with an international prefix (for example +94 or
    // +91) are preserved and never have a second country code prepended.
    const rawPhone = String(po.supplier_mobile || po.supplier_phone || '').trim();
    const phoneDigits = rawPhone.replace(/[^0-9]/g, '');
    const cleanPhone = rawPhone.startsWith('00')
        ? phoneDigits.slice(2)
        : phoneDigits.length === 10 && phoneDigits.startsWith('0')
            ? `94${phoneDigits.slice(1)}`
            : phoneDigits.length === 9 && phoneDigits.startsWith('7')
                ? `94${phoneDigits}`
                : phoneDigits;
    const companyName = String((store.get('app_settings') || {}).company_name || 'Our store');
    // WhatsApp formatted text
    const itemsText = items.map((it, idx) => {
        const pName = String(it.product_name || 'Item');
        const sku = it.sku ? ` (${it.sku})` : '';
        const qty = `${it.quantity} ${it.unit || 'units'}`;
        const rate = `Rs.${Number(it.unit_cost || 0).toLocaleString('en-LK')}`;
        const total = `Rs.${Number(it.line_total || 0).toLocaleString('en-LK')}`;
        return `${idx + 1}. *${pName}*${sku}\n   📦 Qty: *${qty}* | Rate: ${rate} | Total: *${total}*`;
    }).join('\n\n');
    const waText = `🌱 *NEW PURCHASE ORDER — ${companyName.toUpperCase()}*
────────────────────────────
📋 *PO Number:* ${poNumber}
🏢 *To Supplier:* ${supplierName}
📅 *Order Date:* ${orderDate}
📍 *Delivery Facility:* ${branchName}
${expectedDate ? `⏳ *Expected Delivery:* ${expectedDate}\n` : ''}────────────────────────────
*ORDERED ITEMS:*
${itemsText}
────────────────────────────
💰 *NET TOTAL ORDER VALUE:* Rs.${totalAmount.toLocaleString('en-LK')}
${po.notes ? `📝 *Notes/Instructions:* ${po.notes}\n` : ''}
Please confirm order acceptance and dispatch schedule at your earliest convenience.
Thank you for your partnership!
*${companyName}*`;
    const encodedWhatsAppText = encodeURIComponent(waText);
    const whatsappAppUrl = cleanPhone ? `whatsapp://send?phone=${cleanPhone}&text=${encodedWhatsAppText}` : '';
    const whatsappUrl = cleanPhone ? `https://wa.me/${cleanPhone}?text=${encodedWhatsAppText}` : '';
    // Email HTML template
    const emailHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f6f8; margin: 0; padding: 24px; color: #1e293b; }
    .container { max-width: 650px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.08); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #15803d, #166534); padding: 32px 28px; color: #ffffff; }
    .header h1 { margin: 0 0 8px 0; font-size: 22px; font-weight: 700; letter-spacing: 0.5px; }
    .header p { margin: 0; opacity: 0.9; font-size: 14px; }
    .badge { display: inline-block; background: #dcfce7; color: #15803d; font-weight: 600; font-size: 12px; padding: 4px 10px; border-radius: 9999px; margin-top: 10px; }
    .content { padding: 28px; }
    .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 24px; background: #f8fafc; padding: 16px; border-radius: 8px; border: 1px solid #edf2f7; }
    .meta-item { font-size: 13px; }
    .meta-item strong { display: block; color: #64748b; font-size: 11px; text-transform: uppercase; margin-bottom: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; margin-bottom: 20px; font-size: 13px; }
    th { background: #f1f5f9; color: #475569; font-weight: 600; text-align: left; padding: 10px 12px; border-bottom: 2px solid #cbd5e1; }
    td { padding: 10px 12px; border-bottom: 1px solid #e2e8f0; }
    .text-right { text-align: right; }
    .total-box { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px; text-align: right; font-size: 16px; font-weight: 700; color: #166534; margin-bottom: 24px; }
    .footer { background: #f8fafc; padding: 20px 28px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>🌱 ${escapeHtml(companyName)}</h1>
      <p>Official Purchase Order: <strong>${poNumber}</strong></p>
      <span class="badge">OFFICIAL PURCHASE ORDER</span>
    </div>
    <div class="content">
      <p>Dear <strong>${supplierName}</strong>,</p>
      <p>Please find our purchase order details below. Kindly acknowledge receipt and confirm expected fulfillment schedule.</p>

      <div class="meta-grid">
        <div class="meta-item"><strong>PO Number</strong>${poNumber}</div>
        <div class="meta-item"><strong>Order Date</strong>${orderDate}</div>
        <div class="meta-item"><strong>Deliver To</strong>${branchName}</div>
        <div class="meta-item"><strong>Expected Delivery</strong>${expectedDate || 'Earliest Available'}</div>
      </div>

      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Item / Description</th>
            <th class="text-right">Qty</th>
            <th class="text-right">Unit Rate (₹)</th>
            <th class="text-right">Total (₹)</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((it, idx) => `
            <tr>
              <td>${idx + 1}</td>
              <td><strong>${it.product_name || 'Item'}</strong><br><span style="font-size:11px;color:#64748b;">SKU: ${it.sku || '—'}</span></td>
              <td class="text-right">${it.quantity} ${it.unit || ''}</td>
              <td class="text-right">₹${Number(it.unit_cost || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
              <td class="text-right"><strong>₹${Number(it.line_total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong></td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <div class="total-box">
        Total Purchase Order Value: ₹${totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
      </div>

      ${po.notes ? `<p style="background:#fffbeb;padding:12px;border-left:4px solid #f59e0b;border-radius:4px;font-size:13px;color:#92400e;"><strong>Notes:</strong> ${po.notes}</p>` : ''}
      <p style="font-size:13px;color:#475569;margin-top:20px;">If you have any questions regarding this order, please contact our procurement desk.</p>
    </div>
    <div class="footer">
      Generated automatically by ${escapeHtml(companyName)} POS
    </div>
  </div>
</body>
</html>`;
    const emailSubject = `Purchase Order ${poNumber} — ${companyName}`;
    const supplierEmail = String(po.supplier_email || '').trim();
    const mailtoUrl = supplierEmail ? `mailto:${supplierEmail}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(waText)}` : '';
    let emailResult = { success: false, error: 'No email address for supplier' };
    if (supplierEmail && options?.sendEmail !== false) {
        try {
            emailResult = await (0, emailService_1.sendEmail)({
                to: supplierEmail,
                subject: emailSubject,
                html: emailHtml,
                text: waText,
            });
        }
        catch (err) {
            emailResult = { success: false, error: String(err.message || err) };
        }
    }
    let waApiResult = { success: false, error: 'Business API delivery not requested' };
    // The normal PO WhatsApp action is a manual compose flow: open the exact
    // supplier chat with this message pre-filled, leaving only the Send button
    // for the user. Business API delivery is opt-in and never happens merely
    // because the WhatsApp button was clicked.
    if (cleanPhone && options?.sendWhatsAppApi) {
        try {
            waApiResult = await (0, whatsappService_1.sendWhatsApp)({
                to: cleanPhone,
                message: waText,
            });
        }
        catch (err) {
            waApiResult = { success: false, error: String(err.message || err) };
        }
    }
    let openedInWhatsApp = false;
    if (options?.openWhatsApp && !cleanPhone) {
        throw new Error('This supplier does not have a mobile number');
    }
    if (whatsappUrl && options?.openWhatsApp) {
        try {
            if (typeof electron_1.shell !== 'undefined' && electron_1.shell && typeof electron_1.shell.openExternal === 'function') {
                // Use WhatsApp's HTTPS compose endpoint as the primary route. Some
                // WhatsApp Desktop releases report that the whatsapp:// protocol was
                // opened successfully but silently discard its `text` parameter. The
                // wa.me route preserves both the exact phone and the pre-filled order
                // text, then lets the user choose Desktop or Web and press Send.
                await electron_1.shell.openExternal(whatsappUrl);
                openedInWhatsApp = true;
            }
        }
        catch (e) {
            console.warn('[WhatsApp] Failed to open compose URL:', e);
            throw new Error('Unable to open WhatsApp Desktop or WhatsApp Web');
        }
    }
    return {
        po_number: poNumber,
        supplier_name: supplierName,
        whatsapp: {
            phone: cleanPhone,
            url: whatsappUrl,
            appUrl: whatsappAppUrl,
            message: waText,
            apiResult: waApiResult,
            openedInBrowser: openedInWhatsApp,
        },
        email: {
            to: supplierEmail,
            mailtoUrl,
            result: emailResult,
        },
    };
}
function registerPurchaseHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:inventoryReport', 'purchase_orders', (_e, filters = {}) => {
        const { mainBranchId } = requireMainBranchProcurement();
        return { success: true, data: (0, purchaseReports_1.purchaseInventoryReport)((0, database_1.getDb)(), mainBranchId, filters) };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:returnContext', 'purchase_orders', (_e, id) => {
        const { mainBranchId } = requireMainBranchProcurement();
        const db = (0, database_1.getDb)();
        const purchase = db.prepare('SELECT * FROM purchase_orders WHERE id=? AND branch_id=?').get(id, mainBranchId);
        if (!purchase)
            throw new Error('Purchase not found');
        return { success: true, data: { purchase, batches: db.prepare('SELECT b.*,p.name product_name,p.unit FROM product_batches b JOIN products p ON p.id=b.product_id WHERE b.po_id=? AND b.branch_id=? AND b.quantity>0 ORDER BY p.name,b.created_at').all(id, mainBranchId) } };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:returnStock', 'purchase_orders', async (_e, payload) => {
        const { user, mainBranchId } = requireMainBranchProcurement();
        const data = (0, purchaseReturns_1.returnPurchaseStock)((0, database_1.getDb)(), { id: payload.id, purchaseId: payload.purchase_id, branchId: mainBranchId, userId: String(user.id), date: payload.date, reason: payload.reason, items: payload.items });
        const products = (0, database_1.getDb)().prepare('SELECT DISTINCT product_id FROM purchase_return_items WHERE purchase_return_id=?').all(payload.id);
        await publishProductPrices(products.map(row => row.product_id));
        return { success: true, data };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:pricingContext', 'purchase_orders', (_e, productId) => {
        const { user, mainBranchId } = requireMainBranchProcurement();
        return { success: true, data: { ...(0, inventoryPricing_1.inventoryPricingContext)((0, database_1.getDb)(), productId, mainBranchId), can_adjust: !!((0, branchAccess_1.permissionsFor)(user).all || (0, branchAccess_1.permissionsFor)(user).inventory_price_adjust) } };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:setPricing', 'purchase_orders', async (_e, payload) => {
        const { user, mainBranchId } = requireMainBranchProcurement();
        const data = (0, inventoryPricing_1.setInventoryPricing)((0, database_1.getDb)(), { productId: payload.product_id, branchId: mainBranchId, userId: String(user.id), authorized: !!((0, branchAccess_1.permissionsFor)(user).all || (0, branchAccess_1.permissionsFor)(user).inventory_price_adjust), mode: payload.mode, markup: Number(payload.markup), reason: String(payload.reason || '') });
        await publishProductPrices([payload.product_id]);
        return { success: true, data };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:adjustBatchPrice', 'purchase_orders', async (_e, payload) => {
        const { user, mainBranchId } = requireMainBranchProcurement();
        const data = (0, inventoryPricing_1.adjustBatchSellingPrice)((0, database_1.getDb)(), { batchId: payload.batch_id, branchId: mainBranchId, userId: String(user.id), authorized: !!((0, branchAccess_1.permissionsFor)(user).all || (0, branchAccess_1.permissionsFor)(user).inventory_price_adjust), price: Number(payload.price), reason: String(payload.reason || '') });
        await publishProductPrices([String(data.product_id)]);
        return { success: true, data };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:billHistory', 'purchase_orders', (_e, filters = {}) => {
        const { mainBranchId } = requireMainBranchProcurement();
        const db = (0, database_1.getDb)();
        return { success: true, data: { rows: (0, purchaseBillHistory_1.listPurchaseBills)(db, mainBranchId, filters), uploaders: db.prepare(`SELECT DISTINCT u.id,u.name FROM purchase_attachments a JOIN purchase_orders po ON po.id=a.purchase_id JOIN users u ON u.id=a.uploaded_by WHERE po.branch_id=? AND a.is_active=1 ORDER BY u.name`).all(mainBranchId) } };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:chooseBills', 'purchase_orders', async () => {
        const { user } = requireMainBranchProcurement();
        const selected = await electron_1.dialog.showOpenDialog({ title: 'Select supplier bills', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Supplier bills', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }] });
        if (selected.canceled)
            return { success: false, cancelled: true };
        return { success: true, data: (0, purchaseBills_1.stagePurchaseBills)(selected.filePaths, (0, companyWorkspace_1.getWorkspaceDataPath)('purchase-invoices'), String(user.id)) };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:discardBills', 'purchase_orders', (_e, token) => {
        const { user } = requireMainBranchProcurement();
        (0, purchaseBills_1.discardStagedBills)(token, (0, companyWorkspace_1.getWorkspaceDataPath)('purchase-invoices'), String(user.id));
        return { success: true };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:receiptHistory', 'purchase_orders', (_e, filters = {}) => {
        const { mainBranchId } = requireMainBranchProcurement();
        const db = (0, database_1.getDb)();
        const where = ['b.branch_id=?', 'b.purchase_item_id IS NOT NULL'];
        const args = [mainBranchId];
        if (filters.from) {
            where.push('date(b.purchase_date)>=date(?)');
            args.push(filters.from);
        }
        if (filters.to) {
            where.push('date(b.purchase_date)<=date(?)');
            args.push(filters.to);
        }
        if (filters.supplier_id) {
            where.push('po.supplier_id=?');
            args.push(filters.supplier_id);
        }
        if (filters.has_bill)
            where.push('EXISTS (SELECT 1 FROM purchase_attachments a WHERE a.purchase_id=po.id AND a.is_active=1)');
        if (filters.search) {
            where.push('(p.name LIKE ? OR p.sku LIKE ? OR po.po_number LIKE ? OR po.supplier_invoice_number LIKE ?)');
            args.push(...Array(4).fill(`%${String(filters.search)}%`));
        }
        const data = db.prepare(`SELECT b.*,p.name product_name,p.sku,po.po_number,po.purchase_type,po.supplier_invoice_number,s.name supplier_name,
      (SELECT COUNT(*) FROM purchase_attachments a WHERE a.purchase_id=po.id AND a.is_active=1) bill_count
      FROM product_batches b JOIN products p ON p.id=b.product_id JOIN purchase_orders po ON po.id=b.po_id
      LEFT JOIN suppliers s ON s.id=po.supplier_id WHERE ${where.join(' AND ')} ORDER BY b.purchase_date DESC,b.created_at DESC,b.id`).all(...args);
        return { success: true, data };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:refreshProductPrices', 'purchase_orders', async (_e, id) => {
        const { user, mainBranchId } = requireMainBranchProcurement();
        const db = (0, database_1.getDb)();
        if (!(0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')))
            throw new Error('Supermarket module required');
        if (!db.prepare('SELECT 1 FROM purchase_orders WHERE id=? AND branch_id=?').get(id, mainBranchId))
            throw new Error('Purchase not found');
        const rows = db.transaction(() => {
            const changed = (0, receiptProductPricing_1.repairMissingReceiptPrices)(db, id);
            for (const row of changed)
                (0, auditLog_1.logAudit)(db, { userId: String(user.id), branchId: mainBranchId, action: 'RECEIPT_PRODUCT_PRICE_REPAIR', tableName: 'products', recordId: String(row.id), newValues: row });
            return changed;
        })();
        await publishProductPrices(rows.map(row => String(row.id)));
        return { success: true, data: { updated: rows.length } };
    });
    // Analyze low stock and list supplier-specific products for quotation / order generation
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:supplierLowStock', 'purchase_orders', async (_e, supplierId, branchId) => {
        const db = (0, database_1.getDb)();
        if (!supplierId)
            return { success: false, error: 'Supplier ID is required' };
        const supplier = db.prepare(`
      SELECT id, name, business_name, email, phone, mobile_number, address, city
      FROM suppliers WHERE id = ?
    `).get(supplierId);
        if (!supplier)
            return { success: false, error: 'Supplier not found' };
        const targetBranch = branchId || (0, branchAccess_1.resolveMainBranchId)(db);
        const stockJoin = targetBranch
            ? `LEFT JOIN (
           SELECT product_id,
                  CASE WHEN (SUM(COALESCE(quantity, 0)) - SUM(COALESCE(damaged_qty, 0))) > 0
                       THEN (SUM(COALESCE(quantity, 0)) - SUM(COALESCE(damaged_qty, 0)))
                       ELSE 0
                  END as current_stock
           FROM stocks
           WHERE branch_id = ?
           GROUP BY product_id
         ) s ON s.product_id = p.id`
            : `LEFT JOIN (
           SELECT product_id,
                  CASE WHEN (SUM(COALESCE(quantity, 0)) - SUM(COALESCE(damaged_qty, 0))) > 0
                       THEN (SUM(COALESCE(quantity, 0)) - SUM(COALESCE(damaged_qty, 0)))
                       ELSE 0
                  END as current_stock
           FROM stocks
           GROUP BY product_id
         ) s ON s.product_id = p.id`;
        const params = targetBranch ? [targetBranch, supplierId, supplierId] : [supplierId, supplierId];
        const sql = `
      SELECT
        p.id,
        p.name,
        p.sku,
        p.barcode,
        p.unit,
        p.cost_price,
        p.selling_price,
        p.min_stock_level,
        p.supplier_id,
        p.image_url,
        c.name as category_name,
        COALESCE(s.current_stock, 0) as current_stock,
        COALESCE(s.current_stock, 0) as stock
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      ${stockJoin}
      WHERE p.is_active = 1
        AND (
          p.supplier_id = ?
          OR p.id IN (
            SELECT DISTINCT pi.product_id
            FROM purchase_items pi
            JOIN purchase_orders po ON po.id = pi.po_id
            WHERE po.supplier_id = ?
          )
        )
      GROUP BY p.id, p.name, p.sku, p.barcode, p.unit, p.cost_price, p.selling_price, p.min_stock_level, p.supplier_id, p.image_url, c.name
      ORDER BY p.name ASC
    `;
        const allSupplierProducts = db.prepare(sql).all(...params);
        const lowStockItems = [];
        for (const prod of allSupplierProducts) {
            const currentStock = Number(prod.current_stock || 0);
            const minStock = Number(prod.min_stock_level ?? 5);
            if (currentStock <= minStock) {
                const isOut = currentStock <= 0;
                const targetStock = Math.max(minStock * 2, minStock + 10, 5);
                const suggestedQty = isOut ? targetStock : Math.max(1, targetStock - currentStock);
                lowStockItems.push({
                    product_id: String(prod.id),
                    product_name: String(prod.name),
                    sku: String(prod.sku || ''),
                    barcode: String(prod.barcode || ''),
                    unit: String(prod.unit || 'pcs'),
                    unit_cost: Number(prod.cost_price || 0),
                    selling_price: prod.selling_price != null ? String(prod.selling_price) : '',
                    current_stock: currentStock,
                    min_stock_level: minStock,
                    quantity: suggestedQty,
                    suggested_qty: suggestedQty,
                    is_out_of_stock: isOut,
                    is_auto_low_stock: true,
                });
            }
        }
        let unassignedProducts = [];
        if (allSupplierProducts.length === 0) {
            const unassignedSql = `
        SELECT p.id, p.name, p.sku, p.barcode, p.unit, p.cost_price, p.selling_price, p.min_stock_level, p.image_url,
               COALESCE(s.current_stock, 0) as stock,
               COALESCE(s.current_stock, 0) as current_stock
        FROM products p
        ${stockJoin}
        WHERE p.is_active = 1 AND (p.supplier_id IS NULL OR p.supplier_id = '')
        GROUP BY p.id, p.name, p.sku, p.barcode, p.unit, p.cost_price, p.selling_price, p.min_stock_level, p.image_url
        ORDER BY p.name ASC
      `;
            const unassignedParams = targetBranch ? [targetBranch] : [];
            unassignedProducts = db.prepare(unassignedSql).all(...unassignedParams);
        }
        return {
            success: true,
            data: {
                supplier,
                allSupplierProducts,
                lowStockItems,
                unassignedProducts,
                totalSupplierProducts: allSupplierProducts.length,
                lowStockCount: lowStockItems.length,
            }
        };
    });
    // List POs with optional filters
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:list', 'purchase_orders', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const { mainBranchId } = requireMainBranchProcurement();
        let sql = `
        SELECT po.*, s.name as supplier_name, b.name as branch_name,
               u.name as created_by_name,
               (SELECT COUNT(*) FROM purchase_items pi WHERE pi.po_id = po.id) as item_count,
               (SELECT COUNT(*) FROM purchase_attachments pa WHERE pa.purchase_id=po.id AND pa.is_active=1) as bill_count
        FROM purchase_orders po
        LEFT JOIN suppliers s ON s.id = po.supplier_id
        LEFT JOIN branches b  ON b.id  = po.branch_id
        LEFT JOIN users u     ON u.id  = po.created_by
        WHERE po.branch_id=?`;
        const params = [mainBranchId];
        if (filters.purchase_type) {
            sql += ' AND po.purchase_type=?';
            params.push(filters.purchase_type);
        }
        if (filters.has_bill)
            sql += ' AND EXISTS (SELECT 1 FROM purchase_attachments a WHERE a.purchase_id=po.id AND a.is_active=1)';
        if (filters.search) {
            sql += ' AND (po.po_number LIKE ? OR po.supplier_invoice_number LIKE ? OR s.name LIKE ?)';
            params.push(...Array(3).fill(`%${String(filters.search)}%`));
        }
        if (filters.status) {
            sql += ' AND po.status=?';
            params.push(filters.status);
        }
        if (filters.branch_id) {
            sql += ' AND po.branch_id=?';
            params.push(filters.branch_id);
        }
        if (filters.supplier_id) {
            sql += ' AND po.supplier_id=?';
            params.push(filters.supplier_id);
        }
        if (filters.from) {
            sql += ' AND date(COALESCE(po.purchase_date,po.created_at))>=date(?)';
            params.push(filters.from);
        }
        if (filters.to) {
            sql += ' AND date(COALESCE(po.purchase_date,po.created_at))<=date(?)';
            params.push(filters.to);
        }
        sql += ' ORDER BY COALESCE(po.purchase_date,po.created_at) DESC';
        return { success: true, data: db.prepare(sql).all(...params) };
    });
    // Get single PO with items
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:get', 'purchase_orders', (_e, id) => {
        const db = (0, database_1.getDb)();
        const { mainBranchId } = requireMainBranchProcurement();
        const po = db.prepare(`
        SELECT po.*, s.name as supplier_name, b.name as branch_name
        FROM purchase_orders po
        LEFT JOIN suppliers s ON s.id = po.supplier_id
        LEFT JOIN branches b  ON b.id  = po.branch_id
        WHERE po.id=? AND po.branch_id=?`).get(id, mainBranchId);
        if (!po)
            throw new Error('Purchase order not found');
        // pack_uom_name/pack_conversion_factor: see the identical pattern (and
        // comment) on stockCounts:get in electron/ipc/stocks.ts — lets Receive
        // Items accept "N boxes + M pcs" for products with a configured pack unit.
        const items = db.prepare(`
        SELECT pi.*, p.name as product_name, p.sku, p.unit as product_unit, COALESCE(p.track_expiry,0) as track_expiry,
          pu.uom_name as pack_uom_name, pu.conversion_factor as pack_conversion_factor
        FROM purchase_items pi
        LEFT JOIN products p ON p.id = pi.product_id
        LEFT JOIN product_uom pu ON pu.id = (
          SELECT id FROM product_uom
          WHERE product_id = pi.product_id AND is_base = 0 AND conversion_factor > 1
          ORDER BY sort_order LIMIT 1
        )
        WHERE pi.po_id=?`).all(id);
        const attachments = db.prepare(`SELECT pa.id,pa.original_name,pa.mime_type,pa.file_size,pa.uploaded_at,pa.uploaded_by,u.name uploaded_by_name
        FROM purchase_attachments pa LEFT JOIN users u ON u.id=pa.uploaded_by WHERE pa.purchase_id=? AND pa.is_active=1 ORDER BY pa.uploaded_at DESC`).all(id);
        return { success: true, data: { ...po, items, attachments } };
    });
    // Create PO (starts as DRAFT)
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:create', 'purchase_orders', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const { user, mainBranchId } = requireMainBranchProcurement();
        const supermarket = (0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings'));
        if (payload.purchase_type === 'direct' && !supermarket)
            throw new Error('Direct stock purchase requires the supermarket module');
        if (supermarket) {
            const purchaseId = String(payload.entry_id || crypto_1.default.randomUUID());
            const billsToken = payload.attachment_token ? String(payload.attachment_token) : undefined;
            const purchase = db.transaction(() => {
                const row = (0, purchaseEntry_1.createStockPurchase)(db, {
                    id: purchaseId, poNumber: getNextPONumber(mainBranchId), branchId: mainBranchId, userId: String(user.id),
                    supplierId: String(payload.supplier_id || ''), purchaseType: payload.purchase_type === 'direct' ? 'direct' : 'order',
                    purchaseDate: String(payload.purchase_date || new Date().toISOString().slice(0, 10)), invoiceNumber: payload.supplier_invoice_number,
                    expectedDate: payload.expected_date, notes: payload.notes,
                    items: (payload.items || []).map((item) => ({ product_id: String(item.product_id || ''), quantity: Number(item.quantity), unit_cost: Number(item.unit_cost), free_quantity: Number(item.free_quantity || 0), discount_amount: Number(item.discount_amount || 0), mrp: item.mrp == null || item.mrp === '' ? null : Number(item.mrp), entry_unit: item.entry_unit ? String(item.entry_unit) : undefined, selling_price: item.selling_price == null || item.selling_price === '' ? null : Number(item.selling_price), batch_number: item.batch_number ? String(item.batch_number) : null, expiry_date: item.expiry_date ? String(item.expiry_date) : null, mfg_date: item.mfg_date ? String(item.mfg_date) : null, batch_resolution: item.batch_resolution, existing_batch_id: String(item.existing_batch_id || ''), acknowledge_dates: item.acknowledge_dates === true })),
                }, id => (0, purchaseBills_1.persistStagedBills)(db, id, billsToken, String(user.id)));
                (0, auditLog_1.logAudit)(db, { userId: String(user.id), branchId: mainBranchId, action: row.status === 'RECEIVED' ? 'DIRECT_STOCK_RECEIVED' : 'PO_CREATE', tableName: 'purchase_orders', recordId: purchaseId, newValues: row });
                return row;
            })();
            (0, purchaseBills_1.completeStagedBills)(billsToken);
            await (0, syncQueue_1.enqueuSync)('purchase_orders', purchaseId, 'INSERT', purchase);
            const items = db.prepare('SELECT * FROM purchase_items WHERE po_id=?').all(purchaseId);
            for (const item of items) {
                await (0, syncQueue_1.enqueuSync)('purchase_items', String(item.id), 'INSERT', item);
                if (purchase.status === 'RECEIVED')
                    await (0, stockSync_1.syncStockRow)(db, String(item.product_id), mainBranchId);
            }
            if (purchase.status === 'RECEIVED')
                await publishProductPrices(items.map(item => String(item.product_id)));
            for (const batch of db.prepare('SELECT * FROM product_batches WHERE po_id=?').all(purchaseId))
                await (0, syncQueue_1.enqueuSync)('product_batches', String(batch.id), 'INSERT', batch);
            for (const movement of db.prepare('SELECT * FROM stock_movements WHERE reference_order_id=?').all(purchaseId))
                await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            let notification = null;
            if (purchase.purchase_type === 'order' && (payload.open_whatsapp === true || payload.send_email === true)) {
                try {
                    notification = await sendSupplierOrderNotification(purchaseId, { openWhatsApp: payload.open_whatsapp === true, sendEmail: payload.send_email === true });
                }
                catch (error) {
                    console.warn('[PO Notification Warning]', error);
                }
            }
            return { success: true, data: { id: purchaseId, po_number: purchase.po_number, notification } };
        }
        if (!payload.supplier_id)
            throw new Error('Supplier is required');
        if (!payload.items?.length)
            throw new Error('At least one item is required');
        // Supplier purchases always enter the main branch. Sub branches obtain
        // that stock through the branch transfer workflow.
        const branchId = mainBranchId;
        const id = crypto_1.default.randomUUID();
        const po_number = getNextPONumber(branchId);
        const po = {
            id,
            po_number,
            supplier_id: payload.supplier_id,
            branch_id: branchId,
            status: 'DRAFT',
            notes: payload.notes || null,
            expected_date: payload.expected_date || null,
            total_amount: 0,
            created_by: user?.id || null,
        };
        let totalAmount = 0;
        const items = [];
        for (const item of payload.items) {
            if (!item.product_id)
                throw new Error('Each item must have a product_id');
            const qty = Number(item.quantity) || 0;
            const unitCost = Number(item.unit_cost) || 0;
            if (qty <= 0)
                throw new Error('Item quantity must be greater than zero');
            if (unitCost <= 0)
                throw new Error('Item unit cost must be greater than zero');
            const lineTotal = qty * unitCost;
            totalAmount += lineTotal;
            items.push({
                id: crypto_1.default.randomUUID(),
                po_id: id,
                product_id: item.product_id,
                quantity: qty,
                unit_cost: unitCost,
                line_total: lineTotal,
                received_qty: 0,
                notes: item.notes || null,
            });
        }
        po.total_amount = totalAmount;
        db.transaction(() => {
            db.prepare(`INSERT INTO purchase_orders
          (id,po_number,supplier_id,branch_id,status,notes,expected_date,total_amount,created_by)
          VALUES (@id,@po_number,@supplier_id,@branch_id,@status,@notes,@expected_date,@total_amount,@created_by)`)
                .run(po);
            for (const item of items) {
                db.prepare(`INSERT INTO purchase_items
            (id,po_id,product_id,quantity,unit_cost,line_total,received_qty,notes)
            VALUES (@id,@po_id,@product_id,@quantity,@unit_cost,@line_total,@received_qty,@notes)`)
                    .run(item);
            }
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id, branchId,
                action: 'PO_CREATE', tableName: 'purchase_orders', recordId: id, newValues: po,
            });
        })();
        await (0, syncQueue_1.enqueuSync)('purchase_orders', id, 'INSERT', po);
        for (const item of items) {
            await (0, syncQueue_1.enqueuSync)('purchase_items', String(item.id), 'INSERT', item);
        }
        let notification = null;
        try {
            notification = await sendSupplierOrderNotification(id, {
                openWhatsApp: payload.open_whatsapp !== false,
                sendEmail: payload.send_email !== false,
            });
        }
        catch (err) {
            console.warn('[PO Notification Warning]', err);
        }
        return { success: true, data: { id, po_number, notification } };
    });
    // Update PO status (DRAFT→SENT→PARTIAL/RECEIVED/CANCELLED)
    // ── Supplier quotation requests (RFQ) and automatic reordering ──────────
    const managerOverride = (user) => {
        const perms = user.role?.permissions || {};
        return Boolean(perms.all || perms.employees);
    };
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:reorderPlan', 'purchase_orders', (_e, supplierId, options = {}) => {
        const { mainBranchId } = requireMainBranchProcurement();
        return { success: true, data: (0, supplierQuotations_1.supplierReorderPlan)((0, database_1.getDb)(), { supplierId: String(supplierId || ''), branchId: options.branch_id || mainBranchId, excludePurchaseId: options.exclude_purchase_id }) };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:saveQuotation', 'purchase_orders', (_e, payload) => {
        const { user, mainBranchId } = requireMainBranchProcurement();
        const db = (0, database_1.getDb)();
        const id = String(payload.id || crypto_1.default.randomUUID());
        const existing = db.prepare('SELECT po_number FROM purchase_orders WHERE id=?').get(id);
        const po = (0, supplierQuotations_1.saveSupplierQuotation)(db, {
            id, poNumber: existing?.po_number || getNextPONumber(mainBranchId), supplierId: String(payload.supplier_id || ''), branchId: mainBranchId, userId: String(user.id || ''),
            lines: (payload.lines || []).map((line) => ({ product_id: String(line.product_id), quantity: Number(line.quantity), estimated_cost: Number(line.estimated_cost || 0), remarks: line.remarks ? String(line.remarks) : '', link_supplier: line.link_supplier === true, override_pending: line.override_pending === true })),
            requestedItems: (payload.requested_items || []).map((item) => ({ name: String(item.name || '').trim(), quantity: Number(item.quantity), unit: item.unit ? String(item.unit) : undefined, remarks: item.remarks ? String(item.remarks) : undefined })).filter((item) => item.name && item.quantity > 0),
            deliveryRequirements: payload.delivery_requirements ? String(payload.delivery_requirements) : '', expectedDate: payload.expected_date ? String(payload.expected_date) : undefined,
            notes: payload.notes ? String(payload.notes) : undefined, canOverride: managerOverride(user),
        });
        (0, auditLog_1.logAudit)(db, { userId: String(user.id), branchId: mainBranchId, action: existing ? 'UPDATE_QUOTATION' : 'CREATE_QUOTATION', tableName: 'purchase_orders', recordId: id, newValues: { lines: (payload.lines || []).length } });
        return { success: true, data: po };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:confirmQuotationPrices', 'purchase_orders', (_e, id, lines) => {
        const { user, mainBranchId } = requireMainBranchProcurement();
        const db = (0, database_1.getDb)();
        const po = (0, supplierQuotations_1.confirmQuotationPrices)(db, { id: String(id), branchId: mainBranchId, lines: (lines || []).map(line => ({ product_id: String(line.product_id), quantity: Number(line.quantity), unit_cost: Number(line.unit_cost), free_quantity: Number(line.free_quantity || 0), discount_amount: Number(line.discount_amount || 0), remarks: line.remarks ? String(line.remarks) : null })) });
        (0, auditLog_1.logAudit)(db, { userId: String(user.id), branchId: mainBranchId, action: 'CONFIRM_QUOTATION_PRICES', tableName: 'purchase_orders', recordId: String(id), newValues: { lines: (lines || []).length } });
        return { success: true, data: po };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:shareQuotation', 'purchase_orders', async (_e, id) => {
        const { mainBranchId } = requireMainBranchProcurement();
        const db = (0, database_1.getDb)();
        const po = db.prepare(`SELECT po.branch_id, s.mobile_number, s.phone FROM purchase_orders po LEFT JOIN suppliers s ON s.id=po.supplier_id WHERE po.id=?`).get(id);
        if (!po || String(po.branch_id) !== mainBranchId)
            throw new Error('Quotation not found');
        const settings = store.get('app_settings') || {};
        const text = (0, supplierQuotations_1.quotationWhatsAppText)(db, String(id), String(settings.company_name || 'Our store'));
        const raw = String(po.mobile_number || po.phone || '').trim(), digits = raw.replace(/[^0-9]/g, '');
        const phone = raw.startsWith('00') ? digits.slice(2) : digits.length === 10 && digits.startsWith('0') ? `94${digits.slice(1)}` : digits.length === 9 && digits.startsWith('7') ? `94${digits}` : digits;
        if (!phone)
            throw new Error('Add the supplier mobile number to share on WhatsApp');
        await electron_1.shell.openExternal(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`);
        db.prepare("UPDATE purchase_orders SET quotation_sent_at=datetime('now'),updated_at=datetime('now') WHERE id=?").run(id);
        (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_orders', db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id), 'UPDATE');
        return { success: true, data: { text } };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:supplierHistory', 'purchase_orders', (_e, supplierId) => {
        requireMainBranchProcurement();
        const rows = (0, database_1.getDb)().prepare(`SELECT po.id, po.po_number, po.quotation_number, po.is_quotation, po.status, po.purchase_date, po.received_at, po.total_amount,
        (SELECT COALESCE(SUM(pi.discount_amount),0) FROM purchase_items pi WHERE pi.po_id=po.id) discount_total,
        (SELECT COALESCE(SUM(MAX(0,pi.quantity-COALESCE(pi.received_qty,0))),0) FROM purchase_items pi WHERE pi.po_id=po.id) pending_quantity,
        (SELECT COALESCE(SUM(pi.received_qty),0) FROM purchase_items pi WHERE pi.po_id=po.id) received_quantity
      FROM purchase_orders po WHERE po.supplier_id=? ORDER BY COALESCE(po.purchase_date, po.created_at) DESC, po.rowid DESC LIMIT 100`).all(String(supplierId || ''));
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:updateStatus', 'purchase_orders', async (_e, id, status, payload = {}) => {
        const db = (0, database_1.getDb)();
        const { user, mainBranchId } = requireMainBranchProcurement();
        const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id);
        if (!po)
            throw new Error('Purchase order not found');
        if (String(po.branch_id) !== mainBranchId)
            throw new Error('Only main-branch purchase orders can be managed here');
        const allowed = PO_TRANSITIONS[String(po.status)];
        if (!allowed?.includes(status)) {
            throw new Error(`Cannot move PO from '${po.status}' to '${status}'`);
        }
        if (status === 'SENT')
            (0, supplierQuotations_1.assertQuotationReady)(db, id);
        // Receiving a PO adds stock only to the main branch.
        const now = new Date().toISOString();
        const patch = { status };
        // When marking RECEIVED or PARTIAL, update received quantities on items and adjust stock
        const receivedItemIds = [];
        const receivedProductIds = [];
        const movementRecords = [];
        const batchRecords = [];
        if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && ['RECEIVED', 'PARTIAL'].includes(status) && (!Array.isArray(payload.items) || !payload.items.some((item) => Number(item.received_qty) > 0)))
            throw new Error('Select received stock and upload a supplier bill before confirming receipt.');
        if ((status === 'RECEIVED' || status === 'PARTIAL') && payload.items) {
            (0, statementCache_1.withStatementCache)(db, () => db.transaction(() => {
                const seenItems = new Set();
                for (const item of payload.items) {
                    const poItem = db.prepare('SELECT * FROM purchase_items WHERE id=? AND po_id=?')
                        .get(String(item.id), id);
                    if (!poItem)
                        throw new Error('Purchase item not found in this order');
                    if (seenItems.has(String(poItem.id)))
                        throw new Error('Duplicate purchase item in receipt');
                    seenItems.add(String(poItem.id));
                    const previouslyReceived = Number(poItem.received_qty || 0);
                    // The UI sends the quantity it observed before this receipt. A
                    // stale retry must not receive the same goods twice.
                    const { quantity: newReceived, total: totalReceived } = (0, purchaseReceiving_1.receiptQuantity)(Number(poItem.quantity), previouslyReceived, item.received_qty, item.already_received, (0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')));
                    db.prepare(`UPDATE purchase_items SET received_qty=?, updated_at=datetime('now') WHERE id=?`)
                        .run(totalReceived, poItem.id);
                    receivedItemIds.push(String(poItem.id));
                    // Update stock at receiving branch
                    if (newReceived > 0) {
                        const branchId = String(po.branch_id);
                        const productId = String(poItem.product_id);
                        if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings'))) {
                            const opening = (0, batchInventory_1.ensureLegacyOpeningLayer)(db, productId, branchId);
                            if (opening)
                                batchRecords.push(opening);
                        }
                        const existingStock = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS NULL')
                            .get(productId, branchId);
                        if (existingStock) {
                            db.prepare(`UPDATE stocks SET quantity=quantity+?, updated_at=datetime('now') WHERE id=?`)
                                .run(newReceived, existingStock.id);
                        }
                        else {
                            db.prepare(`INSERT INTO stocks (id,product_id,branch_id,quantity,damaged_qty)
                  VALUES (?,?,?,?,0)`).run(crypto_1.default.randomUUID(), productId, branchId, newReceived);
                        }
                        movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                            product_id: productId,
                            from_branch_id: null,
                            to_branch_id: branchId,
                            quantity: newReceived,
                            movement_type: 'RECEIVE',
                            reference_order_id: id,
                            notes: `Supplier receipt ${po.po_number || id} / item ${poItem.id}`,
                            created_by: user?.id || null,
                        }));
                        // Every supermarket supplier receipt is an immutable cost layer.
                        // Partial receipts intentionally create separate batches because
                        // they may arrive on different dates or with different expiry lots.
                        const settings = store.get('app_settings') || {};
                        const product = db.prepare('SELECT track_batches, selling_price FROM products WHERE id=?')
                            .get(productId);
                        if ((0, supermarketModule_1.usesSupermarketStock)(settings)) {
                            (0, receiptProductPricing_1.applyReceiptProductPrices)(db, productId, Number(poItem.unit_cost), item.selling_price !== undefined ? (item.selling_price === '' || item.selling_price == null ? null : Number(item.selling_price)) : poItem.selling_price == null ? null : Number(poItem.selling_price));
                            if (item.purchase_date)
                                (0, batchIdentity_1.batchDates)({ product_id: productId, mfg_date: String(item.purchase_date) });
                            if (!po.purchase_date && !patch.purchase_date)
                                patch.purchase_date = String(item.purchase_date || now).slice(0, 10);
                            batchRecords.push((0, batchInventory_1.createReceiptBatch)(db, {
                                productId,
                                branchId,
                                purchaseId: id,
                                purchaseItemId: String(poItem.id),
                                quantity: newReceived,
                                unitCost: Number(poItem.unit_cost || 0),
                                sellingPrice: item.selling_price !== undefined ? (item.selling_price === '' || item.selling_price == null ? null : Number(item.selling_price)) : poItem.selling_price == null ? null : Number(poItem.selling_price),
                                mrp: poItem.mrp == null ? null : Number(poItem.mrp),
                                batchNumber: String(item.batch_number || poItem.batch_number || '').trim() || null,
                                mfgDate: String(item.mfg_date || poItem.mfg_date || '') || null, batchResolution: item.batch_resolution, existingBatchId: String(item.existing_batch_id || ''), acknowledgeDates: item.acknowledge_dates === true,
                                expiryDate: String(item.expiry_date || poItem.expiry_date || '').trim() || null,
                                purchaseDate: String(item.purchase_date || po.purchase_date || now).slice(0, 10),
                                createdBy: user?.id || null,
                            }));
                        }
                        receivedProductIds.push(productId);
                    }
                }
                (0, purchaseBills_1.persistStagedBills)(db, id, payload.attachment_token ? String(payload.attachment_token) : undefined, String(user.id));
                if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')))
                    (0, purchaseBills_1.requireSavedPurchaseBill)(db, id);
                // Auto-promote PARTIAL to RECEIVED if everything is now received
                patch.status = (0, purchaseReceiving_1.purchaseFullyReceived)(db, id) ? 'RECEIVED' : 'PARTIAL';
                if (patch.status === 'RECEIVED')
                    patch.received_at = now;
                db.prepare(`UPDATE purchase_orders SET status=?, purchase_date=COALESCE(purchase_date,?), received_at=COALESCE(?,received_at), updated_at=datetime('now') WHERE id=?`)
                    .run(patch.status, patch.purchase_date || null, patch.status === 'RECEIVED' ? now : null, id);
                if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')))
                    (0, purchaseAccounting_1.applyPurchaseBalance)(db, id);
                (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_orders', db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id), 'UPDATE');
                for (const itemId of receivedItemIds)
                    (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_items', db.prepare('SELECT * FROM purchase_items WHERE id=?').get(itemId), 'UPDATE');
                for (const productId of new Set(receivedProductIds)) {
                    (0, inventoryOutbox_1.queueInventoryRecord)(db, 'products', { ...db.prepare('SELECT * FROM products WHERE id=?').get(productId), _purchase_ids: [id] }, 'UPDATE');
                    (0, inventoryOutbox_1.queueInventoryRecord)(db, 'stocks', { ...db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS NULL').get(productId, String(po.branch_id)), _purchase_ids: [id] }, 'UPDATE');
                }
                for (const movement of movementRecords)
                    (0, inventoryOutbox_1.queueInventoryRecord)(db, 'stock_movements', { ...movement, _purchase_ids: [id] });
                for (const batch of batchRecords)
                    (0, inventoryOutbox_1.queueInventoryRecord)(db, 'product_batches', { ...batch, _purchase_ids: [id] });
                (0, auditLog_1.logAudit)(db, {
                    userId: user?.id, branchId: po.branch_id,
                    action: `PO_${status}`, tableName: 'purchase_orders', recordId: id,
                    newValues: { from: po.status, to: patch.status },
                });
            })());
            (0, purchaseBills_1.completeStagedBills)(payload.attachment_token ? String(payload.attachment_token) : undefined);
            for (const itemId of receivedItemIds) {
                const row = db.prepare('SELECT * FROM purchase_items WHERE id=?').get(itemId);
                await (0, syncQueue_1.enqueuSync)('purchase_items', itemId, 'UPDATE', row);
            }
            if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && receivedProductIds.length)
                await publishProductPrices(receivedProductIds);
            for (const productId of receivedProductIds) {
                await (0, stockSync_1.syncStockRow)(db, productId, String(po.branch_id));
            }
            for (const movement of movementRecords) {
                await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            }
            for (const batch of batchRecords) {
                await (0, syncQueue_1.enqueuSync)('product_batches', String(batch.id), 'INSERT', batch);
            }
        }
        else {
            if (status === 'SENT')
                patch.sent_at = now;
            if (status === 'RECEIVED')
                patch.received_at = now;
            if (status === 'CANCELLED')
                patch.cancelled_at = now;
            const fields = Object.keys(patch).map(k => `${k}=@${k}`).join(',');
            db.transaction(() => {
                db.prepare(`UPDATE purchase_orders SET ${fields}, updated_at=datetime('now') WHERE id=@id`).run({ id, ...patch });
                if (status === 'CANCELLED' && (0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')))
                    (0, purchaseAccounting_1.applyPurchaseBalance)(db, id, true, true);
                (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_orders', db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id), 'UPDATE');
            })();
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id, branchId: po.branch_id,
                action: `PO_${status}`, tableName: 'purchase_orders', recordId: id,
                newValues: { from: po.status, to: status },
            });
        }
        await (0, syncQueue_1.enqueuSync)('purchase_orders', id, 'UPDATE', { id, ...patch });
        if (status === 'SENT') {
            try {
                await sendSupplierOrderNotification(id, {
                    openWhatsApp: payload.open_whatsapp !== false,
                    sendEmail: payload.send_email !== false,
                });
            }
            catch (err) {
                console.warn('[PO Notification on SENT Warning]', err);
            }
        }
        return { success: true, data: { id, status: patch.status } };
    });
    // Update draft PO (add/remove/edit items before sending)
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:update', 'purchase_orders', async (_e, id, payload) => {
        const db = (0, database_1.getDb)();
        const { user, mainBranchId } = requireMainBranchProcurement();
        const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id);
        if (!po)
            throw new Error('Purchase order not found');
        if (String(po.branch_id) !== mainBranchId)
            throw new Error('Only main-branch purchase orders can be managed here');
        if (po.status !== 'DRAFT')
            throw new Error('Only DRAFT purchase orders can be edited');
        if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings'))) {
            const data = db.transaction(() => {
                const updated = (0, purchaseEntry_1.replaceDraftPurchase)(db, id, mainBranchId, payload);
                (0, auditLog_1.logAudit)(db, { userId: String(user.id), branchId: mainBranchId, action: 'PO_UPDATE', tableName: 'purchase_orders', recordId: id, oldValues: po, newValues: updated });
                return updated;
            })();
            return { success: true, data };
        }
        if (payload.items) {
            for (const item of payload.items) {
                if (!item.product_id)
                    throw new Error('Each item must have a product_id');
                const qty = Number(item.quantity) || 0;
                const unitCost = Number(item.unit_cost) || 0;
                if (qty <= 0)
                    throw new Error('Item quantity must be greater than zero');
                if (unitCost <= 0)
                    throw new Error('Item unit cost must be greater than zero');
            }
        }
        const newItems = [];
        db.transaction(() => {
            if (payload.notes !== undefined)
                db.prepare('UPDATE purchase_orders SET notes=? WHERE id=?').run(payload.notes, id);
            if (payload.expected_date !== undefined)
                db.prepare('UPDATE purchase_orders SET expected_date=? WHERE id=?').run(payload.expected_date, id);
            if (payload.supplier_id !== undefined)
                db.prepare('UPDATE purchase_orders SET supplier_id=? WHERE id=?').run(payload.supplier_id, id);
            if (payload.items) {
                // Replace items entirely
                db.prepare('DELETE FROM purchase_items WHERE po_id=?').run(id);
                let totalAmount = 0;
                for (const item of payload.items) {
                    const qty = Number(item.quantity) || 0;
                    const unitCost = Number(item.unit_cost) || 0;
                    const lineTotal = qty * unitCost;
                    totalAmount += lineTotal;
                    const itemId = crypto_1.default.randomUUID();
                    db.prepare(`INSERT INTO purchase_items (id,po_id,product_id,quantity,unit_cost,line_total,received_qty,notes)
              VALUES (?,?,?,?,?,?,0,?)`)
                        .run(itemId, id, item.product_id, qty, unitCost, lineTotal, item.notes || null);
                    newItems.push({
                        id: itemId, po_id: id, product_id: item.product_id, quantity: qty,
                        unit_cost: unitCost, line_total: lineTotal, received_qty: 0, notes: item.notes || null,
                    });
                }
                db.prepare(`UPDATE purchase_orders SET total_amount=?, updated_at=datetime('now') WHERE id=?`)
                    .run(totalAmount, id);
            }
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id, branchId: po.branch_id,
                action: 'PO_UPDATE', tableName: 'purchase_orders', recordId: id, newValues: payload,
            });
        })();
        await (0, syncQueue_1.enqueuSync)('purchase_orders', id, 'UPDATE', { id, ...payload });
        for (const item of newItems) {
            await (0, syncQueue_1.enqueuSync)('purchase_items', String(item.id), 'INSERT', item);
        }
        return { success: true };
    });
    // Manually trigger WhatsApp/Email notification to supplier for any PO
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:notifySupplier', 'purchase_orders', async (_e, id, options = {}) => {
        const { mainBranchId } = requireMainBranchProcurement();
        const po = (0, database_1.getDb)().prepare('SELECT branch_id FROM purchase_orders WHERE id=?').get(id);
        if (!po || String(po.branch_id) !== mainBranchId)
            throw new Error('Main-branch purchase order not found');
        const notification = await sendSupplierOrderNotification(id, {
            openWhatsApp: options.openWhatsApp !== false,
            sendEmail: options.sendEmail !== false,
        });
        return { success: true, data: notification };
    });
    // Bulk Import Purchase Orders from Excel (supports Grocery Store Tracker & Food City & Standard POs)
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:importExcel', 'purchase_orders', async (_e, options) => {
        requireMainBranchProcurement();
        if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && options?.markAsReceived !== false)
            throw new Error('Import as draft orders, then upload a supplier bill before receiving stock.');
        return await (0, purchaseImportExport_1.importPOsFromExcel)(options);
    });
    // Download Purchase Order Import Template
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:downloadTemplate', 'purchase_orders', async () => {
        return await (0, purchaseImportExport_1.downloadPOTemplate)();
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:updateInvoice', 'purchase_orders', async (_e, id, payload) => {
        const db = (0, database_1.getDb)();
        const { user, mainBranchId } = requireMainBranchProcurement();
        const po = db.prepare('SELECT * FROM purchase_orders WHERE id=? AND branch_id=?').get(id, mainBranchId);
        if (!po)
            throw new Error('Purchase order not found');
        const invoiceNumber = String(payload.supplier_invoice_number || '').trim() || null;
        const rawPaid = Number(payload.paid_amount || 0);
        if (!Number.isFinite(rawPaid) || rawPaid < 0)
            throw new Error('Paid amount must be a valid non-negative amount');
        const paid = Math.round(rawPaid * 100) / 100;
        if (paid !== Math.round(Number(po.paid_amount || 0) * 100) / 100)
            throw new Error('Record supplier payments through Supplier Payments; paid totals cannot be changed in invoice details');
        for (const date of [payload.purchase_date, payload.invoice_date])
            if (date)
                (0, batchIdentity_1.batchDates)({ product_id: 'invoice', mfg_date: String(date) });
        const total = Number(po.total_amount || po.total || 0);
        if (paid > total)
            throw new Error('Paid amount cannot exceed the purchase total');
        try {
            db.transaction(() => {
                if (invoiceNumber && db.prepare('SELECT id FROM purchase_orders WHERE supplier_id=? AND LOWER(TRIM(supplier_invoice_number))=LOWER(?) AND id<>? LIMIT 1').get(po.supplier_id, invoiceNumber, id))
                    throw new Error('This supplier invoice number is already registered');
                db.prepare(`UPDATE purchase_orders SET supplier_invoice_number=?, purchase_date=?, invoice_date=?,
          paid_amount=?, updated_at=datetime('now') WHERE id=?`)
                    .run(invoiceNumber, payload.purchase_date || null, payload.invoice_date || null, paid, id);
                (0, purchaseAccounting_1.applyPurchaseBalance)(db, id, true, true);
                (0, inventoryOutbox_1.queueInventoryRecord)(db, 'purchase_orders', db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id), 'UPDATE');
                (0, inventoryOutbox_1.queueInventoryRecord)(db, 'suppliers', db.prepare('SELECT * FROM suppliers WHERE id=?').get(po.supplier_id), 'UPDATE');
                (0, auditLog_1.logAudit)(db, { userId: user.id, branchId: mainBranchId, action: 'PURCHASE_INVOICE_UPDATE', tableName: 'purchase_orders', recordId: id, oldValues: po, newValues: db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id) });
            })();
        }
        catch (error) {
            if (/UNIQUE constraint/i.test(String(error)))
                throw new Error('This supplier invoice number is already registered');
            throw error;
        }
        const updated = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id);
        await (0, syncQueue_1.enqueuSync)('purchase_orders', id, 'UPDATE', updated);
        await (0, syncQueue_1.enqueuSync)('suppliers', String(po.supplier_id), 'UPDATE', db.prepare('SELECT * FROM suppliers WHERE id=?').get(po.supplier_id));
        return { success: true, data: updated };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:addAttachments', 'purchase_orders', async (_e, id) => {
        const db = (0, database_1.getDb)();
        const { user, mainBranchId } = requireMainBranchProcurement();
        if (!db.prepare('SELECT 1 FROM purchase_orders WHERE id=? AND branch_id=?').get(id, mainBranchId))
            throw new Error('Purchase order not found');
        const selected = await electron_1.dialog.showOpenDialog({ title: 'Attach supplier invoice', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Invoice documents', extensions: ['pdf', 'jpg', 'jpeg', 'png'] }] });
        if (selected.canceled)
            return { success: false, error: 'Cancelled' };
        const dir = (0, companyWorkspace_1.getWorkspaceDataPath)('purchase-invoices');
        fs_1.default.mkdirSync(dir, { recursive: true });
        const allowed = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
        const rows = [];
        db.transaction(() => {
            for (const source of selected.filePaths) {
                const ext = path_1.default.extname(source).toLowerCase();
                if (!allowed[ext])
                    throw new Error(`Unsupported invoice file: ${path_1.default.basename(source)}`);
                const stat = fs_1.default.statSync(source);
                if (stat.size > 15 * 1024 * 1024)
                    throw new Error(`${path_1.default.basename(source)} exceeds the 15 MB limit`);
                const stored = `${crypto_1.default.randomUUID()}${ext}`;
                fs_1.default.copyFileSync(source, path_1.default.join(dir, stored));
                const row = { id: crypto_1.default.randomUUID(), purchase_id: id, original_name: path_1.default.basename(source), stored_name: stored, relative_path: `purchase-invoices/${stored}`, mime_type: allowed[ext], file_size: stat.size, uploaded_by: user.id || null };
                db.prepare(`INSERT INTO purchase_attachments (id,purchase_id,original_name,stored_name,relative_path,mime_type,file_size,uploaded_by)
          VALUES (@id,@purchase_id,@original_name,@stored_name,@relative_path,@mime_type,@file_size,@uploaded_by)`).run(row);
                rows.push(row);
            }
            (0, auditLog_1.logAudit)(db, { userId: user.id, branchId: mainBranchId, action: 'PURCHASE_ATTACHMENTS_ADD', tableName: 'purchase_orders', recordId: id, newValues: { files: rows.map(row => row.original_name) } });
        })();
        return { success: true, data: rows };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:openAttachment', 'purchase_orders', async (_e, attachmentId) => {
        requireMainBranchProcurement();
        const row = (0, database_1.getDb)().prepare('SELECT relative_path FROM purchase_attachments WHERE id=? AND is_active=1').get(attachmentId);
        if (!row)
            throw new Error('Attachment not found');
        const file = (0, companyWorkspace_1.getWorkspaceDataPath)(...row.relative_path.split('/'));
        if (!fs_1.default.existsSync(file))
            throw new Error('Attachment file is missing on this device');
        const error = await electron_1.shell.openPath(file);
        if (error)
            throw new Error(error);
        return { success: true };
    });
    (0, ipcHandler_1.safeHandleModule)(ipcMain, 'purchases:removeAttachment', 'purchase_orders', async (_e, attachmentId, reason) => {
        const db = (0, database_1.getDb)();
        const { user, mainBranchId } = requireMainBranchProcurement();
        if (!String(reason || '').trim())
            throw new Error('A correction reason is required');
        const row = db.prepare(`SELECT pa.*,po.branch_id FROM purchase_attachments pa JOIN purchase_orders po ON po.id=pa.purchase_id WHERE pa.id=? AND pa.is_active=1`).get(attachmentId);
        if (!row || row.branch_id !== mainBranchId)
            throw new Error('Attachment not found');
        if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings'))) {
            const active = db.prepare('SELECT COUNT(*) n FROM purchase_attachments WHERE purchase_id=? AND is_active=1').get(row.purchase_id);
            if (active.n <= 1)
                throw new Error('Upload a replacement supplier bill before removing the last bill.');
        }
        db.transaction(() => {
            db.prepare(`UPDATE purchase_attachments SET is_active=0,deleted_by=?,deleted_at=datetime('now'),delete_reason=?,updated_at=datetime('now') WHERE id=?`).run(user.id || null, reason.trim(), attachmentId);
            (0, auditLog_1.logAudit)(db, { userId: user.id, branchId: mainBranchId, action: 'PURCHASE_ATTACHMENT_CORRECTED', tableName: 'purchase_attachments', recordId: attachmentId, oldValues: row, newValues: { reason: reason.trim() } });
        })();
        return { success: true };
    });
}
