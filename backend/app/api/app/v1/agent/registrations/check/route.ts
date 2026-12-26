import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { previewRegistration } from '@/lib/app/memberRegLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// M7 step 1: the agent tapped Confirm on the registration form. Checks everything and returns the "First payment" bill; creates NOTHING (no customer,
// member, login, receipt number or SMS). The registration itself happens when the agent completes the bill: POST /agent/registrations.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member', limiter: 'order' }, async (c) => {
  const { company, user } = need(c)
  const body = await c.body()
  return NextResponse.json(await previewRegistration(company, user, body), { headers: { 'Cache-Control': 'no-store' } })
})
