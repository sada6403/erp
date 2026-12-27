import { adminRoute } from '@/lib/sms/adminRoute'
import { listTemplates } from '@/lib/sms/smsService'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = adminRoute(async ({ company }) => ({ items: await listTemplates(company.tp) }))
