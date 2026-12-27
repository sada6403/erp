import { appRoute, need } from '@/lib/app/context'
import { fail } from '@/lib/app/http'
import { assertWalletAllowed } from '@/lib/app/featureLib'
import { requireSmartBuy } from '@/lib/app/smartbuyLib'
import { requestWalletOtp } from '@/lib/app/walletOtpLib'
import type { WalletOtpResponse } from '@/lib/app/contracts/smartbuy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.1 B: sends the 6-digit code that must be typed to spend the wallet at checkout. It goes by SMS to the customer's own mobile.
export const POST = appRoute({ auth: 'user', roles: ['customer'], limiter: 'order' }, async (c): Promise<WalletOtpResponse> => {
  const { company, user, body } = need(c)
  const b = await body().catch(() => ({}))
  if (b && typeof b === 'object' && Object.keys(b as object).length) fail(400, 'VALIDATION', 'No fields are expected')
  const customerId = await requireSmartBuy(company, user)
  await assertWalletAllowed(company.tp, user)
  return requestWalletOtp(company, { customerId, phone: user.phone, requestedBy: user.userId })
})
