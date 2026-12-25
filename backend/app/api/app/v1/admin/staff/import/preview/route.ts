import { adminRoute } from '@/lib/sms/adminRoute'
import { only } from '@/lib/app/http'
import { previewImport } from '@/lib/app/staffImportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Checks the spreadsheet rows (position -> level, mobile, NIC, branch, duplicates, who they report to). Writes nothing.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['rows'])
  return previewImport(company, b.rows)
})
