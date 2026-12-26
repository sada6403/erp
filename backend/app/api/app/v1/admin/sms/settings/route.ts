import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, optStr, optNum } from '@/lib/app/http'
import { publicSettings, saveSettings } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The API token is accepted here and never returned: the reply only has a mask (last 4 characters).
export const GET = adminRoute(async ({ company }) => publicSettings(company.tp))

export const PUT = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['provider', 'enabled', 'sender_id', 'token', 'clear_token', 'unit_cost', 'low_balance_units', 'languages', 'updated_by'])
  await saveSettings(company.tp, {
    provider: b.provider === undefined ? undefined : String(b.provider),
    enabled: b.enabled === undefined ? undefined : b.enabled === true,
    sender_id: b.sender_id === undefined ? undefined : String(b.sender_id),
    token: b.clear_token === true ? null : b.token === undefined || b.token === '' ? undefined : String(b.token),
    unit_cost: optNum(b.unit_cost, 'unit_cost', 0, 1000) ?? undefined,
    low_balance_units: optNum(b.low_balance_units, 'low_balance_units', 0, 10_000_000) ?? undefined,
    languages: b.languages === undefined ? undefined : Array.isArray(b.languages) ? b.languages.map(String) : fail(400, 'VALIDATION', 'languages must be a list'),
  }, optStr(b.updated_by, 'updated_by', 100))
  return publicSettings(company.tp)
})
