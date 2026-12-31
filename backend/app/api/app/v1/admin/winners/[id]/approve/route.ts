import { adminRoute } from '@/lib/sms/adminRoute'
import { only, reqStr } from '@/lib/app/http'
import { approveWinner } from '@/lib/app/winnersLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop: approve the award = credit the winner's wallet, once. Repeating the call never pays twice.
export const POST = adminRoute(async ({ company, params, body }) => {
  const b = await body()
  only(b, ['by'])
  return approveWinner(company, reqStr(params.id, 'id', 1, 191), b.by ? reqStr(b.by, 'by', 1, 100) : null)
})
