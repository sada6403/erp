import { adminRoute } from '@/lib/sms/adminRoute'
import { only, reqStr } from '@/lib/app/http'
import { verifyDeliveryCode } from '@/lib/sms/deliveryCode'
import { verifyDeliveryOtp } from '@/lib/app/security'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS: check the code the customer read out at hand-over. ok | wrong | expired | locked (too many wrong tries).
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['order_id', 'code'])
  const orderId = reqStr(b.order_id, 'order_id', 1, 191), code = reqStr(b.code, 'code', 4, 4)
  let r = await verifyDeliveryCode(company.tp, orderId, code)
  if (r === 'no_code') r = verifyDeliveryOtp(orderId, code) ? 'ok' : 'wrong' // an order that never had a code issued: the old check
  return { result: r }
})
