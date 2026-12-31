import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { assignSchemeToCustomer } from '@/lib/app/memberRegLib'
import { only, reqStr } from '@/lib/app/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.5: a customer this agent added before schemes were mandatory (no scheme yet) is placed into a scheme they may use. Same rules and the same commission as a normal add.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member', limiter: 'order' }, async (c) => {
  const { company, user, req } = need(c)
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  only(body, ['client_event_id', 'customer_id', 'scheme_id'])
  const res = await assignSchemeToCustomer(company, user, { eventId: reqStr(body.client_event_id, 'client_event_id', 8, 64), customerId: reqStr(body.customer_id, 'customer_id', 1, 191), schemeId: reqStr(body.scheme_id, 'scheme_id', 1, 191) })
  return NextResponse.json(res, { status: res.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } })
})
