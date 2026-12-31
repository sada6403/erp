import { adminRoute } from '@/lib/sms/adminRoute'
import { scopeBranchOf } from '@/lib/app/staffImportLib'
import { fieldVisitList } from '@/lib/app/visitListLib'
import { resolveRange, type ReportScope } from '@/lib/app/staffReportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop (company key): every field visit in a date range, filterable by branch and agent. `scope_branch_id` (set by the POS for a branch admin) limits it to that branch.
export const GET = adminRoute(async ({ company, req }) => {
  const q = req.nextUrl.searchParams
  const branch = scopeBranchOf(q.get('scope_branch_id'))
  const scope: ReportScope = branch ? { kind: 'branch', branchId: branch } : { kind: 'all' }
  const range = resolveRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') })
  const out = await fieldVisitList(company, scope, range, { staff_id: q.get('agent_id'), branch_id: q.get('branch_id') }, 1000)
  return { range: { from_day: range.from_day, to_day: range.to_day }, ...out }
})
