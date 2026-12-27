"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getNextBillNumber = getNextBillNumber;
exports.settleAppOrderInvoice = settleAppOrderInvoice;
exports.registerInvoiceHandlers = registerInvoiceHandlers;
const saleOutbox_1 = require("../services/saleOutbox");
const saleSubmission_1 = require("../services/saleSubmission");
const variantInventory_1 = require("../services/variantInventory");
const supermarketModule_1 = require("../services/supermarketModule");
const branchHubRuntime_1 = require("../services/branchHubRuntime");
const billing_1 = require("../branchHub/billing");
const database_1 = require("../database");
const crypto_1 = __importDefault(require("crypto"));
const syncQueue_1 = require("../services/syncQueue");
const auditLog_1 = require("../services/auditLog");
const companyWorkspace_1 = require("../services/companyWorkspace");
const stockMovement_1 = require("../services/stockMovement");
const stockSync_1 = require("../services/stockSync");
const coupons_1 = require("./coupons");
const smartbuyWallet_1 = require("../services/smartbuyWallet");
const discounts_1 = require("./discounts");
const ipcHandler_1 = require("./ipcHandler");
const commissionEngine_1 = require("../services/commissionEngine");
const pinPolicy_1 = require("../services/pinPolicy");
const emailService_1 = require("../services/emailService");
const smsService_1 = require("../services/smsService");
const whatsappService_1 = require("../services/whatsappService");
const chitNotifications_1 = require("../services/chitNotifications");
const licenseService_1 = require("../services/licenseService");
const salesImportExport_1 = require("../services/salesImportExport");
const batchInventory_1 = require("../services/batchInventory");
const purchaseMath_1 = require("../lib/purchaseMath");
const appendInvoiceItems_1 = require("../services/appendInvoiceItems");
const store = (0, companyWorkspace_1.createCompanyStore)();
// Best-effort bill/quotation notifications — fired after the sale is already
// committed and never awaited by the caller, so a slow/failed send can't
// delay or block the cashier's response. Each channel is gated by BOTH the
// global channel toggle (email/sms/whatsapp_enabled) and the per-event
// "Notification Triggers" toggle (Settings → Communications) via
// notificationAllowed() — see electron/services/chitNotifications.ts. A
// failed or skipped channel never blocks the others.
async function sendInvoiceNotifications(db, event, docWord, invoiceNumber, customerId, itemRecords, totalAmount) {
    try {
        // Settings are persisted as one nested blob under 'app_settings' (see
        // electron/ipc/settings.ts's settings:update) — a flat store.get('email_enabled')
        // reads a key that's never written and always falls back to its default.
        const settings = store.get('app_settings') || {};
        const wantEmail = (0, chitNotifications_1.notificationAllowed)(settings, event, 'email');
        const wantSms = (0, chitNotifications_1.notificationAllowed)(settings, event, 'sms');
        const wantWhatsapp = (0, chitNotifications_1.notificationAllowed)(settings, event, 'whatsapp');
        if (!wantEmail && !wantSms && !wantWhatsapp)
            return;
        if (!itemRecords.length)
            return;
        const customer = db.prepare('SELECT name, email, phone FROM customers WHERE id=?')
            .get(customerId);
        if (!customer)
            return;
        const companyName = String(settings.company_name ?? 'POS System');
        const currency = String(settings.currency_symbol ?? 'Rs.');
        const fmt = (n) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (wantEmail && customer.email) {
            const productIds = itemRecords.map(r => String(r.product_id));
            const products = db.prepare(`SELECT id, name FROM products WHERE id IN (${productIds.map(() => '?').join(',')})`).all(...productIds);
            const nameById = new Map(products.map(p => [p.id, p.name]));
            await (0, emailService_1.sendEmail)({
                to: customer.email,
                subject: `${docWord} #${invoiceNumber} from ${companyName}`,
                html: (0, emailService_1.invoiceEmailHtml)({
                    companyName,
                    customerName: customer.name || 'Customer',
                    invoiceNumber,
                    invoiceDate: new Date().toLocaleDateString(),
                    totalAmount: fmt(totalAmount),
                    currency,
                    items: itemRecords.map(r => ({
                        name: nameById.get(String(r.product_id)) || 'Item',
                        qty: Number(r.quantity),
                        price: fmt(Number(r.unit_price)),
                        total: fmt(Number(r.line_total)),
                    })),
                }),
            }).catch(() => { });
        }
        if ((wantSms || wantWhatsapp) && customer.phone) {
            const shortMessage = `${companyName}: Your ${docWord.toLowerCase()} #${invoiceNumber} total is ${currency}${fmt(totalAmount)}. Thank you!`;
            if (wantSms)
                await (0, smsService_1.sendSms)({ to: customer.phone, message: shortMessage, event }).catch(() => { });
            if (wantWhatsapp)
                await (0, whatsappService_1.sendWhatsApp)({ to: customer.phone, message: shortMessage }).catch(() => { });
        }
    }
    catch (err) {
        console.error(`[invoices:create] ${event} notification failed`, err);
    }
}
const BILL_PREFIX = {
    RETAIL: 'INV',
    QUOTATION: 'QT',
    CREDIT: 'CR',
};
// Atomic sequence counter: {BRANCH_CODE}-{COUNTER_PREFIX}-{PREFIX}-{YEAR}-{SEQ:0004}
function getNextBillNumber(branchId, billType) {
    const db = (0, database_1.getDb)();
    const year = new Date().getFullYear();
    const prefix = BILL_PREFIX[billType];
    const settings = store.get('app_settings') || {};
    const hub = (0, branchHubRuntime_1.getTerminalHub)();
    const rawPrefix = hub ? hub.config.terminalId.toUpperCase() : String(settings.counter_prefix || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const counterPart = rawPrefix ? `${rawPrefix}-` : '';
    const branch = db.prepare('SELECT code, name FROM branches WHERE id = ?').get(branchId);
    const branchCode = (branch?.code || branch?.name?.slice(0, 4) || 'BR').toUpperCase().replace(/\s+/g, '');
    const seqId = `${branchId}-${rawPrefix ? rawPrefix + '-' : ''}${billType}-${year}`;
    let row = db.prepare('SELECT last_seq FROM bill_sequences WHERE branch_id=? AND bill_type=? AND year=?')
        .get(branchId, billType, year);
    if (!row) {
        db.prepare(`
      INSERT OR IGNORE INTO bill_sequences (id, branch_id, bill_type, year, last_seq)
      VALUES (?, ?, ?, ?, 1)
    `).run(seqId, branchId, billType, year);
        row = { last_seq: 1 };
    }
    else {
        db.prepare(`
      UPDATE bill_sequences SET last_seq = last_seq + 1
      WHERE branch_id=? AND bill_type=? AND year=?
    `).run(branchId, billType, year);
        row = db.prepare('SELECT last_seq FROM bill_sequences WHERE branch_id=? AND bill_type=? AND year=?')
            .get(branchId, billType, year);
    }
    const seq = String(row.last_seq).padStart(4, '0');
    return `${branchCode}-${counterPart}${prefix}-${year}-${seq}`;
}
function getAuthUser() {
    return store.get('auth_user');
}
function defaultBranchId() {
    return 'b1111111-1111-4111-8111-111111111111';
}
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
// App prices are tax-inclusive (DECISIONS.md), so the tax inside a line is
// derived from the locked gross instead of being added on top.
const inclusiveTax = (gross, ratePct) => ratePct > 0 ? money(gross - gross / (1 + ratePct / 100)) : 0;
// When an app order is marked paid (slip verified, or cash collected on delivery)
// after its invoice exists, record the payment on the invoice so it stops being due.
async function settleAppOrderInvoice(orderId, userId) {
    const db = (0, database_1.getDb)();
    const inv = db.prepare('SELECT id, branch_id, customer_id, total_amount, due_amount FROM invoices WHERE source_order_id=?').get(orderId);
    if (!inv || Number(inv.due_amount) <= 0.005)
        return;
    const order = db.prepare('SELECT order_number, payment_method, payment_reference FROM customer_orders WHERE id=?').get(orderId);
    const due = money(Number(inv.due_amount));
    const paymentId = crypto_1.default.randomUUID();
    const row = { id: paymentId, invoice_id: inv.id, method: order.payment_method === 'bank_transfer' ? 'bank_transfer' : 'cash', amount: due, reference: order.payment_reference || order.order_number, received_by: userId };
    db.transaction(() => {
        db.prepare('INSERT INTO payments (id, invoice_id, method, amount, reference, received_by) VALUES (?,?,?,?,?,?)')
            .run(row.id, row.invoice_id, row.method, row.amount, row.reference, row.received_by);
        db.prepare(`UPDATE invoices SET paid_amount=total_amount, due_amount=0, updated_at=datetime('now') WHERE id=?`).run(inv.id);
        if (inv.customer_id)
            db.prepare(`UPDATE customers SET outstanding_due = MAX(0, outstanding_due - ?), updated_at=datetime('now') WHERE id=?`).run(due, inv.customer_id);
        (0, auditLog_1.logAudit)(db, { userId, branchId: inv.branch_id, action: 'APP_ORDER_INVOICE_PAID', tableName: 'invoices', recordId: inv.id, newValues: { amount: due, order_id: orderId } });
    })();
    await (0, syncQueue_1.enqueuSync)('payments', paymentId, 'INSERT', row);
    await (0, syncQueue_1.enqueuSync)('invoices', inv.id, 'UPDATE', { id: inv.id, paid_amount: inv.total_amount, due_amount: 0 });
    if (inv.customer_id)
        await (0, stockSync_1.syncCustomerRow)(db, inv.customer_id);
}
// App-order lines carry the tax rate that was locked when the customer ordered; counter lines use the product's.
const lineTaxRate = (item, real, isApp) => isApp && item.locked_tax_rate != null ? Number(item.locked_tax_rate) || 0 : Number(real.tax_rate) || 0;
function registerInvoiceHandlers(ipcMain) {
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:appendItems', async (_e, id, payload) => {
        if ((0, licenseService_1.isDeviceLocked)())
            return { success: false, error: 'Device is locked' };
        const db = (0, database_1.getDb)();
        const appended = (0, appendInvoiceItems_1.appendInvoiceItems)(db, getAuthUser(), store.get('app_settings') || {}, id, payload);
        for (const entry of appended.sync)
            await (0, syncQueue_1.enqueuSync)(entry.table, entry.id, entry.op, entry.row);
        for (const productId of appended.stockProducts)
            await (0, stockSync_1.syncStockRow)(db, productId, appended.result.branch_id);
        return { success: true, data: appended.result };
    });
    // Get next bill number preview
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:nextNumber', (_e, billType = 'RETAIL') => {
        const user = getAuthUser();
        const branchId = user?.branch_id || defaultBranchId();
        const number = getNextBillNumber(branchId, billType);
        return { success: true, data: number };
    });
    // Create invoice — handles all 3 bill types
    // Shared invoice core. `invoices:create` (cashier) and `orders:convertToInvoice`
    // (app orders) both go through here so stock, FIFO batches, commission and
    // sync enqueue are never duplicated. `opts.appOrder` is only ever supplied by
    // the main process, never by the renderer.
    const createInvoice = async (payload, opts = {}) => {
        // Phase 1 device-authorization work — defense in depth alongside the
        // App.tsx route-level lock screen: a locked device can't record a
        // sale via this handler even if the renderer's guard were somehow
        // bypassed (e.g. devtools driving IPC directly).
        if ((0, licenseService_1.isDeviceLocked)()) {
            return { success: false, error: 'This device is not currently activated. Re-activation required.' };
        }
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const perms = user?.role?.permissions || user?.permissions || {};
        // A non-global caller's session branch always wins — `payload.branch_id`
        // used to be trusted outright, so a cashier could attribute a sale
        // (and its stock decrement / credit-ledger posting) to another branch
        // just by sending a different id. Only a global (perms.all) caller may
        // set an explicit branch via payload (e.g. Company Admin backfilling).
        const branchId = perms.all
            ? (payload.branch_id || user?.branch_id || defaultBranchId())
            : (user?.branch_id || defaultBranchId());
        const billType = payload.bill_type || 'RETAIL';
        const submission = (0, saleSubmission_1.saleSubmissionIdentity)(payload, String(branchId), String(user?.id || ''));
        if (submission) {
            const replay = (0, saleSubmission_1.replaySaleSubmission)(db, submission);
            if (replay)
                return { success: true, data: replay };
        }
        const id = submission?.id || crypto_1.default.randomUUID();
        const invoiceNumber = getNextBillNumber(branchId, billType);
        const movementRecords = [];
        const itemRecords = [];
        const paymentRecords = [];
        const batchAllocationRecords = [];
        const commissionEnqueue = [];
        let creditLedgerRecord = null;
        let couponResult = null;
        let walletDebitResult = null;
        const agentCode = String(payload.agent_code || '').trim() || null;
        const agentName = String(payload.agent_name || '').trim() || null;
        const agentId = String(payload.agent_id || '').trim() || null;
        // Commission is computed per line item below, against each product's
        // own Commission Rule — not a flat % of the whole bill the cashier
        // used to type in. A line with no matching rule earns nothing.
        let agentCommissionAmount = 0;
        // --- Server-side price integrity (renderer is untrusted) ---
        // unit_price/tax_rate/line_total used to be taken as-is from the
        // payload — a modified client (or a direct IPC call) could set ANY
        // price. Admin-type roles now have a legitimate price-override feature
        // in the cart (Cart.tsx's canEditPrice) — everyone else's line's
        // unit_price must still match the product's real, current
        // selling_price exactly; quantity must be a positive whole number.
        const appOrder = opts.appOrder;
        const priceOverrideAllowed = (0, pinPolicy_1.isAdminTypeRole)(perms) || Boolean(appOrder);
        const priceByProduct = new Map();
        for (const item of (payload.items || [])) {
            const qty = Number(item.quantity);
            if (!Number.isFinite(qty) || qty <= 0) {
                return { success: false, error: 'Every item must have a quantity greater than zero' };
            }
            const productId = String(item.product_id || '');
            if (!priceByProduct.has(productId)) {
                const product = db.prepare('SELECT selling_price, tax_rate FROM products WHERE id=?')
                    .get(productId);
                if (!product)
                    return { success: false, error: `Product not found: ${productId}` };
                priceByProduct.set(productId, product);
            }
            const real = priceByProduct.get(productId);
            let expectedSellingPrice = real.selling_price;
            if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && !item.variant_id)
                expectedSellingPrice = (0, batchInventory_1.quoteBatchPrice)(db, productId, branchId, qty, real.selling_price);
            if (item.variant_id) {
                const vRow = db.prepare('SELECT selling_price FROM product_variants WHERE id=? AND product_id=?')
                    .get(String(item.variant_id), productId);
                if (vRow && Number(vRow.selling_price) > 0) {
                    expectedSellingPrice = Number(vRow.selling_price);
                }
            }
            const submittedPrice = Number(item.unit_price || 0);
            if (!priceOverrideAllowed && Math.abs(submittedPrice - Number(expectedSellingPrice || 0)) > 0.01) {
                return { success: false, error: 'A product price changed since this was added to the cart — please refresh and try again' };
            }
            if (priceOverrideAllowed && (!Number.isFinite(submittedPrice) || submittedPrice < 0)) {
                return { success: false, error: 'Item price must be a valid non-negative amount' };
            }
        }
        // --- Discount cap validation (server-side; the client-side cap in
        // Cart.tsx can be bypassed by a modified renderer) — and, in the same
        // pass, the server-authoritative subtotal/discount/tax this handler
        // now uses for the invoice header instead of trusting payload totals.
        // The role-tier max_discount_pct system (Admin → Discounts → Max
        // Discount Limits) is no longer the discount ceiling for anyone,
        // including Company Admin — a product's own configured discount
        // (resolveApplicableDiscount) is the only ceiling now, for every role.
        // A product with no discount rule configured allows 0% discount.
        let itemsSubtotal = 0, itemsDiscountTotal = 0, itemsTaxTotal = 0, inclusiveTaxTotal = 0;
        {
            const TOLERANCE = 0.5; // absorb client-side rounding
            let clientItemDiscountTotal = 0;
            let minAllowedPct = Infinity; // most restrictive product cap in this bill — used for the whole-bill discount check below
            for (const item of (payload.items || [])) {
                const real = priceByProduct.get(String(item.product_id));
                let expectedPrice = real.selling_price;
                if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && !item.variant_id)
                    expectedPrice = (0, batchInventory_1.quoteBatchPrice)(db, String(item.product_id), branchId, Number(item.quantity), real.selling_price);
                if (item.variant_id) {
                    const vRow = db.prepare('SELECT selling_price FROM product_variants WHERE id=?')
                        .get(String(item.variant_id));
                    if (vRow && Number(vRow.selling_price) > 0)
                        expectedPrice = Number(vRow.selling_price);
                }
                const unitPrice = money(priceOverrideAllowed ? Number(item.unit_price ?? expectedPrice) : expectedPrice);
                const qty = Number(item.quantity);
                const pct = Number(item.discount_pct || 0);
                clientItemDiscountTotal += Number(item.discount_amount || 0);
                const discountAmount = money(unitPrice * qty * Math.max(0, Math.min(100, pct)) / 100);
                const taxable = money(unitPrice * qty - discountAmount);
                itemsSubtotal += unitPrice * qty;
                itemsDiscountTotal += discountAmount;
                if (appOrder && item.tax_inclusive) {
                    const inc = inclusiveTax(taxable, lineTaxRate(item, real, true));
                    itemsTaxTotal += inc;
                    inclusiveTaxTotal += inc;
                }
                else {
                    itemsTaxTotal += money(taxable * lineTaxRate(item, real, Boolean(appOrder)) / 100);
                }
                if (unitPrice <= 0)
                    continue;
                const auto = (0, discounts_1.resolveApplicableDiscount)(db, item.product_id, unitPrice, branchId);
                const allowed = auto?.pct || 0;
                minAllowedPct = Math.min(minAllowedPct, allowed);
                if (pct > allowed + TOLERANCE) {
                    return { success: false, error: `Discount ${pct}% on an item exceeds this product's allowed limit (${allowed.toFixed(1)}%)` };
                }
            }
            itemsSubtotal = money(itemsSubtotal);
            itemsDiscountTotal = money(itemsDiscountTotal);
            itemsTaxTotal = money(itemsTaxTotal);
            inclusiveTaxTotal = money(inclusiveTaxTotal);
            if (Number.isFinite(minAllowedPct)) {
                const subtotal = Number(payload.subtotal || 0);
                const globalDiscountAmount = Number(payload.discount_amount || 0) - clientItemDiscountTotal;
                const globalDiscountPct = subtotal > 0 ? (globalDiscountAmount / subtotal) * 100 : 0;
                if (globalDiscountPct > minAllowedPct + TOLERANCE) {
                    return { success: false, error: `Overall discount ${globalDiscountPct.toFixed(1)}% exceeds the most restrictive product's allowed limit (${minAllowedPct.toFixed(1)}%)` };
                }
            }
        }
        // Whole-bill discount on top of item-level discounts (e.g. a manager
        // knocking a flat amount off the total) — its percentage is already
        // capped above; only the portion beyond the items' own discounts
        // survives into the authoritative total.
        const globalDiscount = Math.max(0, money(Number(payload.discount_amount || 0)) - money((payload.items || []).reduce((sum, item) => sum + (Number(item.discount_amount) || 0), 0)));
        const finalSubtotal = itemsSubtotal;
        const finalDiscountAmount = money(itemsDiscountTotal + globalDiscount);
        const finalTaxAmount = itemsTaxTotal;
        const deliveryFee = appOrder ? money(Math.max(0, Number(payload.delivery_fee) || 0)) : 0;
        // Tax is added on top (counter rule); only price-override / legacy app lines carry it inside the price.
        const finalTotalAmount = money(finalSubtotal - finalDiscountAmount + (finalTaxAmount - inclusiveTaxTotal) + deliveryFee);
        const finalDueAmount = money(Math.max(0, finalTotalAmount - Number(payload.paid_amount || 0)));
        if (appOrder && payload.items.length === 0)
            return { success: false, error: 'This order has no items' };
        // --- Credit bill validation ---
        if (billType === 'CREDIT') {
            if (!payload.customer_id) {
                return { success: false, error: 'Credit bill requires a customer' };
            }
            // Check credit limit
            const customer = db.prepare('SELECT credit_limit, outstanding_due FROM customers WHERE id = ?')
                .get(payload.customer_id);
            if (customer) {
                // Also sum from credit_ledger
                const ledger = db.prepare(`
            SELECT COALESCE(SUM(amount_due - amount_paid), 0) as balance
            FROM credit_ledger WHERE customer_id = ? AND status = 'outstanding'
          `).get(payload.customer_id);
                const currentOutstanding = Math.max(customer.outstanding_due, ledger.balance);
                if (customer.credit_limit > 0 && currentOutstanding + finalTotalAmount > customer.credit_limit) {
                    return {
                        success: false,
                        error: `Credit limit exceeded. Limit: ${customer.credit_limit.toFixed(2)}, Outstanding: ${currentOutstanding.toFixed(2)}, This bill: ${finalTotalAmount.toFixed(2)}`
                    };
                }
            }
            // Maker-checker: approver cannot be the same as the creator
            if (payload.approved_by && payload.approved_by === user?.id) {
                return { success: false, error: 'Creator cannot approve a credit bill. Another manager must approve.' };
            }
        }
        // --- Coupon validation (balance-type gift voucher) ---
        // The redemption itself runs INSIDE the invoice transaction below, so a
        // failed sale never spends coupon balance. Renderer-supplied 'coupon'
        // payment lines are rejected — the payments row is inserted by the main
        // process only (prevents double-counting).
        const couponRequest = payload.coupon;
        if (couponRequest && billType !== 'RETAIL') {
            return { success: false, error: 'Coupons can only be redeemed on retail bills' };
        }
        const rendererPaymentLines = Array.isArray(payload.payments) ? payload.payments : (payload.payment ? [payload.payment] : []);
        if (rendererPaymentLines.some((p) => String(p?.method || '').toLowerCase() === 'coupon')) {
            return { success: false, error: 'Coupon payments must be sent via the coupon field, not as a payment line' };
        }
        // --- SmartBuy Wallet validation ---
        // Same pattern as coupons: the renderer never gets to claim a trusted
        // wallet amount as a plain payment line (a modified client could
        // otherwise just assert "paid Rs.X via wallet" with no server-side
        // balance check) — it's sent via its own field and the main process
        // validates + debits + inserts the payments row itself, inside the
        // same invoice transaction so a failed sale never spends wallet balance.
        if (rendererPaymentLines.some((p) => String(p?.method || '').toLowerCase() === 'smartbuy_wallet')) {
            return { success: false, error: 'SmartBuy Wallet payments must be sent via the smartbuy_wallet field, not as a payment line' };
        }
        const walletRequest = payload.smartbuy_wallet;
        const walletAmount = walletRequest ? Number(walletRequest.amount || 0) : 0;
        if (walletAmount > 0) {
            if (billType !== 'RETAIL')
                return { success: false, error: 'SmartBuy Wallet can only be used on retail bills' };
            // "Prevent: using another customer's wallet" is enforced by
            // construction below (debitWalletForInvoice always resolves the
            // wallet via THIS invoice's own customer_id) — this check only
            // covers the simpler, equally-required case of no customer at all.
            if (!payload.customer_id)
                return { success: false, error: 'SmartBuy Wallet requires a customer to be selected' };
        }
        const insertInvoice = db.transaction(() => {
            (0, billing_1.claimBillingInvoice)(db, id);
            // Determine status based on bill type
            let status = 'completed';
            if (billType === 'QUOTATION')
                status = 'draft';
            if (billType === 'CREDIT')
                status = payload.approved_by ? 'completed' : 'pending_approval';
            db.prepare(`
          INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id,
            bill_type, status, valid_until, due_date, approved_by,
            subtotal, discount_amount, tax_amount, total_amount, paid_amount, due_amount,
            agent_code, agent_name, agent_id, agent_commission_pct, agent_commission_amount, notes, source_order_id, delivery_fee)
          VALUES (@id, @invoice_number, @branch_id, @customer_id, @cashier_id,
            @bill_type, @status, @valid_until, @due_date, @approved_by,
            @subtotal, @discount_amount, @tax_amount, @total_amount, @paid_amount, @due_amount,
            @agent_code, @agent_name, @agent_id, @agent_commission_pct, @agent_commission_amount, @notes, @source_order_id, @delivery_fee)
        `).run({
                id,
                invoice_number: invoiceNumber,
                branch_id: branchId,
                customer_id: payload.customer_id || null,
                cashier_id: user?.id || 'u9999999-9999-4999-8999-999999999999',
                bill_type: billType,
                status,
                valid_until: billType === 'QUOTATION' ? (payload.valid_until || null) : null,
                due_date: billType === 'CREDIT' ? (payload.due_date || null) : null,
                approved_by: billType === 'CREDIT' ? (payload.approved_by || null) : null,
                subtotal: finalSubtotal,
                discount_amount: finalDiscountAmount,
                tax_amount: finalTaxAmount,
                total_amount: finalTotalAmount,
                paid_amount: payload.paid_amount || 0,
                due_amount: finalDueAmount,
                agent_code: agentCode,
                agent_name: agentName,
                agent_id: agentId,
                // Filled in below once each line's commission is computed —
                // depends on the invoice_items rows this same statement is about
                // to precede.
                agent_commission_pct: 0,
                agent_commission_amount: 0,
                notes: payload.notes || null,
                source_order_id: appOrder?.id || null,
                delivery_fee: deliveryFee,
            });
            // Insert line items — money fields recomputed from the product's
            // real price/tax_rate (validated above, or the admin-authorized
            // override price — see priceOverrideAllowed) and the already-capped
            // discount_pct, never taken as-is from the payload. Only the
            // percentage is trusted (it passed the discount-cap check above);
            // every absolute rupee figure is derived from it server-side.
            for (const item of (payload.items || [])) {
                const real = priceByProduct.get(String(item.product_id));
                let expectedPrice = real.selling_price;
                if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && !item.variant_id)
                    expectedPrice = (0, batchInventory_1.quoteBatchPrice)(db, String(item.product_id), branchId, Number(item.quantity), real.selling_price);
                if (item.variant_id) {
                    const vRow = db.prepare('SELECT selling_price FROM product_variants WHERE id=?')
                        .get(String(item.variant_id));
                    if (vRow && Number(vRow.selling_price) > 0)
                        expectedPrice = Number(vRow.selling_price);
                }
                const unitPrice = money(priceOverrideAllowed ? Number(item.unit_price ?? expectedPrice) : expectedPrice);
                const qty = Number(item.quantity);
                const discountPct = Math.max(0, Math.min(100, Number(item.discount_pct) || 0));
                const discountAmount = money(unitPrice * qty * discountPct / 100);
                const taxRate = lineTaxRate(item, real, Boolean(appOrder));
                const taxableAmount = money(unitPrice * qty - discountAmount);
                const inclusive = Boolean(appOrder && item.tax_inclusive);
                const taxAmount = inclusive ? inclusiveTax(taxableAmount, taxRate) : money(taxableAmount * taxRate / 100);
                const lineTotal = inclusive ? taxableAmount : money(taxableAmount + taxAmount);
                const itemRow = {
                    id: crypto_1.default.randomUUID(),
                    invoice_id: id,
                    product_id: item.product_id,
                    variant_id: item.variant_id || null,
                    variant_title: item.variant_title || null,
                    quantity: qty,
                    unit_price: unitPrice,
                    discount_pct: discountPct,
                    discount_amount: discountAmount,
                    tax_rate: taxRate,
                    tax_amount: taxAmount,
                    line_total: lineTotal,
                };
                db.prepare(`
            INSERT INTO invoice_items (id, invoice_id, product_id, variant_id, variant_title, quantity, unit_price,
              discount_pct, discount_amount, tax_rate, tax_amount, line_total)
            VALUES (@id, @invoice_id, @product_id, @variant_id, @variant_title, @quantity, @unit_price,
              @discount_pct, @discount_amount, @tax_rate, @tax_amount, @line_total)
          `).run(itemRow);
                itemRecords.push(itemRow);
                // QUOTATION: do NOT deduct stock. RETAIL and CREDIT: deduct immediately.
                if (billType !== 'QUOTATION') {
                    const settings = store.get('app_settings') || {};
                    const isSupermarket = (0, supermarketModule_1.usesSupermarketStock)(settings);
                    // Supermarket inventory must never oversell. Allocate the exact
                    // receipt cost layers before touching aggregate stock; any failure
                    // rolls the entire invoice transaction back.
                    if (isSupermarket) {
                        batchAllocationRecords.push(...(0, batchInventory_1.allocateSaleBatches)(db, {
                            invoiceId: id,
                            invoiceItemId: String(itemRow.id),
                            productId: String(item.product_id),
                            branchId,
                            quantity: qty,
                            unitSellingPrice: unitPrice * (1 - discountPct / 100) * (itemsSubtotal - itemsDiscountTotal > 0 ? 1 - globalDiscount / (itemsSubtotal - itemsDiscountTotal) : 1),
                            method: undefined,
                        }));
                    }
                    const allowNegativeStock = !isSupermarket && Boolean(settings.allow_negative_stock);
                    if (allowNegativeStock) {
                        const stockRow = db.prepare('SELECT id, quantity FROM stocks WHERE product_id = ? AND branch_id = ?').get(item.product_id, branchId);
                        if (stockRow) {
                            db.prepare(`UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now') WHERE product_id = ? AND branch_id = ?`)
                                .run(item.quantity, item.product_id, branchId);
                        }
                        else {
                            db.prepare(`INSERT INTO stocks (id, product_id, branch_id, quantity, damaged_qty, updated_at) VALUES (?, ?, ?, ?, 0, datetime('now'))`)
                                .run(crypto_1.default.randomUUID(), item.product_id, branchId, -item.quantity);
                        }
                    }
                    else {
                        const changed = db.prepare(`
                UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now')
                WHERE product_id = ? AND branch_id = ? AND quantity - COALESCE(damaged_qty,0) >= ?
              `).run(item.quantity, item.product_id, branchId, item.quantity);
                        if (!changed.changes) {
                            throw new Error(`Insufficient branch stock for product ${item.product_id}`);
                        }
                    }
                    // Variant stock deduction
                    if (item.variant_id) {
                        (0, variantInventory_1.deductVariantStock)(db, String(item.product_id), String(item.variant_id), branchId, Number(item.quantity));
                    }
                    movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                        product_id: item.product_id,
                        from_branch_id: branchId,
                        to_branch_id: null,
                        quantity: item.quantity,
                        movement_type: 'SALE',
                        reference_order_id: id,
                        notes: `${billType} bill ${invoiceNumber}`,
                        created_by: user?.id || null,
                        variant_id: item.variant_id || null,
                    }));
                    // Commission for this line — matched against this product's own
                    // Commission Rule only. agentId is only a real agents.id when the
                    // cashier selected a suggestion (free-typed agent text can't be
                    // credited, there's no agent row to point the ledger at).
                    if (agentId) {
                        const lineAmount = Number((Number(itemRow.unit_price) * Number(itemRow.quantity) - Number(itemRow.discount_amount)).toFixed(2));
                        const commissionResult = (0, commissionEngine_1.computeAndRecordCommission)(db, {
                            sourceTable: 'invoice_items', sourceId: String(itemRow.id), productId: String(itemRow.product_id),
                            schemeId: null, memberId: null, registrationAgentId: agentId, salesAgentId: null,
                            amount: lineAmount, branchId,
                        });
                        agentCommissionAmount += commissionResult.totalCommission;
                        commissionEnqueue.push(...commissionResult.enqueue);
                    }
                }
            }
            if (agentCommissionAmount > 0) {
                const derivedPct = finalSubtotal > 0 ? Number(((agentCommissionAmount / finalSubtotal) * 100).toFixed(2)) : 0;
                db.prepare(`UPDATE invoices SET agent_commission_pct=?, agent_commission_amount=? WHERE id=?`)
                    .run(derivedPct, agentCommissionAmount, id);
            }
            // Record payment lines. POS can send split payments, e.g. gift voucher + cash/card balance.
            const paymentLines = Array.isArray(payload.payments)
                ? payload.payments
                : payload.payment
                    ? [payload.payment]
                    : [];
            if (billType === 'RETAIL') {
                const insertPayment = db.prepare(`
            INSERT INTO payments (id, invoice_id, method, amount, reference, received_by)
            VALUES (?, ?, ?, ?, ?, ?)
          `);
                for (const payment of paymentLines) {
                    const amount = Number(payment?.amount || 0);
                    if (!payment?.method || amount <= 0)
                        continue;
                    const paymentId = crypto_1.default.randomUUID();
                    insertPayment.run(paymentId, id, payment.method, amount, payment.reference || null, user?.id || null);
                    paymentRecords.push({
                        id: paymentId, invoice_id: id,
                        method: payment.method, amount,
                        reference: payment.reference || null,
                        received_by: user?.id || null,
                    });
                }
            }
            // Redeem coupon inside the same transaction — throws roll the sale back
            if (couponRequest?.code && Number(couponRequest.amount || 0) > 0) {
                couponResult = (0, coupons_1.redeemCouponInTransaction)(db, {
                    code: String(couponRequest.code),
                    amount: Number(couponRequest.amount),
                    invoiceId: id,
                    customerId: payload.customer_id || null,
                    branchId,
                    userId: user?.id || null,
                });
            }
            // SmartBuy Wallet — debit inside the same transaction; a throw
            // (insufficient balance, no wallet, concurrent balance change) rolls
            // the whole sale back, same as coupon redemption above.
            if (walletAmount > 0) {
                walletDebitResult = (0, smartbuyWallet_1.debitWalletForInvoice)(db, {
                    customerId: String(payload.customer_id), amount: walletAmount, invoiceId: id, branchId, userId: user?.id || null,
                });
            }
            // Credit bill: update credit_ledger and customer outstanding
            if (billType === 'CREDIT') {
                const dueAmt = finalDueAmount;
                if (dueAmt > 0) {
                    const ledgerId = crypto_1.default.randomUUID();
                    db.prepare(`
              INSERT INTO credit_ledger (id, customer_id, invoice_id, branch_id, amount_due, amount_paid, due_date)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(ledgerId, payload.customer_id, id, branchId, dueAmt, payload.paid_amount || 0, payload.due_date || null);
                    creditLedgerRecord = {
                        id: ledgerId, customer_id: payload.customer_id, invoice_id: id, branch_id: branchId,
                        amount_due: dueAmt, amount_paid: payload.paid_amount || 0, due_date: payload.due_date || null,
                    };
                    db.prepare(`
              UPDATE customers SET outstanding_due = outstanding_due + ?, updated_at = datetime('now') WHERE id = ?
            `).run(dueAmt, payload.customer_id);
                }
            }
            else if (payload.customer_id && finalDueAmount > 0) {
                db.prepare(`
            UPDATE customers SET outstanding_due = outstanding_due + ?, updated_at = datetime('now') WHERE id = ?
          `).run(finalDueAmount, payload.customer_id);
            }
            if (appOrder) {
                db.prepare(`UPDATE customer_orders SET invoice_id=?, status='ready_for_delivery', released_by=?, updated_at=datetime('now') WHERE id=? AND invoice_id IS NULL`)
                    .run(id, user?.id || null, appOrder.id);
            }
            const changes = [
                { table: 'invoices', row: db.prepare('SELECT * FROM invoices WHERE id=?').get(id), op: 'INSERT' },
                ...itemRecords.map(row => ({ table: 'invoice_items', row, op: 'INSERT' })),
                ...paymentRecords.map(row => ({ table: 'payments', row, op: 'INSERT' })),
                ...movementRecords.map(row => ({ table: 'stock_movements', row, op: 'INSERT' })),
                ...commissionEnqueue,
            ];
            for (const allocation of batchAllocationRecords) {
                changes.push({ table: 'sale_batch_allocations', row: { ...allocation }, op: 'INSERT' });
                changes.push({ table: 'product_batches', row: db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id), op: 'UPDATE' });
            }
            for (const item of itemRecords)
                if (item.variant_id) {
                    const row = db.prepare('SELECT * FROM product_variant_stocks WHERE variant_id=? AND branch_id=?').get(item.variant_id, branchId);
                    if (row)
                        changes.push({ table: 'product_variant_stocks', row, op: 'UPDATE' });
                }
            if (creditLedgerRecord)
                changes.push({ table: 'credit_ledger', row: creditLedgerRecord, op: 'INSERT' });
            if (payload.customer_id && (billType === 'CREDIT' || finalDueAmount > 0))
                changes.push({ table: 'customers', row: db.prepare('SELECT * FROM customers WHERE id=?').get(payload.customer_id), op: 'UPDATE' });
            if (couponResult) {
                changes.push({ table: 'coupons', row: couponResult.couponRow, op: 'UPDATE' });
                changes.push({ table: 'coupon_redemptions', row: couponResult.redemptionRow, op: 'INSERT' });
            }
            if (walletDebitResult) {
                changes.push({ table: 'smartbuy_wallet', row: walletDebitResult.walletRow, op: 'UPDATE' });
                changes.push({ table: 'smartbuy_wallet_transactions', row: walletDebitResult.transactionRow, op: 'INSERT' });
                changes.push({ table: 'payments', row: walletDebitResult.paymentRow, op: 'INSERT' });
            }
            if (appOrder)
                changes.push({ table: 'customer_orders', row: db.prepare('SELECT * FROM customer_orders WHERE id=?').get(appOrder.id), op: 'UPDATE' });
            (0, saleOutbox_1.queueSaleChanges)(db, changes, billType === 'QUOTATION' ? [] : itemRecords.map(row => String(row.product_id)), branchId);
            if (submission)
                (0, saleSubmission_1.recordSaleSubmission)(db, submission, { id, invoice_number: invoiceNumber, bill_type: billType });
            // Audit log
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id, branchId,
                action: `CREATE_${billType}_BILL`, tableName: 'invoices', recordId: id,
                newValues: { bill_type: billType, total: finalTotalAmount },
            });
        });
        insertInvoice();
        void Promise.resolve().then(() => __importStar(require('../services/syncService'))).then(({ getSyncService }) => getSyncService().runSoon()).catch(() => undefined);
        // Bill/quotation notifications to customer — fire-and-forget, gated
        // per-event by the Notification Triggers settings (Issue 24a).
        if (payload.customer_id) {
            const event = billType === 'QUOTATION' ? 'quotation' : 'bill';
            const docWord = billType === 'QUOTATION' ? 'Quotation' : 'Invoice';
            void sendInvoiceNotifications(db, event, docWord, invoiceNumber, String(payload.customer_id), itemRecords, finalTotalAmount);
        }
        return { success: true, data: { id, invoice_number: invoiceNumber, bill_type: billType } };
    };
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:create', (_e, payload) => createInvoice(payload));
    // Convert an app order (channel='app') into exactly one invoice. Prices are
    // the order's locked unit_price; the invoice core (stock, FIFO, sync) is the
    // shared `createInvoice`.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'orders:convertToInvoice', async (_e, orderId, input = {}) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const perms = user?.role?.permissions || user?.permissions || {};
        if (!perms.all && !perms.employees && !perms.pos)
            return { success: false, error: 'Access required to convert an order' };
        const order = db.prepare('SELECT * FROM customer_orders WHERE id=?').get(String(orderId));
        if (!order)
            return { success: false, error: 'Order not found' };
        if (order.channel !== 'app')
            return { success: false, error: 'Only app orders can be converted with this action' };
        if (!perms.all && user?.branch_id && order.branch_id !== user.branch_id)
            return { success: false, error: 'Cannot convert an order from another branch' };
        const existingFor = () => db.prepare(`SELECT id, invoice_number FROM invoices WHERE id=? OR source_order_id=? ORDER BY created_at LIMIT 1`).get(order.invoice_id || '', order.id);
        const existing = existingFor();
        if (existing)
            return { success: true, data: { id: existing.id, invoice_number: existing.invoice_number, already_existed: true } };
        if (!['confirmed', 'processing', 'preparing', 'ready_for_delivery'].includes(String(order.status))) {
            return { success: false, error: 'Confirm the order before converting it to an invoice' };
        }
        const items = db.prepare('SELECT * FROM customer_order_items WHERE order_id=?').all(order.id);
        if (!items.length)
            return { success: false, error: 'This order has no items' };
        // Price changes: price-edit role + reason + audit row.
        const overrides = new Map();
        for (const o of input.price_overrides || []) {
            const item = items.find(i => i.id === o.item_id);
            if (!item)
                return { success: false, error: 'Unknown order line in price override' };
            const next = money(Number(o.unit_price));
            if (!Number.isFinite(next) || next < 0)
                return { success: false, error: 'Item price must be a valid non-negative amount' };
            if (Math.abs(next - Number(item.unit_price)) > 0.005)
                overrides.set(String(item.id), next);
        }
        const reason = String(input.reason || '').trim();
        if (overrides.size) {
            if (!(0, pinPolicy_1.isAdminTypeRole)(perms))
                return { success: false, error: 'Changing an app order price needs a user with price-edit permission' };
            if (reason.length < 3)
                return { success: false, error: 'A reason is required to change an app order price' };
        }
        // Clear stock message (the core also rolls back on any shortage).
        const settings = store.get('app_settings') || {};
        if (!settings.allow_negative_stock || (0, supermarketModule_1.usesSupermarketStock)(settings)) {
            const short = [];
            for (const i of items) {
                const have = db.prepare('SELECT COALESCE(SUM(quantity - COALESCE(damaged_qty,0)),0) q FROM stocks WHERE product_id=? AND branch_id=?')
                    .get(i.product_id, order.branch_id);
                if (Number(have.q) + 1e-9 < Number(i.quantity)) {
                    const name = db.prepare('SELECT name FROM products WHERE id=?').get(i.product_id)?.name || String(i.product_id);
                    short.push(`${name} (need ${Number(i.quantity)}, have ${Math.max(0, Number(have.q))})`);
                }
            }
            if (short.length)
                return { success: false, error: `Not enough stock to convert this order: ${short.join('; ')}. Nothing was invoiced.` };
        }
        // Lines with the order-time snapshot (net price + locked tax rate) go through the normal counter path (tax added on
        // top, same rounding), so the invoice equals a counter sale of the same item. Legacy orders without a snapshot and
        // lines whose price was overridden (entered as the final price) keep the tax inside the price.
        const lines = items.map(i => {
            const edited = overrides.has(String(i.id));
            const snap = !edited && i.net_unit_price != null;
            return {
                product_id: i.product_id, variant_id: i.variant_id || null, variant_title: i.variant_name || null,
                quantity: Number(i.quantity), discount_pct: 0,
                unit_price: snap ? Number(i.net_unit_price) : (overrides.get(String(i.id)) ?? Number(i.unit_price)),
                tax_inclusive: !snap,
                locked_tax_rate: i.tax_rate != null ? Number(i.tax_rate) : null,
            };
        });
        const fee = money(Number(order.delivery_fee) || 0);
        // The invoice total is items + delivery fee, i.e. exactly what the customer pays and the agent collects.
        const itemsTotal = money(lines.reduce((s, l) => {
            const taxable = money(l.unit_price * l.quantity);
            return s + (l.tax_inclusive ? taxable : taxable + money(taxable * (Number(l.locked_tax_rate) || 0) / 100));
        }, 0) + fee);
        const paidNow = order.payment_status === 'paid';
        const method = order.payment_method === 'bank_transfer' ? 'bank_transfer' : 'cash';
        const payload = {
            bill_type: 'RETAIL', branch_id: order.branch_id, customer_id: order.customer_id || null, items: lines, delivery_fee: fee,
            paid_amount: paidNow ? itemsTotal : 0,
            payments: paidNow && itemsTotal > 0 ? [{ method, amount: itemsTotal, reference: order.payment_reference || order.order_number }] : [],
            notes: `App order ${order.order_number}`,
        };
        let result;
        try {
            result = await createInvoice(payload, { appOrder: { id: String(order.id), orderNumber: String(order.order_number) } });
        }
        catch (err) {
            const again = existingFor() || db.prepare('SELECT id, invoice_number FROM invoices WHERE source_order_id=?').get(order.id);
            if (again && /UNIQUE/i.test(String(err.message)))
                return { success: true, data: { id: again.id, invoice_number: again.invoice_number, already_existed: true } };
            if (/Insufficient/i.test(String(err.message)))
                return { success: false, error: `Not enough stock to convert this order (${err.message}). Nothing was invoiced.` };
            throw err;
        }
        if (!result.success)
            return result;
        if (overrides.size) {
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id || null, branchId: String(order.branch_id), action: 'APP_ORDER_PRICE_OVERRIDE',
                tableName: 'invoices', recordId: result.data.id,
                oldValues: Object.fromEntries(items.filter(i => overrides.has(String(i.id))).map(i => [i.id, Number(i.unit_price)])),
                newValues: { prices: Object.fromEntries(overrides), reason, order_id: order.id },
            });
        }
        (0, auditLog_1.logAudit)(db, {
            userId: user?.id || null, branchId: String(order.branch_id), action: 'APP_ORDER_CONVERTED',
            tableName: 'customer_orders', recordId: String(order.id), newValues: { invoice_id: result.data.id, invoice_number: result.data.invoice_number },
        });
        return { success: true, data: { ...result.data, already_existed: false } };
    });
    // Convert QUOTATION → RETAIL (deducts stock, changes bill_type)
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:convert', async (_e, id) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
        if (!invoice)
            return { success: false, error: 'Invoice not found' };
        if (invoice.bill_type !== 'QUOTATION')
            return { success: false, error: 'Only QUOTATION bills can be converted' };
        if (invoice.status === 'cancelled' || invoice.status === 'expired') {
            return { success: false, error: 'Cannot convert a cancelled or expired quotation' };
        }
        {
            const perms = user?.role?.permissions || user?.permissions || {};
            if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
                return { success: false, error: 'Cannot convert a quotation from another branch' };
            }
        }
        const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(id);
        const movementRecords = [];
        const allocations = [];
        const convert = db.transaction(() => {
            const newNumber = getNextBillNumber(invoice.branch_id, 'RETAIL');
            // Deduct stock for each item
            for (const item of items) {
                if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings'))) {
                    const itemDiscount = items.reduce((sum, row) => sum + Number(row.discount_amount || 0), 0);
                    const globalDiscount = Math.max(0, Number(invoice.discount_amount || 0) - itemDiscount);
                    const netSubtotal = Number(invoice.subtotal || 0) - itemDiscount;
                    allocations.push(...(0, batchInventory_1.allocateSaleBatches)(db, {
                        invoiceId: id, invoiceItemId: item.id, productId: item.product_id,
                        branchId: String(invoice.branch_id), quantity: item.quantity,
                        unitSellingPrice: (item.unit_price - item.discount_amount / item.quantity) * (netSubtotal > 0 ? 1 - globalDiscount / netSubtotal : 1), method: undefined,
                    }));
                }
                const changed = db.prepare(`
            UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now')
            WHERE product_id = ? AND branch_id = ? AND quantity - COALESCE(damaged_qty,0) >= ?
          `).run(item.quantity, item.product_id, invoice.branch_id, item.quantity);
                if (!changed.changes) {
                    throw new Error(`Insufficient branch stock for product ${item.product_id}`);
                }
                movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                    product_id: item.product_id,
                    from_branch_id: invoice.branch_id,
                    to_branch_id: null,
                    quantity: item.quantity,
                    movement_type: 'SALE',
                    reference_order_id: id,
                    notes: `Quotation converted to ${newNumber}`,
                    created_by: user?.id || null,
                }));
            }
            db.prepare(`
          UPDATE invoices SET bill_type='RETAIL', status='completed',
            invoice_number=?, valid_until=NULL, updated_at=datetime('now')
          WHERE id=?
        `).run(newNumber, id);
            // Record payment if provided
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id, branchId: invoice.branch_id,
                action: 'CONVERT_QUOTATION', tableName: 'invoices', recordId: id,
            });
            return newNumber;
        });
        const newNumber = convert();
        for (const allocation of allocations) {
            await (0, syncQueue_1.enqueuSync)('sale_batch_allocations', allocation.id, 'INSERT', { ...allocation });
            const batch = db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id);
            await (0, syncQueue_1.enqueuSync)('product_batches', allocation.batch_id, 'UPDATE', batch);
        }
        await (0, syncQueue_1.enqueuSync)('invoices', id, 'UPDATE', { id, bill_type: 'RETAIL', status: 'completed', invoice_number: newNumber });
        for (const movement of movementRecords) {
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            await (0, stockSync_1.syncStockRow)(db, String(movement.product_id), String(movement.from_branch_id || movement.to_branch_id));
        }
        return { success: true, data: { invoice_number: newNumber } };
    });
    // Approve a CREDIT bill (manager only, cannot be same as creator)
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:approveCreditBill', async (_e, id) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
        if (!invoice)
            return { success: false, error: 'Invoice not found' };
        if (invoice.bill_type !== 'CREDIT')
            return { success: false, error: 'Not a credit bill' };
        if (invoice.cashier_id === user?.id) {
            return { success: false, error: 'Creator cannot approve. Another manager must approve.' };
        }
        {
            const perms = user?.role?.permissions || user?.permissions || {};
            if (!perms.all && !perms.employees)
                return { success: false, error: 'Manager access required to approve a credit bill' };
            if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
                return { success: false, error: 'Cannot approve a credit bill from another branch' };
            }
        }
        db.prepare(`
        UPDATE invoices SET approved_by=?, status='completed', updated_at=datetime('now') WHERE id=?
      `).run(user?.id, id);
        (0, auditLog_1.logAudit)(db, {
            userId: user?.id, branchId: invoice.branch_id,
            action: 'APPROVE_CREDIT_BILL', tableName: 'invoices', recordId: id,
        });
        await (0, syncQueue_1.enqueuSync)('invoices', id, 'UPDATE', { id, approved_by: user?.id, status: 'completed' });
        return { success: true };
    });
    // Add payment to a CREDIT bill
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:addCreditPayment', async (_e, payload) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(payload.invoice_id);
        if (!invoice)
            return { success: false, error: 'Invoice not found' };
        if (!(Number(payload.amount) > 0))
            return { success: false, error: 'Enter a valid payment amount' };
        {
            const perms = user?.role?.permissions || user?.permissions || {};
            if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
                return { success: false, error: 'Cannot post a payment against a bill from another branch' };
            }
        }
        let paymentRow = null;
        let updatedInvoice = null;
        let ledgerId = null;
        const addPayment = db.transaction(() => {
            const paymentId = crypto_1.default.randomUUID();
            db.prepare(`
          INSERT INTO payments (id, invoice_id, method, amount, reference, received_by)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(paymentId, payload.invoice_id, payload.method, payload.amount, payload.reference || null, user?.id);
            paymentRow = {
                id: paymentId, invoice_id: payload.invoice_id, method: payload.method,
                amount: payload.amount, reference: payload.reference || null, received_by: user?.id || null,
            };
            const newPaid = invoice.paid_amount + payload.amount;
            const newDue = Math.max(0, invoice.total_amount - newPaid);
            const newStatus = newDue <= 0 ? 'completed' : 'completed';
            db.prepare(`
          UPDATE invoices SET paid_amount=?, due_amount=?, status=?, updated_at=datetime('now') WHERE id=?
        `).run(newPaid, newDue, newStatus, payload.invoice_id);
            updatedInvoice = { ...invoice, paid_amount: newPaid, due_amount: newDue, status: newStatus };
            // Update credit_ledger
            db.prepare(`
          UPDATE credit_ledger SET amount_paid = amount_paid + ?,
            status = CASE WHEN amount_paid + ? >= amount_due THEN 'paid' ELSE 'outstanding' END,
            updated_at = datetime('now')
          WHERE invoice_id = ?
        `).run(payload.amount, payload.amount, payload.invoice_id);
            ledgerId = db.prepare(`SELECT id FROM credit_ledger WHERE invoice_id = ?`).get(payload.invoice_id)?.id ?? null;
            // Update customer outstanding
            if (invoice.customer_id) {
                db.prepare(`
            UPDATE customers SET outstanding_due = MAX(0, outstanding_due - ?), updated_at=datetime('now') WHERE id=?
          `).run(payload.amount, invoice.customer_id);
            }
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id, branchId: invoice.branch_id,
                action: 'CREDIT_PAYMENT', tableName: 'invoices', recordId: payload.invoice_id,
                newValues: { amount: payload.amount, method: payload.method },
            });
        });
        addPayment();
        if (paymentRow)
            await (0, syncQueue_1.enqueuSync)('payments', String(paymentRow.id), 'INSERT', paymentRow);
        if (updatedInvoice)
            await (0, syncQueue_1.enqueuSync)('invoices', payload.invoice_id, 'UPDATE', updatedInvoice);
        if (ledgerId) {
            const ledgerRow = db.prepare(`SELECT * FROM credit_ledger WHERE id = ?`).get(ledgerId);
            await (0, syncQueue_1.enqueuSync)('credit_ledger', ledgerId, 'UPDATE', ledgerRow);
        }
        if (invoice.customer_id)
            await (0, stockSync_1.syncCustomerRow)(db, String(invoice.customer_id));
        return { success: true };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:list', (_e, filters = {}) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const perms = user?.role?.permissions
            || user?.permissions || {};
        const isSuperAdmin = Boolean(perms.all);
        let sql = `
        SELECT i.*, c.name as customer_name, b.name as branch_name,
               u.name as cashier_name, a.name as approver_name
        FROM invoices i
        LEFT JOIN customers c ON c.id = i.customer_id
        LEFT JOIN branches b ON b.id = i.branch_id
        LEFT JOIN users u ON u.id = i.cashier_id
        LEFT JOIN users a ON a.id = i.approved_by
        WHERE 1=1
      `;
        const params = [];
        // `all_branches` must only bypass branch scoping for an actually global
        // caller — it was previously honored for any renderer-supplied filter,
        // so a non-admin session could read every branch's invoices by passing
        // { all_branches: true } to a direct IPC call.
        if (!isSuperAdmin) {
            sql += ' AND i.branch_id = ?';
            params.push(user?.branch_id || defaultBranchId());
        }
        if (isSuperAdmin && filters.branch_id) {
            sql += ' AND i.branch_id = ?';
            params.push(filters.branch_id);
        }
        if (filters.bill_type) {
            sql += ' AND i.bill_type = ?';
            params.push(filters.bill_type);
        }
        if (filters.status) {
            sql += ' AND i.status = ?';
            params.push(filters.status);
        }
        if (filters.customer_id) {
            sql += ' AND i.customer_id = ?';
            params.push(filters.customer_id);
        }
        if (filters.date_from) {
            sql += " AND date(i.created_at,'+330 minutes') >= ?";
            params.push(filters.date_from);
        }
        if (filters.date_to) {
            sql += " AND date(i.created_at,'+330 minutes') <= ?";
            params.push(filters.date_to);
        }
        if (filters.search) {
            sql += ' AND (i.invoice_number LIKE ? OR c.name LIKE ?)';
            const term = `%${filters.search}%`;
            params.push(term, term);
        }
        sql += ' ORDER BY i.created_at DESC LIMIT 500';
        return { success: true, data: db.prepare(sql).all(...params) };
    });
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:get', (_e, id) => {
        const db = (0, database_1.getDb)();
        const invoice = db.prepare(`
        SELECT i.*, c.name as customer_name, u.name as cashier_name, a.name as approver_name
        FROM invoices i
        LEFT JOIN customers c ON c.id = i.customer_id
        LEFT JOIN users u ON u.id = i.cashier_id
        LEFT JOIN users a ON a.id = i.approved_by
        WHERE i.id = ?
      `).get(id);
        if (!invoice)
            return { success: true, data: undefined };
        const user = getAuthUser();
        const perms = user?.role?.permissions || user?.permissions || {};
        if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
            return { success: false, error: 'Cannot access a bill from another branch' };
        }
        const items = db.prepare(`
        SELECT ii.*, p.name as product_name, p.sku, pv.variant_name
        FROM invoice_items ii
        LEFT JOIN product_variants pv ON pv.id = ii.variant_id
        LEFT JOIN products p ON p.id = ii.product_id
        WHERE ii.invoice_id = ?
      `).all(id);
        const payments = db.prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY paid_at').all(id);
        const ledger = db.prepare('SELECT * FROM credit_ledger WHERE invoice_id = ?').all(id);
        return { success: true, data: { ...invoice, items, payments, ledger } };
    });
    // Cancel invoice — restore stock for RETAIL and CREDIT bills
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:cancel', async (_e, id, reason) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const invoice = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
        if (!invoice)
            return { success: false, error: 'Invoice not found' };
        if (invoice.locked_at)
            return { success: false, error: 'Invoice is locked for day-end. Contact admin.' };
        // Cancelling a RETAIL/CREDIT bill reverses real stock, credit ledger,
        // coupon, and wallet state — that needs a manager, not just whoever's
        // logged in. A QUOTATION never touched stock, so its own creator can
        // still cancel it (matches existing UI: QuotationsPage lets a cashier
        // cancel a quote they raised); anyone else still needs manager+.
        const perms = user?.role?.permissions || user?.permissions || {};
        const isManager = Boolean(perms.all || perms.employees);
        const isOwnQuotation = invoice.bill_type === 'QUOTATION' && String(invoice.cashier_id) === String(user?.id);
        if (!isManager && !isOwnQuotation) {
            return { success: false, error: 'Manager access required to cancel this bill' };
        }
        if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
            return { success: false, error: 'Cannot cancel a bill from another branch' };
        }
        const movementRecords = [];
        let couponReversals = [];
        let walletReversals = [];
        let reversedBatchAllocations = [];
        const cancel = db.transaction(() => {
            if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && db.prepare("SELECT 1 FROM returns WHERE invoice_id=? AND status!='cancelled' LIMIT 1").get(id))
                throw new Error('Cancel the existing sale returns before cancelling this invoice');
            // Restore stock for RETAIL and CREDIT bills (not QUOTATION — stock was never deducted)
            if (invoice.bill_type !== 'QUOTATION' && invoice.status !== 'cancelled') {
                const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=?').all(id);
                for (const item of items) {
                    db.prepare(`
              UPDATE stocks SET quantity = quantity + ?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=?
            `).run(item.quantity, item.product_id, invoice.branch_id);
                    movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                        product_id: item.product_id,
                        from_branch_id: null,
                        to_branch_id: invoice.branch_id,
                        quantity: item.quantity,
                        movement_type: 'ADJUSTMENT',
                        reference_order_id: id,
                        notes: `Invoice cancelled: ${reason || 'No reason provided'}`,
                        created_by: user?.id || null,
                    }));
                }
                reversedBatchAllocations = (0, batchInventory_1.reverseInvoiceBatchAllocations)(db, id);
            }
            // Reverse credit_ledger entry
            if (invoice.bill_type === 'CREDIT' && invoice.customer_id) {
                const ledger = db.prepare(`
            SELECT COALESCE(SUM(amount_due - amount_paid), 0) as balance
            FROM credit_ledger WHERE invoice_id=? AND status='outstanding'
          `).get(id);
                if (ledger.balance > 0) {
                    db.prepare(`
              UPDATE customers SET outstanding_due = MAX(0, outstanding_due - ?), updated_at=datetime('now') WHERE id=?
            `).run(ledger.balance, invoice.customer_id);
                }
                db.prepare(`UPDATE credit_ledger SET status='cancelled', updated_at=datetime('now') WHERE invoice_id=?`).run(id);
            }
            // Restore coupon balance for any redemptions on this invoice
            if (invoice.status !== 'cancelled') {
                couponReversals = (0, coupons_1.reverseCouponForInvoice)(db, id, user?.id || null);
            }
            // Restore SmartBuy Wallet balance for any POS-purchase debit on this
            // invoice — a new reversal transaction, never deleting the original.
            if (invoice.status !== 'cancelled') {
                walletReversals = (0, smartbuyWallet_1.reverseWalletForInvoice)(db, id, user?.id || null);
            }
            db.prepare(`UPDATE invoices SET status='cancelled', updated_at=datetime('now') WHERE id=?`).run(id);
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id, branchId: invoice.branch_id,
                action: 'CANCEL_INVOICE', tableName: 'invoices', recordId: id,
                newValues: { reason: reason || 'No reason provided' },
            });
        });
        cancel();
        await (0, syncQueue_1.enqueuSync)('invoices', id, 'UPDATE', { id, status: 'cancelled' });
        for (const movement of movementRecords) {
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            await (0, stockSync_1.syncStockRow)(db, String(movement.product_id), String(movement.from_branch_id || movement.to_branch_id));
        }
        for (const allocation of reversedBatchAllocations) {
            const updatedAllocation = db.prepare('SELECT * FROM sale_batch_allocations WHERE id=?').get(allocation.id);
            const updatedBatch = db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id);
            await (0, syncQueue_1.enqueuSync)('sale_batch_allocations', allocation.id, 'UPDATE', updatedAllocation);
            await (0, syncQueue_1.enqueuSync)('product_batches', allocation.batch_id, 'UPDATE', updatedBatch);
        }
        if (invoice.bill_type === 'CREDIT' && invoice.customer_id) {
            await (0, stockSync_1.syncCustomerRow)(db, String(invoice.customer_id));
        }
        for (const reversal of couponReversals) {
            await (0, syncQueue_1.enqueuSync)('coupons', reversal.couponId, 'UPDATE', reversal.couponRow);
            await (0, syncQueue_1.enqueuSync)('coupon_redemptions', reversal.redemptionId, 'INSERT', reversal.redemptionRow);
        }
        for (const reversal of walletReversals) {
            await (0, syncQueue_1.enqueuSync)('smartbuy_wallet', reversal.walletId, 'UPDATE', reversal.walletRow);
            await (0, syncQueue_1.enqueuSync)('smartbuy_wallet_transactions', reversal.transactionId, 'INSERT', reversal.transactionRow);
        }
        return { success: true };
    });
    // Corrects a single line item's quantity/price on an already-completed
    // invoice. Deliberately narrow — no item add/delete, no customer/payment
    // changes, no void (that stays on invoices:cancel). Non-admins must supply
    // an edit_request_id from an approved editRequests row; it's re-validated
    // and consumed inside this same transaction so there's no check-then-use race.
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:applyEdit', async (_e, id, payload) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const perms = user?.role?.permissions
            || user?.permissions || {};
        const isAdmin = Boolean(perms.all);
        const invoice = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
        if (!invoice)
            return { success: false, error: 'Invoice not found' };
        if (invoice.status !== 'completed')
            return { success: false, error: 'Only completed invoices can be corrected this way' };
        if (invoice.locked_at)
            return { success: false, error: 'Invoice is locked for day-end. Contact admin.' };
        const item = db.prepare('SELECT * FROM invoice_items WHERE id=? AND invoice_id=?')
            .get(payload.item_id, id);
        if (!item)
            return { success: false, error: 'Invoice line item not found' };
        const newQty = Number(payload.new_quantity);
        const newPrice = Number(payload.new_unit_price);
        if (!(newQty > 0) || newPrice < 0)
            return { success: false, error: 'Enter a valid quantity and price' };
        const money = (v) => Math.round(v * 100) / 100;
        const discountPct = Number(item.discount_pct || 0);
        const taxRate = Number(item.tax_rate || 0);
        const newGross = newQty * newPrice;
        const newDiscountAmount = money(newGross * discountPct / 100);
        const newTaxAmount = money((newGross - newDiscountAmount) * taxRate / 100);
        const newLineTotal = money(newGross - newDiscountAmount + newTaxAmount);
        const deltaQuantity = newQty - Number(item.quantity);
        const deltaLineTotal = money(newLineTotal - Number(item.line_total));
        const movementRecords = [];
        db.transaction(() => {
            if (!isAdmin) {
                const request = db.prepare(`
            SELECT id FROM edit_requests
            WHERE id=? AND status='approved' AND approved_expires_at > datetime('now')
              AND requested_by=? AND target_table='invoices' AND target_record_id=?
          `).get(payload.edit_request_id, user?.id, id);
                if (!request)
                    throw new Error('Edit request no longer valid — please request approval again');
                db.prepare(`UPDATE edit_requests SET status='consumed', consumed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`)
                    .run(request.id);
            }
            if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings')) && invoice.bill_type !== 'QUOTATION') {
                if (db.prepare("SELECT 1 FROM returns WHERE invoice_id=? AND status!='cancelled' LIMIT 1").get(id))
                    throw new Error('Cancel the existing sale returns before correcting this invoice');
                const tracked = db.prepare('SELECT 1 FROM sale_batch_allocations WHERE invoice_item_id=? LIMIT 1').get(item.id);
                if (deltaQuantity > 0)
                    (0, batchInventory_1.allocateSaleBatches)(db, { invoiceId: id, invoiceItemId: String(item.id), productId: String(item.product_id), branchId: String(invoice.branch_id), quantity: deltaQuantity, unitSellingPrice: newPrice, method: undefined });
                if (deltaQuantity < 0 && tracked)
                    (0, batchInventory_1.reduceSaleBatchQuantity)(db, String(item.id), -deltaQuantity);
                const batches = db.prepare('SELECT b.* FROM sale_batch_allocations a JOIN product_batches b ON b.id=a.batch_id WHERE a.invoice_item_id=? AND a.quantity>a.returned_quantity').all(String(item.id));
                for (const batch of batches)
                    (0, purchaseMath_1.validateMrp)(newPrice * (1 - discountPct / 100) * (1 + taxRate / 100), batch.mrp);
            }
            db.prepare(`
          UPDATE invoice_items
          SET quantity=?, unit_price=?, discount_amount=?, tax_amount=?, line_total=?, updated_at=datetime('now')
          WHERE id=?
        `).run(newQty, newPrice, newDiscountAmount, newTaxAmount, newLineTotal, item.id);
            if (deltaQuantity !== 0 && invoice.bill_type !== 'QUOTATION') {
                // A quantity increase sells more (stock decreases further); a decrease restores stock.
                if (deltaQuantity > 0) {
                    const changed = db.prepare(`
              UPDATE stocks SET quantity = quantity - ?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?
            `).run(deltaQuantity, item.product_id, invoice.branch_id, deltaQuantity);
                    if (!changed.changes)
                        throw new Error('Insufficient stock for this invoice quantity increase');
                }
                else {
                    db.prepare(`
              UPDATE stocks SET quantity = quantity + ?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=?
            `).run(Math.abs(deltaQuantity), item.product_id, invoice.branch_id);
                }
                movementRecords.push((0, stockMovement_1.insertStockMovement)(db, {
                    product_id: item.product_id,
                    from_branch_id: deltaQuantity > 0 ? invoice.branch_id : null,
                    to_branch_id: deltaQuantity < 0 ? invoice.branch_id : null,
                    quantity: Math.abs(deltaQuantity),
                    movement_type: 'ADJUSTMENT',
                    reference_order_id: id,
                    notes: `Invoice item correction on ${invoice.invoice_number}`,
                    created_by: user?.id || null,
                }));
            }
            const newSubtotal = money(Number(invoice.subtotal) + (newGross - Number(item.quantity) * Number(item.unit_price)));
            const newDiscount = money(Number(invoice.discount_amount) + (newDiscountAmount - Number(item.discount_amount)));
            const newTax = money(Number(invoice.tax_amount) + (newTaxAmount - Number(item.tax_amount)));
            const newTotal = money(Number(invoice.total_amount) + deltaLineTotal);
            const newDue = money(Number(invoice.due_amount) + deltaLineTotal);
            db.prepare(`
          UPDATE invoices
          SET subtotal=?, discount_amount=?, tax_amount=?, total_amount=?, due_amount=?, updated_at=datetime('now')
          WHERE id=?
        `).run(newSubtotal, newDiscount, newTax, newTotal, Math.max(0, newDue), id);
            if (invoice.bill_type === 'CREDIT' && deltaLineTotal !== 0) {
                db.prepare(`
            UPDATE credit_ledger SET amount_due = MAX(0, amount_due + ?), updated_at=datetime('now')
            WHERE invoice_id=? AND status='outstanding'
          `).run(deltaLineTotal, id);
                if (invoice.customer_id) {
                    db.prepare(`
              UPDATE customers SET outstanding_due = MAX(0, outstanding_due + ?), updated_at=datetime('now') WHERE id=?
            `).run(deltaLineTotal, invoice.customer_id);
                }
            }
            if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings'))) {
                const lines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=?').all(id);
                const discounts = lines.reduce((sum, row) => sum + Number(row.discount_amount || 0), 0);
                const base = newSubtotal - discounts;
                const factor = base > 0 ? 1 - Math.max(0, newDiscount - discounts) / base : 1;
                for (const line of lines)
                    db.prepare("UPDATE sale_batch_allocations SET unit_selling_price=?,updated_at=datetime('now') WHERE invoice_item_id=?")
                        .run((Number(line.unit_price) - Number(line.discount_amount) / Number(line.quantity)) * factor, line.id);
            }
            (0, auditLog_1.logAudit)(db, {
                userId: user?.id || null, branchId: invoice.branch_id,
                action: 'INVOICE_ITEM_CORRECTED', tableName: 'invoices', recordId: id,
                oldValues: { quantity: item.quantity, unit_price: item.unit_price, line_total: item.line_total },
                newValues: { quantity: newQty, unit_price: newPrice, line_total: newLineTotal },
            });
        })();
        await (0, syncQueue_1.enqueuSync)('invoice_items', String(item.id), 'UPDATE', {
            id: item.id, quantity: newQty, unit_price: newPrice,
            discount_amount: newDiscountAmount, tax_amount: newTaxAmount, line_total: newLineTotal,
        });
        const updatedInvoice = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
        if ((0, supermarketModule_1.usesSupermarketStock)(store.get('app_settings'))) {
            const allocations = db.prepare('SELECT * FROM sale_batch_allocations WHERE invoice_id=?').all(id);
            for (const row of allocations) {
                await (0, syncQueue_1.enqueuSync)('sale_batch_allocations', row.id, 'UPDATE', { ...row });
                await (0, syncQueue_1.enqueuSync)('product_batches', row.batch_id, 'UPDATE', db.prepare('SELECT * FROM product_batches WHERE id=?').get(row.batch_id));
            }
        }
        await (0, syncQueue_1.enqueuSync)('invoices', id, 'UPDATE', updatedInvoice);
        for (const movement of movementRecords) {
            await (0, syncQueue_1.enqueuSync)('stock_movements', String(movement.id), 'INSERT', movement);
            await (0, stockSync_1.syncStockRow)(db, String(movement.product_id), String(movement.from_branch_id || movement.to_branch_id));
        }
        if (invoice.bill_type === 'CREDIT' && deltaLineTotal !== 0 && invoice.customer_id) {
            await (0, stockSync_1.syncCustomerRow)(db, String(invoice.customer_id));
        }
        if (!isAdmin && payload.edit_request_id) {
            await (0, syncQueue_1.enqueuSync)('edit_requests', payload.edit_request_id, 'UPDATE', { id: payload.edit_request_id, status: 'consumed' });
        }
        return { success: true };
    });
    // List pending-approval credit bills
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:pendingApproval', (_e) => {
        const db = (0, database_1.getDb)();
        const user = getAuthUser();
        const rows = db.prepare(`
        SELECT i.*, c.name as customer_name, u.name as cashier_name
        FROM invoices i
        LEFT JOIN customers c ON c.id = i.customer_id
        LEFT JOIN users u ON u.id = i.cashier_id
        WHERE i.bill_type = 'CREDIT' AND i.status = 'pending_approval' AND i.branch_id = ?
        ORDER BY i.created_at DESC
      `).all(user?.branch_id || defaultBranchId());
        return { success: true, data: rows };
    });
    // Get credit summary for a customer
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:creditSummary', (_e, customerId) => {
        const db = (0, database_1.getDb)();
        const customer = db.prepare('SELECT credit_limit, outstanding_due FROM customers WHERE id=?')
            .get(customerId);
        const ledger = db.prepare(`
        SELECT COALESCE(SUM(amount_due), 0) as total_due,
               COALESCE(SUM(amount_paid), 0) as total_paid,
               COALESCE(SUM(amount_due - amount_paid), 0) as balance
        FROM credit_ledger WHERE customer_id=? AND status='outstanding'
      `).get(customerId);
        return {
            success: true,
            data: {
                credit_limit: customer?.credit_limit || 0,
                outstanding_due: ledger.balance,
                available_credit: Math.max(0, (customer?.credit_limit || 0) - ledger.balance),
            }
        };
    });
    // Download past sales import template (.xlsx)
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:downloadTemplate', async () => {
        return (0, salesImportExport_1.downloadPastSalesTemplate)();
    });
    // Import past sales from Excel (.xlsx, .xls, .csv)
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:importExcel', async (_e, options) => {
        return (0, salesImportExport_1.importSalesFromExcel)(options);
    });
    // Export bills / sales output to Excel (.xlsx)
    (0, ipcHandler_1.safeHandle)(ipcMain, 'invoices:exportExcel', async (_e, filters) => {
        return (0, salesImportExport_1.exportBillsToExcel)(filters);
    });
}
