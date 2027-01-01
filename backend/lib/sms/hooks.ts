// Where business events call the SMS service. Every function here is best-effort: it never throws into the order / sync that called it.
//
// A guard for the POS-originated events (they arrive through sync): an event is only texted when its row is NEW (created within the last
// 30 minutes). A re-sync, a restored database or a first sync of old history must never text customers about last month's bills.
import { issueDeliveryCode } from './deliveryCode'
import { scrubSecret } from './tokenVault'
import { randomUUID } from 'crypto'
import { normalizePhone } from '../app/security'
import { enqueueNotification } from '../app/notify'
import { getSettings, phoneHash, smsToCustomer, trySms, type Q } from './smsService'

type Row = Record<string, unknown>
const money = (n: unknown) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const warn = (what: string, e: unknown) => console.error(`[sms] ${what} failed`, scrubSecret(e instanceof Error ? e.message : String(e)))

/** Order statuses that map to an SMS event (several shop statuses mean "packed" / "out"; each event is sent once per order). */
export const ORDER_EVENT: Record<string, string> = {
  confirmed: 'order_confirmed', processing: 'order_packed', preparing: 'order_packed', ready_for_delivery: 'order_packed',
  dispatched: 'order_out_for_delivery', in_transit: 'order_out_for_delivery', delivered: 'order_delivered', cancelled: 'order_cancelled',
}

async function orderPhone(db: Q, o: Row): Promise<string | null> {
  if (o.customer_id) {
    const c = (await db.query(`SELECT phone FROM customers WHERE id = ?`, [o.customer_id])).rows[0] as Row | undefined
    if (c?.phone) return String(c.phone)
  }
  if (o.app_user_id) {
    const u = (await db.query(`SELECT phone FROM app_users WHERE id = ?`, [o.app_user_id])).rows[0] as Row | undefined
    if (u?.phone) return String(u.phone)
  }
  return null
}

/** The order's customer is told (once per event) when it is placed / confirmed / packed / out / delivered / cancelled. */
export async function smsOrderEvent(db: Q, orderId: string, event: string): Promise<void> {
  try {
    const o = (await db.query(`SELECT id, order_number, total_amount, customer_id, app_user_id FROM customer_orders WHERE id = ?`, [orderId])).rows[0] as Row | undefined
    if (!o) return
    const phone = await orderPhone(db, o)
    await trySms(db, { event, phone, vars: { order: o.order_number, amount: money(o.total_amount) }, key: `order:${orderId}`, userId: o.app_user_id ? String(o.app_user_id) : null })
    // Leaving for delivery also starts the hand-over code (a fresh 48-hour window) and texts it, once per order.
    if (event === 'order_out_for_delivery') {
      await issueDeliveryCode(db, orderId, { phone, orderNumber: String(o.order_number), key: `order:${orderId}:out`, userId: o.app_user_id ? String(o.app_user_id) : null })
    }
  } catch (e) { warn(event, e) }
}

export async function smsAccountEvent(db: Q, event: 'account_welcome' | 'account_enabled', userId: string): Promise<void> {
  try {
    const u = (await db.query(`SELECT name, phone FROM app_users WHERE id = ? AND deleted_at IS NULL`, [userId])).rows[0] as Row | undefined
    if (!u) return
    // Welcome goes once per NUMBER (registration is not phone-verified, so one number must not be texted again and again by repeat sign-ups).
    // The key is a hash, never the number. "Enabled" is sent each time an admin enables the account.
    const local = u.phone ? normalizePhone(String(u.phone)) : null
    const key = event === 'account_welcome' ? (local ? phoneHash(local) : userId) : `${userId}:${randomUUID()}`
    await trySms(db, { event, phone: u.phone ? String(u.phone) : null, vars: { name: String(u.name ?? '').split(' ')[0] }, key, userId })
  } catch (e) { warn(event, e) }
}

const RECENT = `BETWEEN DATE_SUB(NOW(), INTERVAL 30 MINUTE) AND DATE_ADD(NOW(), INTERVAL 10 MINUTE)`
const BILLABLE = ['paid', 'partial', 'completed', 'credit']
const SYNC_TABLES = ['invoices', 'payments', 'chit_contributions', 'smartbuy_wallet_transactions', 'chit_draws', 'withdrawal_requests', 'chit_members']
const CYCLE_UPDATE_CAP = 500
const first = (n: unknown) => String(n ?? '').trim().split(/\s+/)[0]

