// v1.1 C: the POS bell shows each new customer app order (once) with what was ordered, the total and where it goes. Called after a sync pull;
// only recent pending app orders count, so a restored database or first sync of old history never floods the bell.
import type Database from 'better-sqlite3'
type Notify = (type: 'online_order', title: string, message: string, data: Record<string, unknown>, target: { branchId: string | null; requiredPermission: string }) => void

const money = (n: unknown) => 'Rs.' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function notifyNewAppOrders(db: Database.Database, notify: Notify): number {
  const orders = db.prepare(`SELECT id, order_number, branch_id, customer_name, customer_phone, customer_address, total_amount, wallet_amount FROM customer_orders
    WHERE channel = 'app' AND status = 'pending' AND created_at >= datetime('now', '-2 days') ORDER BY created_at LIMIT 50`).all() as Array<Record<string, unknown>>
  let made = 0
  for (const o of orders) {
    const mark = `"order_id":"${String(o.id)}"`
    if (db.prepare(`SELECT 1 FROM notifications WHERE type = 'online_order' AND data LIKE ? LIMIT 1`).get(`%${mark}%`)) continue
    const items = db.prepare(`SELECT COALESCE(p.name, i.product_id) AS name, i.quantity FROM customer_order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ?`).all(String(o.id)) as Array<{ name: string; quantity: number }>
    if (!items.length) continue // the lines arrive in the same pull; try again next time rather than announce an empty order
    const wallet = Number(o.wallet_amount) || 0
    notify('online_order', `New app order ${o.order_number}`,
      `${o.customer_name || 'A customer'}${o.customer_phone ? ` (${o.customer_phone})` : ''}: ${items.map(i => `${i.name} x ${Number(i.quantity)}`).join(', ')}. ` +
      `Total ${money(o.total_amount)}${wallet > 0 ? `, wallet ${money(wallet)}` : ''}. Deliver to ${o.customer_address || 'the address on the order'}.`,
      { order_id: o.id, order_number: o.order_number }, { branchId: (o.branch_id as string) || null, requiredPermission: 'pos' })
    made++
  }
  return made
}
