import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, optStr } from '@/lib/app/http'
import { scopeBranchOf, sendStaffLogins } from '@/lib/app/staffImportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// "Send login to all": a user id (the staff code) and a temporary password per person, by SMS (event staff_invite). Nothing is returned that
// contains a password; a second ask for someone already texted sends nothing unless `resend` is set.
export const POST = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['agent_ids', 'resend', 'sent_by', 'scope_branch_id'])
  if (!Array.isArray(b.agent_ids) || b.agent_ids.some(x => typeof x !== 'string')) fail(400, 'VALIDATION', 'agent_ids must be a list of ids')
  return sendStaffLogins(company, optStr(b.sent_by, 'sent_by', 100), b.agent_ids as string[], { resend: b.resend === true, scopeBranch: scopeBranchOf(b.scope_branch_id) })
})
