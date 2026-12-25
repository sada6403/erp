import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { assertFeature } from '@/lib/app/featureLib'
import { ownRegistrations, registerMember } from '@/lib/app/memberRegLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// M7: the agent's own registrations (newest first).
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member' }, async (c) => {
  const { company, user } = need(c)
  return { items: await ownRegistrations(company, user) }
})

// M7: register a Smart Buy customer and take the membership fee. Everything happens in this one call, and only with payment_collected: true.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member', limiter: 'order' }, async (c) => {
  const { company, user } = need(c)
  const body = await c.body()
  const res = await registerMember(company, user, body)
  return NextResponse.json(res, { status: res.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } })
})
