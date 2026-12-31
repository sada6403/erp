import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, optStr } from '@/lib/app/http'
import { commitImport } from '@/lib/app/staffImportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// One head-office / manager record: a Director, an AGM or a BRANCH MANAGER (needs a branch). An agent record with no commission, so that person can sign in to the app with the manager layout.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['name', 'mobile', 'nic', 'position', 'branch', 'join_date', 'created_by'])
  const position = String(b.position ?? '').trim().toLowerCase()
  const level = position === 'director' || position === 'agm' ? position : position === 'branch manager' || position === 'branch_manager' ? 'branch_manager' : null
  if (!level) fail(400, 'VALIDATION', 'position must be Director, AGM or Branch Manager')
  const branch = String(b.branch ?? '').trim()
  if (level === 'branch_manager' && !branch) fail(400, 'VALIDATION', 'Choose the branch this manager runs')
  const r = await commitImport(company, optStr(b.created_by, 'created_by', 100), [{ row: 1, name: b.name as string, mobile: b.mobile as string, nic: b.nic as string, position: level === 'agm' ? 'AGM' : level === 'director' ? 'Director' : 'Branch Manager', join_date: (b.join_date as string) ?? null, branch: level === 'branch_manager' ? branch : '' }], { source: 'office' })
  const one = r.results[0]
  if (!one?.ok) fail(409, 'CONFLICT', one?.skipped_reason === 'DUPLICATE' ? 'This mobile number or NIC is already on file' : 'Check the name, mobile number, NIC and branch')
  return one
})
