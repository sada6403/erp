import { NextRequest, NextResponse } from 'next/server'
import { resolveAdminCompany } from '@/lib/app/adminLib'
import { fail, handleError } from '@/lib/app/http'
import { adminCashReport } from '@/lib/app/handoverLib'
import { resolveRange } from '@/lib/app/staffReportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS admin (company key): per agent, who they collected cash from and when, what they handed over and when it was accepted, with the receipts.
// Filters: date range (from/to, or range=today|week|month), branch_id, agent_id. `scope_branch_id` is the POS user's own branch limit (it overrides branch_id).
export async function GET(req: NextRequest) {
  try {
    const company = await resolveAdminCompany(req)
    const q = req.nextUrl.searchParams
    const r = resolveRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') })
    const id = (k: string) => { const v = q.get(k); if (v && v.length > 191) fail(400, 'VALIDATION', `${k} is too long`); return v || null }
    const out = await adminCashReport(company, { from: r.from_day, to: r.to_day, branch_id: id('branch_id'), agent_id: id('agent_id'), scope_branch_id: id('scope_branch_id') })
    return NextResponse.json(out, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return handleError(err)
  }
}