/** Called by the sync push after a row is applied. Only brand-new rows send anything; everything is deduped by the row id. */
/** The winner of a just-recorded single-winner draw gets "You won" in the app (once per draw). Independent of the SMS switches. Never throws. */
export async function notifyWinnerInApp(db: Q, drawId: string): Promise<void> {
  try {
    const d = (await db.query(
      `SELECT d.cycle_no, d.settled_count, s.name AS scheme, m.customer_id AS winner_customer
         FROM chit_draws d JOIN chit_schemes s ON s.id = d.scheme_id JOIN chit_members m ON m.id = d.winner_member_id
        WHERE d.id = ? AND d.created_at ${RECENT}`, [drawId])).rows[0] as Row | undefined
    if (!d?.winner_customer || Number(d.settled_count) > 1) return
    const u = (await db.query(`SELECT id FROM app_users WHERE customer_id = ? AND deleted_at IS NULL LIMIT 1`, [d.winner_customer])).rows[0] as Row | undefined
    if (u) await enqueueNotification(db, { userId: String(u.id), type: 'draw_result', channel: 'smartbuy', title: 'You won! 🏆', url: 'lankahome://draws', dedupeKey: `wonlive:${drawId}:${u.id}`,
      body: `Congratulations! You won cycle ${Number(d.cycle_no)} of ${String(d.scheme)}. The branch will confirm your award amount shortly.` })
  } catch (e) { warn('winner in-app', e) }
}

export async function smsAfterSync(db: Q, table: string, id: string): Promise<void> {
  try {
    if (!SYNC_TABLES.includes(table)) return
    if (table === 'chit_draws') await notifyWinnerInApp(db, id)
    if (!(await getSettings(db)).enabled) return
    if (table === 'invoices') {
      const r = (await db.query(`SELECT invoice_number, customer_id, total_amount, status FROM invoices WHERE id = ? AND created_at ${RECENT}`, [id])).rows[0] as Row | undefined
      if (r?.customer_id && BILLABLE.includes(String(r.status)) && Number(r.total_amount) > 0)
        await smsToCustomer(db, String(r.customer_id), { event: 'bill_sent', vars: { bill: r.invoice_number, amount: money(r.total_amount) }, key: id })
    } else if (table === 'payments') {
      const r = (await db.query(
        `SELECT p.amount, p.method, p.reference, p.wallet_transaction_id, i.invoice_number, i.customer_id FROM payments p JOIN invoices i ON i.id = p.invoice_id
          WHERE p.id = ? AND p.paid_at ${RECENT}`, [id])).rows[0] as Row | undefined
      // A wallet payment is told by the wallet message instead.
      if (r?.customer_id && !r.wallet_transaction_id && !/wallet/i.test(String(r.method)) && Number(r.amount) > 0)
        await smsToCustomer(db, String(r.customer_id), { event: 'payment_received', vars: { amount: money(r.amount), receipt: r.invoice_number }, key: id })
    } else if (table === 'chit_contributions') {
      const r = (await db.query(
        `SELECT cc.amount, cc.receipt_number, cc.status, s.name AS scheme, m.customer_id FROM chit_contributions cc JOIN chit_schemes s ON s.id = cc.scheme_id JOIN chit_members m ON m.id = cc.member_id
          WHERE cc.id = ? AND cc.paid_at ${RECENT}`, [id])).rows[0] as Row | undefined
      if (r?.customer_id && ['approved', 'paid', 'confirmed', 'verified', 'completed'].includes(String(r.status)) && Number(r.amount) > 0)
        await smsToCustomer(db, String(r.customer_id), { event: 'sb_contribution_received', vars: { scheme: r.scheme, amount: money(r.amount), receipt: r.receipt_number }, key: id })
    } else if (table === 'chit_draws') {
      await smsAfterDraw(db, id)
    } else if (table === 'withdrawal_requests') {
      // A withdrawal that was just approved with money to give back.
      const r = (await db.query(`SELECT w.refund_amount, w.status, m.customer_id FROM withdrawal_requests w JOIN chit_members m ON m.id = w.member_id WHERE w.id = ? AND w.reviewed_at ${RECENT}`, [id])).rows[0] as Row | undefined
      if (r?.customer_id && String(r.status) === 'approved' && Number(r.refund_amount) > 0)
        await smsToCustomer(db, String(r.customer_id), { event: 'refund_processed', vars: { amount: money(r.refund_amount) }, key: id })
    } else if (table === 'chit_members') {
      // A prize claim was just opened. Only a FINAL SETTLEMENT (everyone settles together, no single winner) sends "prize ready": a normal
      // draw's winner already got the winner SMS (which says how to claim). If the draw row has not arrived yet, the draw hook sends it.
      await smsPrizeReady(db, { memberId: id })
    } else if (table === 'smartbuy_wallet_transactions') {
      const r = (await db.query(`SELECT customer_id, transaction_type, amount, balance_after, source FROM smartbuy_wallet_transactions WHERE id = ? AND created_at ${RECENT}`, [id])).rows[0] as Row | undefined
      if (r?.customer_id && Number(r.amount) > 0) {
        const credit = String(r.transaction_type) === 'credit'
        await smsToCustomer(db, String(r.customer_id), { event: credit ? 'wallet_credited' : 'wallet_debited', vars: { amount: money(r.amount), balance: money(r.balance_after) }, key: id })
      }
    }
  } catch (e) { warn(`sync ${table}`, e) }
}

