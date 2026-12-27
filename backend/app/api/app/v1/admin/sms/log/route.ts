import { adminRoute } from '@/lib/sms/adminRoute'
import { intParam } from '@/lib/app/http'
import { listLog } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The delivery log: event, masked number, units, provider message id, status, cost. Never the text, never the full number.
export const GET = adminRoute(async ({ company, req }) => {
  const q = req.nextUrl.searchParams
  return { items: await listLog(company.tp, { status: q.get('status') || undefined, event: q.get('event') || undefined, limit: intParam(q.get('limit'), 100, 1, 500) }) }
})
