import { adminRoute } from '@/lib/sms/adminRoute'
import { only, optStr } from '@/lib/app/http'
import { commitImport } from '@/lib/app/staffImportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Creates the staff records for the rows that are still valid and not duplicates (checked again here; the preview is not trusted).
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['rows', 'created_by'])
  return commitImport(company, optStr(b.created_by, 'created_by', 100), b.rows)
})
