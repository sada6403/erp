import { appRoute, need } from '@/lib/app/context'
import { managerHandoverDetail } from '@/lib/app/handoverLib'
import { requireScope } from '@/lib/app/staffLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: one handover with the full breakdown (who it was collected from, how much, when). Outside the caller's team = 404.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c) => {
  const { company, user, params } = need(c)
  return managerHandoverDetail(company, await requireScope(company, user), params.id)
})
