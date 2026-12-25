import { adminRoute } from '@/lib/sms/adminRoute'
import { scopeBranchOf } from '@/lib/app/staffImportLib'
import { buildReport, parseGroup, resolveRange, type ReportScope } from '@/lib/app/staffReportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop (company key): staff dashboard and sales reports. `scope_branch_id` (set by the POS for a branch admin) limits the answer to that branch.
// ?range=today|week|month|custom [&from=YYYY-MM-DD&to=YYYY-MM-DD] &group_by=staff|branch|region
export const GET = adminRoute(async ({ company, req }) => {
  const q = req.nextUrl.searchParams
  const branch = scopeBranchOf(q.get('scope_branch_id'))
  const scope: ReportScope = branch ? { kind: 'branch', branchId: branch } : { kind: 'all' }
  return buildReport(company, scope, resolveRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') }), parseGroup(q.get('group_by')))
})
