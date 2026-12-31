import { appRoute, need } from '@/lib/app/context'
import { listForManager } from '@/lib/app/handoverLib'
import { requireScope } from '@/lib/app/staffLib'
import type { HandoverListResponse } from '@/lib/app/contracts/cash'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: handover requests of the agents who report to the caller (their sub-tree only). Pending first.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c): Promise<HandoverListResponse> => {
  const { company, user, req } = need(c)
  const scope = await requireScope(company, user)
  return listForManager(company, scope, req.nextUrl.searchParams.get('status'))
})
