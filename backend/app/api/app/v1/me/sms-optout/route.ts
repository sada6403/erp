import { appRoute, need } from '@/lib/app/context'
import { fail, only } from '@/lib/app/http'
import { normalizePhone } from '@/lib/app/security'
import { addSuppression, phoneHash, suppressionOf } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The customer's own switch: no SMS reminders, winner news or announcements. Delivery codes, bills, order updates and receipts still come.
export const GET = appRoute({ auth: 'user' }, async (c) => {
  const { user, company } = need(c)
  const local = user.phone ? normalizePhone(user.phone) : null
  return { opted_out: local ? (await suppressionOf(company.tp, phoneHash(local))).includes('optout') : false }
})

export const PUT = appRoute({ auth: 'user' }, async (c) => {
  const { user, company } = need(c)
  const b = await c.body()
  only(b, ['opted_out'])
  if (typeof b.opted_out !== 'boolean') fail(400, 'VALIDATION', 'opted_out must be true or false')
  const local = user.phone ? normalizePhone(user.phone) : null
  if (!local) fail(400, 'VALIDATION', 'Your account has no mobile number')
  if (b.opted_out) await addSuppression(company.tp, local, 'optout', 'customer choice (app)', null)
  else await company.tp.query(`DELETE FROM sms_suppressions WHERE phone_hash = ? AND kind = 'optout'`, [phoneHash(local)])
  return { opted_out: b.opted_out }
})
