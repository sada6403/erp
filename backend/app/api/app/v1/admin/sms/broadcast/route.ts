import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, oneOf, only, reqStr } from '@/lib/app/http'
import { normalizePhone } from '@/lib/app/security'
import { assemble, BROADCAST_EVENT } from '@/lib/sms/templates'
import { countSms } from '@/lib/sms/units'
import { getSettings, phoneHash, sendSms, suppressionOf } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_RECIPIENTS = 5000
const AUDIENCES = ['app_users', 'smartbuy', 'customers'] as const

// One message to many people (an announcement). Honours opt-out and the blacklist. `dry_run` only counts and prices it; the real send
// needs confirm=true and a batch_id, and the same batch_id can never send twice.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['texts', 'audience', 'dry_run', 'confirm', 'batch_id'])
  const t = (b.texts ?? {}) as Record<string, unknown>
  only(t, ['en', 'ta', 'si'])
  const texts = { en: String(t.en ?? ''), ta: String(t.ta ?? ''), si: String(t.si ?? '') }
  if (/[{}]/.test(Object.values(texts).join(''))) fail(400, 'VALIDATION', 'A broadcast is the same text for everyone: remove the { } placeholders')
  const s = await getSettings(company.tp)
  const text = assemble(texts, {}, s.languages).text
  if (!text) fail(400, 'VALIDATION', 'Write the message in at least one language')
  const audience = oneOf(b.audience, 'audience', AUDIENCES)
  const sql = audience === 'app_users'
    ? `SELECT DISTINCT phone FROM app_users WHERE status = 'active' AND deleted_at IS NULL AND phone IS NOT NULL`
    : audience === 'smartbuy'
      ? `SELECT DISTINCT c.phone FROM customers c JOIN chit_members m ON m.customer_id = c.id WHERE c.phone IS NOT NULL AND COALESCE(c.is_active,1) = 1`
      : `SELECT DISTINCT phone FROM customers WHERE phone IS NOT NULL AND COALESCE(is_active,1) = 1`
  const { rows } = await company.tp.query(sql)
  const phones = [...new Set((rows as Array<{ phone: string }>).map(r => normalizePhone(String(r.phone))).filter((p): p is string => !!p))]
  if (phones.length > MAX_RECIPIENTS) fail(400, 'VALIDATION', `That is ${phones.length} people; send to at most ${MAX_RECIPIENTS} at a time`)
  let optedOut = 0, blocked = 0
  const sendable: string[] = []
  for (const p of phones) {
    const sup = await suppressionOf(company.tp, phoneHash(p))
    if (sup.includes('blacklist')) blocked++
    else if (sup.includes('optout')) optedOut++
    else sendable.push(p)
  }
  const c = countSms(text)
  const summary = { audience, recipients: sendable.length, skipped_opted_out: optedOut, skipped_blacklisted: blocked, units_each: c.units, total_units: c.units * sendable.length, estimated_cost: Math.round(c.units * sendable.length * s.unitCost * 100) / 100, encoding: c.encoding }
  if (b.dry_run !== false || b.confirm !== true) return { ...summary, sent: false }
  if (!s.enabled) fail(400, 'VALIDATION', 'SMS is switched off')
  const batch = reqStr(b.batch_id, 'batch_id', 8, 80)
  let queued = 0
  for (const p of sendable) if ((await sendSms(company.tp, { event: BROADCAST_EVENT, phone: p, key: `${batch}:${phoneHash(p)}`, texts })) === 'queued') queued++
  return { ...summary, sent: true, queued }
})
