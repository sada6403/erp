import { queueSaleChanges } from '../services/saleOutbox'
import { saleSubmissionIdentity, replaySaleSubmission, recordSaleSubmission } from '../services/saleSubmission'
import { deductVariantStock } from '../services/variantInventory'
import { usesSupermarketStock } from '../services/supermarketModule'
import { getTerminalHub } from '../services/branchHubRuntime'
import { claimBillingInvoice } from '../branchHub/billing'
import type { IpcMain } from 'electron'
import type Database from 'better-sqlite3'
import { getDb } from '../database'
import crypto from 'crypto'
import { enqueuSync, enqueueProductVariantRows } from '../services/syncQueue'
import { logAudit } from '../services/auditLog'
import { createCompanyStore } from '../services/companyWorkspace'
import { insertStockMovement } from '../services/stockMovement'
import { syncStockRow, syncCustomerRow } from '../services/stockSync'
import { redeemCouponInTransaction, reverseCouponForInvoice, type CouponRedemptionResult } from './coupons'
import { debitWalletForInvoice, reverseWalletForInvoice, type WalletDebitResult, type WalletReversalResult } from '../services/smartbuyWallet'
import { reserveWalletSpend } from '../services/walletOnline'
import { resolveApplicableDiscount } from './discounts'
import { safeHandle } from './ipcHandler'
import { computeAndRecordCommission } from '../services/commissionEngine'
import { isAdminTypeRole } from '../services/pinPolicy'
import { sendEmail, invoiceEmailHtml } from '../services/emailService'
import { sendSms } from '../services/smsService'
import { sendWhatsApp } from '../services/whatsappService'
import { notificationAllowed } from '../services/chitNotifications'
import { isDeviceLocked } from '../services/licenseService'
import { checkServer } from '../services/orderServerCheck'
import { label } from '../services/orderBook'
import { downloadPastSalesTemplate, importSalesFromExcel, exportBillsToExcel } from '../services/salesImportExport'
import { reduceSaleBatchQuantity, quoteBatchPrice, allocateSaleBatches, reverseInvoiceBatchAllocations, type SaleBatchAllocation } from '../services/batchInventory'
import {validateMrp} from '../lib/purchaseMath'
import { appendInvoiceItems } from '../services/appendInvoiceItems'

const store = createCompanyStore()

