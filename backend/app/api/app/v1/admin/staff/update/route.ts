import { adminRoute } from '@/lib/sms/adminRoute'
import { only } from '@/lib/app/http'
import { EDIT_FIELDS, editStaff } from '@/lib/app/staffEditLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop (company key): edit one staff record: name, mobile, branch, region, level, reports-to. Pay details are never sent here.
// `scope_branch_id` is set by the POS for a branch admin; the person must belong to that branch (404 otherwise).
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, [...EDIT_FIELDS])
  return { ok: true, ...(await editStaff(company, b)) }
})
