import { NextRequest, NextResponse } from 'next/server'
import { resolveCompany, AccountStatusError, resolveDeviceAuthorization, DeviceAuthorizationError } from '@/lib/auth'
import { assertTable, quoteIdentifier } from '@/lib/sync'
import { syncLimiter } from '@/lib/rateLimit'
import { assertFeature, resolveEntitlements } from '@/lib/entitlements'
import { changesSinceSql, pullSinceSql } from '@/lib/syncCursor'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const limited = syncLimiter(request)
  if (limited) return limited

  let company
  try {
    company = await resolveCompany(request)
  } catch (err) {
    if (err instanceof AccountStatusError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 403 })
    }
    throw err
  }
  if (!company) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await resolveDeviceAuthorization(request, company.id)
  } catch (err) {
    if (err instanceof DeviceAuthorizationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 403 })
    }
    throw err
  }

  const entitlements = await resolveEntitlements({ companyId: company.id })
  if (!assertFeature({ company_id: company.id, portal: 'admin', permissions: {} }, 'sync.cloud', entitlements)) {
    return NextResponse.json({ error: 'Feature disabled: sync.cloud' }, { status: 403 })
  }

  try {
    const table = request.nextUrl.searchParams.get('table')
    const since = request.nextUrl.searchParams.get('since')
    assertTable(table)
    if (!since || Number.isNaN(Date.parse(since))) {
      return NextResponse.json({ error: 'A valid since timestamp is required' }, { status: 400 })
    }

    const afterId = request.nextUrl.searchParams.get('afterId')
    // Overlap only on the first page of a pull; later pages page by (updated_at, id) from the last row.
    const sqlTime = afterId === null ? changesSinceSql(since) : pullSinceSql(since, 0)
    const { rows: data } = await company.tp.query<Record<string, unknown>>(
      `SELECT * FROM ${quoteIdentifier(table)} WHERE ${afterId === null ? 'updated_at > ?' : '(updated_at > ? OR (updated_at = ? AND id > ?))'} ORDER BY updated_at ASC, id ASC LIMIT 5000`,
      afterId === null ? [sqlTime] : [sqlTime, sqlTime, afterId]
    )
    // vc16: the encrypted NIC never goes down to the tills; the POS Super Admin reads it through the registration view
    if (table === 'customers') for (const r of data) delete r.nic
    const last = data[data.length - 1]
    return NextResponse.json({ data, nextCursor: data.length === 5000 && last
      ? { since: last.updated_at, afterId: String(last.id) } : null })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Change query failed'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