// Best-effort bill/quotation notifications — fired after the sale is already
// committed and never awaited by the caller, so a slow/failed send can't
// delay or block the cashier's response. Each channel is gated by BOTH the
// global channel toggle (email/sms/whatsapp_enabled) and the per-event
// "Notification Triggers" toggle (Settings → Communications) via
// notificationAllowed() — see electron/services/chitNotifications.ts. A
// failed or skipped channel never blocks the others.
async function sendInvoiceNotifications(
  db: Database.Database, event: 'bill' | 'quotation', docWord: string,
  invoiceNumber: string, customerId: string,
  itemRecords: Record<string, unknown>[], totalAmount: number
): Promise<void> {
  try {
    // Settings are persisted as one nested blob under 'app_settings' (see
    // electron/ipc/settings.ts's settings:update) — a flat store.get('email_enabled')
    // reads a key that's never written and always falls back to its default.
    const settings = (store.get('app_settings') as Record<string, unknown>) || {}
    const wantEmail = notificationAllowed(settings, event, 'email')
    const wantSms = notificationAllowed(settings, event, 'sms')
    const wantWhatsapp = notificationAllowed(settings, event, 'whatsapp')
    if (!wantEmail && !wantSms && !wantWhatsapp) return
    if (!itemRecords.length) return

    const customer = db.prepare('SELECT name, email, phone FROM customers WHERE id=?')
      .get(customerId) as { name?: string; email?: string; phone?: string } | undefined
    if (!customer) return

    const companyName = String(settings.company_name ?? 'POS System')
    const currency = String(settings.currency_symbol ?? 'Rs.')
    const fmt = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

    if (wantEmail && customer.email) {
      const productIds = itemRecords.map(r => String(r.product_id))
      const products = db.prepare(
        `SELECT id, name FROM products WHERE id IN (${productIds.map(() => '?').join(',')})`
      ).all(...productIds) as { id: string; name: string }[]
      const nameById = new Map(products.map(p => [p.id, p.name]))
      await sendEmail({
        to: customer.email,
        subject: `${docWord} #${invoiceNumber} from ${companyName}`,
        html: invoiceEmailHtml({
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
      }).catch(() => {})
    }

    if ((wantSms || wantWhatsapp) && customer.phone) {
      const shortMessage = `${companyName}: Your ${docWord.toLowerCase()} #${invoiceNumber} total is ${currency}${fmt(totalAmount)}. Thank you!`
      if (wantSms) await sendSms({ to: customer.phone, message: shortMessage, event }).catch(() => {})
      if (wantWhatsapp) await sendWhatsApp({ to: customer.phone, message: shortMessage }).catch(() => {})
    }
  } catch (err) {
    console.error(`[invoices:create] ${event} notification failed`, err)
  }
}

export type BillType = 'RETAIL' | 'QUOTATION' | 'CREDIT'

const BILL_PREFIX: Record<BillType, string> = {
  RETAIL:    'INV',
  QUOTATION: 'QT',
  CREDIT:    'CR',
}

// Atomic sequence counter: {BRANCH_CODE}-{COUNTER_PREFIX}-{PREFIX}-{YEAR}-{SEQ:0004}
export function getNextBillNumber(branchId: string, billType: BillType): string {
  const db = getDb()
  const year = new Date().getFullYear()
  const prefix = BILL_PREFIX[billType]
  const settings = (store.get('app_settings') as Record<string, unknown>) || {}
  const hub = getTerminalHub()
  const rawPrefix = hub ? hub.config.terminalId.toUpperCase() : String(settings.counter_prefix || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  const counterPart = rawPrefix ? `${rawPrefix}-` : ''

  const branch = db.prepare('SELECT code, name FROM branches WHERE id = ?').get(branchId) as
    { code: string | null; name: string } | undefined
  const branchCode = (branch?.code || branch?.name?.slice(0, 4) || 'BR').toUpperCase().replace(/\s+/g, '')

  const seqId = `${branchId}-${rawPrefix ? rawPrefix + '-' : ''}${billType}-${year}`
  let row = db.prepare('SELECT last_seq FROM bill_sequences WHERE branch_id=? AND bill_type=? AND year=?')
    .get(branchId, billType, year) as { last_seq: number } | undefined

  if (!row) {
    db.prepare(`
      INSERT OR IGNORE INTO bill_sequences (id, branch_id, bill_type, year, last_seq)
      VALUES (?, ?, ?, ?, 1)
    `).run(seqId, branchId, billType, year)
    row = { last_seq: 1 }
  } else {
    db.prepare(`
      UPDATE bill_sequences SET last_seq = last_seq + 1
      WHERE branch_id=? AND bill_type=? AND year=?
    `).run(branchId, billType, year)
    row = db.prepare('SELECT last_seq FROM bill_sequences WHERE branch_id=? AND bill_type=? AND year=?')
      .get(branchId, billType, year) as { last_seq: number }
  }

  const seq = String(row.last_seq).padStart(4, '0')
  return `${branchCode}-${counterPart}${prefix}-${year}-${seq}`
}

function getAuthUser() {
  return store.get('auth_user') as Record<string, unknown>
}

function defaultBranchId() {
  return 'b1111111-1111-4111-8111-111111111111'
}

const money = (v: number) => Math.round((Number(v) || 0) * 100) / 100

// App prices are tax-inclusive (DECISIONS.md), so the tax inside a line is
// derived from the locked gross instead of being added on top.
const inclusiveTax = (gross: number, ratePct: number) => ratePct > 0 ? money(gross - gross / (1 + ratePct / 100)) : 0


// When an app order is marked paid (slip verified, or cash collected on delivery)
// after its invoice exists, record the payment on the invoice so it stops being due.
export async function settleAppOrderInvoice(orderId: string, userId: string | null): Promise<void> {
  const db = getDb()
  const inv = db.prepare('SELECT id, branch_id, customer_id, total_amount, due_amount FROM invoices WHERE source_order_id=?').get(orderId) as
    { id: string; branch_id: string; customer_id: string | null; total_amount: number; due_amount: number } | undefined
  if (!inv || Number(inv.due_amount) <= 0.005) return
  const order = db.prepare('SELECT order_number, payment_method, payment_reference FROM customer_orders WHERE id=?').get(orderId) as
    { order_number: string; payment_method: string | null; payment_reference: string | null }
  const due = money(Number(inv.due_amount))
  const paymentId = crypto.randomUUID()
  const row = { id: paymentId, invoice_id: inv.id, method: order.payment_method === 'bank_transfer' ? 'bank_transfer' : 'cash', amount: due, reference: order.payment_reference || order.order_number, received_by: userId }
  db.transaction(() => {
    db.prepare('INSERT INTO payments (id, invoice_id, method, amount, reference, received_by) VALUES (?,?,?,?,?,?)')
      .run(row.id, row.invoice_id, row.method, row.amount, row.reference, row.received_by)
    db.prepare(`UPDATE invoices SET paid_amount=total_amount, due_amount=0, updated_at=datetime('now') WHERE id=?`).run(inv.id)
    if (inv.customer_id) db.prepare(`UPDATE customers SET outstanding_due = MAX(0, outstanding_due - ?), updated_at=datetime('now') WHERE id=?`).run(due, inv.customer_id)
    logAudit(db, { userId, branchId: inv.branch_id, action: 'APP_ORDER_INVOICE_PAID', tableName: 'invoices', recordId: inv.id, newValues: { amount: due, order_id: orderId } })
  })()
  await enqueuSync('payments', paymentId, 'INSERT', row)
  await enqueuSync('invoices', inv.id, 'UPDATE', { id: inv.id, paid_amount: inv.total_amount, due_amount: 0 })
  if (inv.customer_id) await syncCustomerRow(db, inv.customer_id)
}

// App-order lines carry the tax rate that was locked when the customer ordered; counter lines use the product's.
const lineTaxRate = (item: Record<string, unknown>, real: { tax_rate: number }, isApp: boolean) =>
  isApp && item.locked_tax_rate != null ? Number(item.locked_tax_rate) || 0 : Number(real.tax_rate) || 0

interface AppOrderSource { id: string; orderNumber: string; keepStatus: boolean }

export function registerInvoiceHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'invoices:appendItems', async (_e, id: string, payload) => {
    if (isDeviceLocked()) return { success: false, error: 'Device is locked' }
    const db = getDb()
    const appended = appendInvoiceItems(db, getAuthUser(), (store.get('app_settings') as Record<string, unknown>) || {}, id, payload)
    for (const entry of appended.sync) await enqueuSync(entry.table, entry.id, entry.op, entry.row)
    for (const productId of appended.stockProducts) await syncStockRow(db, productId, appended.result.branch_id)
    return { success: true, data: appended.result }
  })
  // Get next bill number preview
  safeHandle(ipcMain, 'invoices:nextNumber', (_e, billType: BillType = 'RETAIL') => {
    const user = getAuthUser()
    const branchId = (user?.branch_id as string) || defaultBranchId()
    const number = getNextBillNumber(branchId, billType)
    return { success: true, data: number }
  })

  // Create invoice — handles all 3 bill types
  // Shared invoice core. `invoices:create` (cashier) and `orders:convertToInvoice`
  // (app orders) both go through here so stock, FIFO batches, commission and
  // sync enqueue are never duplicated. `opts.appOrder` is only ever supplied by
  // the main process, never by the renderer.
  const buildInvoice = async (payload: any, opts: { appOrder?: AppOrderSource; walletTransactionId?: string }) => {
      // Phase 1 device-authorization work — defense in depth alongside the
      // App.tsx route-level lock screen: a locked device can't record a
      // sale via this handler even if the renderer's guard were somehow
      // bypassed (e.g. devtools driving IPC directly).
      if (isDeviceLocked()) {
        return { success: false, error: 'This device is not currently activated. Re-activation required.' }
      }
      const db = getDb()
      const user = getAuthUser()
      const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>) || (user?.permissions as Record<string, unknown>) || {}
      // A non-global caller's session branch always wins — `payload.branch_id`
      // used to be trusted outright, so a cashier could attribute a sale
      // (and its stock decrement / credit-ledger posting) to another branch
      // just by sending a different id. Only a global (perms.all) caller may
      // set an explicit branch via payload (e.g. Company Admin backfilling).
      const branchId = perms.all
        ? (payload.branch_id || (user?.branch_id as string) || defaultBranchId())
        : ((user?.branch_id as string) || defaultBranchId())
      const billType: BillType = payload.bill_type || 'RETAIL'
      const submission = saleSubmissionIdentity(payload, String(branchId), String(user?.id || ''))
      if (submission) {
        const replay = replaySaleSubmission(db, submission)
        if (replay) return { success: true, data: replay }
      }
      const id = submission?.id || crypto.randomUUID()
      const invoiceNumber = getNextBillNumber(branchId, billType)
      const movementRecords: Record<string, unknown>[] = []
      const itemRecords: Record<string, unknown>[] = []
      const paymentRecords: Record<string, unknown>[] = []
      const batchAllocationRecords: SaleBatchAllocation[] = []
      const commissionEnqueue: Array<{ table: string; id: string; row: Record<string, unknown>; op: 'INSERT' }> = []
      let creditLedgerRecord: Record<string, unknown> | null = null
      let couponResult: CouponRedemptionResult | null = null
      let walletDebitResult: WalletDebitResult | null = null
      const agentCode = String(payload.agent_code || '').trim() || null
      const agentName = String(payload.agent_name || '').trim() || null
      const agentId = String(payload.agent_id || '').trim() || null
      // Commission is computed per line item below, against each product's
      // own Commission Rule — not a flat % of the whole bill the cashier
      // used to type in. A line with no matching rule earns nothing.
      let agentCommissionAmount = 0

      // --- Server-side price integrity (renderer is untrusted) ---
      // unit_price/tax_rate/line_total used to be taken as-is from the
      // payload — a modified client (or a direct IPC call) could set ANY
      // price. Admin-type roles now have a legitimate price-override feature
      // in the cart (Cart.tsx's canEditPrice) — everyone else's line's
      // unit_price must still match the product's real, current
      // selling_price exactly; quantity must be a positive whole number.
      const appOrder = opts.appOrder
      const priceOverrideAllowed = isAdminTypeRole(perms) || Boolean(appOrder)
      const priceByProduct = new Map<string, { selling_price: number; tax_rate: number }>()
      for (const item of (payload.items || [])) {
        const qty = Number(item.quantity)
        if (!Number.isFinite(qty) || qty <= 0) {
          return { success: false, error: 'Every item must have a quantity greater than zero' }
        }
        const productId = String(item.product_id || '')
        if (!priceByProduct.has(productId)) {
          const product = db.prepare('SELECT selling_price, tax_rate FROM products WHERE id=?')
            .get(productId) as { selling_price: number; tax_rate: number } | undefined
          if (!product) return { success: false, error: `Product not found: ${productId}` }
          priceByProduct.set(productId, product)
        }
        const real = priceByProduct.get(productId)!
        let expectedSellingPrice = real.selling_price
        if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>) && !item.variant_id) expectedSellingPrice = quoteBatchPrice(db, productId, branchId, qty, real.selling_price)
        if (item.variant_id) {
          const vRow = db.prepare('SELECT selling_price FROM product_variants WHERE id=? AND product_id=?')
            .get(String(item.variant_id), productId) as { selling_price: number } | undefined
          if (vRow && Number(vRow.selling_price) > 0) {
            expectedSellingPrice = Number(vRow.selling_price)
          }
        }
        const submittedPrice = Number(item.unit_price || 0)
        if (!priceOverrideAllowed && Math.abs(submittedPrice - Number(expectedSellingPrice || 0)) > 0.01) {
          return { success: false, error: 'A product price changed since this was added to the cart — please refresh and try again' }
        }
        if (priceOverrideAllowed && (!Number.isFinite(submittedPrice) || submittedPrice < 0)) {
          return { success: false, error: 'Item price must be a valid non-negative amount' }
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
      let itemsSubtotal = 0, itemsDiscountTotal = 0, itemsTaxTotal = 0, inclusiveTaxTotal = 0
      {
        const TOLERANCE = 0.5 // absorb client-side rounding
        let clientItemDiscountTotal = 0
        let minAllowedPct = Infinity // most restrictive product cap in this bill — used for the whole-bill discount check below
        for (const item of (payload.items || [])) {
          const real = priceByProduct.get(String(item.product_id))!
          let expectedPrice = real.selling_price
          if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>) && !item.variant_id) expectedPrice = quoteBatchPrice(db, String(item.product_id), branchId, Number(item.quantity), real.selling_price)
          if (item.variant_id) {
            const vRow = db.prepare('SELECT selling_price FROM product_variants WHERE id=?')
              .get(String(item.variant_id)) as { selling_price: number } | undefined
            if (vRow && Number(vRow.selling_price) > 0) expectedPrice = Number(vRow.selling_price)
          }
          const unitPrice = money(priceOverrideAllowed ? Number(item.unit_price ?? expectedPrice) : expectedPrice)
          const qty = Number(item.quantity)
          const pct = Number(item.discount_pct || 0)
          clientItemDiscountTotal += Number(item.discount_amount || 0)
          const discountAmount = money(unitPrice * qty * Math.max(0, Math.min(100, pct)) / 100)
          const taxable = money(unitPrice * qty - discountAmount)
          itemsSubtotal += unitPrice * qty
          itemsDiscountTotal += discountAmount
          if (appOrder && item.tax_inclusive) {
            const inc = inclusiveTax(taxable, lineTaxRate(item, real, true))
            itemsTaxTotal += inc; inclusiveTaxTotal += inc
          } else {
            itemsTaxTotal += money(taxable * lineTaxRate(item, real, Boolean(appOrder)) / 100)
          }
          if (unitPrice <= 0) continue
          const auto = resolveApplicableDiscount(db, item.product_id, unitPrice, branchId)
          const allowed = auto?.pct || 0
          minAllowedPct = Math.min(minAllowedPct, allowed)
          if (pct > allowed + TOLERANCE) {
            return { success: false, error: `Discount ${pct}% on an item exceeds this product's allowed limit (${allowed.toFixed(1)}%)` }
          }
        }
        itemsSubtotal = money(itemsSubtotal)
        itemsDiscountTotal = money(itemsDiscountTotal)
        itemsTaxTotal = money(itemsTaxTotal)
        inclusiveTaxTotal = money(inclusiveTaxTotal)
        if (Number.isFinite(minAllowedPct)) {
          const subtotal = Number(payload.subtotal || 0)
          const globalDiscountAmount = Number(payload.discount_amount || 0) - clientItemDiscountTotal
          const globalDiscountPct = subtotal > 0 ? (globalDiscountAmount / subtotal) * 100 : 0
          if (globalDiscountPct > minAllowedPct + TOLERANCE) {
            return { success: false, error: `Overall discount ${globalDiscountPct.toFixed(1)}% exceeds the most restrictive product's allowed limit (${minAllowedPct.toFixed(1)}%)` }
          }
        }
      }
      // Whole-bill discount on top of item-level discounts (e.g. a manager
      // knocking a flat amount off the total) — its percentage is already
      // capped above; only the portion beyond the items' own discounts
      // survives into the authoritative total.
      const globalDiscount = Math.max(0, money(Number(payload.discount_amount || 0)) - money(
        (payload.items || []).reduce((sum: number, item: Record<string, unknown>) => sum + (Number(item.discount_amount) || 0), 0)
      ))
      const finalSubtotal = itemsSubtotal
      const finalDiscountAmount = money(itemsDiscountTotal + globalDiscount)
      const finalTaxAmount = itemsTaxTotal
      const deliveryFee = appOrder ? money(Math.max(0, Number(payload.delivery_fee) || 0)) : 0
      // Tax is added on top (counter rule); only price-override / legacy app lines carry it inside the price.
      const finalTotalAmount = money(finalSubtotal - finalDiscountAmount + (finalTaxAmount - inclusiveTaxTotal) + deliveryFee)
      const finalDueAmount = money(Math.max(0, finalTotalAmount - Number(payload.paid_amount || 0)))
      if (appOrder && payload.items.length === 0) return { success: false, error: 'This order has no items' }

      // --- Credit bill validation ---
      if (billType === 'CREDIT') {
        if (!payload.customer_id) {
          return { success: false, error: 'Credit bill requires a customer' }
        }
        // Check credit limit
        const customer = db.prepare('SELECT credit_limit, outstanding_due FROM customers WHERE id = ?')
          .get(payload.customer_id) as { credit_limit: number; outstanding_due: number } | undefined
        if (customer) {
          // Also sum from credit_ledger
          const ledger = db.prepare(`
            SELECT COALESCE(SUM(amount_due - amount_paid), 0) as balance
            FROM credit_ledger WHERE customer_id = ? AND status = 'outstanding'
          `).get(payload.customer_id) as { balance: number }
          const currentOutstanding = Math.max(customer.outstanding_due, ledger.balance)
          if (customer.credit_limit > 0 && currentOutstanding + finalTotalAmount > customer.credit_limit) {
            return {
              success: false,
              error: `Credit limit exceeded. Limit: ${customer.credit_limit.toFixed(2)}, Outstanding: ${currentOutstanding.toFixed(2)}, This bill: ${finalTotalAmount.toFixed(2)}`
            }
          }
        }
        // Maker-checker: approver cannot be the same as the creator
        if (payload.approved_by && payload.approved_by === (user?.id as string)) {
          return { success: false, error: 'Creator cannot approve a credit bill. Another manager must approve.' }
        }
      }

      // --- Coupon validation (balance-type gift voucher) ---
      // The redemption itself runs INSIDE the invoice transaction below, so a
      // failed sale never spends coupon balance. Renderer-supplied 'coupon'
      // payment lines are rejected — the payments row is inserted by the main
      // process only (prevents double-counting).
      const couponRequest = payload.coupon as { code?: string; amount?: number } | undefined
      if (couponRequest && billType !== 'RETAIL') {
        return { success: false, error: 'Coupons can only be redeemed on retail bills' }
      }
      const rendererPaymentLines = Array.isArray(payload.payments) ? payload.payments : (payload.payment ? [payload.payment] : [])
      if (rendererPaymentLines.some((p: Record<string, unknown>) => String(p?.method || '').toLowerCase() === 'coupon')) {
        return { success: false, error: 'Coupon payments must be sent via the coupon field, not as a payment line' }
      }

      // --- SmartBuy Wallet validation ---
      // Same pattern as coupons: the renderer never gets to claim a trusted
      // wallet amount as a plain payment line (a modified client could
      // otherwise just assert "paid Rs.X via wallet" with no server-side
      // balance check) — it's sent via its own field and the main process
      // validates + debits + inserts the payments row itself, inside the
      // same invoice transaction so a failed sale never spends wallet balance.
      if (rendererPaymentLines.some((p: Record<string, unknown>) => String(p?.method || '').toLowerCase() === 'smartbuy_wallet')) {
        return { success: false, error: 'SmartBuy Wallet payments must be sent via the smartbuy_wallet field, not as a payment line' }
      }
      const walletRequest = payload.smartbuy_wallet as { amount?: number } | undefined
      const walletAmount = walletRequest ? Number(walletRequest.amount || 0) : 0
      if (walletAmount > 0) {
        if (billType !== 'RETAIL') return { success: false, error: 'SmartBuy Wallet can only be used on retail bills' }
        // "Prevent: using another customer's wallet" is enforced by
        // construction below (debitWalletForInvoice always resolves the
        // wallet via THIS invoice's own customer_id) — this check only
        // covers the simpler, equally-required case of no customer at all.
        if (!payload.customer_id) return { success: false, error: 'SmartBuy Wallet requires a customer to be selected' }
      }

      const insertInvoice = db.transaction(() => {
        claimBillingInvoice(db,id)
        // Determine status based on bill type
        let status = 'completed'
        if (billType === 'QUOTATION') status = 'draft'
        if (billType === 'CREDIT') status = payload.approved_by ? 'completed' : 'pending_approval'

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
          invoice_number:  invoiceNumber,
          branch_id:       branchId,
          customer_id:     payload.customer_id || null,
          cashier_id:      (user?.id as string) || 'u9999999-9999-4999-8999-999999999999',
          bill_type:       billType,
          status,
          valid_until:     billType === 'QUOTATION' ? (payload.valid_until || null) : null,
          due_date:        billType === 'CREDIT' ? (payload.due_date || null) : null,
          approved_by:     billType === 'CREDIT' ? (payload.approved_by || null) : null,
          subtotal:        finalSubtotal,
          discount_amount: finalDiscountAmount,
          tax_amount:      finalTaxAmount,
          total_amount:    finalTotalAmount,
          paid_amount:     payload.paid_amount || 0,
          due_amount:      finalDueAmount,
          agent_code:      agentCode,
          agent_name:      agentName,
          agent_id:        agentId,
          // Filled in below once each line's commission is computed —
          // depends on the invoice_items rows this same statement is about
          // to precede.
          agent_commission_pct: 0,
          agent_commission_amount: 0,
          notes:           payload.notes || null,
          source_order_id: appOrder?.id || null,
          delivery_fee:    deliveryFee,
        })

        // Insert line items — money fields recomputed from the product's
        // real price/tax_rate (validated above, or the admin-authorized
        // override price — see priceOverrideAllowed) and the already-capped
        // discount_pct, never taken as-is from the payload. Only the
        // percentage is trusted (it passed the discount-cap check above);
        // every absolute rupee figure is derived from it server-side.
        for (const item of (payload.items || [])) {
          const real = priceByProduct.get(String(item.product_id))!
          let expectedPrice = real.selling_price
          if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>) && !item.variant_id) expectedPrice = quoteBatchPrice(db, String(item.product_id), branchId, Number(item.quantity), real.selling_price)
          if (item.variant_id) {
            const vRow = db.prepare('SELECT selling_price FROM product_variants WHERE id=?')
              .get(String(item.variant_id)) as { selling_price: number } | undefined
            if (vRow && Number(vRow.selling_price) > 0) expectedPrice = Number(vRow.selling_price)
          }
          const unitPrice = money(priceOverrideAllowed ? Number(item.unit_price ?? expectedPrice) : expectedPrice)
          const qty = Number(item.quantity)
          const discountPct = Math.max(0, Math.min(100, Number(item.discount_pct) || 0))
          const discountAmount = money(unitPrice * qty * discountPct / 100)
          const taxRate = lineTaxRate(item, real, Boolean(appOrder))
          const taxableAmount = money(unitPrice * qty - discountAmount)
          const inclusive = Boolean(appOrder && item.tax_inclusive)
          const taxAmount = inclusive ? inclusiveTax(taxableAmount, taxRate) : money(taxableAmount * taxRate / 100)
          const lineTotal = inclusive ? taxableAmount : money(taxableAmount + taxAmount)
          const itemRow = {
            id:              crypto.randomUUID(),
            invoice_id:      id,
            product_id:      item.product_id,
            variant_id:      item.variant_id || null,
            variant_title:   item.variant_title || null,
            quantity:        qty,
            unit_price:      unitPrice,
            discount_pct:    discountPct,
            discount_amount: discountAmount,
            tax_rate:        taxRate,
            tax_amount:      taxAmount,
            line_total:      lineTotal,
          }
          db.prepare(`
            INSERT INTO invoice_items (id, invoice_id, product_id, variant_id, variant_title, quantity, unit_price,
              discount_pct, discount_amount, tax_rate, tax_amount, line_total)
            VALUES (@id, @invoice_id, @product_id, @variant_id, @variant_title, @quantity, @unit_price,
              @discount_pct, @discount_amount, @tax_rate, @tax_amount, @line_total)
          `).run(itemRow)
          itemRecords.push(itemRow)

          // QUOTATION: do NOT deduct stock. RETAIL and CREDIT: deduct immediately.
          if (billType !== 'QUOTATION') {
            const settings = (store.get('app_settings') as Record<string, unknown>) || {}
            const isSupermarket = usesSupermarketStock(settings)
            // Supermarket inventory must never oversell. Allocate the exact
            // receipt cost layers before touching aggregate stock; any failure
            // rolls the entire invoice transaction back.
            if (isSupermarket) {
              batchAllocationRecords.push(...allocateSaleBatches(db, {
                invoiceId: id,
                invoiceItemId: String(itemRow.id),
                productId: String(item.product_id),
                branchId,
                quantity: qty,
                unitSellingPrice: unitPrice * (1 - discountPct / 100) * (itemsSubtotal - itemsDiscountTotal > 0 ? 1 - globalDiscount / (itemsSubtotal - itemsDiscountTotal) : 1),
                method: undefined,
              }))
            }
            const allowNegativeStock = !isSupermarket && Boolean(settings.allow_negative_stock)

            if (allowNegativeStock) {
              const stockRow = db.prepare('SELECT id, quantity FROM stocks WHERE product_id = ? AND branch_id = ?').get(item.product_id, branchId) as { id: string; quantity: number } | undefined
              if (stockRow) {
                db.prepare(`UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now') WHERE product_id = ? AND branch_id = ?`)
                  .run(item.quantity, item.product_id, branchId)
              } else {
                db.prepare(`INSERT INTO stocks (id, product_id, branch_id, quantity, damaged_qty, updated_at) VALUES (?, ?, ?, ?, 0, datetime('now'))`)
                  .run(crypto.randomUUID(), item.product_id, branchId, -item.quantity)
              }
            } else {
              const changed = db.prepare(`
                UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now')
                WHERE product_id = ? AND branch_id = ? AND quantity - COALESCE(damaged_qty,0) >= ?
              `).run(item.quantity, item.product_id, branchId, item.quantity)
              if (!changed.changes) {
                throw new Error(`Insufficient branch stock for product ${item.product_id}`)
              }
            }
            // Variant stock deduction
            if (item.variant_id) {
              deductVariantStock(db, String(item.product_id), String(item.variant_id), branchId, Number(item.quantity), { enforce: false })
            }

            movementRecords.push(insertStockMovement(db, {
              product_id: item.product_id,
              from_branch_id: branchId,
              to_branch_id: null,
              quantity: item.quantity,
              movement_type: 'SALE',
              reference_order_id: id,
              notes: `${billType} bill ${invoiceNumber}`,
              created_by: (user?.id as string) || null,
              variant_id: item.variant_id || null,
            }))

            // Commission for this line — matched against this product's own
            // Commission Rule only. agentId is only a real agents.id when the
            // cashier selected a suggestion (free-typed agent text can't be
            // credited, there's no agent row to point the ledger at).
            if (agentId) {
              const lineAmount = Number((Number(itemRow.unit_price) * Number(itemRow.quantity) - Number(itemRow.discount_amount)).toFixed(2))
              const commissionResult = computeAndRecordCommission(db, {
                sourceTable: 'invoice_items', sourceId: String(itemRow.id), productId: String(itemRow.product_id),
                schemeId: null, memberId: null, registrationAgentId: agentId, salesAgentId: null,
                amount: lineAmount, branchId,
              })
              agentCommissionAmount += commissionResult.totalCommission
              commissionEnqueue.push(...commissionResult.enqueue)
            }
          }
        }

        if (agentCommissionAmount > 0) {
          const derivedPct = finalSubtotal > 0 ? Number(((agentCommissionAmount / finalSubtotal) * 100).toFixed(2)) : 0
          db.prepare(`UPDATE invoices SET agent_commission_pct=?, agent_commission_amount=? WHERE id=?`)
            .run(derivedPct, agentCommissionAmount, id)
        }

        // Record payment lines. POS can send split payments, e.g. gift voucher + cash/card balance.
        const paymentLines = Array.isArray(payload.payments)
          ? payload.payments
          : payload.payment
            ? [payload.payment]
            : []
        if (billType === 'RETAIL') {
          const insertPayment = db.prepare(`
            INSERT INTO payments (id, invoice_id, method, amount, reference, received_by)
            VALUES (?, ?, ?, ?, ?, ?)
          `)
          for (const payment of paymentLines) {
            const amount = Number(payment?.amount || 0)
            if (!payment?.method || amount <= 0) continue
            const paymentId = crypto.randomUUID()
            insertPayment.run(
              paymentId, id,
              payment.method, amount,
              payment.reference || null, (user?.id as string) || null
            )
            paymentRecords.push({
              id: paymentId, invoice_id: id,
              method: payment.method, amount,
              reference: payment.reference || null,
              received_by: (user?.id as string) || null,
            })
          }
        }

        // Redeem coupon inside the same transaction — throws roll the sale back
        if (couponRequest?.code && Number(couponRequest.amount || 0) > 0) {
          couponResult = redeemCouponInTransaction(db, {
            code: String(couponRequest.code),
            amount: Number(couponRequest.amount),
            invoiceId: id,
            customerId: (payload.customer_id as string) || null,
            branchId,
            userId: (user?.id as string) || null,
          })
        }

        // SmartBuy Wallet — debit inside the same transaction; a throw
        // (insufficient balance, no wallet, concurrent balance change) rolls
        // the whole sale back, same as coupon redemption above.
        if (walletAmount > 0) {
          walletDebitResult = debitWalletForInvoice(db, {
            customerId: String(payload.customer_id), amount: walletAmount, invoiceId: id, branchId, userId: (user?.id as string) || null,
            transactionId: opts.walletTransactionId,
          })
        }

        // Credit bill: update credit_ledger and customer outstanding
        if (billType === 'CREDIT') {
          const dueAmt = finalDueAmount
          if (dueAmt > 0) {
            const ledgerId = crypto.randomUUID()
            db.prepare(`
              INSERT INTO credit_ledger (id, customer_id, invoice_id, branch_id, amount_due, amount_paid, due_date)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
              ledgerId, payload.customer_id, id, branchId,
              dueAmt, payload.paid_amount || 0, payload.due_date || null
            )
            creditLedgerRecord = {
              id: ledgerId, customer_id: payload.customer_id, invoice_id: id, branch_id: branchId,
              amount_due: dueAmt, amount_paid: payload.paid_amount || 0, due_date: payload.due_date || null,
            }
            db.prepare(`
              UPDATE customers SET outstanding_due = outstanding_due + ?, updated_at = datetime('now') WHERE id = ?
            `).run(dueAmt, payload.customer_id)
          }
        } else if (payload.customer_id && finalDueAmount > 0) {
          db.prepare(`
            UPDATE customers SET outstanding_due = outstanding_due + ?, updated_at = datetime('now') WHERE id = ?
          `).run(finalDueAmount, payload.customer_id)
        }

        if (appOrder) {
          db.prepare(`UPDATE customer_orders SET invoice_id=?, status=CASE WHEN ? THEN status ELSE 'ready_for_delivery' END, released_by=?, updated_at=datetime('now') WHERE id=? AND invoice_id IS NULL`)
            .run(id, appOrder.keepStatus ? 1 : 0, (user?.id as string) || null, appOrder.id)
        }

        const changes: {table:string;row:Record<string,unknown>;op:'INSERT'|'UPDATE'}[] = [
          {table:'invoices',row:db.prepare('SELECT * FROM invoices WHERE id=?').get(id) as Record<string,unknown>,op:'INSERT'},
          ...itemRecords.map(row=>({table:'invoice_items',row,op:'INSERT' as const})),
          ...paymentRecords.map(row=>({table:'payments',row,op:'INSERT' as const})),
          ...movementRecords.map(row=>({table:'stock_movements',row,op:'INSERT' as const})),
          ...commissionEnqueue,
        ]
        for(const allocation of batchAllocationRecords){
          changes.push({table:'sale_batch_allocations',row:{...allocation},op:'INSERT'})
          changes.push({table:'product_batches',row:db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id) as Record<string,unknown>,op:'UPDATE'})
        }
        for(const item of itemRecords)if(item.variant_id){
          const row=db.prepare('SELECT * FROM product_variant_stocks WHERE variant_id=? AND branch_id=?').get(item.variant_id,branchId) as Record<string,unknown>|undefined
          if(row)changes.push({table:'product_variant_stocks',row,op:'UPDATE'})
        }
        if(creditLedgerRecord)changes.push({table:'credit_ledger',row:creditLedgerRecord,op:'INSERT'})
        if(payload.customer_id && (billType==='CREDIT'||finalDueAmount>0)) changes.push({table:'customers',row:db.prepare('SELECT * FROM customers WHERE id=?').get(payload.customer_id) as Record<string,unknown>,op:'UPDATE'})
        if(couponResult){
          changes.push({table:'coupons',row:couponResult.couponRow,op:'UPDATE'})
          changes.push({table:'coupon_redemptions',row:couponResult.redemptionRow,op:'INSERT'})
        }
        if(walletDebitResult){
          // Ledger line first: the cloud computes the balance from the lines.
          changes.push({table:'smartbuy_wallet_transactions',row:walletDebitResult.transactionRow,op:'INSERT'})
          changes.push({table:'smartbuy_wallet',row:walletDebitResult.walletRow,op:'UPDATE'})
          changes.push({table:'payments',row:walletDebitResult.paymentRow,op:'INSERT'})
        }
        if(appOrder){
          // A shipped order's status is not sent: the delivery agent may be moving it on in the cloud right now.
          const orderRow=db.prepare('SELECT * FROM customer_orders WHERE id=?').get(appOrder.id) as Record<string,unknown>
          changes.push({table:'customer_orders',op:'UPDATE',row:appOrder.keepStatus?{id:appOrder.id,invoice_id:id,released_by:(user?.id as string)||null}:orderRow})
        }
        queueSaleChanges(db,changes,billType==='QUOTATION'?[]:itemRecords.map(row=>String(row.product_id)),branchId)
        if (submission) recordSaleSubmission(db, submission, { id, invoice_number: invoiceNumber, bill_type: billType })

        // Audit log
        logAudit(db, {
          userId: user?.id as string, branchId,
          action: `CREATE_${billType}_BILL`, tableName: 'invoices', recordId: id,
          newValues: { bill_type: billType, total: finalTotalAmount },
        })
      })

      insertInvoice()

      void import('../services/syncService').then(({getSyncService})=>getSyncService().runSoon()).catch(()=>undefined)

      // Bill/quotation notifications to customer — fire-and-forget, gated
      // per-event by the Notification Triggers settings (Issue 24a).
      if (payload.customer_id) {
        const event = billType === 'QUOTATION' ? 'quotation' : 'bill'
        const docWord = billType === 'QUOTATION' ? 'Quotation' : 'Invoice'
        void sendInvoiceNotifications(db, event, docWord, invoiceNumber, String(payload.customer_id), itemRecords, finalTotalAmount)
      }

      return { success: true, data: { id, invoice_number: invoiceNumber, bill_type: billType } }
  }
  // A till that requires internet for wallet payments reserves the money in the cloud before the sale is built (the
  // network wait must not sit between taking the bill number and saving the bill).
  const createInvoice = async (payload: any, opts: { appOrder?: AppOrderSource; walletTransactionId?: string } = {}) => {
    const walletAmount = Number(payload?.smartbuy_wallet?.amount || 0)
    // An app order paid partly from the wallet already reserved that money in the cloud under its own id when the customer or
    // agent placed it: the ledger line uses that id (which frees the reservation) instead of reserving a second time.
    const reservation = !opts.walletTransactionId && walletAmount > 0 && payload.customer_id && (payload.bill_type || 'RETAIL') === 'RETAIL' && !isDeviceLocked()
      ? await reserveWalletSpend(getDb(), { customerId: String(payload.customer_id), amount: walletAmount })
      : null
    try {
      return await buildInvoice(payload, { ...opts, walletTransactionId: opts.walletTransactionId ?? reservation?.transactionId })
    } finally {
      await reservation?.releaseUnlessSpent()
    }
  }
  safeHandle(ipcMain, 'invoices:create', (_e, payload) => createInvoice(payload))

  // Convert an app order (channel='app') into exactly one invoice. Prices are
  // the order's locked unit_price; the invoice core (stock, FIFO, sync) is the
  // shared `createInvoice`.
  safeHandle(ipcMain, 'orders:convertToInvoice', async (_e, orderId: string, input: { price_overrides?: { item_id: string; unit_price: number }[]; reason?: string; expected_status?: string } = {}) => {
    const db = getDb()
    const user = getAuthUser()
    const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>) || (user?.permissions as Record<string, unknown>) || {}
    if (!perms.all && !perms.employees && !perms.pos) return { success: false, error: 'Access required to convert an order' }
    const order = db.prepare('SELECT * FROM customer_orders WHERE id=?').get(String(orderId)) as Record<string, any> | undefined
    if (!order) return { success: false, error: 'Order not found' }
    if (order.channel !== 'app') return { success: false, error: 'Only app orders can be converted with this action' }
    if (!perms.all && user?.branch_id && order.branch_id !== user.branch_id) return { success: false, error: 'Cannot convert an order from another branch' }

    const existingFor = () => db.prepare(
      `SELECT id, invoice_number FROM invoices WHERE id=? OR source_order_id=? ORDER BY created_at LIMIT 1`
    ).get(order.invoice_id || '', order.id) as { id: string; invoice_number: string } | undefined
    const existing = existingFor()
    if (existing) return { success: true, data: { id: existing.id, invoice_number: existing.invoice_number, already_existed: true } }

    // `changed` tells the screen its copy of the order is out of date.
    const stale = (reason: string) => ({ success: false, changed: true, error: `Nothing was invoiced. ${reason}.` })
    const movedTo = (status: unknown) => stale(`Changed to ${label(status)} since this screen loaded`)
    if (input.expected_status && input.expected_status !== order.status) return movedTo(order.status)

    // An order that left the shop without an invoice (from before invoicing was required) can still be invoiced, so its
    // stock is deducted; it keeps its delivery status.
    const shipped = ['dispatched', 'in_transit'].includes(String(order.status))
    if (!shipped && !['confirmed', 'processing', 'preparing', 'ready_for_delivery'].includes(String(order.status))) {
      return { success: false, error: 'Confirm the order before converting it to an invoice' }
    }
    const items = db.prepare('SELECT * FROM customer_order_items WHERE order_id=?').all(order.id) as Record<string, any>[]
    if (!items.length) return { success: false, error: 'This order has no items' }

    // Price changes: price-edit role + reason + audit row.
    const overrides = new Map<string, number>()
    for (const o of input.price_overrides || []) {
      const item = items.find(i => i.id === o.item_id)
      if (!item) return { success: false, error: 'Unknown order line in price override' }
      const next = money(Number(o.unit_price))
      if (!Number.isFinite(next) || next < 0) return { success: false, error: 'Item price must be a valid non-negative amount' }
      if (Math.abs(next - Number(item.unit_price)) > 0.005) overrides.set(String(item.id), next)
    }
    const reason = String(input.reason || '').trim()
    if (overrides.size) {
      if (!isAdminTypeRole(perms)) return { success: false, error: 'Changing an app order price needs a user with price-edit permission' }
      if (reason.length < 3) return { success: false, error: 'A reason is required to change an app order price' }
    }

    // Clear stock message (the core also rolls back on any shortage).
    const settings = (store.get('app_settings') as Record<string, unknown>) || {}
    if (!settings.allow_negative_stock || usesSupermarketStock(settings)) {
      const short: string[] = []
      for (const i of items) {
        const have = db.prepare('SELECT COALESCE(SUM(quantity - COALESCE(damaged_qty,0)),0) q FROM stocks WHERE product_id=? AND branch_id=?')
          .get(i.product_id, order.branch_id) as { q: number }
        if (Number(have.q) + 1e-9 < Number(i.quantity)) {
          const name = (db.prepare('SELECT name FROM products WHERE id=?').get(i.product_id) as { name: string } | undefined)?.name || String(i.product_id)
          short.push(`${name} (need ${Number(i.quantity)}, have ${Math.max(0, Number(have.q))})`)
        }
      }
      if (short.length) return { success: false, error: `Not enough stock to convert this order: ${short.join('; ')}. Nothing was invoiced.` }
    }

    // Lines with the order-time snapshot (net price + locked tax rate) go through the normal counter path (tax added on
    // top, same rounding), so the invoice equals a counter sale of the same item. Legacy orders without a snapshot and
    // lines whose price was overridden (entered as the final price) keep the tax inside the price.
    const lines = items.map(i => {
      const edited = overrides.has(String(i.id))
      const snap = !edited && i.net_unit_price != null
      return {
        product_id: i.product_id, variant_id: i.variant_id || null, variant_title: i.variant_name || null,
        quantity: Number(i.quantity), discount_pct: 0,
        unit_price: snap ? Number(i.net_unit_price) : (overrides.get(String(i.id)) ?? Number(i.unit_price)),
        tax_inclusive: !snap,
        locked_tax_rate: i.tax_rate != null ? Number(i.tax_rate) : null,
      }
    })
    const fee = money(Number(order.delivery_fee) || 0)
    // The invoice total is items + delivery fee, i.e. exactly what the customer pays and the agent collects.
    const itemsTotal = money(lines.reduce((s, l) => {
      const taxable = money(l.unit_price * l.quantity)
      return s + (l.tax_inclusive ? taxable : taxable + money(taxable * (Number(l.locked_tax_rate) || 0) / 100))
    }, 0) + fee)
    const paidNow = order.payment_status === 'paid'
    const method = order.payment_method === 'bank_transfer' ? 'bank_transfer' : 'cash'
    // Smart Buy wallet money the customer chose at checkout (products only, reserved in the cloud). The wallet debit is made by
    // the invoice core itself (never a plain payment line), so the cash line below carries only what the wallet does not.
    const walletPart = money(Math.min(Math.max(0, Number(order.wallet_amount) || 0), itemsTotal))
    const cashPart = money(itemsTotal - walletPart)
    const payload = {
      bill_type: 'RETAIL', branch_id: order.branch_id, customer_id: order.customer_id || null, items: lines, delivery_fee: fee,
      paid_amount: paidNow ? itemsTotal : walletPart,
      payments: paidNow && cashPart > 0 ? [{ method, amount: cashPart, reference: order.payment_reference || order.order_number }] : [],
      smartbuy_wallet: walletPart > 0 ? { amount: walletPart } : undefined,
      notes: `App order ${order.order_number}`,
    }

    // Invoicing takes stock and moves the order on, so a stale screen must not do it to an order the customer cancelled or
    // that moved elsewhere. Asked last: nothing below pauses before the stock is deducted.
    const server = await checkServer(db, [{ id: String(order.id), status: String(order.status), invoice_id: order.invoice_id || null }])
    const raced = existingFor() // a second click finished while this one was waiting
    if (raced) return { success: true, data: { id: raced.id, invoice_number: raced.invoice_number, already_existed: true } }
    const moved = server.changed.get(String(order.id))
    if (moved) return stale(moved)
    const now = (db.prepare('SELECT status FROM customer_orders WHERE id=?').get(order.id) as { status: string } | undefined)?.status
    if (now !== order.status) return movedTo(now)

    let result: any
    try {
      result = await createInvoice(payload, {
        appOrder: { id: String(order.id), orderNumber: String(order.order_number), keepStatus: shipped },
        walletTransactionId: walletPart > 0 && order.wallet_transaction_id ? String(order.wallet_transaction_id) : undefined,
      })
    } catch (err) {
      const again = existingFor() || (db.prepare('SELECT id, invoice_number FROM invoices WHERE source_order_id=?').get(order.id) as { id: string; invoice_number: string } | undefined)
      if (again && /UNIQUE/i.test(String((err as Error).message))) return { success: true, data: { id: again.id, invoice_number: again.invoice_number, already_existed: true } }
      if (/SmartBuy Wallet/i.test(String((err as Error).message))) return { success: false, error: `The customer's wallet cannot pay Rs.${walletPart.toFixed(2)} for this order right now (${(err as Error).message}). Nothing was invoiced.` }
      if (/Insufficient/i.test(String((err as Error).message))) return { success: false, error: `Not enough stock to convert this order (${(err as Error).message}). Nothing was invoiced.` }
      throw err
    }
    if (!result.success) return result

    if (overrides.size) {
      logAudit(db, {
        userId: (user?.id as string) || null, branchId: String(order.branch_id), action: 'APP_ORDER_PRICE_OVERRIDE',
        tableName: 'invoices', recordId: result.data.id,
        oldValues: Object.fromEntries(items.filter(i => overrides.has(String(i.id))).map(i => [i.id, Number(i.unit_price)])),
        newValues: { prices: Object.fromEntries(overrides), reason, order_id: order.id },
      })
    }
    logAudit(db, {
      userId: (user?.id as string) || null, branchId: String(order.branch_id), action: 'APP_ORDER_CONVERTED',
      tableName: 'customer_orders', recordId: String(order.id), newValues: { invoice_id: result.data.id, invoice_number: result.data.invoice_number },
    })
    return { success: true, data: { ...result.data, already_existed: false }, warning: server.warning }
  })

  // Convert QUOTATION → RETAIL (deducts stock, changes bill_type)
  safeHandle(ipcMain, 'invoices:convert', async (_e, id: string) => {
      const db = getDb()
      const user = getAuthUser()
      const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as Record<string, unknown>
      if (!invoice) return { success: false, error: 'Invoice not found' }
      if (invoice.bill_type !== 'QUOTATION') return { success: false, error: 'Only QUOTATION bills can be converted' }
      if (invoice.status === 'cancelled' || invoice.status === 'expired') {
        return { success: false, error: 'Cannot convert a cancelled or expired quotation' }
      }
      {
        const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>) || (user?.permissions as Record<string, unknown>) || {}
        if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
          return { success: false, error: 'Cannot convert a quotation from another branch' }
        }
      }

      const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(id) as
        { id: string; product_id: string; quantity: number; unit_price: number; discount_amount: number }[]
      const movementRecords: Record<string, unknown>[] = []
      const allocations: SaleBatchAllocation[] = []

      const convert = db.transaction(() => {
        const newNumber = getNextBillNumber(invoice.branch_id as string, 'RETAIL')

        // Deduct stock for each item
        for (const item of items) {
          if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>)) {
            const itemDiscount = items.reduce((sum, row) => sum + Number(row.discount_amount || 0), 0)
            const globalDiscount = Math.max(0, Number(invoice.discount_amount || 0) - itemDiscount)
            const netSubtotal = Number(invoice.subtotal || 0) - itemDiscount
            allocations.push(...allocateSaleBatches(db, {
              invoiceId: id, invoiceItemId: item.id, productId: item.product_id,
              branchId: String(invoice.branch_id), quantity: item.quantity,
              unitSellingPrice: (item.unit_price - item.discount_amount / item.quantity) * (netSubtotal > 0 ? 1-globalDiscount/netSubtotal : 1), method: undefined,
            }))
          }
          const changed = db.prepare(`
            UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now')
            WHERE product_id = ? AND branch_id = ? AND quantity - COALESCE(damaged_qty,0) >= ?
          `).run(item.quantity, item.product_id, invoice.branch_id, item.quantity)
          if (!changed.changes) {
            throw new Error(`Insufficient branch stock for product ${item.product_id}`)
          }
          movementRecords.push(insertStockMovement(db, {
            product_id: item.product_id,
            from_branch_id: invoice.branch_id as string,
            to_branch_id: null,
            quantity: item.quantity,
            movement_type: 'SALE',
            reference_order_id: id,
            notes: `Quotation converted to ${newNumber}`,
            created_by: (user?.id as string) || null,
          }))
        }

        db.prepare(`
          UPDATE invoices SET bill_type='RETAIL', status='completed',
            invoice_number=?, valid_until=NULL, updated_at=datetime('now')
          WHERE id=?
        `).run(newNumber, id)

        // Record payment if provided
        logAudit(db, {
          userId: user?.id as string, branchId: invoice.branch_id as string,
          action: 'CONVERT_QUOTATION', tableName: 'invoices', recordId: id,
        })

        return newNumber
      })

      const newNumber = convert()
      for (const allocation of allocations) {
        await enqueuSync('sale_batch_allocations', allocation.id, 'INSERT', { ...allocation })
        const batch = db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id) as Record<string, unknown>
        await enqueuSync('product_batches', allocation.batch_id, 'UPDATE', batch)
      }
      await enqueuSync('invoices', id, 'UPDATE', { id, bill_type: 'RETAIL', status: 'completed', invoice_number: newNumber })
      for (const movement of movementRecords) {
        await enqueuSync('stock_movements', String(movement.id), 'INSERT', movement)
        await syncStockRow(db, String(movement.product_id), String(movement.from_branch_id || movement.to_branch_id))
      }
      return { success: true, data: { invoice_number: newNumber } }
  })

  // Approve a CREDIT bill (manager only, cannot be same as creator)
  safeHandle(ipcMain, 'invoices:approveCreditBill', async (_e, id: string) => {
      const db = getDb()
      const user = getAuthUser()
      const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as Record<string, unknown>
      if (!invoice) return { success: false, error: 'Invoice not found' }
      if (invoice.bill_type !== 'CREDIT') return { success: false, error: 'Not a credit bill' }
      if (invoice.cashier_id === (user?.id as string)) {
        return { success: false, error: 'Creator cannot approve. Another manager must approve.' }
      }
      {
        const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>) || (user?.permissions as Record<string, unknown>) || {}
        if (!perms.all && !perms.employees) return { success: false, error: 'Manager access required to approve a credit bill' }
        if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
          return { success: false, error: 'Cannot approve a credit bill from another branch' }
        }
      }

      db.prepare(`
        UPDATE invoices SET approved_by=?, status='completed', updated_at=datetime('now') WHERE id=?
      `).run(user?.id, id)

      logAudit(db, {
        userId: user?.id as string, branchId: invoice.branch_id as string,
        action: 'APPROVE_CREDIT_BILL', tableName: 'invoices', recordId: id,
      })

      await enqueuSync('invoices', id as string, 'UPDATE', { id, approved_by: user?.id, status: 'completed' })
      return { success: true }
  })

  // Add payment to a CREDIT bill
  safeHandle(ipcMain, 'invoices:addCreditPayment', async (_e, payload: { invoice_id: string; amount: number; method: string; reference?: string }) => {
      const db = getDb()
      const user = getAuthUser()
      const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(payload.invoice_id) as Record<string, unknown>
      if (!invoice) return { success: false, error: 'Invoice not found' }
      if (!(Number(payload.amount) > 0)) return { success: false, error: 'Enter a valid payment amount' }
      {
        const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>) || (user?.permissions as Record<string, unknown>) || {}
        if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
          return { success: false, error: 'Cannot post a payment against a bill from another branch' }
        }
      }

      let paymentRow: Record<string, unknown> | null = null
      let updatedInvoice: Record<string, unknown> | null = null
      let ledgerId: string | null = null

      const addPayment = db.transaction(() => {
        const paymentId = crypto.randomUUID()
        db.prepare(`
          INSERT INTO payments (id, invoice_id, method, amount, reference, received_by)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(paymentId, payload.invoice_id, payload.method, payload.amount, payload.reference || null, user?.id)
        paymentRow = {
          id: paymentId, invoice_id: payload.invoice_id, method: payload.method,
          amount: payload.amount, reference: payload.reference || null, received_by: user?.id || null,
        }

        const newPaid = (invoice.paid_amount as number) + payload.amount
        const newDue  = Math.max(0, (invoice.total_amount as number) - newPaid)
        const newStatus = newDue <= 0 ? 'completed' : 'completed'

        db.prepare(`
          UPDATE invoices SET paid_amount=?, due_amount=?, status=?, updated_at=datetime('now') WHERE id=?
        `).run(newPaid, newDue, newStatus, payload.invoice_id)
        updatedInvoice = { ...invoice, paid_amount: newPaid, due_amount: newDue, status: newStatus }

        // Update credit_ledger
        db.prepare(`
          UPDATE credit_ledger SET amount_paid = amount_paid + ?,
            status = CASE WHEN amount_paid + ? >= amount_due THEN 'paid' ELSE 'outstanding' END,
            updated_at = datetime('now')
          WHERE invoice_id = ?
        `).run(payload.amount, payload.amount, payload.invoice_id)
        ledgerId = (db.prepare(`SELECT id FROM credit_ledger WHERE invoice_id = ?`).get(payload.invoice_id) as { id?: string } | undefined)?.id ?? null

        // Update customer outstanding
        if (invoice.customer_id) {
          db.prepare(`
            UPDATE customers SET outstanding_due = MAX(0, outstanding_due - ?), updated_at=datetime('now') WHERE id=?
          `).run(payload.amount, invoice.customer_id)
        }

        logAudit(db, {
          userId: user?.id as string, branchId: invoice.branch_id as string,
          action: 'CREDIT_PAYMENT', tableName: 'invoices', recordId: payload.invoice_id,
          newValues: { amount: payload.amount, method: payload.method },
        })
      })

      addPayment()

      if (paymentRow) await enqueuSync('payments', String((paymentRow as Record<string, unknown>).id), 'INSERT', paymentRow)
      if (updatedInvoice) await enqueuSync('invoices', payload.invoice_id, 'UPDATE', updatedInvoice)
      if (ledgerId) {
        const ledgerRow = db.prepare(`SELECT * FROM credit_ledger WHERE id = ?`).get(ledgerId) as Record<string, unknown>
        await enqueuSync('credit_ledger', ledgerId, 'UPDATE', ledgerRow)
      }
      if (invoice.customer_id) await syncCustomerRow(db, String(invoice.customer_id))

      return { success: true }
  })

  safeHandle(ipcMain, 'invoices:list', (_e, filters: Record<string, unknown> = {}) => {
      const db = getDb()
      const user = getAuthUser()
      const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>)
        || user?.permissions as Record<string, unknown> || {}
      const isSuperAdmin = Boolean(perms.all)

      let sql = `
        SELECT i.*, c.name as customer_name, b.name as branch_name,
               u.name as cashier_name, a.name as approver_name
        FROM invoices i
        LEFT JOIN customers c ON c.id = i.customer_id
        LEFT JOIN branches b ON b.id = i.branch_id
        LEFT JOIN users u ON u.id = i.cashier_id
        LEFT JOIN users a ON a.id = i.approved_by
        WHERE 1=1
      `
      const params: unknown[] = []
      // `all_branches` must only bypass branch scoping for an actually global
      // caller — it was previously honored for any renderer-supplied filter,
      // so a non-admin session could read every branch's invoices by passing
      // { all_branches: true } to a direct IPC call.
      if (!isSuperAdmin) {
        sql += ' AND i.branch_id = ?'; params.push((user?.branch_id as string) || defaultBranchId())
      }
      if (isSuperAdmin && filters.branch_id) { sql += ' AND i.branch_id = ?'; params.push(filters.branch_id) }
      if (filters.bill_type)  { sql += ' AND i.bill_type = ?';  params.push(filters.bill_type) }
      if (filters.status)     { sql += ' AND i.status = ?';     params.push(filters.status) }
      if (filters.customer_id){ sql += ' AND i.customer_id = ?';params.push(filters.customer_id) }
      if (filters.date_from)  { sql += " AND date(i.created_at,'+330 minutes') >= ?"; params.push(filters.date_from) }
      if (filters.date_to)    { sql += " AND date(i.created_at,'+330 minutes') <= ?"; params.push(filters.date_to) }
      if (filters.search) {
        sql += ' AND (i.invoice_number LIKE ? OR c.name LIKE ?)'
        const term = `%${filters.search}%`
        params.push(term, term)
      }
      sql += ' ORDER BY i.created_at DESC LIMIT 500'
      return { success: true, data: db.prepare(sql).all(...params) }
  })

  safeHandle(ipcMain, 'invoices:get', (_e, id: string) => {
      const db = getDb()
      const invoice = db.prepare(`
        SELECT i.*, c.name as customer_name, u.name as cashier_name, a.name as approver_name
        FROM invoices i
        LEFT JOIN customers c ON c.id = i.customer_id
        LEFT JOIN users u ON u.id = i.cashier_id
        LEFT JOIN users a ON a.id = i.approved_by
        WHERE i.id = ?
      `).get(id) as { branch_id?: unknown } | undefined
      if (!invoice) return { success: true, data: undefined }

      const user = getAuthUser()
      const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>) || (user?.permissions as Record<string, unknown>) || {}
      if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
        return { success: false, error: 'Cannot access a bill from another branch' }
      }

      const items = db.prepare(`
        SELECT ii.*, p.name as product_name, p.sku, pv.variant_name
        FROM invoice_items ii
        LEFT JOIN product_variants pv ON pv.id = ii.variant_id
        LEFT JOIN products p ON p.id = ii.product_id
        WHERE ii.invoice_id = ?
      `).all(id)

      const payments = db.prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY paid_at').all(id)
      const ledger = db.prepare('SELECT * FROM credit_ledger WHERE invoice_id = ?').all(id)

      return { success: true, data: { ...invoice as object, items, payments, ledger } }
  })

  // Cancel invoice — restore stock for RETAIL and CREDIT bills
  safeHandle(ipcMain, 'invoices:cancel', async (_e, id: string, reason?: string) => {
      const db = getDb()
      const user = getAuthUser()
      const invoice = db.prepare('SELECT * FROM invoices WHERE id=?').get(id) as Record<string, unknown>
      if (!invoice) return { success: false, error: 'Invoice not found' }
      if (invoice.locked_at) return { success: false, error: 'Invoice is locked for day-end. Contact admin.' }

      // Cancelling a RETAIL/CREDIT bill reverses real stock, credit ledger,
      // coupon, and wallet state — that needs a manager, not just whoever's
      // logged in. A QUOTATION never touched stock, so its own creator can
      // still cancel it (matches existing UI: QuotationsPage lets a cashier
      // cancel a quote they raised); anyone else still needs manager+.
      const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>) || (user?.permissions as Record<string, unknown>) || {}
      const isManager = Boolean(perms.all || perms.employees)
      const isOwnQuotation = invoice.bill_type === 'QUOTATION' && String(invoice.cashier_id) === String(user?.id)
      if (!isManager && !isOwnQuotation) {
        return { success: false, error: 'Manager access required to cancel this bill' }
      }
      if (!perms.all && user?.branch_id && invoice.branch_id !== user.branch_id) {
        return { success: false, error: 'Cannot cancel a bill from another branch' }
      }
      const movementRecords: Record<string, unknown>[] = []
      let couponReversals: CouponRedemptionResult[] = []
      let walletReversals: WalletReversalResult[] = []
      let reversedBatchAllocations: SaleBatchAllocation[] = []

      const cancel = db.transaction(() => {
        if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>) && db.prepare("SELECT 1 FROM returns WHERE invoice_id=? AND status!='cancelled' LIMIT 1").get(id)) throw new Error('Cancel the existing sale returns before cancelling this invoice')
        // Restore stock for RETAIL and CREDIT bills (not QUOTATION — stock was never deducted)
        if (invoice.bill_type !== 'QUOTATION' && invoice.status !== 'cancelled') {
          const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=?').all(id) as
            { product_id: string; quantity: number }[]
          for (const item of items) {
            db.prepare(`
              UPDATE stocks SET quantity = quantity + ?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=?
            `).run(item.quantity, item.product_id, invoice.branch_id)
            movementRecords.push(insertStockMovement(db, {
              product_id: item.product_id,
              from_branch_id: null,
              to_branch_id: invoice.branch_id as string,
              quantity: item.quantity,
              movement_type: 'ADJUSTMENT',
              reference_order_id: id,
              notes: `Invoice cancelled: ${reason || 'No reason provided'}`,
              created_by: (user?.id as string) || null,
            }))
          }
          reversedBatchAllocations = reverseInvoiceBatchAllocations(db, id)
        }

        // Reverse credit_ledger entry
        if (invoice.bill_type === 'CREDIT' && invoice.customer_id) {
          const ledger = db.prepare(`
            SELECT COALESCE(SUM(amount_due - amount_paid), 0) as balance
            FROM credit_ledger WHERE invoice_id=? AND status='outstanding'
          `).get(id) as { balance: number }
          if (ledger.balance > 0) {
            db.prepare(`
              UPDATE customers SET outstanding_due = MAX(0, outstanding_due - ?), updated_at=datetime('now') WHERE id=?
            `).run(ledger.balance, invoice.customer_id)
          }
          db.prepare(`UPDATE credit_ledger SET status='cancelled', updated_at=datetime('now') WHERE invoice_id=?`).run(id)
        }

        // Restore coupon balance for any redemptions on this invoice
        if (invoice.status !== 'cancelled') {
          couponReversals = reverseCouponForInvoice(db, id, (user?.id as string) || null)
        }

        // Restore SmartBuy Wallet balance for any POS-purchase debit on this
        // invoice — a new reversal transaction, never deleting the original.
        if (invoice.status !== 'cancelled') {
          walletReversals = reverseWalletForInvoice(db, id, (user?.id as string) || null)
        }

        db.prepare(`UPDATE invoices SET status='cancelled', updated_at=datetime('now') WHERE id=?`).run(id)

        logAudit(db, {
          userId: user?.id as string, branchId: invoice.branch_id as string,
          action: 'CANCEL_INVOICE', tableName: 'invoices', recordId: id,
          newValues: { reason: reason || 'No reason provided' },
        })
      })

      cancel()
      await enqueuSync('invoices', id, 'UPDATE', { id, status: 'cancelled' })
      for (const movement of movementRecords) {
        await enqueuSync('stock_movements', String(movement.id), 'INSERT', movement)
        await syncStockRow(db, String(movement.product_id), String(movement.from_branch_id || movement.to_branch_id))
      }
      for (const allocation of reversedBatchAllocations) {
        const updatedAllocation = db.prepare('SELECT * FROM sale_batch_allocations WHERE id=?').get(allocation.id) as Record<string, unknown>
        const updatedBatch = db.prepare('SELECT * FROM product_batches WHERE id=?').get(allocation.batch_id) as Record<string, unknown>
        await enqueuSync('sale_batch_allocations', allocation.id, 'UPDATE', updatedAllocation)
        await enqueuSync('product_batches', allocation.batch_id, 'UPDATE', updatedBatch)
      }
      if (invoice.bill_type === 'CREDIT' && invoice.customer_id) {
        await syncCustomerRow(db, String(invoice.customer_id))
      }
      for (const reversal of couponReversals) {
        await enqueuSync('coupons', reversal.couponId, 'UPDATE', reversal.couponRow)
        await enqueuSync('coupon_redemptions', reversal.redemptionId, 'INSERT', reversal.redemptionRow)
      }
      for (const reversal of walletReversals) {
        await enqueuSync('smartbuy_wallet_transactions', reversal.transactionId, 'INSERT', reversal.transactionRow)
        await enqueuSync('smartbuy_wallet', reversal.walletId, 'UPDATE', reversal.walletRow)
      }
      return { success: true }
  })

  // Corrects a single line item's quantity/price on an already-completed
  // invoice. Deliberately narrow — no item add/delete, no customer/payment
  // changes, no void (that stays on invoices:cancel). Non-admins must supply
  // an edit_request_id from an approved editRequests row; it's re-validated
  // and consumed inside this same transaction so there's no check-then-use race.
  safeHandle(ipcMain, 'invoices:applyEdit', async (_e, id: string, payload: {
    item_id: string; new_quantity: number; new_unit_price: number; edit_request_id?: string
  }) => {
      const db = getDb()
      const user = getAuthUser()
      const perms = ((user?.role as Record<string, unknown>)?.permissions as Record<string, unknown>)
        || (user?.permissions as Record<string, unknown>) || {}
      const isAdmin = Boolean(perms.all)

      const invoice = db.prepare('SELECT * FROM invoices WHERE id=?').get(id) as Record<string, unknown> | undefined
      if (!invoice) return { success: false, error: 'Invoice not found' }
      if (invoice.status !== 'completed') return { success: false, error: 'Only completed invoices can be corrected this way' }
      if (invoice.locked_at) return { success: false, error: 'Invoice is locked for day-end. Contact admin.' }

      const item = db.prepare('SELECT * FROM invoice_items WHERE id=? AND invoice_id=?')
        .get(payload.item_id, id) as Record<string, unknown> | undefined
      if (!item) return { success: false, error: 'Invoice line item not found' }

      const newQty = Number(payload.new_quantity)
      const newPrice = Number(payload.new_unit_price)
      if (!(newQty > 0) || newPrice < 0) return { success: false, error: 'Enter a valid quantity and price' }

      const money = (v: number) => Math.round(v * 100) / 100
      const discountPct = Number(item.discount_pct || 0)
      const taxRate = Number(item.tax_rate || 0)
      const newGross = newQty * newPrice
      const newDiscountAmount = money(newGross * discountPct / 100)
      const newTaxAmount = money((newGross - newDiscountAmount) * taxRate / 100)
      const newLineTotal = money(newGross - newDiscountAmount + newTaxAmount)
      const deltaQuantity = newQty - Number(item.quantity)
      const deltaLineTotal = money(newLineTotal - Number(item.line_total))

      const movementRecords: Record<string, unknown>[] = []

      db.transaction(() => {
        if (!isAdmin) {
          const request = db.prepare(`
            SELECT id FROM edit_requests
            WHERE id=? AND status='approved' AND approved_expires_at > datetime('now')
              AND requested_by=? AND target_table='invoices' AND target_record_id=?
          `).get(payload.edit_request_id, user?.id, id) as { id: string } | undefined
          if (!request) throw new Error('Edit request no longer valid — please request approval again')
          db.prepare(`UPDATE edit_requests SET status='consumed', consumed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`)
            .run(request.id)
        }

        if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>) && invoice.bill_type !== 'QUOTATION') {
          if (db.prepare("SELECT 1 FROM returns WHERE invoice_id=? AND status!='cancelled' LIMIT 1").get(id)) throw new Error('Cancel the existing sale returns before correcting this invoice')
          const tracked = db.prepare('SELECT 1 FROM sale_batch_allocations WHERE invoice_item_id=? LIMIT 1').get(item.id)
          if (deltaQuantity > 0) allocateSaleBatches(db, { invoiceId: id, invoiceItemId: String(item.id), productId: String(item.product_id), branchId: String(invoice.branch_id), quantity: deltaQuantity, unitSellingPrice: newPrice, method: undefined })
          if (deltaQuantity < 0 && tracked) reduceSaleBatchQuantity(db, String(item.id), -deltaQuantity)
          const batches=db.prepare('SELECT b.* FROM sale_batch_allocations a JOIN product_batches b ON b.id=a.batch_id WHERE a.invoice_item_id=? AND a.quantity>a.returned_quantity').all(String(item.id)) as {mrp?:number|null}[]
          for(const batch of batches)validateMrp(newPrice*(1-discountPct/100)*(1+taxRate/100),batch.mrp)
        }

        db.prepare(`
          UPDATE invoice_items
          SET quantity=?, unit_price=?, discount_amount=?, tax_amount=?, line_total=?, updated_at=datetime('now')
          WHERE id=?
        `).run(newQty, newPrice, newDiscountAmount, newTaxAmount, newLineTotal, item.id)

        if (deltaQuantity !== 0 && invoice.bill_type !== 'QUOTATION') {
          // A quantity increase sells more (stock decreases further); a decrease restores stock.
          if (deltaQuantity > 0) {
            const changed = db.prepare(`
              UPDATE stocks SET quantity = quantity - ?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?
            `).run(deltaQuantity, item.product_id, invoice.branch_id, deltaQuantity)
            if (!changed.changes) throw new Error('Insufficient stock for this invoice quantity increase')
          } else {
            db.prepare(`
              UPDATE stocks SET quantity = quantity + ?, updated_at=datetime('now')
              WHERE product_id=? AND branch_id=?
            `).run(Math.abs(deltaQuantity), item.product_id, invoice.branch_id)
          }
          movementRecords.push(insertStockMovement(db, {
            product_id: item.product_id as string,
            from_branch_id: deltaQuantity > 0 ? invoice.branch_id as string : null,
            to_branch_id: deltaQuantity < 0 ? invoice.branch_id as string : null,
            quantity: Math.abs(deltaQuantity),
            movement_type: 'ADJUSTMENT',
            reference_order_id: id,
            notes: `Invoice item correction on ${invoice.invoice_number}`,
            created_by: (user?.id as string) || null,
          }))
        }

        const newSubtotal = money(Number(invoice.subtotal) + (newGross - Number(item.quantity) * Number(item.unit_price)))
        const newDiscount = money(Number(invoice.discount_amount) + (newDiscountAmount - Number(item.discount_amount)))
        const newTax = money(Number(invoice.tax_amount) + (newTaxAmount - Number(item.tax_amount)))
        const newTotal = money(Number(invoice.total_amount) + deltaLineTotal)
        const newDue = money(Number(invoice.due_amount) + deltaLineTotal)

        db.prepare(`
          UPDATE invoices
          SET subtotal=?, discount_amount=?, tax_amount=?, total_amount=?, due_amount=?, updated_at=datetime('now')
          WHERE id=?
        `).run(newSubtotal, newDiscount, newTax, newTotal, Math.max(0, newDue), id)

        if (invoice.bill_type === 'CREDIT' && deltaLineTotal !== 0) {
          db.prepare(`
            UPDATE credit_ledger SET amount_due = MAX(0, amount_due + ?), updated_at=datetime('now')
            WHERE invoice_id=? AND status='outstanding'
          `).run(deltaLineTotal, id)
          if (invoice.customer_id) {
            db.prepare(`
              UPDATE customers SET outstanding_due = MAX(0, outstanding_due + ?), updated_at=datetime('now') WHERE id=?
            `).run(deltaLineTotal, invoice.customer_id)
          }
        }

        if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>)) {
          const lines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=?').all(id) as Record<string, number | string>[]
          const discounts = lines.reduce((sum,row) => sum+Number(row.discount_amount || 0),0)
          const base = newSubtotal-discounts
          const factor = base>0 ? 1-Math.max(0,newDiscount-discounts)/base : 1
          for (const line of lines) db.prepare("UPDATE sale_batch_allocations SET unit_selling_price=?,updated_at=datetime('now') WHERE invoice_item_id=?")
            .run((Number(line.unit_price)-Number(line.discount_amount)/Number(line.quantity))*factor,line.id)
        }
        logAudit(db, {
          userId: (user?.id as string) || null, branchId: invoice.branch_id as string,
          action: 'INVOICE_ITEM_CORRECTED', tableName: 'invoices', recordId: id,
          oldValues: { quantity: item.quantity, unit_price: item.unit_price, line_total: item.line_total },
          newValues: { quantity: newQty, unit_price: newPrice, line_total: newLineTotal },
        })
      })()

      await enqueuSync('invoice_items', String(item.id), 'UPDATE', {
        id: item.id, quantity: newQty, unit_price: newPrice,
        discount_amount: newDiscountAmount, tax_amount: newTaxAmount, line_total: newLineTotal,
      })
      const updatedInvoice = db.prepare('SELECT * FROM invoices WHERE id=?').get(id)
      if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>)) {
        const allocations = db.prepare('SELECT * FROM sale_batch_allocations WHERE invoice_id=?').all(id) as SaleBatchAllocation[]
        for (const row of allocations) {
          await enqueuSync('sale_batch_allocations',row.id,'UPDATE',{ ...row })
          await enqueuSync('product_batches',row.batch_id,'UPDATE',db.prepare('SELECT * FROM product_batches WHERE id=?').get(row.batch_id) as Record<string, unknown>)
        }
      }
      await enqueuSync('invoices', id, 'UPDATE', updatedInvoice as Record<string, unknown>)
      for (const movement of movementRecords) {
        await enqueuSync('stock_movements', String(movement.id), 'INSERT', movement)
        await syncStockRow(db, String(movement.product_id), String(movement.from_branch_id || movement.to_branch_id))
      }
      if (invoice.bill_type === 'CREDIT' && deltaLineTotal !== 0 && invoice.customer_id) {
        await syncCustomerRow(db, String(invoice.customer_id))
      }
      if (!isAdmin && payload.edit_request_id) {
        await enqueuSync('edit_requests', payload.edit_request_id, 'UPDATE', { id: payload.edit_request_id, status: 'consumed' })
      }
      return { success: true }
  })

  // List pending-approval credit bills
  safeHandle(ipcMain, 'invoices:pendingApproval', (_e) => {
      const db = getDb()
      const user = getAuthUser()
      const rows = db.prepare(`
        SELECT i.*, c.name as customer_name, u.name as cashier_name
        FROM invoices i
        LEFT JOIN customers c ON c.id = i.customer_id
        LEFT JOIN users u ON u.id = i.cashier_id
        WHERE i.bill_type = 'CREDIT' AND i.status = 'pending_approval' AND i.branch_id = ?
        ORDER BY i.created_at DESC
      `).all((user?.branch_id as string) || defaultBranchId())
      return { success: true, data: rows }
  })

  // Get credit summary for a customer
  safeHandle(ipcMain, 'invoices:creditSummary', (_e, customerId: string) => {
      const db = getDb()
      const customer = db.prepare('SELECT credit_limit, outstanding_due FROM customers WHERE id=?')
        .get(customerId) as { credit_limit: number; outstanding_due: number } | undefined
      const ledger = db.prepare(`
        SELECT COALESCE(SUM(amount_due), 0) as total_due,
               COALESCE(SUM(amount_paid), 0) as total_paid,
               COALESCE(SUM(amount_due - amount_paid), 0) as balance
        FROM credit_ledger WHERE customer_id=? AND status='outstanding'
      `).get(customerId) as { total_due: number; total_paid: number; balance: number }
      return {
        success: true,
        data: {
          credit_limit:   customer?.credit_limit || 0,
          outstanding_due: ledger.balance,
          available_credit: Math.max(0, (customer?.credit_limit || 0) - ledger.balance),
        }
      }
  })

  // Download past sales import template (.xlsx)
  safeHandle(ipcMain, 'invoices:downloadTemplate', async () => {
    return downloadPastSalesTemplate()
  })

  // Import past sales from Excel (.xlsx, .xls, .csv)
  safeHandle(ipcMain, 'invoices:importExcel', async (_e, options) => {
    return importSalesFromExcel(options)
  })

  // Export bills / sales output to Excel (.xlsx)
  safeHandle(ipcMain, 'invoices:exportExcel', async (_e, filters) => {
    return exportBillsToExcel(filters)
  })
}
