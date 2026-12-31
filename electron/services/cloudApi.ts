import { canonicalCloudBaseUrl } from '../lib/cloudEndpoint'
import { requireLiveNetwork } from './testingMode'
import fs from 'fs'
import { net } from 'electron'

export interface CloudConfig {
  baseUrl: string
  apiKey: string
  // Phase 1 device-authorization work — sent as x-device-id on every
  // request so the backend can enforce per-device revocation (see
  // resolveDeviceAuthorization in backend/lib/auth.ts) on top of the
  // existing company-wide x-api-key check. Optional so older call sites
  // that construct a CloudApi without a device id (there are none left
  // after this change, but the type stays permissive) don't break.
  deviceId?: string | null
}

export class CloudRateLimitError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSeconds: number = 60
  ) {
    super(message)
    this.name = 'CloudRateLimitError'
  }
}

// Thrown when the backend reports this specific device as deactivated
// (DEVICE_REVOKED) — distinct from CloudRateLimitError so callers (mainly
// SyncService) can react by locking the device instead of just retrying.
export class DeviceRevokedError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message)
    this.name = 'DeviceRevokedError'
  }
}

// The cloud refused a wallet change (HTTP 409). `wallet` is the cloud's wallet, which the till takes over.
export class WalletRejectedError extends Error {
  constructor(message: string, public readonly wallet?: PushResult['wallet']) {
    super(message)
    this.name = 'WalletRejectedError'
  }
}

export interface PushResult {
  /** Returned for wallet rows and ledger lines by backends that compute the balance from the ledger. */
  wallet?: { id: string | null; customer_id: string; balance: number }
}

export class CloudApi {
  requestPasswordReset(email:string){return this.request('/api/auth/password-reset/request',{method:'POST',body:JSON.stringify({email})})}
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly deviceId: string | null

  constructor(config: CloudConfig) {
    this.baseUrl = canonicalCloudBaseUrl(config.baseUrl)
    this.apiKey = config.apiKey
    this.deviceId = config.deviceId ?? null
  }

  async health(): Promise<{ status: string; database: string }> {
    return this.request('/api/health')
  }

  async push(input: {
    table: string
    operation: string
    recordId: string
    record: Record<string, unknown>
    eventId: string
  }): Promise<PushResult> {
    return (await this.request<PushResult | null>('/api/sync/push', {
      method: 'POST',
      body: JSON.stringify(input),
    })) || {}
  }

