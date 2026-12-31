import { appRoute, need } from '@/lib/app/context'
import { appReportScope } from '@/lib/app/staffReportLib'
import { staffSchemes } from '@/lib/app/schemeAccessLib'
import type { StaffSchemesResponse } from '@/lib/app/contracts/staffSchemes'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.5: scheme details for managers: every open scheme and the assigned schemes that have at least one agent inside the caller's own scope. Same scope rule as /staff/report.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c): Promise<StaffSchemesResponse> => {
  const { company, user } = need(c)
  const scope = await appReportScope(company, user)
  const items = await staffSchemes(company, scope.kind === 'ids' ? scope.ids : null, scope.kind === 'branch' ? scope.branchId : null)
  return { items }
})
