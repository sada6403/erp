import { randomUUID } from 'crypto'
import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, reqStr } from '@/lib/app/http'
import { processDue, sendSms, getSettings, refreshBalance, isLowBalance } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const TEST_TEXTS = { en: 'Test SMS from your shop system.', ta: 'உங்கள் கடை அமைப்பிலிருந்து சோதனை SMS.', si: 'ඔබගේ සාප්පු පද්ධතියෙන් පරීක්ෂණ SMS.' }

// Sends one real SMS right now (ignores the on/off switches, never the blacklist) and reports what the provider said.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['phone'])
  const phone = reqStr(b.phone, 'phone', 9, 20)
  const s = await getSettings(company.tp)
  if (s.provider !== 'dryrun' && (!s.hasToken || !s.senderId)) fail(400, 'VALIDATION', 'Add the API token and the sender ID first')
  const key = randomUUID()
  const r = await sendSms(company.tp, { event: 'test', phone, key, texts: TEST_TEXTS, force: true })
  if (r === 'invalid_phone') fail(400, 'VALIDATION', 'Enter a Sri Lankan mobile number such as 0771234567')
  if (r === 'suppressed') return { result: 'blacklisted', message: 'This number is on the blacklist, so nothing was sent.' }
  await processDue(company.tp, { limit: 100 })
  const { rows } = await company.tp.query(`SELECT status, units, cost, provider_message_id, last_error, attempts FROM sms_log WHERE dedupe_key = ?`, [`test:${key}`])
  const row = (rows[0] ?? {}) as Record<string, unknown>
  const status = String(row.status ?? 'queued')
  const bal = await refreshBalance(company.tp).catch(() => null)
  const after = await getSettings(company.tp)
  return {
    result: status, units: Number(row.units) || 0, cost: row.cost == null ? null : Number(row.cost), provider_message_id: row.provider_message_id ?? null,
    error: row.last_error ?? null, balance: bal && bal.ok ? bal.units : null, low_balance: isLowBalance(after),
  }
})
