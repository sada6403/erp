import { adminRoute } from '@/lib/sms/adminRoute'
import { getSettings, isLowBalance, refreshBalance } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Asks the provider for the remaining units. Text.lk does not document a balance endpoint, so this may answer "not available".
export const POST = adminRoute(async ({ company }) => {
  const r = await refreshBalance(company.tp)
  const s = await getSettings(company.tp)
  return r.ok
    ? { available: true, balance: r.units, low_balance: isLowBalance(s), balance_at: s.lastBalanceAt }
    : { available: false, reason: r.error, supported: r.supported, balance: s.lastBalance, balance_at: s.lastBalanceAt, low_balance: isLowBalance(s) }
})
