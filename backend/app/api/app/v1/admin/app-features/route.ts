import { adminRoute } from '@/lib/sms/adminRoute'
import { reqStr } from '@/lib/app/http'
import { featureGrid, userFeatureView } from '@/lib/app/featureLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The feature catalogue with what is switched off per role, and every per-person restriction. `?user_id=` gives one person's view.
export const GET = adminRoute(async ({ company, req }) => {
  const uid = req.nextUrl.searchParams.get('user_id')
  if (uid) return userFeatureView(company.tp, reqStr(uid, 'user_id', 1, 191))
  return featureGrid(company.tp)
})
