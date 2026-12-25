import { appRoute, need } from '@/lib/app/context'
import { getModules } from '@/lib/app/settings'
import { fail } from '@/lib/app/http'
import { membershipFee } from '@/lib/app/memberRegLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// M7: what the registration form needs: the membership fee set in the POS (Rs; 0 = no fee).
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member' }, async (c) => {
  const { company } = need(c)
  if (!(await getModules(company)).smartbuy) fail(403, 'MODULE_DISABLED', 'Smart Buy is not available.')
  return { membership_fee: await membershipFee(company), currency: 'LKR' }
})
