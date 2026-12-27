import { appRoute, need } from '@/lib/app/context'
import type { StaffReportResponse } from '@/lib/app/contracts/staffReport'
import { appReportScope, buildReport, parseGroup, resolveRange } from '@/lib/app/staffReportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// In-app dashboard: the caller's own scope only (office staff: everyone; a manager: their team; a field officer: themself). The scope is resolved
// from staff_assignments on every request; nothing about it is read from the request.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c): Promise<StaffReportResponse> => {
  const { company, user, req } = need(c)
  const q = req.nextUrl.searchParams
  const scope = await appReportScope(company, user)
  return buildReport(company, scope, resolveRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') }), parseGroup(q.get('group_by')))
})
