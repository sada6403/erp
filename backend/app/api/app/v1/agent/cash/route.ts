import { appRoute, need } from '@/lib/app/context'
import { requireAgent } from '@/lib/app/agentLib'
import { agentCash } from '@/lib/app/handoverLib'
import type { AgentCashResponse } from '@/lib/app/contracts/cash'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: the agent's cash position (collected, awaiting the manager, to hand over now) and their handover history.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'collections' }, async (c): Promise<AgentCashResponse> => {
  const { company, user } = need(c)
  return agentCash(company, requireAgent(user))
})
