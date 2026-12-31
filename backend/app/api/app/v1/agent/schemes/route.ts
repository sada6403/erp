import { appRoute, need } from '@/lib/app/context'
import { requireAgent } from '@/lib/app/agentLib'
import { agentSchemes } from '@/lib/app/schemeAccessLib'
import type { AgentSchemesResponse } from '@/lib/app/contracts/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.5: the schemes THIS agent may add customers to: every open scheme plus the ones assigned to them, each with its details, the seats still free
// and the commission they earn per customer. An assigned scheme never appears for an agent it was not assigned to.
export const GET = appRoute({ auth: 'user', roles: ['agent'] }, async (c): Promise<AgentSchemesResponse> => {
  const { company, user } = need(c)
  return { items: await agentSchemes(company, requireAgent(user)) }
})
