import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { startProxySession } from '@/lib/app/proxyLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// "Buy for customer": the agent proves they are with the member (NIC + registered mobile). Own members only.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'buy_for_customer', limiter: 'auth' }, async (c) => {
  const { company, user, params, body } = need(c)
  return NextResponse.json(await startProxySession(company, user, params.id, await body()), { status: 201 })
})
