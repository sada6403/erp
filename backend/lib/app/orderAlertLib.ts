// v1.1 C: when a customer places an order, the people who look after it hear about it with the full picture (what, how many, how much, where to):
//   - the agent who registered that customer (smartbuy_registrations) gets an inbox + push notification
//   - the admin gets a text to the number(s) in the "order_alert_phones" setting (POS: Online Store settings), and the POS shows it in its bell
// Best-effort: never throws into the order that called it.
import type { AppCompany } from './context'
import { enqueueNotification } from './notify'
import { getSettings } from './settings'
import { trySms, type Q } from '../sms/smsService'
import { scrubSecret } from '../sms/tokenVault'

type Row = Record<string, unknown>
const money = (n: unknown) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export interface OrderSummary {
  id: string; order_number: string; customer_name: string; customer_phone: string | null; address: string
  payment_method: string; delivery_fee: number; wallet_amount: number; total: number; cod_due: number
  items: Array<{ name: string; quantity: number; unit_price: number; line_total: number }>
}

export async function orderSummary(db: Q, orderId: string): Promise<OrderSummary | null> {
  const o = (await db.query(`SELECT id, order_number, customer_name, customer_phone, customer_address, payment_method, delivery_fee, wallet_amount, total_amount FROM customer_orders WHERE id = ?`, [orderId])).rows[0] as Row | undefined
  if (!o) return null
  const items = (await db.query(`SELECT COALESCE(product_name, '') AS name, quantity, unit_price, line_total FROM customer_order_items WHERE order_id = ? ORDER BY id`, [orderId])).rows as Row[]
  const total = Number(o.total_amount) || 0, wallet = Number(o.wallet_amount) || 0
  return {
    id: String(o.id), order_number: String(o.order_number), customer_name: String(o.customer_name ?? ''), customer_phone: o.customer_phone ? String(o.customer_phone) : null,
    address: String(o.customer_address ?? ''), payment_method: String(o.payment_method ?? 'cod'), delivery_fee: Number(o.delivery_fee) || 0, wallet_amount: wallet, total,
    cod_due: Math.max(0, Math.round((total - wallet) * 100) / 100),
    items: items.map(i => ({ name: String(i.name), quantity: Number(i.quantity), unit_price: Number(i.unit_price), line_total: Number(i.line_total) })),
  }
}

/** Plain text, one item per line. Used in the push/inbox body and (shortened) in the admin text. */
export function orderText(s: OrderSummary): string {
  const lines = s.items.map(i => `${i.name} x ${i.quantity} = Rs ${money(i.line_total)}`)
  const pay = s.wallet_amount > 0 ? `Wallet Rs ${money(s.wallet_amount)}${s.cod_due > 0 ? `, cash on delivery Rs ${money(s.cod_due)}` : ''}` : s.payment_method === 'bank_transfer' ? 'Bank transfer' : `Cash on delivery Rs ${money(s.cod_due)}`
  return [`${s.customer_name}${s.customer_phone ? ` (${s.customer_phone})` : ''}`, ...lines, `Delivery Rs ${money(s.delivery_fee)}`, `Total Rs ${money(s.total)} - ${pay}`, `Deliver to: ${s.address}`].join('\n')
}

export async function notifyStaffOfOrder(company: AppCompany, orderId: string): Promise<void> {
  try {
    const db = company.tp as unknown as Q
    const s = await orderSummary(db, orderId)
    if (!s) return
    const meta = (await db.query(`SELECT customer_id, placed_by_agent_id FROM customer_orders WHERE id = ?`, [orderId])).rows[0] as Row | undefined
    if (meta?.customer_id) {
      const reg = (await db.query(`SELECT agent_id, member_id FROM smartbuy_registrations WHERE customer_id = ? ORDER BY created_at LIMIT 1`, [meta.customer_id])).rows[0] as Row | undefined
      // an agent who placed the order themselves already got "Order placed for your customer"
      if (reg?.agent_id && String(reg.agent_id) !== String(meta.placed_by_agent_id ?? '')) {
        const users = (await db.query(`SELECT id FROM app_users WHERE agent_id = ? AND status = 'active'`, [reg.agent_id])).rows as Row[]
        for (const u of users) {
          await enqueueNotification(db, {
            userId: String(u.id), type: 'order_status', channel: 'orders', title: `New order ${s.order_number} from your customer`,
            body: orderText(s), url: `lankahome://members/${reg.member_id}`, dedupeKey: `order:${orderId}:reg-agent:${u.id}`,
          })
        }
      }
    }
    const phones = String((await getSettings(company)).order_alert_phones ?? '').split(/[\s,;]+/).filter(Boolean).slice(0, 5)
    for (const p of phones) {
      await trySms(db, {
        event: 'order_admin_alert', phone: p, key: `${orderId}:${p}`,
        vars: { order: s.order_number, customer: s.customer_name, items: s.items.map(i => `${i.name} x${i.quantity}`).join(', '), amount: money(s.total), address: s.address },
      })
    }
  } catch (e) { console.error('[order-alert] failed', scrubSecret(e instanceof Error ? e.message : String(e))) }
}
