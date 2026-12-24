import { adminRoute } from '@/lib/sms/adminRoute'
import { only, optStr } from '@/lib/app/http'
import { listTemplates, saveTemplate } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PUT = adminRoute(async ({ company, params, body }) => {
  const b = await body()
  only(b, ['enabled', 'texts', 'updated_by'])
  const t = (b.texts ?? undefined) as Record<string, unknown> | undefined
  if (t !== undefined) only(t, ['en', 'ta', 'si'])
  await saveTemplate(company.tp, params.key, {
    enabled: b.enabled === undefined ? undefined : b.enabled === true,
    texts: t ? { en: t.en === undefined ? undefined : String(t.en), ta: t.ta === undefined ? undefined : String(t.ta), si: t.si === undefined ? undefined : String(t.si) } : undefined,
  }, optStr(b.updated_by, 'updated_by', 100))
  return { items: (await listTemplates(company.tp)).filter(x => x.key === params.key) }
})