/**
 * A draw was just recorded. A single-winner draw: the winner is congratulated and every member still in the scheme hears the next cycle
 * has started. A final settlement (everyone settles together) has no single winner and no "next cycle": members get the prize-ready SMS instead.
 */
export async function smsAfterDraw(db: Q, drawId: string): Promise<void> {
  const d = (await db.query(
    `SELECT d.scheme_id, d.cycle_no, d.winner_member_id, d.settled_count, s.name AS scheme, s.cycle_count, s.status AS scheme_status, m.customer_id AS winner_customer, c.name AS winner_name
       FROM chit_draws d JOIN chit_schemes s ON s.id = d.scheme_id LEFT JOIN chit_members m ON m.id = d.winner_member_id LEFT JOIN customers c ON c.id = m.customer_id
      WHERE d.id = ? AND d.created_at ${RECENT}`, [drawId])).rows[0] as Row | undefined
  if (!d) return
  if (Number(d.settled_count) > 1) { await smsPrizeReady(db, { drawId, schemeId: String(d.scheme_id), cycleNo: Number(d.cycle_no) }); return }
  if (d.winner_customer) {
    await smsToCustomer(db, String(d.winner_customer), { event: 'sb_winner', vars: { name: first(d.winner_name), scheme: d.scheme }, key: drawId })
  }
  const next = Number(d.cycle_no) + 1
  if (String(d.scheme_status) === 'active' && next <= Number(d.cycle_count)) {
    const { rows } = await db.query(
      `SELECT DISTINCT m.customer_id FROM chit_members m WHERE m.scheme_id = ? AND m.status = 'active' AND m.customer_id IS NOT NULL AND m.id <> ? AND m.customer_id <> ? LIMIT ${CYCLE_UPDATE_CAP}`, [d.scheme_id, d.winner_member_id ?? '', d.winner_customer ?? ''])
    for (const r of rows as Row[])
      await smsToCustomer(db, String(r.customer_id), { event: 'sb_cycle_update', vars: { scheme: d.scheme, cycle: next }, key: `${d.scheme_id}:${next}:${r.customer_id}` })
  }
}

/** Was this customer already told they won this draw? (The winner SMS carries the claim instructions, so prize-ready must not repeat it.) */
async function toldAsWinner(db: Q, drawId: string, customerId: string): Promise<boolean> {
  const c = (await db.query(`SELECT phone FROM customers WHERE id = ?`, [customerId])).rows[0] as Row | undefined
  const local = c?.phone ? normalizePhone(String(c.phone)) : null
  if (!local) return false
  const { rows } = await db.query(`SELECT 1 FROM sms_log WHERE dedupe_key = ? AND to_hash = ? AND status <> 'skipped' LIMIT 1`, [`sb_winner:${drawId}`, phoneHash(local)])
  return rows.length > 0
}

/**
 * "Prize ready" is for a final settlement only (a draw that settles several members at once, so there is no single winner to congratulate).
 * Called from the member row (memberId) and from the draw row (drawId + scheme + cycle): whichever arrives last sends, once per member (same key).
 */
export async function smsPrizeReady(db: Q, o: { memberId: string } | { drawId: string; schemeId: string; cycleNo: number }): Promise<void> {
  const base = `SELECT m.id, m.customer_id, m.won_cycle_no, m.scheme_id, s.name AS scheme, d.id AS draw_id, d.settled_count
       FROM chit_members m JOIN chit_schemes s ON s.id = m.scheme_id
       JOIN chit_draws d ON d.scheme_id = m.scheme_id AND d.cycle_no = m.won_cycle_no
      WHERE m.won_cycle_no IS NOT NULL AND m.claim_status = 'pending_claim' AND m.claim_due_date IS NOT NULL AND d.settled_count > 1 `
  const { rows } = 'memberId' in o
    ? await db.query(base + `AND m.id = ? AND m.updated_at ${RECENT}`, [o.memberId])
    : await db.query(base + `AND d.id = ? AND m.updated_at ${RECENT} LIMIT ${CYCLE_UPDATE_CAP}`, [o.drawId])
  for (const r of rows as Row[]) {
    if (!r.customer_id || (await toldAsWinner(db, String(r.draw_id), String(r.customer_id)))) continue
    await smsToCustomer(db, String(r.customer_id), { event: 'sb_prize_ready', vars: { scheme: r.scheme }, key: `${r.id}:${r.won_cycle_no}` })
  }
}
