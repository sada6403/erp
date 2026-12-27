import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { endProxySession } from '@/lib/app/proxyLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The agent leaves "buying for customer" mode: the session stops working at once.
export const DELETE = appRoute({ auth: 'user', roles: ['agent'], feature: 'buy_for_customer' }, async (c) => {
  const { company, user, params } = need(c)
  await endProxySession(company, user, params.sessionId)
  return new NextResponse(null, { status: 204 })
})
