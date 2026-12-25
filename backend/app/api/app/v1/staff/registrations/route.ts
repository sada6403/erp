import { appRoute, need } from '@/lib/app/context'
import { registrationList } from '@/lib/app/memberRegLib'
import { appReportScope, resolveRange } from '@/lib/app/staffReportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// M7: Smart Buy customers my team registered (with the fee and the agent's meeting notes), in the caller's own scope only. Same scope rule as /staff/report.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c) => {
  const { company, user, req } = need(c)
  const q = req.nextUrl.searchParams
  const scope = await appReportScope(company, user)
  return { items: await registrationList(company, scope, resolveRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') })) }
})
