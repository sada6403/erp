// Read side of POS order management (paged list, order detail with history) and the rules for batch status changes.
import type Database from 'better-sqlite3'

type Row = Record<string, any>

/** `branchLimit` is the only branch the caller may see; null means every branch. */
export interface OrderListFilters {
  status?: unknown; channel?: unknown; branch_id?: unknown; search?: unknown
  date_from?: unknown; date_to?: unknown; page?: unknown; page_size?: unknown
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
// Timestamps are stored in UTC (in two formats); the date filters mean days on the Sri Lanka calendar.
const LOCAL_DAY = "date(o.created_at, '+330 minutes')"

export function listOrders(db: Database.Database, filters: OrderListFilters, branchLimit: string | null) {
  const where: string[] = []
  const params: unknown[] = []
  const add = (sql: string, ...values: unknown[]) => { where.push(sql); params.push(...values) }

  if (filters.status) add('o.status = ?', String(filters.status))
  if (filters.channel === 'app' || filters.channel === 'pos') add("COALESCE(o.channel,'pos') = ?", filters.channel)
  const branch = branchLimit ?? (filters.branch_id ? String(filters.branch_id) : null)
  if (branch) add('o.branch_id = ?', branch)
  if (DATE.test(String(filters.date_from || ''))) add(`${LOCAL_DAY} >= ?`, filters.date_from)
  if (DATE.test(String(filters.date_to || ''))) add(`${LOCAL_DAY} <= ?`, filters.date_to)
  const search = String(filters.search || '').trim().slice(0, 100)
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, c => `\\${c}`)}%`
    const has = (column: string) => `${column} LIKE ? ESCAPE '\\'`
    add(`(${has('o.order_number')} OR ${has('o.customer_name')} OR ${has('o.customer_phone')} OR ${has('o.payment_reference')}
      OR o.invoice_id IN (SELECT id FROM invoices WHERE ${has('invoice_number')})
      OR o.id IN (SELECT source_order_id FROM invoices WHERE source_order_id IS NOT NULL AND ${has('invoice_number')}))`,
    like, like, like, like, like, like)
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = (db.prepare(`SELECT COUNT(*) n FROM customer_orders o ${clause}`).get(...params) as { n: number }).n
  const pageSize = Math.min(200, Math.max(10, Math.floor(Number(filters.page_size) || 50)))
  // A batch action can empty the last page, so never point past it.
  const page = Math.min(Math.max(1, Math.floor(Number(filters.page) || 1)), Math.max(1, Math.ceil(total / pageSize)))
  const rows = db.prepare(`SELECT o.*, b.name branch_name, u.name sales_staff_name, ag.name assigned_agent_name,
      (SELECT COUNT(*) FROM customer_order_items oi WHERE oi.order_id = o.id) item_count,
      (SELECT invoice_number FROM invoices WHERE id = o.invoice_id OR source_order_id = o.id ORDER BY status = 'cancelled' LIMIT 1) invoice_number,
      (SELECT status FROM invoices WHERE id = o.invoice_id OR source_order_id = o.id ORDER BY status = 'cancelled' LIMIT 1) invoice_status
    FROM customer_orders o
    LEFT JOIN branches b ON b.id = o.branch_id
    LEFT JOIN agents ag ON ag.id = o.assigned_agent_id
    LEFT JOIN users u ON u.id = o.sales_staff_id
    ${clause}
    ORDER BY datetime(o.created_at) DESC, o.id DESC LIMIT ? OFFSET ?`).all(...params, pageSize, (page - 1) * pageSize) as Row[]
  for (const r of rows) delete r.delivery_otp_hash
  return { rows, total, page, page_size: pageSize }
}

// ── Detail ──────────────────────────────────────────────────────────────

export interface OrderEvent {
  kind: 'status' | 'agent' | 'invoice'
  at: string | null
  status?: string
  detail?: string | null
  by: string | null
}

const json = <T>(value: unknown, fallback: T): T => {
  try { return value ? JSON.parse(String(value)) as T : fallback } catch { return fallback }
}
const time = (value: string | null) => {
  if (!value) return Number.MAX_SAFE_INTEGER
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`)
  return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER
}

/**
 * One timeline from the two records there are: this PC's audit log (knows who) and the order's status history written
 * by the cloud for app orders (knows about changes made elsewhere, e.g. by the delivery agent).
 */
