import { BrowserWindow, app, dialog, type IpcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { createCompanyStore } from '../services/companyWorkspace'
import { getDb } from '../database'
import { enqueuSync } from '../services/syncQueue'
import { logAudit } from '../services/auditLog'
import { safeHandle } from './ipcHandler'
import { settleAppOrderInvoice } from './invoices'
import { BULK_ACTIONS, bulkBlocker, cancelBlocker, invoiceBlocker, label, listOrders, orderDetail, type BulkAction, type OrderListFilters } from '../services/orderBook'
import { checkServer } from '../services/orderServerCheck'
import { buildOrderHtml, orderPdfName, orderPdfScope } from '../services/orderPdf'

const store = createCompanyStore()

function currentUser() {
  return store.get('auth_user') as Record<string, unknown> | undefined
}

function currentPerms(caller: Record<string, unknown> | undefined = currentUser()): Record<string, unknown> {
  return ((caller?.role as Record<string, unknown>)?.permissions as Record<string, unknown>)
    || (caller?.permissions as Record<string, unknown>)
    || {}
}

const canWorkOrders = (perms: Record<string, unknown>) => Boolean(perms.all || perms.employees || perms.pos)

/** The one branch a caller is limited to (admins, and users without a branch, see every branch). */
function branchLimit(user: Record<string, unknown> | undefined, perms: Record<string, unknown>): string | null {
  return perms.all ? null : (user?.branch_id as string) || null
}

// Only these caller-supplied fields are ever allowed into the UPDATE —
// `details` used to be spread directly into the SQL SET clause's column
// list, so an arbitrary key from the renderer became an arbitrary column
// reference. Whitelisting closes that off regardless of what's in details.
const ORDER_UPDATE_ALLOWED_FIELDS = ['notes', 'delivery_date', 'payment_status', 'paid_amount'] as const

type OrderRow = { id: string; order_number: string; branch_id: string | null; status: string; channel: string | null; invoice_id: string | null; needs_call_confirmation: number | null }

const findOrder = (id: string) => getDb().prepare(
  'SELECT id, order_number, branch_id, status, channel, invoice_id, needs_call_confirmation FROM customer_orders WHERE id=?').get(id) as OrderRow | undefined

/** The order a single-order change acts on; an error when it is missing or belongs to another branch. */
function ownOrder(id: string, user: Record<string, unknown> | undefined, perms: Record<string, unknown>): OrderRow {
  const order = findOrder(id)
  if (!order) throw new Error('Order not found')
  if (!perms.all && user?.branch_id && order.branch_id !== user.branch_id) {
    throw new Error('Cannot update an order from another branch')
  }
  return order
}

/** `changed` tells the screen its copy of the order is out of date. */
const changed = (reason: string) => ({ success: false, changed: true, error: `Nothing was saved. ${reason}.` })
const movedTo = (status: unknown) => `Changed to ${label(status)} since this screen loaded`

/**
 * Last look before a single change: the server's copy first (it can take a few seconds), then this PC's row again in case
 * a background sync moved it meanwhile. Returns the refusal, or the warning to show with the saved change.
 */
async function recheck(order: OrderRow): Promise<{ refusal?: ReturnType<typeof changed>; warning?: string }> {
  const server = await checkServer(getDb(), [order])
  const moved = server.changed.get(order.id)
  if (moved) return { refusal: changed(moved) }
  const now = findOrder(order.id)?.status
  if (now !== order.status) return { refusal: changed(movedTo(now)) }
  return { warning: server.warning }
}

/** Writes a status change: local row, sync queue, app-order settlement and audit trail. Callers check access first. */
async function applyStatus(id: string, branchId: string | null, status: string, details: Record<string, unknown> = {}, audit: Record<string, unknown> = {}, action = 'ORDER_STATUS_UPDATED') {
  const user = currentUser()
  const db = getDb()
  const patch: Record<string, unknown> = { status }
  for (const k of ORDER_UPDATE_ALLOWED_FIELDS) if (details[k] !== undefined) patch[k] = details[k]
  if (status === 'confirmed') patch.approved_by = user?.id || null
  if (status === 'ready_for_delivery') patch.released_by = user?.id || null
  if (status === 'dispatched') patch.dispatch_at = new Date().toISOString()
  if (status === 'delivered') {
    patch.delivered_at = new Date().toISOString()
    patch.delivery_confirmed_by = user?.id || null
  }
  const fields = Object.keys(patch).map(k => `${k}=@${k}`).join(',')
  db.prepare(`UPDATE customer_orders SET ${fields}, updated_at=datetime('now') WHERE id=@id`)
    .run({ id, ...patch })
  await enqueuSync('customer_orders', id, 'UPDATE', { id, ...patch })
  if (patch.payment_status === 'paid') await settleAppOrderInvoice(id, (user?.id as string) || null)
  logAudit(db, { userId: (user?.id as string) || null, branchId, action, tableName: 'customer_orders', recordId: id, newValues: { status, ...audit } })
}

export function registerOrderHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'orders:list', (_e, filters: OrderListFilters = {}) => {
    const user = currentUser()
    const perms = currentPerms(user)
    if (!canWorkOrders(perms)) return { success: false, error: 'Access required to view orders' }
    const { rows, ...paging } = listOrders(getDb(), filters || {}, branchLimit(user, perms))
    return { success: true, data: rows, ...paging }
  })

  safeHandle(ipcMain, 'orders:get', (_e, id: string) => {
    const user = currentUser()
    const perms = currentPerms(user)
    if (!canWorkOrders(perms)) return { success: false, error: 'Access required to view orders' }
    const order = orderDetail(getDb(), String(id), branchLimit(user, perms))
    return order ? { success: true, data: order } : { success: false, error: 'Order not found' }
  })

  // v1.1 C: the full details of one order as a PDF, Super Admin + branch managers (products, quantities, totals, payment split, delivery address), saved where the user chooses.
  safeHandle(ipcMain, 'orders:exportPdf', async (_e, id: string) => {
    const user = currentUser()
    const perms = currentPerms(user)
    const scope = orderPdfScope(user, perms) // Super Admin: any branch; branch manager: own branch only; nobody else
    if (!scope.allowed) return { success: false, error: scope.reason }
    const order = orderDetail(getDb(), String(id), scope.branchLimit)
    if (!order) return { success: false, error: 'Order not found' }
    const saved = await dialog.showSaveDialog({ title: 'Save order details (PDF)', defaultPath: orderPdfName(order as Record<string, unknown>), filters: [{ name: 'PDF Document', extensions: ['pdf'] }] })
    if (saved.canceled || !saved.filePath) return { success: false, cancelled: true }
    const tmp = path.join(app.getPath('temp'), `order-${Date.now()}.html`)
    let pdf: BrowserWindow | undefined
    try {
      fs.writeFileSync(tmp, buildOrderHtml(order as Record<string, unknown>), 'utf-8')
      pdf = new BrowserWindow({ width: 900, height: 1200, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } })
      await pdf.loadFile(tmp)
      fs.writeFileSync(saved.filePath, await pdf.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 } }))
    } finally { pdf?.close(); try { fs.unlinkSync(tmp) } catch { /* best effort */ } }
    logAudit(getDb(), { userId: (user?.id as string) || null, branchId: (user?.branch_id as string) || null, action: 'ORDER_PDF_EXPORTED', tableName: 'customer_orders', recordId: String(id), newValues: { order_number: (order as Record<string, unknown>).order_number } })
    return { success: true, data: { filePath: saved.filePath } }
  })

  safeHandle(ipcMain, 'orders:create', async (_e, payload) => {
    const db = getDb()
      const user = currentUser()
      const perms = currentPerms(user)
      if (!perms.all && !perms.employees && !perms.pos) throw new Error('Access required to create an order')
      const id = crypto.randomUUID()
      // A non-admin can only place an order under their own branch — the
      // client's branch_id is only trusted for admins. Spoofed branch_id is ignored.
      const branchId = perms.all ? (payload.branch_id || user?.branch_id) : user?.branch_id
      if (!branchId) throw new Error('A branch is required')
      if (!payload.customer_name) throw new Error('Customer name is required')
      if (!Array.isArray(payload.items) || payload.items.length === 0) throw new Error('Add at least one product')
      const orderNumber = `ORD-${String(branchId).slice(0, 3).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`
      const total = payload.items.reduce((sum: number, item: Record<string, unknown>) =>
        sum + Number(item.quantity) * Number(item.unit_price), 0)

      const rows: Record<string, unknown>[] = []
      db.transaction(() => {
        db.prepare(`INSERT INTO customer_orders
          (id,order_number,branch_id,customer_id,customer_name,customer_phone,customer_address,
           sales_staff_id,status,payment_status,total_amount,paid_amount,delivery_date,notes)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, orderNumber, branchId, payload.customer_id || null, payload.customer_name,
            payload.customer_phone || null, payload.customer_address || null, user?.id || null,
            'pending', payload.payment_status || 'unpaid', total, payload.paid_amount || 0,
            payload.delivery_date || null, payload.notes || null)
        for (const item of payload.items) {
          const row = {
            id: crypto.randomUUID(), order_id: id, product_id: item.product_id,
            quantity: Number(item.quantity), unit_price: Number(item.unit_price),
            line_total: Number(item.quantity) * Number(item.unit_price),
          }
          db.prepare(`INSERT INTO customer_order_items
            (id,order_id,product_id,quantity,unit_price,line_total)
            VALUES (@id,@order_id,@product_id,@quantity,@unit_price,@line_total)`).run(row)
          rows.push(row)
        }
      })()
      await enqueuSync('customer_orders', id, 'INSERT', {
        id, order_number: orderNumber, branch_id: branchId, customer_id: payload.customer_id || null,
        customer_name: payload.customer_name, customer_phone: payload.customer_phone || null,
        customer_address: payload.customer_address || null, sales_staff_id: user?.id || null,
        status: 'pending', payment_status: payload.payment_status || 'unpaid',
        total_amount: total, paid_amount: payload.paid_amount || 0,
        delivery_date: payload.delivery_date || null, notes: payload.notes || null,
      })
      for (const row of rows) await enqueuSync('customer_order_items', String(row.id), 'INSERT', row)
      logAudit(db, { userId: (user?.id as string) || null, branchId: String(branchId), action: 'ORDER_CREATED', tableName: 'customer_orders', recordId: id, newValues: { order_number: orderNumber, total } })
      return { success: true, data: { id, order_number: orderNumber } }
  })

  safeHandle(ipcMain, 'orders:updateStatus', async (_e, id: string, status: string, details: Record<string, unknown> = {}) => {
    const allowed = ['pending','confirmed','processing','preparing','ready_for_delivery','dispatched','in_transit','delivered','returned']
    if (status === 'cancelled') throw new Error('Use Cancel order and give a reason')
    if (!allowed.includes(status)) throw new Error('Invalid order status')
    const user = currentUser()
    const perms = currentPerms(user)
    if (!canWorkOrders(perms)) throw new Error('Access required to update an order')
    const order = ownOrder(id, user, perms)
    if (details.expected_status && details.expected_status !== order.status) return changed(movedTo(order.status))
    if (['cancelled', 'returned'].includes(order.status)) return { success: false, error: `This order is already ${label(order.status)}` }
    const blocked = status === order.status ? null : invoiceBlocker(getDb(), order, status)
    if (blocked) return { success: false, error: blocked }
    const { refusal, warning } = await recheck(order)
    if (refusal) return refusal
    await applyStatus(id, order.branch_id, status, details)
    return { success: true, warning }
  })

  // Cancelling is a manager action (as cancelling a bill is) and needs a reason. The cloud releases an app order's
  // stock reservation and tells the customer when this change syncs.
  safeHandle(ipcMain, 'orders:cancel', async (_e, id: string, reason: unknown, options: { expected_status?: string } = {}) => {
    const user = currentUser()
    const perms = currentPerms(user)
    if (!perms.all && !perms.employees) return { success: false, error: 'Manager access required to cancel an order' }
    const why = String(reason ?? '').trim()
    if (why.length < 3 || why.length > 500) return { success: false, error: 'Give a reason for cancelling (3 to 500 characters)' }
    const order = ownOrder(String(id), user, perms)
    if (options?.expected_status && options.expected_status !== order.status) return changed(movedTo(order.status))
    const blocked = cancelBlocker(getDb(), order)
    if (blocked) return { success: false, error: blocked }
    const { refusal, warning } = await recheck(order)
    if (refusal) return refusal
    await applyStatus(order.id, order.branch_id, 'cancelled', {}, { reason: why, previous_status: order.status }, 'ORDER_CANCELLED')
    return { success: true, warning }
  })

  // Batch confirm / dispatch. With `preview` nothing is written: the screen shows exactly what would happen.
  // `expected` is each order's status as the screen showed it; an order that has moved since is left alone.
  safeHandle(ipcMain, 'orders:bulkUpdateStatus', async (_e, ids: unknown, action: BulkAction, options: { preview?: boolean; include_call_flagged?: boolean; expected?: Record<string, string> } = {}) => {
    const user = currentUser()
    const perms = currentPerms(user)
    if (!canWorkOrders(perms)) throw new Error('Access required to update orders')
    if (!Object.prototype.hasOwnProperty.call(BULK_ACTIONS, action)) throw new Error('Invalid batch action')
    if (!Array.isArray(ids) || !ids.length || ids.length > 200) throw new Error('Select between 1 and 200 orders')
    const db = getDb()
    const target = BULK_ACTIONS[action]
    const limit = branchLimit(user, perms)
    const candidates: OrderRow[] = []
    const eligible: { id: string; order_number: string }[] = []
    const skipped: { id: string; order_number: string; reason: string }[] = []
    const skip = (order: OrderRow, reason: string) => skipped.push({ id: order.id, order_number: order.order_number, reason })
    let needsCall = 0
    for (const id of new Set(ids.map(String))) {
      const order = findOrder(id)
      if (!order || (limit && order.branch_id !== limit)) { skipped.push({ id, order_number: '', reason: 'Order not found' }); continue }
      const seen = options?.expected?.[id]
      if (seen && seen !== order.status) { skip(order, movedTo(order.status)); continue }
      if (action === 'confirm' && order.status === 'pending' && Number(order.needs_call_confirmation) === 1) needsCall++
      const reason = bulkBlocker(db, order, action, options?.include_call_flagged === true)
      if (reason) skip(order, reason)
      else candidates.push(order)
    }
    // One request for the whole selection.
    const server = await checkServer(db, candidates)
    for (const order of candidates) {
      const moved = server.changed.get(order.id)
      if (moved) { skip(order, moved); continue }
      if (!options?.preview) {
        const now = findOrder(order.id)?.status
        if (now !== order.status) { skip(order, movedTo(now)); continue }
        // One order failing must not stop the rest, and each failure is reported.
        try { await applyStatus(order.id, order.branch_id, target, {}, { bulk: true }) }
        catch (err) { skip(order, (err as Error).message); continue }
      }
      eligible.push({ id: order.id, order_number: order.order_number })
    }
    return { success: true, data: { target, preview: Boolean(options?.preview), eligible, skipped, needs_call: needsCall, warning: server.warning } }
  })

  // Agents that can be assigned to an order: active agents of the order's branch.
  safeHandle(ipcMain, 'orders:agentsForOrder', (_e, orderId: string) => {
    const user = currentUser()
    const perms = currentPerms(user)
    if (!perms.all && !perms.employees && !perms.pos) throw new Error('Access required')
    const db = getDb()
    const order = db.prepare('SELECT branch_id FROM customer_orders WHERE id=?').get(orderId) as { branch_id: string | null } | undefined
    if (!order) throw new Error('Order not found')
    if (!perms.all && user?.branch_id && order.branch_id !== user.branch_id) throw new Error('Cannot view an order from another branch')
    const agents = db.prepare(`SELECT id, code, name FROM agents WHERE status='active' AND branch_id IS ? ORDER BY name`).all(order.branch_id)
    return { success: true, data: agents }
  })

  safeHandle(ipcMain, 'orders:assignAgent', async (_e, orderId: string, agentId: string | null) => {
    const user = currentUser()
    const perms = currentPerms(user)
    if (!perms.all && !perms.employees && !perms.pos) throw new Error('Access required to assign an agent')
    const db = getDb()
    const order = db.prepare('SELECT branch_id, assigned_agent_id, status FROM customer_orders WHERE id=?').get(orderId) as
      { branch_id: string | null; assigned_agent_id: string | null; status: string } | undefined
    if (!order) throw new Error('Order not found')
    if (!perms.all && user?.branch_id && order.branch_id !== user.branch_id) throw new Error('Cannot update an order from another branch')
    if (['delivered', 'cancelled', 'returned'].includes(order.status)) throw new Error('This order is already closed')
    if (agentId) {
      const agent = db.prepare(`SELECT id, branch_id FROM agents WHERE id=? AND status='active'`).get(agentId) as { id: string; branch_id: string | null } | undefined
      if (!agent) throw new Error('Agent not found or inactive')
      if ((agent.branch_id || null) !== (order.branch_id || null)) throw new Error("Agent belongs to a different branch than this order")
    }
    db.prepare(`UPDATE customer_orders SET assigned_agent_id=?, updated_at=datetime('now') WHERE id=?`).run(agentId || null, orderId)
    await enqueuSync('customer_orders', orderId, 'UPDATE', { id: orderId, assigned_agent_id: agentId || null })
    logAudit(db, { userId: (user?.id as string) || null, branchId: order.branch_id, action: 'ORDER_AGENT_ASSIGNED', tableName: 'customer_orders', recordId: orderId, oldValues: { assigned_agent_id: order.assigned_agent_id }, newValues: { assigned_agent_id: agentId || null } })
    return { success: true }
  })

}
