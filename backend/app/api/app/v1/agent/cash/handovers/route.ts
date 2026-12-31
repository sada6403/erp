import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { requireAgent } from '@/lib/app/agentLib'
import { requestHandover } from '@/lib/app/handoverLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: "Handover": all cash not yet handed over becomes one request to the branch manager (who is notified). Idempotent on client_event_id.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'collections', limiter: 'order' }, async (c) => {
  const { company, user, body } = need(c)
  const res = await requestHandover(company, user, requireAgent(user), await body())
  return NextResponse.json(res.handover, { status: res.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } })
})