function history(db: Database.Database, order: Row): OrderEvent[] {
  const audits = db.prepare(`SELECT a.action, a.new_values, a.created_at, u.name user_name FROM audit_logs a
    LEFT JOIN users u ON u.id = a.user_id WHERE a.table_name = 'customer_orders' AND a.record_id = ?
    ORDER BY datetime(a.created_at), a.rowid`).all(order.id) as Row[]
  const events: OrderEvent[] = []
  for (const a of audits) {
    const v = json<Row>(a.new_values, {})
    const base = { at: String(a.created_at), by: (a.user_name as string) || null }
    if (a.action === 'ORDER_CREATED') events.push({ ...base, kind: 'status', status: 'pending' })
    else if (a.action === 'ORDER_STATUS_UPDATED' && v.status) events.push({ ...base, kind: 'status', status: String(v.status) })
    else if (a.action === 'ORDER_CANCELLED') events.push({ ...base, kind: 'status', status: 'cancelled', detail: (v.reason as string) || null })
    else if (a.action === 'ORDER_AGENT_ASSIGNED') {
      const agent = v.assigned_agent_id ? db.prepare('SELECT name FROM agents WHERE id = ?').get(v.assigned_agent_id) as { name: string } | undefined : undefined
      events.push({ ...base, kind: 'agent', detail: v.assigned_agent_id ? agent?.name || 'Unknown agent' : null })
    } else if (a.action === 'APP_ORDER_CONVERTED') events.push({ ...base, kind: 'invoice', detail: (v.invoice_number as string) || null })
  }

  // A cloud entry that this PC already logged is the same change (the log has the person and the real time).
  const unmatched = events.filter(e => e.kind === 'status').map(e => e.status)
  for (const h of json<Array<{ status?: string; at?: string }>>(order.status_history, [])) {
    if (!h?.status) continue
    const i = unmatched.indexOf(h.status)
    if (i >= 0) unmatched.splice(i, 1)
    else events.push({ kind: 'status', status: h.status, at: h.at || null, by: null })
  }

  const seen = (...statuses: string[]) => events.some(e => e.kind === 'status' && statuses.includes(e.status!))
  const fill = (status: string, at: unknown) => events.push({ kind: 'status', status, at: at ? String(at) : null, by: null })
  if (!seen('pending')) fill('pending', order.created_at)
  if (order.dispatch_at && !seen('dispatched', 'in_transit')) fill('dispatched', order.dispatch_at)
  if (order.delivered_at && !seen('delivered')) fill('delivered', order.delivered_at)
  if (!seen(String(order.status))) fill(String(order.status), null)
  return events.sort((a, b) => time(a.at) - time(b.at))
}

/** The whole order for the detail page, or null when it does not exist (or belongs to a branch the caller cannot see). */
export function orderDetail(db: Database.Database, id: string, branchLimit: string | null) {
  const order = db.prepare(`SELECT o.*, b.name branch_name, c.name account_name, c.phone account_phone, c.email account_email,
      staff.name sales_staff_name, ok.name approved_by_name, rel.name released_by_name, done.name delivery_confirmed_by_name,
      ag.name assigned_agent_name, ag.code assigned_agent_code, ag.phone assigned_agent_phone, pag.name placed_by_agent_name
    FROM customer_orders o
    LEFT JOIN branches b ON b.id = o.branch_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN users staff ON staff.id = o.sales_staff_id
    LEFT JOIN users ok ON ok.id = o.approved_by
    LEFT JOIN users rel ON rel.id = o.released_by
    LEFT JOIN users done ON done.id = o.delivery_confirmed_by
    LEFT JOIN agents ag ON ag.id = o.assigned_agent_id
    LEFT JOIN agents pag ON pag.id = o.placed_by_agent_id
    WHERE o.id = ?`).get(id) as Row | undefined
  if (!order || (branchLimit && order.branch_id !== branchLimit)) return null
  delete order.delivery_otp_hash

  // The name the customer saw at order time wins over today's product name. The unit is the product's current one,
  // resolved as the POS counter does (base unit row first). A line whose product is no longer in this PC's catalog AND carries no
  // order-time name (orders saved before the name was recorded, whose products were later removed) is flagged `product_missing` so the
  // page can say so plainly; the photo comes from the catalog product (the chosen variant's own photo first).
  const items = db.prepare(`SELECT oi.*, COALESCE(NULLIF(TRIM(oi.product_name), ''), NULLIF(TRIM(p.name), ''), 'Product no longer in the catalog') product_name, p.sku,
      CASE WHEN p.id IS NULL THEN 1 ELSE 0 END product_missing,
      COALESCE((SELECT NULLIF(v.image_url, '') FROM product_variants v WHERE v.id = oi.variant_id), NULLIF(p.image_url, '')) product_image,
      COALESCE((SELECT NULLIF(uom_name, '') FROM product_uom WHERE product_id = oi.product_id AND is_base = 1 LIMIT 1),
               NULLIF(p.unit, ''), 'pcs') unit
    FROM customer_order_items oi LEFT JOIN products p ON p.id = oi.product_id
    WHERE oi.order_id = ? ORDER BY oi.rowid`).all(id) as Row[]
  const invoice = db.prepare(`SELECT id, invoice_number, total_amount, paid_amount, due_amount, status, created_at FROM invoices
    WHERE id = ? OR source_order_id = ? ORDER BY status = 'cancelled' LIMIT 1`).get(order.invoice_id || '', id) as Row | undefined
  const events = history(db, order)

  const viaApp = order.channel === 'app'
  const creator = events.find(e => e.kind === 'status' && e.status === 'pending')?.by || null
  return {
    ...order,
    invoice_number: invoice?.invoice_number ?? null,
    invoice_status: invoice?.status ?? null,
    items,
    invoice: invoice ?? null,
    history: events,
    // An app order is placed by the customer, or by their field agent after checking the customer's NIC and mobile (v1.1 M6).
    placed_by: order.placed_by_agent_id
      ? { type: 'agent' as const, name: (order.placed_by_agent_name as string) || null }
      : viaApp
      ? { type: 'customer_app' as const, name: (order.account_name as string) || (order.customer_name as string) || null }
      : { type: 'pos_staff' as const, name: (order.sales_staff_name as string) || creator },
    on_behalf_of: order.placed_by_agent_id ? ((order.account_name as string) || (order.customer_name as string)) : viaApp ? null : (order.customer_name as string),
  }
}

