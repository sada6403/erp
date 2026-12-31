import { appRoute, need } from '@/lib/app/context'
import { requireSmartBuy } from '@/lib/app/smartbuyLib'
import { myWinners } from '@/lib/app/winnersLib'
import type { MyWinnersResponse } from '@/lib/app/contracts/winners'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Winners announced in my schemes (others masked); my own row carries the award and whether it reached my wallet.
export const GET = appRoute({ auth: 'user', roles: ['smartbuy'] }, async (c): Promise<MyWinnersResponse> => {
  const { company, user } = need(c)
  return myWinners(company, await requireSmartBuy(company, user))
})
