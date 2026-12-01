// Shared gate for the POS wallet routes under /api/sync/wallet: the company sync key and device checks of /api/sync/push.
import { NextRequest, NextResponse } from 'next/server'
import { resolveCompany, AccountStatusError, resolveDeviceAuthorization, DeviceAuthorizationError } from './auth'
import type { QueryClient } from './db'
import { syncLimiter } from './rateLimit'
import { assertFeature, resolveEntitlements } from './entitlements'
import { AppHttpError } from './app/http'
import { WalletRequestError } from './walletSync'

export async function walletRoute(request: NextRequest, work: (client: QueryClient) => Promise<Record<string, unknown>>): Promise<NextResponse> {
  const limited = syncLimiter(request)
  if (limited) return limited
  try {
    const company = await resolveCompany(request)
    if (!company) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    await resolveDeviceAuthorization(request, company.id)
    const entitlements = await resolveEntitlements({ companyId: company.id })
    if (!assertFeature({ company_id: company.id, portal: 'admin', permissions: {} }, 'sync.cloud', entitlements)) {
      return NextResponse.json({ error: 'Feature disabled: sync.cloud' }, { status: 403 })
    }
    const client = await company.tp.connect() as QueryClient
    try {
      return NextResponse.json(await work(client), { headers: { 'Cache-Control': 'no-store' } })
    } finally {
      client.release()
    }
  } catch (error) {
    if (error instanceof AccountStatusError || error instanceof DeviceAuthorizationError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 })
    }
    if (error instanceof WalletRequestError || error instanceof AppHttpError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    console.error('[sync/wallet]', error)
    return NextResponse.json({ error: 'Wallet request failed' }, { status: 500 })
  }
}
