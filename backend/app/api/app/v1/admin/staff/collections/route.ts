import { NextRequest, NextResponse } from 'next/server'
import { resolveAdminCompany } from '@/lib/app/adminLib'
import { handleError } from '@/lib/app/http'
import { parsePeriod } from '@/lib/app/staffLib'
import { collectionSummary } from '@/lib/app/agentActivityLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop: what each agent collected in the week holding ?week=YYYY-MM-DD and in ?month=YYYY-MM (both default to now).
export async function GET(req: NextRequest) {
  try {
    const company = await resolveAdminCompany(req)
    const q = req.nextUrl.searchParams
    const body = await collectionSummary(company, q.get('week'), parsePeriod(q.get('month')))
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) { return handleError(err) }
}