  // Smart Buy wallet (POS key). Holds are for tills that require internet for wallet payments.
  async walletHold(input: { transaction_id: string; customer_id: string; amount: number }): Promise<{ available: number }> {
    return this.request('/api/sync/wallet/hold', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(10_000) })
  }

  async walletRelease(transactionId: string): Promise<void> {
    await this.request('/api/sync/wallet/release', { method: 'POST', body: JSON.stringify({ transaction_id: transactionId }), signal: AbortSignal.timeout(10_000) })
  }

  async walletReviews(status: 'open' | 'all'): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request(`/api/sync/wallet/reviews?status=${status}`)
  }

  async walletReviewResolve(id: string, input: { action: 'collected' | 'written_off'; reason: string; method?: string; reference?: string; resolved_by?: string }): Promise<{ item: Record<string, unknown> }> {
    return this.request(`/api/sync/wallet/reviews/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30_000) })
  }

  // The server caps each response at PAGE_SIZE rows (see backend/app/api/sync/changes/route.ts)
  // with no cursor of its own. A single one-shot call would silently truncate any table with
  // more changed rows than that since the last pull — most likely on a fresh install's first
  // sync, or a device that's been offline a long time. Page through by re-querying with the
  // last row's own `updated_at` as the next `since`, until a page comes back under the cap.
  private static readonly CHANGES_PAGE_SIZE = 5000
  private static readonly CHANGES_MAX_PAGES = 200

  private async pages<T>(endpoint: string, since: string, table?: string): Promise<T[]> {
    const all: T[] = []
    let cursor: { since: string; afterId?: string } = { since }
    for (let page = 0; page < CloudApi.CHANGES_MAX_PAGES; page++) {
      const query = new URLSearchParams({ ...cursor, ...(table ? { table } : {}) })
      const result = await this.request<{ data: T[]; nextCursor?: { since: string; afterId: string } | null }>(
        `${endpoint}?${query.toString()}`)
      all.push(...result.data)
      if (result.nextCursor === null || result.data.length < CloudApi.CHANGES_PAGE_SIZE) return all
      if (!result.nextCursor) throw new Error('Cloud pagination upgrade required; refusing to skip equal-timestamp records')
      if (JSON.stringify(cursor) === JSON.stringify(result.nextCursor)) throw new Error('Cloud pagination cursor did not advance')
      cursor = result.nextCursor
      await new Promise(resolve => setTimeout(resolve, 300))
    }
    throw new Error('Cloud pagination safety limit reached; checkpoint was not advanced')
  }

  async changes(table: string, since: string): Promise<Record<string, unknown>[]> {
    return this.pages('/api/sync/changes', since, table)
  }

  async batchChanges(requests: Array<{ table: string; since: string }>): Promise<Record<string, {
    data?: Record<string, unknown>[]
    checkpoint?: string
    truncated?: boolean
    error?: string
  }>> {
    const result = await this.request<{ tables: Record<string, {
      data?: Record<string, unknown>[]
      checkpoint?: string
      truncated?: boolean
      error?: string
    }> }>('/api/sync/changes/batch', {
      method: 'POST',
      body: JSON.stringify({ requests }),
      signal: AbortSignal.timeout(30_000),
    })
    return result.tables
  }

  async deletions(since: string): Promise<Array<{ table_name: string; record_id: string; deleted_at: string }>> {
    return this.pages('/api/sync/deletions', since)
  }

  async related(table: string, foreignKey: string, ids: string[], timeoutMs = 15_000): Promise<Record<string, unknown>[]> {
    const result = await this.request<{ data: Record<string, unknown>[] }>('/api/sync/related', {
      method: 'POST',
      body: JSON.stringify({ table, foreignKey, ids }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return result.data
  }

  // Verifies a Clear-All-Data password server-side (Issue 29) — the hash
  // itself never reaches this device. Always resolves (never throws for a
  // normal wrong-password/lockout response, since the backend returns 200
  // with {success:false, error} for those cases); a thrown error here means
  // the device itself couldn't reach/authenticate to the backend at all.
  async verifyClearDataPassword(password: string): Promise<{ success: boolean; error?: string }> {
    return this.request('/api/company/clear-data-password/verify', {
      method: 'POST',
      body: JSON.stringify({ password }),
    })
  }

  async clearAllData(password: string, clearedBy: string | null): Promise<{
    success: boolean
    error?: string
    clear_event_id?: string
  }> {
    return this.request('/api/company/clear-data', {
      method: 'POST',
      body: JSON.stringify({ password, cleared_by: clearedBy }),
      signal: AbortSignal.timeout(60_000),
    })
  }

  // Redeems a single-use emergency support-access token (Issue 33). Requires
  // connectivity by design — there is no offline bypass. Returns the target
  // Company Admin user's identity only, never a password.
  async redeemSupportToken(token: string, deviceId: string | null): Promise<{
    success: boolean; error?: string
    session_id?: string; expires_at?: string
    user?: { id: string; name: string; email: string }
  }> {
    return this.request('/api/companies/support-token/redeem', {
      method: 'POST',
      body: JSON.stringify({ token, device_id: deviceId }),
    })
  }

  async endSupportSession(sessionId: string): Promise<{ success: boolean; error?: string }> {
    return this.request('/api/companies/support-token/end', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId }),
    })
  }

  async getSupportSessionStatus(sessionId: string): Promise<{ active: boolean }> {
    const query = new URLSearchParams({ session_id: sessionId })
    return this.request(`/api/companies/support-token/status?${query.toString()}`)
  }

  async requestProductKeyAccess(deviceName: string): Promise<{
    request_id: string
    request_secret: string
    status: 'pending'
    expires_at: string
  }> {
    return this.request('/api/company/product-key-access/request', {
      method: 'POST',
      body: JSON.stringify({ device_name: deviceName }),
    })
  }

  async getProductKeyAccessStatus(requestId: string, requestSecret: string): Promise<{
    status: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired'
    expires_at: string
    attempts_remaining: number
  }> {
    const query = new URLSearchParams({ request_id: requestId, request_secret: requestSecret })
    return this.request(`/api/company/product-key-access/status?${query.toString()}`)
  }

  async verifyProductKeyAccess(requestId: string, requestSecret: string, code: string): Promise<{
    success: boolean
    grant_expires_in_seconds?: number
  }> {
    return this.request('/api/company/product-key-access/verify', {
      method: 'POST',
      body: JSON.stringify({ request_id: requestId, request_secret: requestSecret, code }),
    })
  }

  // Issue 37 (36c) — cheap "did products/stocks/categories change" check,
  // polled far more often than the full pull cycle so a branch notices an
  // admin edit within a few seconds instead of waiting for the next
  // 59-table sweep.
  async getSyncWatermark(): Promise<{ watermark: string | null }> {
    return this.request('/api/sync/watermark')
  }

  async getBranding(): Promise<{ branding: Record<string, unknown>; updated_at: string | null }> {
    return this.request('/api/company/branding')
  }

  async putBranding(branding: Record<string, unknown>): Promise<{ success: boolean }> {
    return this.request('/api/company/branding', {
      method: 'PUT',
      body: JSON.stringify(branding),
    })
  }

  async uploadImage(filePath: string, fileName: string, contentType: string): Promise<string> {
    const body = fs.readFileSync(filePath)
    const result = await this.request<{ url: string }>(
      `/api/upload?filename=${encodeURIComponent(fileName)}`,
      {
        method: 'POST',
        headers: { 'content-type': contentType },
        body,
      }
    )
    return result.url
  }

  // Mobile app access (admin endpoints; x-api-key = POS sync key, called from the main process only).
  async appAccessList(scopeBranchId?: string | null): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request(`/api/app/v1/admin/app-access${scopeBranchId ? `?scope_branch_id=${encodeURIComponent(scopeBranchId)}` : ''}`)
  }

  async appAccessInvite(input: { targets: Array<{ customer_id?: string; agent_id?: string }>; download_link?: string; sent_by?: string; scope_branch_id?: string }): Promise<{
    results: Array<Record<string, unknown>>
    channel: string
  }> {
    return this.request('/api/app/v1/admin/app-access/invite', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(60_000) })
  }

  async appAccessSetStatus(userId: string, status: 'active' | 'disabled', scopeBranchId?: string | null): Promise<{ ok: boolean }> {
    return this.request('/api/app/v1/admin/app-access/status', { method: 'POST', body: JSON.stringify({ user_id: userId, status, ...(scopeBranchId ? { scope_branch_id: scopeBranchId } : {}) }) })
  }

  // Smart Buy member NIC for agent ordering ("Buy for customer"): the cloud keeps only a keyed hash.
  async memberNicStatus(customerId: string): Promise<{ on_file: boolean; entered_by_admin: boolean }> {
    return this.request(`/api/app/v1/admin/members/${encodeURIComponent(customerId)}/nic`)
  }

  async memberNicSet(customerId: string, nic: string, enteredBy?: string): Promise<{ on_file: boolean; entered_by_admin: boolean }> {
    return this.request(`/api/app/v1/admin/members/${encodeURIComponent(customerId)}/nic`, { method: 'PUT', body: JSON.stringify({ nic, entered_by: enteredBy }) })
  }

  // SMS gateway admin (Super Admin only on the POS; the cloud checks the sync key). The API token travels in the body of one PUT and is never returned.
  async smsAdmin<T = Record<string, unknown>>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    return this.request<T>(`/api/app/v1/admin/sms${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
  }

  // Staff import / office staff / bulk login (P6c). Rows carry name, mobile, NIC, branch, region, position and join date only: pay, bank and address stay on the POS.
  async staffImport<T = Record<string, unknown>>(step: 'preview' | 'commit' | 'office', body: Record<string, unknown>): Promise<T> {
    return this.request<T>(step === 'office' ? '/api/app/v1/admin/staff/office' : `/api/app/v1/admin/staff/import/${step}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) })
  }
  // Edit one staff record (name, mobile, branch, region, level, reports-to). Pay details are never part of this call.
  async staffUpdate<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
    return this.request<T>('/api/app/v1/admin/staff/update', { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) })
  }
  // Staff & sales dashboard / reports (P7). `scope_branch_id` limits the answer to one branch (a branch admin).
  async staffReport<T = Record<string, unknown>>(params: { range?: string; from?: string; to?: string; group_by?: string; scope_branch_id?: string | null }): Promise<T> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, String(v))
    return this.request<T>(`/api/app/v1/admin/staff/report?${q.toString()}`, { signal: AbortSignal.timeout(60_000) })
  }
  // v1.2: every field visit in a range (who, where, outcome), filterable by branch and agent.
  async fieldVisits<T = Record<string, unknown>>(params: { range?: string; from?: string; to?: string; branch_id?: string | null; agent_id?: string | null; scope_branch_id?: string | null }): Promise<T> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, String(v))
    return this.request<T>(`/api/app/v1/admin/field-visits?${q.toString()}`, { signal: AbortSignal.timeout(60_000) })
  }
  // v1.4: Smart Buy winners: list (announced or not), announce one, approve the award (credits the wallet once).
  async winners<T = Record<string, unknown>>(params: { scheme_id?: string | null }): Promise<T> {
    const q = new URLSearchParams(); if (params.scheme_id) q.set('scheme_id', params.scheme_id)
    return this.request<T>(`/api/app/v1/admin/winners?${q.toString()}`, { signal: AbortSignal.timeout(60_000) })
  }
  async winnerAnnounce<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
    return this.request<T>('/api/app/v1/admin/winners/announce', { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) })
  }
  async winnerApprove<T = Record<string, unknown>>(id: string, body: Record<string, unknown>): Promise<T> {
    return this.request<T>(`/api/app/v1/admin/winners/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
  }
  // v1.2: agent cash collected and handed over (who paid, when, which handover, voucher). `scope_branch_id` limits the answer to one branch.
  async cashHandovers<T = Record<string, unknown>>(params: { range?: string; from?: string; to?: string; branch_id?: string | null; agent_id?: string | null; scope_branch_id?: string | null }): Promise<T> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, String(v))
    return this.request<T>(`/api/app/v1/admin/cash-handovers?${q.toString()}`, { signal: AbortSignal.timeout(60_000) })
  }
  // M7: Smart Buy customers agents registered (fee + meeting notes), in the same scope / range as the report.
  async staffRegistrations<T = Record<string, unknown>>(params: { range?: string; from?: string; to?: string; scope_branch_id?: string | null }): Promise<T> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, String(v))
    return this.request<T>(`/api/app/v1/admin/staff/registrations?${q.toString()}`, { signal: AbortSignal.timeout(60_000) })
  }
  async staffSendLogins<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
    return this.request<T>('/api/app/v1/admin/staff/send-logins', { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) })
  }

  // App feature switches (P6b): the role grid, per-person restrictions. The cloud only ever restricts; there is no call that grants.
  async appFeatures<T = Record<string, unknown>>(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<T> {
    return this.request<T>(`/api/app/v1/admin/app-features${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) })
  }

  // Banner impressions / taps (admin endpoint, x-api-key)
  async bannerStats(from?: string, to?: string): Promise<{ items: Array<{ banner_id: string; impressions: number; taps: number }>; days: Array<Record<string, unknown>> }> {
    const q = new URLSearchParams()
    if (from) q.set('from', from)
    if (to) q.set('to', to)
    return this.request(`/api/app/v1/admin/banner-stats${q.toString() ? `?${q}` : ''}`)
  }

  // App Versions (in-app update policy per platform/channel; admin endpoints, x-api-key)
  async appVersionsList(): Promise<{ items: Array<Record<string, unknown>>; allowed_hosts: string[] }> {
    return this.request('/api/app/v1/admin/app-versions')
  }

  async appVersionSave(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request('/api/app/v1/admin/app-versions', { method: 'PUT', body: JSON.stringify(input) })
  }

  async appVersionHashApk(input: { channel: 'test'; platform?: string; updated_by?: string }): Promise<Record<string, unknown>> {
    return this.request('/api/app/v1/admin/app-versions/hash-apk', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(125_000) })
  }

  // Smart Buy join requests + bank slips (admin endpoints; private images come back as bytes).
  async joinRequestsList(status?: string): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request(`/api/app/v1/admin/join-requests${status ? `?status=${encodeURIComponent(status)}` : ''}`)
  }

  async joinRequestDecide(id: string, input: { decision: 'approve' | 'reject'; reason?: string; decided_by?: string }): Promise<Record<string, unknown>> {
    return this.request(`/api/app/v1/admin/join-requests/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30_000) })
  }

  async joinRequestPhoto(id: string, side: 'front' | 'back'): Promise<{ contentType: string; bytes: Buffer }> {
    return this.requestBinary(`/api/app/v1/admin/join-requests/${encodeURIComponent(id)}/photo?side=${side}`)
  }

  // vc16: everything the agents entered when registering one customer (NIC number, address, notes, scheme, agent) and the NIC photos.
  async customerRegistrations(customerId: string): Promise<Record<string, unknown>> {
    return this.request(`/api/app/v1/admin/customers/${encodeURIComponent(customerId)}/registrations`, { signal: AbortSignal.timeout(20_000) })
  }

  async registrationPhoto(id: string, side: 'front' | 'back'): Promise<{ contentType: string; bytes: Buffer }> {
    return this.requestBinary(`/api/app/v1/admin/registrations/${encodeURIComponent(id)}/photo?side=${side}`)
  }

  async paymentSlipsList(status?: string): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request(`/api/app/v1/admin/payment-slips${status ? `?status=${encodeURIComponent(status)}` : ''}`)
  }

  async paymentSlipDecide(id: string, input: { decision: 'verify' | 'reject'; reason?: string; reviewed_by?: string }): Promise<Record<string, unknown>> {
    return this.request(`/api/app/v1/admin/payment-slips/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30_000) })
  }

  async paymentSlipImage(id: string): Promise<{ contentType: string; bytes: Buffer }> {
    return this.requestBinary(`/api/app/v1/admin/payment-slips/${encodeURIComponent(id)}/image`)
  }

  // Sales force v1.0 (hierarchy, targets, performance). Cloud-only tables, managed through the admin endpoints.
  async staffAssignments(scopeBranchId?: string | null): Promise<{ items: Array<Record<string, unknown>>; agents: Array<Record<string, unknown>>; levels: Array<Record<string, unknown>> }> {
    return this.request(`/api/app/v1/admin/staff/assignments${scopeBranchId ? `?scope_branch_id=${encodeURIComponent(scopeBranchId)}` : ''}`)
  }

  async staffAssign(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request('/api/app/v1/admin/staff/assignments', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30_000) })
  }

  async staffUnassign(staffId: string, scopeBranchId?: string | null): Promise<Record<string, unknown>> {
    return this.request(`/api/app/v1/admin/staff/assignments?staff_id=${encodeURIComponent(staffId)}${scopeBranchId ? `&scope_branch_id=${encodeURIComponent(scopeBranchId)}` : ''}`, { method: 'DELETE', signal: AbortSignal.timeout(30_000) })
  }

  async staffOverview(period?: string): Promise<{ period: string; items: Array<Record<string, unknown>> }> {
    return this.request(`/api/app/v1/admin/staff/overview${period ? `?period=${encodeURIComponent(period)}` : ''}`, { signal: AbortSignal.timeout(60_000) })
  }

  async staffTargets(staffId: string): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request(`/api/app/v1/admin/staff/targets?staff_id=${encodeURIComponent(staffId)}`)
  }

  async staffTargetSet(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request('/api/app/v1/admin/staff/targets', { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(30_000) })
  }

  async staffCollections(week: string | undefined, month: string | undefined): Promise<Record<string, unknown>> {
    const q = new URLSearchParams({ ...(week ? { week } : {}), ...(month ? { month } : {}) }).toString()
    return this.request(`/api/app/v1/admin/staff/collections${q ? `?${q}` : ''}`, { signal: AbortSignal.timeout(60_000) })
  }

  async staffActivity(staffId: string, from: string, to: string): Promise<Record<string, unknown>> {
    const q = new URLSearchParams({ staff_id: staffId, from, to }).toString()
    return this.request(`/api/app/v1/admin/staff/activity?${q}`, { signal: AbortSignal.timeout(60_000) })
  }

  private async requestBinary(path: string): Promise<{ contentType: string; bytes: Buffer }> {
    requireLiveNetwork()
    const fetchFn = (typeof net !== 'undefined' && typeof net.fetch === 'function') ? net.fetch : fetch
    const response = await fetchFn(`${this.baseUrl}${path}`, {
      signal: AbortSignal.timeout(30_000),
      headers: { 'x-api-key': this.apiKey, ...(this.deviceId ? { 'x-device-id': this.deviceId } : {}) },
    })
    if (!response.ok) throw new Error(`Image request failed with HTTP ${response.status}`)
    return { contentType: response.headers.get('content-type') || 'image/webp', bytes: Buffer.from(await response.arrayBuffer()) }
  }

  private async request<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    requireLiveNetwork()
    const fetchFn = (typeof net !== 'undefined' && typeof net.fetch === 'function') ? net.fetch : fetch
    const response = await fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      signal: init.signal || AbortSignal.timeout(15_000),
      headers: {
        'x-api-key': this.apiKey,
        ...(this.deviceId ? { 'x-device-id': this.deviceId } : {}),
        ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
    })

    const text = await response.text()
    let payload: unknown = null
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = { error: text }
      }
    }

    if (!response.ok) {
      const errField = payload && typeof payload === 'object' ? (payload as { error?: unknown }).error : undefined
      const message = errField && typeof errField === 'object' && typeof (errField as { message?: unknown }).message === 'string'
        ? (errField as { message: string }).message
        : payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : `Cloud API request failed with HTTP ${response.status}`
      if (response.status === 429) {
        const headerRetry = Number(response.headers.get('Retry-After') || 0)
        const bodyRetry = payload && typeof payload === 'object' && 'retryAfter' in payload
          ? Number((payload as { retryAfter: unknown }).retryAfter)
          : 0
        throw new CloudRateLimitError(message, Math.max(15, headerRetry || bodyRetry || 60))
      }
      const code = payload && typeof payload === 'object' && 'code' in payload
        ? String((payload as { code: unknown }).code)
        : ''
      if (code === 'DEVICE_REVOKED' || code === 'DEVICE_SUSPENDED') {
        throw new DeviceRevokedError(message, code)
      }
      if (code === 'WALLET_REJECTED') {
        throw new WalletRejectedError(message, (payload as { wallet?: PushResult['wallet'] }).wallet)
      }
      throw new Error(message)
    }

    return payload as T
  }
}
