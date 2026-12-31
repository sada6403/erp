import { appRoute, need } from '@/lib/app/context'
import { parsePeriod, requireScope, staffDetail, visible } from '@/lib/app/staffLib'
import { staffDetailExtras } from '@/lib/app/staffDetailExtraLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Sales, collections, visits, deliveries, members added and cash handovers of one person inside the caller's scope; anything outside it answers 404.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async c => {
  const { company, user, req, params } = need(c)
  const scope = await requireScope(company, user)
  visible(scope, params.id)
  const period = parsePeriod(req.nextUrl.searchParams.get('period'))
  return { ...(await staffDetail(company, scope, params.id, period)), ...(await staffDetailExtras(company, params.id, period)) }
})
