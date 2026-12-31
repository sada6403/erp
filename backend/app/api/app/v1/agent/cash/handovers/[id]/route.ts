import { appRoute, need } from '@/lib/app/context'
import { requireAgent } from '@/lib/app/agentLib'
import { agentHandoverDetail } from '@/lib/app/handoverLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: one of the agent's own handovers: who the cash was collected from, when, and the voucher once accepted.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'collections' }, async (c) => {
  const { company, user, params } = need(c)
  return agentHandoverDetail(company, requireAgent(user), params.id)
})
