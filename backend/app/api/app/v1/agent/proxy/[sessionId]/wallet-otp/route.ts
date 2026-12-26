import { appRoute, need } from '@/lib/app/context'
import { memberWalletAllowed } from '@/lib/app/featureLib'
import { fail } from '@/lib/app/http'
import { requireProxySession } from '@/lib/app/proxyLib'
import { requestWalletOtp } from '@/lib/app/walletOtpLib'
import type { WalletOtpResponse } from '@/lib/app/contracts/smartbuy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.1 B: the agent is buying for a verified member and wants to use the member's wallet: the code goes to the MEMBER's own mobile (never the agent's)
// and the customer reads it out.
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'buy_for_customer', limiter: 'order' }, async (c): Promise<WalletOtpResponse> => {
  const { company, user, params } = need(c)
  const { m } = await requireProxySession(company, user, params.sessionId)
  if (!(await memberWalletAllowed(company.tp, m.customer_id))) fail(403, 'FEATURE_OFF', 'Paying with the wallet is turned off for this account.')
  return requestWalletOtp(company, { customerId: m.customer_id, phone: m.phone, requestedBy: user.userId })
})
