import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, optStr } from '@/lib/app/http'
import { commitImport } from '@/lib/app/staffImportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// One office-staff record (Director or AGM): an agent record with no commission, so that person can sign in to the app with the manager layout.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['name', 'mobile', 'nic', 'position', 'join_date', 'created_by'])
  const position = String(b.position ?? '').trim().toLowerCase()
  if (position !== 'director' && position !== 'agm') fail(400, 'VALIDATION', 'position must be Director or AGM')
  const r = await commitImport(company, optStr(b.created_by, 'created_by', 100), [{ row: 1, name: b.name as string, mobile: b.mobile as string, nic: b.nic as string, position: position === 'agm' ? 'AGM' : 'Director', join_date: (b.join_date as string) ?? null, branch: '' }], { source: 'office' })
  const one = r.results[0]
  if (!one?.ok) fail(409, 'CONFLICT', one?.skipped_reason === 'DUPLICATE' ? 'This mobile number or NIC is already on file' : 'Check the name, mobile number and NIC')
  return one
})
