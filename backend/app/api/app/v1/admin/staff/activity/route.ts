import { NextRequest, NextResponse } from 'next/server'
import { resolveAdminCompany } from '@/lib/app/adminLib'
import { fail, handleError } from '@/lib/app/http'
import { agentActivity } from '@/lib/app/agentActivityLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop: one agent's activity log, ?staff_id=&from=YYYY-MM-DD&to=YYYY-MM-DD (Sri Lanka dates, both included).
export async function GET(req: NextRequest) {
  try {
    const company = await resolveAdminCompany(req)
    const q = req.nextUrl.searchParams
    const staffId = q.get('staff_id'); const from = q.get('from'); const to = q.get('to')
    if (!staffId || !from || !to) fail(400, 'VALIDATION', 'staff_id, from and to are required')
    const body = await agentActivity(company, staffId, from, to)
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) { return handleError(err) }
}
