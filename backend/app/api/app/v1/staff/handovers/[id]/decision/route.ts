import { appRoute, need } from '@/lib/app/context'
import { decideHandover } from '@/lib/app/handoverLib'
import { requireScope } from '@/lib/app/staffLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2: accept (issues the voucher) or reject a handover of an agent who reports to the caller. Never the caller's own, never a peer's.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view', limiter: 'order' }, async (c) => {
  const { company, user, params, body } = need(c)
  return decideHandover(company, user, await requireScope(company, user), params.id, await body())
})
