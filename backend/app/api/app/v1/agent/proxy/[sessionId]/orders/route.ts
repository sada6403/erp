import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { fail } from '@/lib/app/http'
import { proxyCreateOrder } from '@/lib/app/proxyLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// A pending order for a verified customer (channel 'app', placed_by_agent_id, on_behalf_of_customer_id). The POS approves it.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'buy_for_customer', limiter: 'order' }, async (c) => {
  const { req, company, user, params, body, origin } = need(c)
  const key = req.headers.get('idempotency-key')?.trim()
  if (!key) fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  if (key.length > 128 || !/^[\w.\-:]+$/.test(key)) fail(400, 'VALIDATION', 'Invalid Idempotency-Key')
  const r = await proxyCreateOrder(company, user, params.sessionId, await body(), key, origin)
  return NextResponse.json(r.body, { status: r.status })
})
