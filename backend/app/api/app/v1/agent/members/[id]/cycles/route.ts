import { appRoute, need } from '@/lib/app/context'
import { memberCyclesResponse } from '@/lib/app/memberProfileLib'
import type { MemberCyclesResponse } from '@/lib/app/contracts/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Read-only. The member must belong to the calling agent (anything else is a 404); Smart Buy must be on for the company.
export const GET = appRoute({ auth: 'user', roles: ['agent'] }, async (c): Promise<MemberCyclesResponse> => {
  const { company, user, params } = need(c)
  return memberCyclesResponse(company, user, params.id)
})
