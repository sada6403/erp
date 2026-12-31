import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { collectFirstPayment } from '@/lib/app/memberRegLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: the first payment of a member who was added without paying. Creating it posts cycle 1 as collected cash, texts the customer the receipt
// and returns the bill to print. Idempotent: a second call returns the same bill.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member', limiter: 'order' }, async (c) => {
  const { company, user, params, body } = need(c)
  const res = await collectFirstPayment(company, user, params.id, await body())
  return NextResponse.json(res, { status: res.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } })
})
