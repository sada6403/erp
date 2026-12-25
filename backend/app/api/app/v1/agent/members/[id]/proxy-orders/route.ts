import { appRoute, need } from '@/lib/app/context'
import { listProxyOrders } from '@/lib/app/proxyLib'
import type { ProxyOrdersResponse } from '@/lib/app/contracts/agent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Orders this agent placed for this member (read-only). Another agent's member answers 404.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'buy_for_customer' }, async (c): Promise<ProxyOrdersResponse> => {
  const { company, user, params } = need(c)
  return listProxyOrders(company, user, params.id)
})
