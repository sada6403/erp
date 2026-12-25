import { NextRequest, NextResponse } from 'next/server'
import { resolveAdminCompany } from '@/lib/app/adminLib'
import { fail, handleError, only, readJson } from '@/lib/app/http'
import { adminAssign, adminAssignments, adminUnassign } from '@/lib/app/staffLib'
import { assertAgentInBranch, scopeBranchOf } from '@/lib/app/staffImportLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop (company key): the hierarchy page. Every change is audited and history is kept (old row is closed).
export async function GET(req: NextRequest) {
  try {
    const company = await resolveAdminCompany(req)
    const scope = scopeBranchOf(req.nextUrl.searchParams.get('scope_branch_id'))
    const all = await adminAssignments(company)
    if (!scope) return NextResponse.json(all, { headers: { 'Cache-Control': 'no-store' } })
    // delegated admin: only their branch's people (and the agents of that branch)
    const inBranch = new Set((await company.tp.query<Record<string, unknown>>(`SELECT id FROM agents WHERE branch_id = ?`, [scope])).rows.map(r => String(r.id)))
    return NextResponse.json({ ...all, items: all.items.filter(i => inBranch.has(i.staff_id)), agents: all.agents.filter(a => inBranch.has(a.id)) }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) { return handleError(err) }
}

export async function POST(req: NextRequest) {
  try {
    const company = await resolveAdminCompany(req)
    const b = await readJson(req)
    only(b, ['staff_id', 'level_key', 'reports_to_staff_id', 'scope_type', 'scope_id', 'scope_branch_id'])
    const scope = scopeBranchOf(b.scope_branch_id)
    const { scope_branch_id: _s, ...rest } = b
    if (scope) {
      // delegated: only field officers of their own branch, reporting to someone of their own branch
      if (b.level_key !== 'field_officer') fail(403, 'FORBIDDEN', 'A branch admin can only set the Field Officer level')
      await assertAgentInBranch(company, scope, String(b.staff_id || ''))
      await assertAgentInBranch(company, scope, String(b.reports_to_staff_id || ''))
      const cur = await company.tp.query<Record<string, unknown>>(`SELECT level_key FROM staff_assignments WHERE staff_id = ? AND active_to IS NULL`, [String(b.staff_id)])
      if (cur.rows[0] && String(cur.rows[0].level_key) !== 'field_officer') fail(403, 'FORBIDDEN', 'A branch admin cannot change a manager')
      if (b.scope_type !== undefined || b.scope_id !== undefined) fail(403, 'FORBIDDEN', 'A branch admin cannot change the scope')
    }
    return NextResponse.json({ ok: true, ...(await adminAssign(company, null, rest)) })
  } catch (err) { return handleError(err) }
}

export async function DELETE(req: NextRequest) {
  try {
    const company = await resolveAdminCompany(req)
    const staffId = req.nextUrl.searchParams.get('staff_id')
    if (!staffId) fail(400, 'VALIDATION', 'staff_id is required')
    const scope = scopeBranchOf(req.nextUrl.searchParams.get('scope_branch_id'))
    await assertAgentInBranch(company, scope, staffId)
    if (scope) {
      const cur = await company.tp.query<Record<string, unknown>>(`SELECT level_key FROM staff_assignments WHERE staff_id = ? AND active_to IS NULL`, [staffId])
      if (cur.rows[0] && String(cur.rows[0].level_key) !== 'field_officer') fail(403, 'FORBIDDEN', 'A branch admin can only remove Field Officers')
    }
    await adminUnassign(company, null, staffId)
    return NextResponse.json({ ok: true })
  } catch (err) { return handleError(err) }
}
