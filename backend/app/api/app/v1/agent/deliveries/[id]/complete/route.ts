import { randomUUID } from 'crypto'
import { appRoute, need } from '@/lib/app/context'
import { loadAgentOrder, requireAgent } from '@/lib/app/agentLib'
import { fail, only, optStr, reqStr, toIso } from '@/lib/app/http'
import { onOrderStatusChanged, requireInvoiced } from '@/lib/app/ordersLib'
import { verifyDeliveryOtp } from '@/lib/app/security'
import { verifyDeliveryCode } from '@/lib/sms/deliveryCode'
import type { DeliveryCompleteResponse } from '@/lib/app/contracts/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Per-order wrong-OTP counter (in addition to the route rate limit).
const attempts = new Map<string, { n: number; until: number }>()
const MAX_ATTEMPTS = 5

export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'deliveries', limiter: 'otp' }, async (c): Promise<DeliveryCompleteResponse> => {
  const { company, user, params } = need(c)
  const agentId = requireAgent(user)
  const body = await c.body()
  only(body, ['otp', 'event_id', 'note'])
  const otp = reqStr(body.otp, 'otp', 4, 4)
  const eventId = reqStr(body.event_id, 'event_id', 8, 128)
  const note = optStr(body.note, 'note', 500)

  // Idempotent replay (offline queue may resend the same event).
  const prior = await company.tp.query<Record<string, unknown>>(
    `SELECT response_body FROM app_request_receipts WHERE user_id = ? AND scope = 'delivery' AND idempotency_key = ?`, [user.userId, eventId])
  if (prior.rows[0]?.response_body) return JSON.parse(String(prior.rows[0].response_body)) as DeliveryCompleteResponse

  const o = await loadAgentOrder(company, agentId, params.id)
  if (String(o.status) === 'delivered') {
    return { order_id: params.id, status: 'delivered', delivered_at: toIso(o.delivered_at) || new Date().toISOString() }
  }
  if (['cancelled', 'returned'].includes(String(o.status))) fail(409, 'CONFLICT', 'Order is not deliverable.')
  await requireInvoiced(company.tp, o)

  // A code issued with the out-for-delivery SMS expires and locks after too many wrong tries. An order that never had one issued
  // (older orders) keeps the old always-valid check.
  const checked = await verifyDeliveryCode(company.tp, params.id, otp)
  if (checked === 'expired') fail(400, 'OTP_INVALID', 'This delivery code has expired. Ask the shop to send a new one.')
  if (checked === 'locked') fail(429, 'RATE_LIMITED', 'Too many wrong codes. Ask the shop to send a new one.')
  if (checked === 'wrong') fail(400, 'OTP_INVALID', 'The delivery code is incorrect.')
  const a = attempts.get(params.id)
  if (checked === 'no_code' && a && a.until > Date.now() && a.n >= MAX_ATTEMPTS) fail(429, 'RATE_LIMITED', 'Too many wrong codes. Try again later.')
  if (checked === 'no_code' && !verifyDeliveryOtp(params.id, otp)) {
    const cur = a && a.until > Date.now() ? a : { n: 0, until: Date.now() + 15 * 60 * 1000 }
    cur.n += 1
    attempts.set(params.id, cur)
    fail(400, 'OTP_INVALID', 'The delivery code is incorrect.')
  }
  attempts.delete(params.id)

  const deliveredAt = new Date()
  const cod = String(o.payment_method || '') === 'cod'
  // COD: the agent collected the cash, so the order and its invoice are fully paid and the customer's due is cleared.
  const conn = await company.tp.connect()
  try {
    await conn.query('START TRANSACTION')
    const upd = await conn.query<Record<string, unknown>>(
      `UPDATE customer_orders SET status = 'delivered', delivered_at = ?, payment_status = ?, paid_amount = IF(?, total_amount, paid_amount)
       WHERE id = ? AND status NOT IN ('delivered','cancelled','returned')`,
      [deliveredAt, cod ? 'paid' : String(o.payment_status), cod ? 1 : 0, params.id])
    if (cod && Number((upd.rows as unknown as { affectedRows?: number }).affectedRows ?? 1) > 0 && o.invoice_id) {
      const inv = await conn.query<Record<string, unknown>>(
        `SELECT id, customer_id, total_amount, paid_amount FROM invoices WHERE id = ? FOR UPDATE`, [o.invoice_id])
      const row = inv.rows[0]
      const due = row ? Number(row.total_amount) - Number(row.paid_amount) : 0
      if (row && due > 0) {
        await conn.query(
          `INSERT INTO payments (id, invoice_id, method, amount, reference, received_by, paid_at, updated_at) VALUES (?, ?, 'cash', ?, ?, NULL, ?, ?)`,
          [randomUUID(), row.id, due, `COD ${String(o.order_number || params.id)}`, deliveredAt, deliveredAt])
        await conn.query(`UPDATE invoices SET paid_amount = total_amount, due_amount = 0, status = 'paid', updated_at = ? WHERE id = ?`, [deliveredAt, row.id])
        // v1.2 cash handover: remember the cash this agent actually took on this order (what was still due), so it can be handed over to the manager
        await conn.query(`UPDATE customer_orders SET cod_cash_collected = ? WHERE id = ? AND cod_cash_collected IS NULL`, [due, params.id])
        if (row.customer_id) await conn.query(`UPDATE customers SET outstanding = GREATEST(outstanding - ?, 0), updated_at = ? WHERE id = ?`, [due, deliveredAt, row.customer_id])
      }
    }
    await conn.query('COMMIT')
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => undefined)
    throw e
  } finally {
    conn.release()
  }
  await onOrderStatusChanged(company.tp, params.id)
  const resp: DeliveryCompleteResponse = { order_id: params.id, status: 'delivered', delivered_at: deliveredAt.toISOString() }
  try {
    await company.tp.query(
      `INSERT INTO app_request_receipts (id, user_id, scope, idempotency_key, request_hash, response_status, response_body) VALUES (?, ?, 'delivery', ?, NULL, 200, ?)`,
      [randomUUID(), user.userId, eventId, JSON.stringify(resp)])
  } catch { /* duplicate event: harmless */ }
  void note
  return resp
})
