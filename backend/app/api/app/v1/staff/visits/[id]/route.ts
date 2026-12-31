import { appRoute, need } from '@/lib/app/context'
import { fieldVisitList } from '@/lib/app/visitListLib'
import { appReportScope, type ReportRange } from '@/lib/app/staffReportLib'
import { fail } from '@/lib/app/http'
import type { TeamVisitDto } from '@/lib/app/contracts/staff'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ALL_TIME: ReportRange = { preset: 'custom', from_day: '1970-01-01', to_day: '2999-12-31', from: '1970-01-01 00:00:00', to: '3000-01-01 00:00:00', days: 0 }

// vc16: one field visit of my team (full detail incl. the follow-up reminder). Same scope rule as the visit list: outside my team it is a 404.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c): Promise<TeamVisitDto> => {
  const { company, user } = need(c)
  const out = await fieldVisitList(company, await appReportScope(company, user), ALL_TIME, { visit_id: String(c.params.id ?? '') }, 1)
  if (!out.items[0]) fail(404, 'NOT_FOUND', 'Visit not found')
  return out.items[0] as unknown as TeamVisitDto
})
