import { adminRoute } from '@/lib/sms/adminRoute'
import { fail } from '@/lib/app/http'
import { removeSuppression } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const DELETE = adminRoute(async ({ company, params }) => {
  if (!(await removeSuppression(company.tp, params.id))) fail(404, 'NOT_FOUND', 'Not found')
  return { ok: true }
})
