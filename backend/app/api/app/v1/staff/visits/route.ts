import { appRoute, need } from '@/lib/app/context'
import { fieldVisitList } from '@/lib/app/visitListLib'
import { appReportScope, resolveRange } from '@/lib/app/staffReportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: field visits of my team (everyone below me, the whole subtree), newest first. Same scope rule as /staff/report: the server decides who I may see.
// `staff_id` narrows to one person; a person outside my scope simply returns nothing.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c) => {
  const { company, user, req } = need(c)
  const q = req.nextUrl.searchParams
  const scope = await appReportScope(company, user)
  const range = resolveRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') })
  const out = await fieldVisitList(company, scope, range, { staff_id: q.get('staff_id') })
  return { range: { from_day: range.from_day, to_day: range.to_day }, ...out }
})
