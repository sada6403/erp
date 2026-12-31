import { appRoute, need } from '@/lib/app/context'
import { appReportScope } from '@/lib/app/staffReportLib'
import { staffCustomerDetail } from '@/lib/app/staffCustomerLib'
import type { StaffCustomerDto } from '@/lib/app/contracts/staffCustomer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// vc16: a manager's full detail of one customer registered or served by someone in their scope (404 outside it). No NIC, no photos.
export const GET = appRoute({ auth: 'user', roles: ['agent'], feature: 'team_view' }, async (c): Promise<StaffCustomerDto> => {
  const { company, user } = need(c)
  const id = String(c.params.id ?? '')
  return staffCustomerDetail(company, await appReportScope(company, user), id)
})
