import { adminRoute } from '@/lib/sms/adminRoute'
import { only } from '@/lib/app/http'
import { estimateTexts, getSettings } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Live units + cost while an admin edits a template: the same counter the sender uses, on sample values.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['texts'])
  const t = (b.texts ?? {}) as Record<string, unknown>
  const s = await getSettings(company.tp)
  const e = estimateTexts({ en: String(t.en ?? ''), ta: String(t.ta ?? ''), si: String(t.si ?? '') }, s.unitCost, undefined, s.languages)
  return { encoding: e.encoding, length: e.length, units: e.units, per_unit: e.perUnit, cost: e.cost, unit_cost: s.unitCost, preview: e.text }
})
