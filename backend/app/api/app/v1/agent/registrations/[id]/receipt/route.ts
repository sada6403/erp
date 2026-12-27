import { appRoute, need } from '@/lib/app/context'
import { ownReceipt } from '@/lib/app/memberRegLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// M7: the membership-fee receipt of one of MY registrations (to print it again). Another agent's registration is 404.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member' }, async (c) => {
  const { company, user } = need(c)
  return ownReceipt(company, user, c.params.id)
})
