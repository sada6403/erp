import { appRoute, need } from '@/lib/app/context'
import { memberProfile } from '@/lib/app/memberProfileLib'
import type { MemberProfileDto } from '@/lib/app/contracts/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Read-only. The member must belong to the calling agent (anything else is a 404); Smart Buy must be on for the company.
export const GET = appRoute({ auth: 'user', roles: ['agent'] }, async (c): Promise<MemberProfileDto> => {
  const { company, user, params } = need(c)
  return memberProfile(company, user, params.id)
})
