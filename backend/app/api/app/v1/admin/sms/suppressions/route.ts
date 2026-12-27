import { adminRoute } from '@/lib/sms/adminRoute'
import { oneOf, only, optStr, reqStr } from '@/lib/app/http'
import { addSuppression, listSuppressions } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = adminRoute(async ({ company }) => ({ items: await listSuppressions(company.tp) }))

// kind: blacklist = never send anything to this number; optout = the customer said no to reminders, winners and broadcasts.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['phone', 'kind', 'reason', 'created_by'])
  await addSuppression(company.tp, reqStr(b.phone, 'phone', 9, 20), oneOf(b.kind, 'kind', ['blacklist', 'optout'] as const), optStr(b.reason, 'reason', 200), optStr(b.created_by, 'created_by', 100))
  return { items: await listSuppressions(company.tp) }
})
