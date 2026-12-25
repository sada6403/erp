import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, optStr, reqStr } from '@/lib/app/http'
import { setUserFeature, userFeatureView } from '@/lib/app/featureLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Restrict one person (restricted: true) or lift that restriction (restricted: false). There is deliberately no way to switch a
// feature ON for a person: they only ever get what their role gives them.
export const PUT = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['user_id', 'feature', 'restricted', 'updated_by'])
  if (typeof b.restricted !== 'boolean') fail(400, 'VALIDATION', 'restricted must be true or false')
  const userId = reqStr(b.user_id, 'user_id', 1, 191)
  const r = await setUserFeature(company.tp, userId, b.feature, b.restricted, optStr(b.updated_by, 'updated_by', 100))
  return { ...r, view: await userFeatureView(company.tp, userId) }
})
