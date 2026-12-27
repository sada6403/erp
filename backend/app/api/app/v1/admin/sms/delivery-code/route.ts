import { randomUUID } from 'crypto'
import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, optStr, reqStr } from '@/lib/app/http'
import { issueDeliveryCode } from '@/lib/sms/deliveryCode'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS: issue a fresh hand-over code for an order / delivery and text it to the customer (also used to RE-send it).
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['order_id', 'phone', 'order_number'])
  const orderId = reqStr(b.order_id, 'order_id', 1, 191)
  const o = await company.tp.query(`SELECT o.order_number, c.phone FROM customer_orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?`, [orderId])
  const row = (o.rows[0] ?? {}) as Record<string, unknown>
  const phone = (b.phone ? String(b.phone) : row.phone ? String(row.phone) : null)
  if (!phone) fail(400, 'VALIDATION', 'No phone number for this customer')
  const number = optStr(b.order_number, 'order_number', 40) ?? (row.order_number ? String(row.order_number) : orderId.slice(0, 8))
  const r = await issueDeliveryCode(company.tp, orderId, { phone, orderNumber: number, key: `resend:${randomUUID()}` })
  return { sms: r.sms }
})
