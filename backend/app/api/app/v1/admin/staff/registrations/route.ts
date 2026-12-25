import { adminRoute } from '@/lib/sms/adminRoute'
import { scopeBranchOf } from '@/lib/app/staffImportLib'
import { registrationList } from '@/lib/app/memberRegLib'
import { resolveRange, type ReportScope } from '@/lib/app/staffReportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop (company key): Smart Buy customers registered by agents, with the fee and the meeting notes. `scope_branch_id` (set by the POS for a branch admin) limits it to that branch.
export const GET = adminRoute(async ({ company, req }) => {
  const q = req.nextUrl.searchParams
  const branch = scopeBranchOf(q.get('scope_branch_id'))
  const scope: ReportScope = branch ? { kind: 'branch', branchId: branch } : { kind: 'all' }
  return { items: await registrationList(company, scope, resolveRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') })) }
})
