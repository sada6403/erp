import { appRoute, need } from '@/lib/app/context'
import { memberDraws } from '@/lib/app/memberProfileLib'
import type { MemberDrawsResponse } from '@/lib/app/contracts/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Read-only. The member must belong to the calling agent (anything else is a 404); Smart Buy must be on for the company.
export const GET = appRoute({ auth: 'user', roles: ['agent'] }, async (c): Promise<MemberDrawsResponse> => {
  const { company, user, params } = need(c)
  return memberDraws(company, user, params.id)
})
