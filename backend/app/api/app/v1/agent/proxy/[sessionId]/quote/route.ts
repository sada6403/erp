import { appRoute, need } from '@/lib/app/context'
import { proxyQuote } from '@/lib/app/proxyLib'
import type { QuoteResponse } from '@/lib/app/contracts/orders'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'buy_for_customer', limiter: 'order' }, async (c): Promise<QuoteResponse> => {
  const { company, user, params, body } = need(c)
  return proxyQuote(company, user, params.sessionId, await body())
})