// ── Batch actions ───────────────────────────────────────────────────────

export const BULK_ACTIONS = { confirm: 'confirmed', dispatch: 'dispatched' } as const
export type BulkAction = keyof typeof BULK_ACTIONS

const DISPATCHABLE = ['confirmed', 'processing', 'preparing', 'ready_for_delivery']
/** Statuses that mean the goods have left the shop. */
const SHIPPED = ['dispatched', 'in_transit', 'delivered']
const CLOSED = ['delivered', 'cancelled', 'returned']
export const label = (status: unknown) => String(status).replace(/_/g, ' ')

/** The order's invoices as this PC knows them: one still standing, a cancelled one, and whether one has not synced yet. */
function invoicesOf(db: Database.Database, order: Row) {
  const rows = db.prepare('SELECT id, invoice_number, status FROM invoices WHERE id = ? OR source_order_id = ?')
    .all(order.invoice_id || '', order.id) as Row[]
  return {
    live: rows.find(r => r.status !== 'cancelled'),
    cancelled: rows.find(r => r.status === 'cancelled'),
    unsynced: Boolean(order.invoice_id) && !rows.some(r => r.id === order.invoice_id),
  }
}

/**
 * Shipping an app order releases its stock reservation, so without an invoice first the stock would never be deducted.
 * Returns why the order cannot move to `target`, or null.
 */
export function invoiceBlocker(db: Database.Database, order: Row, target: string): string | null {
  if (order.channel !== 'app' || !SHIPPED.includes(target)) return null
  const { live, cancelled } = invoicesOf(db, order)
  if (live) return null
  return cancelled ? `Invoice ${cancelled.invoice_number} was cancelled: cancel this order` : 'Convert to invoice first'
}

/** Why an order cannot be cancelled, or null. Stock that is already invoiced comes back only by cancelling the invoice. */
export function cancelBlocker(db: Database.Database, order: Row): string | null {
  if (CLOSED.includes(String(order.status))) return `This order is already ${label(order.status)}`
  const { live, unsynced } = invoicesOf(db, order)
  if (live) return `Cancel invoice ${live.invoice_number} first, so its stock is returned`
  return unsynced ? 'This order has an invoice that has not synced to this PC yet. Sync and try again' : null
}

/** Why a batch action must leave this order alone, or null when it may be applied. */
export function bulkBlocker(db: Database.Database, order: Row, action: BulkAction, includeCallFlagged: boolean): string | null {
  const status = label(order.status)
  if (action === 'confirm') {
    if (order.status !== 'pending') return `Already ${status}`
    if (Number(order.needs_call_confirmation) === 1 && !includeCallFlagged) return 'Call the customer to confirm first'
    return null
  }
  if (order.status === 'pending') return 'Not confirmed yet'
  if (!DISPATCHABLE.includes(String(order.status))) return `Already ${status}`
  return invoiceBlocker(db, order, BULK_ACTIONS.dispatch)
}
