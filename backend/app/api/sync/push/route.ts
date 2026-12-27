import { NextRequest, NextResponse } from 'next/server'
import { resolveCompany, AccountStatusError, resolveDeviceAuthorization, DeviceAuthorizationError } from '@/lib/auth'
import type { QueryClient } from '@/lib/db'
import { applySyncOperation } from '@/lib/sync'
import { WalletRejected, type WalletState } from '@/lib/walletSync'
import { syncLimiter } from '@/lib/rateLimit'
import { assertFeature, resolveEntitlements } from '@/lib/entitlements'
import { TABLE_MODULE_MAP, ADMIN_LOCK_TABLES } from '@/lib/catalog'
import { onOrderStatusChanged, onOrderAssigned } from '@/lib/app/ordersLib'
import { onContributionStatusChanged } from '@/lib/app/collectionsLib'
import { smsAfterSync } from '@/lib/sms/hooks'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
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

  let device
  try {
    device = await resolveDeviceAuthorization(request, company.id)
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
    const body = await request.json() as {
      table?: unknown; operation?: unknown; recordId?: unknown; record?: unknown; eventId?: unknown
    }
    if (
      typeof body.table !== 'string' || typeof body.operation !== 'string' ||
      typeof body.recordId !== 'string' || !body.record ||
      typeof body.record !== 'object' || Array.isArray(body.record) ||
      (body.eventId !== undefined && typeof body.eventId !== 'string')
    ) {
      return NextResponse.json({ error: 'Invalid sync payload' }, { status: 400 })
    }

    const requiredModule = TABLE_MODULE_MAP[body.table]
    if(body.table==='product_search_keywords') {
      const record=body.record as Record<string,unknown>
      if(!device || record.scope_type==='branch'&&record.branch_id!==device.branchId) return NextResponse.json({error:'Authorized device and matching branch required for keyword sync'},{status:403})
    }
    if (requiredModule && !entitlements.enabledModules.includes(requiredModule)) {
      return NextResponse.json({ error: `Feature disabled: ${requiredModule}` }, { status: 403 })
    }

    if (company.adminLocked && ADMIN_LOCK_TABLES.includes(body.table)) {
      return NextResponse.json({ error: 'Company is locked: staff/permission changes are frozen' }, { status: 403 })
    }

    // Use a connection from the company's tenant pool
    const conn = await company.tp.connect() as QueryClient
    let wallet: WalletState | undefined
    try {
      ;({ wallet } = await applySyncOperation(conn, {
        table:     body.table as string,
        operation: body.operation as string,
        recordId:  body.recordId as string,
        record:    body.record as Record<string, unknown>,
        eventId:   body.eventId as string | undefined,
        deviceId:  request.headers.get('x-device-id'),
      }))
      // Mobile-app orders: POS-side status/assignment changes drive history, reservations and notifications.
      // Best-effort: must never fail the sync push.
      if (body.table === 'customer_orders' && body.operation !== 'DELETE' && body.operation !== 'delete') {
        try {
          await onOrderStatusChanged(conn, body.recordId as string)
          await onOrderAssigned(conn, body.recordId as string)
        } catch (hookErr) {
          console.error('[sync/push] app order hook failed', hookErr)
        }
      }
      // App cash collections: the branch's approve / reject (pushed by the POS) notifies the member and the agent. Best-effort.
      if (body.table === 'chit_contributions' && body.operation !== 'DELETE' && body.operation !== 'delete') {
        try {
          await onContributionStatusChanged(conn, body.recordId as string)
        } catch (hookErr) {
          console.error('[sync/push] app collection hook failed', hookErr)
        }
      }
      // SMS to the customer for brand-new POS rows (bill, payment, contribution, wallet). Best-effort and recency-guarded.
      if (body.operation !== 'DELETE' && body.operation !== 'delete') await smsAfterSync(conn, body.table as string, body.recordId as string)
    } finally {
      conn.release()
    }

    return NextResponse.json({ success: true, ...(wallet ? { wallet } : {}) })
  } catch (error) {
    if (error instanceof WalletRejected) {
      console.warn('[sync/push]', error.message)
      return NextResponse.json({ error: error.message, code: error.code, wallet: error.wallet }, { status: 409 })
    }
    const message = error instanceof Error ? error.message : 'Sync push failed'
    console.error('[sync/push]', error)
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
