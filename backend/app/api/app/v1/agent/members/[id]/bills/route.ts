import { appRoute, need } from '@/lib/app/context'
import { memberBills } from '@/lib/app/memberProfileLib'
import type { MemberBillsResponse } from '@/lib/app/contracts/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Read-only. The member must belong to the calling agent (anything else is a 404); Smart Buy must be on for the company.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'billing' }, async (c): Promise<MemberBillsResponse> => {
  const { company, user, params, req } = need(c)
  return memberBills(company, user, params.id, { limit: req.nextUrl.searchParams.get('limit'), cursor: req.nextUrl.searchParams.get('cursor') })
})
