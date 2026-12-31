import type { IpcMain } from 'electron'
import { dialog, shell } from 'electron'
import path from 'path'
import * as XLSX from 'xlsx'
import { appScopeFor, can, inScope, scopeParam, type Ability, type AppScope } from '../services/appScope'
import { parseStaffSheet, type PayRecord } from '../services/staffSheet'
import { getDb } from '../database'
import { createCompanyStore } from '../services/companyWorkspace'
import { CloudApi } from '../services/cloudApi'
import { logAudit } from '../services/auditLog'
import { safeHandle } from './ipcHandler'
import { decryptSecret } from './settings'
import {
  isSafeWhatsAppUrl, matchAppUser, normalizePhone, PendingChatStore,
  buildUnifiedRows, type StaffPosition, type LocalAgentLite,
  type AppAccessKind, type AppUserRow,
} from '../services/appAccessUtil'

const store = createCompanyStore()
const pending = new PendingChatStore()
const INVITE_CHUNK = 50

type Json = Record<string, unknown>

function authUser(): Json {
  return (store.get('auth_user') as Json | undefined) || {}
}
function currentPerms(caller: Json = authUser()): Json {
  return ((caller.role as Json)?.permissions as Json) || (caller.permissions as Json) || {}
}
function requireAdmin(): Json {
  const caller = authUser()
  if (!caller.id || !currentPerms(caller).all) throw new Error('Only Super Admin can manage mobile app access')
  return caller
}
/** The caller's reach over app users: global for Super Admin, ONE branch for a role with app_users_manage / app_features_manage. */
function callerScope(ability: Ability | 'any'): { caller: Json; scope: AppScope } {
  const caller = authUser()
  if (!caller.id) throw new Error('Not signed in')
  const scope = appScopeFor(currentPerms(caller), (caller.branch_id as string) || null)
  // 'any' means the app-users screens: a role with only the dashboard permission (staff_reports) gets no access to them
  const ok = ability === 'any' ? Boolean(scope && (scope.global || scope.users || scope.features)) : can(scope, ability)
  if (!scope || !ok) throw new Error(ability === 'global' ? 'Only Super Admin can do this' : 'You do not have permission to manage mobile app users')
  return { caller, scope }
}
const by = (caller: Json) => String(caller.full_name || caller.name || caller.email || caller.id || '')
function getCloud(): CloudApi {
  const s = (store.get('app_settings') as Json) || {}
  const baseUrl = String(s.cloud_api_url || '').trim()
  const apiKey = decryptSecret(s.cloud_api_key).trim()
  if (!baseUrl || !apiKey) throw new Error('This device is not connected to the cloud (Settings > Cloud Sync)')
  return new CloudApi({ baseUrl, apiKey, deviceId: (store.get('device_id') as string | undefined) ?? null })
}
function downloadLink(): string | undefined {
  const row = getDb().prepare(`SELECT value FROM app_settings WHERE setting_key='download_link'`).get() as { value: string | null } | undefined
  const v = String(row?.value || '').trim()
  return /^https?:\/\//i.test(v) ? v : undefined
}

interface Candidate {
  key: string
  kind: AppAccessKind
  customer_id?: string
  agent_id?: string
  name: string
  phone: string | null
  code: string | null
  branch_id: string | null
  branch_name: string | null
}

function localCandidates(): Candidate[] {
  const db = getDb()
  const customers = db.prepare(`
    SELECT c.id, c.name, c.phone, c.branch_id, b.name AS branch_name,
           EXISTS(SELECT 1 FROM chit_members m WHERE m.customer_id = c.id) AS is_member
      FROM customers c LEFT JOIN branches b ON b.id = c.branch_id
     ORDER BY c.name LIMIT 5000`).all() as Json[]
  const agents = db.prepare(`
    SELECT a.id, a.code, a.name, a.phone, a.branch_id, b.name AS branch_name
      FROM agents a LEFT JOIN branches b ON b.id = a.branch_id
     WHERE a.status = 'active' ORDER BY a.name`).all() as Json[]
  return [
    ...agents.map((a): Candidate => ({
      key: `agent:${a.id}`, kind: 'agent', agent_id: String(a.id), name: String(a.name),
      phone: a.phone ? String(a.phone) : null, code: String(a.code),
      branch_id: (a.branch_id as string) || null, branch_name: (a.branch_name as string) || null,
    })),
    ...customers.map((c): Candidate => ({
      key: `customer:${c.id}`, kind: Number(c.is_member) ? 'smartbuy' : 'customer', customer_id: String(c.id), name: String(c.name),
      phone: c.phone ? String(c.phone) : null, code: null,
      branch_id: (c.branch_id as string) || null, branch_name: (c.branch_name as string) || null,
    })),
  ]
}

async function fetchAppUsers(scopeBranchId: string | null = null): Promise<AppUserRow[]> {
  const res = await getCloud().appAccessList(scopeBranchId)
  return (res.items || []) as unknown as AppUserRow[]
}

/** Runs the backend invite for the given targets; keeps click-to-chat URLs in memory only. */
async function runInvite(targets: Array<{ customer_id?: string; agent_id?: string }>, scopeBranchId: string | null = null) {
  const caller = authUser()
  const cloud = getCloud()
  const sentBy = String(caller.name || caller.email || '') || undefined
  const dl = downloadLink()
  const out: Array<{ target: Json; ok: boolean; name?: string; phone?: string; roles?: unknown; skipped_reason?: string; dispatch_id?: string }> = []
  for (let i = 0; i < targets.length; i += INVITE_CHUNK) {
    const res = await cloud.appAccessInvite({ targets: targets.slice(i, i + INVITE_CHUNK), download_link: dl, sent_by: sentBy, ...(scopeBranchId ? { scope_branch_id: scopeBranchId } : {}) })
    for (const r of res.results || []) {
      const url = typeof r.whatsapp_url === 'string' ? r.whatsapp_url : ''
      const dispatchId = typeof r.dispatch_id === 'string' ? r.dispatch_id : ''
      if (r.ok && dispatchId && isSafeWhatsAppUrl(url)) pending.put(dispatchId, url)
      out.push({
        target: (r.target as Json) || {}, ok: Boolean(r.ok) && Boolean(dispatchId) && isSafeWhatsAppUrl(url),
        name: r.name as string | undefined, phone: r.phone as string | undefined, roles: r.roles,
        skipped_reason: (r.skipped_reason as string | undefined) || (r.ok && !isSafeWhatsAppUrl(url) ? 'INVALID_LINK' : undefined),
        dispatch_id: dispatchId || undefined,
      })
    }
  }
  // Audit WITHOUT message/password.
  logAudit(getDb(), {
    userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null,
    action: 'APP_ACCESS_INVITE_PREPARED', tableName: 'app_users', recordId: null,
    newValues: { requested: targets.length, prepared: out.filter(o => o.ok).length },
  })
  return out
}

export function registerAppAccessHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'appAccess:list', async (_e, filters: Json = {}) => {
    const { scope } = callerScope('any')
    const sp = scopeParam(scope)
    const users = await fetchAppUsers(sp)
    // Sales-team positions come from the same cloud as the accounts. If they cannot be read, the page says "unknown" instead of failing.
    const hierarchy = await getCloud().staffAssignments(sp).catch(() => null)
    const positions = hierarchy
      ? new Map<string, StaffPosition>((hierarchy.items || []).map(i => [String(i.staff_id), {
          staff_id: String(i.staff_id), level: String(i.level), reports_to: (i.reports_to as string) || null, reports_to_name: (i.reports_to_name as string) || null,
        }]))
      : null
    const allAgents = getDb().prepare(`
      SELECT a.id, a.code, a.name, a.phone, a.status, a.branch_id, b.name AS branch_name
        FROM agents a LEFT JOIN branches b ON b.id = a.branch_id`).all() as LocalAgentLite[]
    let rows = buildUnifiedRows(localCandidates().filter(c => inScope(scope, c.branch_id)), users, allAgents, positions).map(r => {
      const u = r.user
      const { user: _drop, ...rest } = r
      return {
        ...rest,
        app: u ? {
          user_id: u.user_id, status: u.status, must_change_password: Boolean(u.must_change_password),
          last_login_at: u.last_login_at ?? null, last_dispatch_status: u.last_dispatch_status ?? null,
          last_dispatch_at: u.last_dispatch_at ?? null, pending_reset_request_id: u.pending_reset_request_id ?? null,
          member_no: u.member_no ?? null,
        } : null,
      }
    })
    const role = String(filters.role || '')
    if (role) rows = rows.filter(r => r.kind === role)
    if (filters.branch_id) rows = rows.filter(r => r.branch_id === filters.branch_id)
    if (filters.notInvited) rows = rows.filter(r => !r.app)
    if (filters.needsAttention) rows = rows.filter(r => r.warning)
    const q = String(filters.search || '').trim().toLowerCase()
    if (q) rows = rows.filter(r => r.name.toLowerCase().includes(q) || String(r.phone || '').includes(q) || String(r.code || '').toLowerCase().includes(q))
    const branches = (getDb().prepare(`SELECT id, name FROM branches ORDER BY name`).all() as Array<{ id: string; name: string }>).filter(b => scope.global || b.id === scope.branchId)
    rows = rows.filter(r => inScope(scope, r.branch_id))
    const hier = hierarchy ? {
      items: hierarchy.items, levels: hierarchy.levels,
      // only people who can actually be put on the team: active agents on this POS
      agents: (hierarchy.agents || []),
    } : null
    return { success: true, data: { rows: rows.slice(0, 1000), total: rows.length, branches, hierarchy: hier, scope: { global: scope.global, branch_id: scope.branchId, users: scope.users, features: scope.features } } }
  })

  safeHandle(ipcMain, 'appAccess:invite', async (_e, targets: Array<{ customer_id?: string; agent_id?: string }>) => {
    const { scope } = callerScope('users')
    if (!Array.isArray(targets) || targets.length === 0) throw new Error('Select at least one person')
    if (targets.length > 500) throw new Error('Select at most 500 people at a time')
    const clean = targets.map(t => t.agent_id ? { agent_id: String(t.agent_id) } : { customer_id: String(t.customer_id || '') })
      .filter(t => t.agent_id || t.customer_id)
    if (!scope.global) {
      // a branch admin can only invite their own branch's people (the cloud checks this again)
      const allowed = new Set(localCandidates().filter(c => inScope(scope, c.branch_id)).map(c => c.agent_id || c.customer_id))
      if (clean.some(t => !allowed.has(t.agent_id || t.customer_id))) throw new Error('Some of these people are not in your branch')
    }
    return { success: true, data: await runInvite(clean, scopeParam(scope)) }
  })

  // Opens the prepared click-to-chat link; staff press Send in WhatsApp. Nothing is ever sent automatically.
  safeHandle(ipcMain, 'appAccess:openChat', async (_e, dispatchId: string) => {
    const { caller } = callerScope('users')
    const url = pending.take(String(dispatchId || ''))
    if (!url) return { success: false, error: 'This message expired. Prepare the invite again.' }
    if (!isSafeWhatsAppUrl(url)) return { success: false, error: 'Blocked: not a WhatsApp link' }
    try {
      await shell.openExternal(url)
    } catch (err) {
      pending.put(String(dispatchId), url)
      return { success: false, error: 'Could not open WhatsApp: ' + (err as Error).message }
    }
    logAudit(getDb(), {
      userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null,
      action: 'APP_ACCESS_CHAT_OPENED', tableName: 'app_credential_dispatches', recordId: String(dispatchId),
    })
    return { success: true }
  })

  safeHandle(ipcMain, 'appAccess:discardChat', (_e, dispatchId: string) => {
    callerScope('users')
    pending.take(String(dispatchId || ''))
    return { success: true }
  })

  safeHandle(ipcMain, 'appAccess:setStatus', async (_e, userId: string, status: string) => {
    const { caller, scope } = callerScope('users')
    if (status !== 'active' && status !== 'disabled') throw new Error('Invalid status')
    if (!userId) throw new Error('User is required')
    await getCloud().appAccessSetStatus(String(userId), status, scopeParam(scope))
    logAudit(getDb(), {
      userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null,
      action: status === 'disabled' ? 'APP_ACCESS_DISABLED' : 'APP_ACCESS_ENABLED', tableName: 'app_users', recordId: String(userId),
      newValues: scope.global ? undefined : { scope_branch_id: scope.branchId },
    })
    return { success: true }
  })

  // Feature switches (P6b). Reading is for Super Admin too; every change is audited here (POS) and in the cloud.
  safeHandle(ipcMain, 'appAccess:features:get', async (_e, userId?: string) => {
    const { scope } = callerScope(userId ? 'features' : 'global') // the whole role grid is company-wide
    const sp = scopeParam(scope)
    // the page reads { success, data } like every other appAccess call
    return { success: true, data: await getCloud().appFeatures('GET', userId ? `?user_id=${encodeURIComponent(String(userId))}${sp ? `&scope_branch_id=${encodeURIComponent(sp)}` : ''}` : '') }
  })

  safeHandle(ipcMain, 'appAccess:features:setRole', async (_e, input: { role: string; feature: string; enabled: boolean }) => {
    const { caller } = callerScope('global') // a role switch changes every branch
    if (!input || typeof input.enabled !== 'boolean') throw new Error('enabled must be true or false')
    const out = await getCloud().appFeatures('PUT', '/role', { role: String(input.role), feature: String(input.feature), enabled: input.enabled, updated_by: by(caller) })
    logAudit(getDb(), {
      userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null,
      action: input.enabled ? 'APP_FEATURE_ROLE_RESTORED' : 'APP_FEATURE_ROLE_RESTRICTED', tableName: 'app_features', recordId: `${input.role}:${input.feature}`,
      newValues: { enabled: input.enabled },
    })
    return { success: true, data: out }
  })

  safeHandle(ipcMain, 'appAccess:features:setUser', async (_e, input: { user_id: string; feature: string; restricted: boolean }) => {
    const { caller, scope } = callerScope('features')
    if (!input || !input.user_id || typeof input.restricted !== 'boolean') throw new Error('user_id and restricted are required')
    const sp = scopeParam(scope)
    const out = await getCloud().appFeatures('PUT', '/user', { user_id: String(input.user_id), feature: String(input.feature), restricted: input.restricted, updated_by: by(caller), ...(sp ? { scope_branch_id: sp } : {}) })
    logAudit(getDb(), {
      userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null,
      action: input.restricted ? 'APP_FEATURE_USER_RESTRICTED' : 'APP_FEATURE_USER_RESTORED', tableName: 'app_features', recordId: `${input.user_id}:${input.feature}`,
      newValues: { restricted: input.restricted, ...(scope.global ? {} : { scope_branch_id: scope.branchId }) },
    })
    return { success: true, data: out }
  })

  // NIC for a Smart Buy member who has none on file (added at the counter), so an agent can buy for them. The NIC goes to the
  // cloud once and only its keyed hash is kept there; it is never stored here and never written to the audit log.
  safeHandle(ipcMain, 'appAccess:memberNicStatus', async (_e, customerId: string) => {
    requireAdmin()
    if (!customerId) throw new Error('Customer is required')
    return { success: true, data: await getCloud().memberNicStatus(String(customerId)) }
  })

  safeHandle(ipcMain, 'appAccess:setMemberNic', async (_e, customerId: string, nic: string) => {
    const caller = requireAdmin()
    if (!customerId) throw new Error('Customer is required')
    if (!/^(\d{12}|\d{9}[vVxX])$/.test(String(nic || '').replace(/[\s-]+/g, ''))) throw new Error('Enter a valid NIC: 9 digits and V or X, or 12 digits')
    const data = await getCloud().memberNicSet(String(customerId), String(nic), String(caller.name || caller.email || '') || undefined)
    logAudit(getDb(), {
      userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null,
      action: 'SMARTBUY_NIC_ENTERED', tableName: 'customers', recordId: String(customerId),
    })
    return { success: true, data }
  })

  // ── Staff import (P6c, Super Admin only). The sheet is read here; only name / mobile / NIC / branch / region / position / join date go to the
  // cloud. Pay, bank and address are kept in the local staff_payroll table, are never sent to the window, the cloud or a log. ──
  let pendingImport: { id: string; rows: Array<{ row: number }>; pay: Map<number, PayRecord>; okRows: Set<number> } | null = null

  safeHandle(ipcMain, 'staffImport:pick', async () => {
    callerScope('global')
    const picked = await dialog.showOpenDialog({ title: 'Choose the staff spreadsheet', filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'xls', 'csv'] }], properties: ['openFile'] })
    if (picked.canceled || !picked.filePaths[0]) return { success: false, cancelled: true }
    const wb = XLSX.readFile(picked.filePaths[0], { cellDates: true })
    const ws = wb.Sheets[wb.SheetNames[0]]
    const display = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true, dateNF: 'dd.mm.yyyy' }) as unknown[][]
    const raw = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true }) as unknown[][]
    const parsed = parseStaffSheet(display, raw)
    if (parsed.problems.length && !parsed.rows.length) return { success: false, error: parsed.problems.join('. ') }
    if (parsed.rows.length > 500) return { success: false, error: 'At most 500 staff can be imported at a time' }
    const preview = await getCloud().staffImport<{ rows: Array<Record<string, unknown>>; counts: Record<string, number> }>('preview', { rows: parsed.rows })
    const id = `imp-${Date.now()}`
    pendingImport = { id, rows: parsed.rows, pay: parsed.pay, okRows: new Set(preview.rows.filter(r => r.status === 'ok').map(r => Number(r.row))) }
    return { success: true, data: { batch_id: id, file_name: path.basename(picked.filePaths[0]), blank_rows: parsed.blankRows, header_found: parsed.usedHeader, notes: parsed.problems, counts: preview.counts, rows: preview.rows } }
  })

  safeHandle(ipcMain, 'staffImport:commit', async (_e, batchId: string) => {
    const { caller } = callerScope('global')
    if (!pendingImport || pendingImport.id !== String(batchId)) throw new Error('This import is no longer open. Choose the file again.')
    const batch = pendingImport
    const send = batch.rows.filter(r => batch.okRows.has(r.row))
    if (!send.length) throw new Error('There is nothing valid to import')
    const res = await getCloud().staffImport<{ results: Array<{ row: number; ok: boolean; agent_id?: string; code?: string; level?: string; skipped_reason?: string }>; created: number }>('commit', { rows: send, created_by: by(caller) })
    const db = getDb()
    const put = db.prepare(`INSERT OR REPLACE INTO staff_payroll (agent_id, address, bank, bank_branch, account_no, basic_salary, total_sales, target, completion, allowances, traveling, car_tender, total_salary)
                            VALUES (@agent_id,@address,@bank,@bank_branch,@account_no,@basic_salary,@total_sales,@target,@completion,@allowances,@traveling,@car_tender,@total_salary)`)
    for (const r of res.results) { const p = batch.pay.get(r.row); if (r.ok && r.agent_id && p) put.run({ agent_id: r.agent_id, ...p }) }
    pendingImport = null
    // the audit entry has counts only: no names, numbers or pay
    logAudit(db, { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'STAFF_IMPORT', tableName: 'agents', recordId: null, newValues: { rows: send.length, created: res.created, skipped: send.length - res.created } })
    return { success: true, data: { created: res.created, results: res.results.map(r => ({ row: r.row, ok: r.ok, agent_id: r.agent_id, code: r.code, level: r.level, skipped_reason: r.skipped_reason })) } }
  })

  safeHandle(ipcMain, 'staffImport:discard', () => { callerScope('global'); pendingImport = null; return { success: true } })

  // One office-staff or branch-manager record (Director / AGM / Branch Manager): an agent with no commission, so that person can sign in to the app with the manager layout.
  safeHandle(ipcMain, 'staffImport:addOffice', async (_e, input: Json) => {
    const { caller } = callerScope('global')
    const data = await getCloud().staffImport<Record<string, unknown>>('office', { name: String(input?.name || ''), mobile: String(input?.mobile || ''), nic: String(input?.nic || ''), position: String(input?.position || ''), branch: String(input?.branch || ''), join_date: input?.join_date ? String(input.join_date) : null, created_by: by(caller) })
    logAudit(getDb(), { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'OFFICE_STAFF_CREATED', tableName: 'agents', recordId: String(data.agent_id || ''), newValues: { position: String(input?.position || '') } })
    return { success: true, data }
  })

  // "Send login to all": user id + temporary password by SMS (the cloud SMS service, event staff_invite). No password comes back here.
  safeHandle(ipcMain, 'staffImport:sendLogins', async (_e, input: { agent_ids: string[]; resend?: boolean }) => {
    const { caller, scope } = callerScope('users')
    if (!input || !Array.isArray(input.agent_ids) || !input.agent_ids.length) throw new Error('Choose at least one person')
    const ids = [...new Set(input.agent_ids.map(String))]
    if (!scope.global) {
      const mine = new Set(localCandidates().filter(c => c.kind === 'agent' && inScope(scope, c.branch_id)).map(c => c.agent_id))
      if (ids.some(i => !mine.has(i))) throw new Error('Some of these people are not in your branch')
    }
    const sp = scopeParam(scope)
    const out = await getCloud().staffSendLogins<{ results: Array<{ agent_id: string; result: string; code?: string }>; counts: Record<string, number> }>({ agent_ids: ids, resend: input.resend === true, sent_by: by(caller), ...(sp ? { scope_branch_id: sp } : {}) })
    logAudit(getDb(), { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'STAFF_LOGINS_SENT', tableName: 'app_users', recordId: null, newValues: { asked: ids.length, ...out.counts, ...(sp ? { scope_branch_id: sp } : {}) } })
    return { success: true, data: out }
  })

  safeHandle(ipcMain, 'appAccess:resetRequests', async (_e, filters: Json = {}) => {
    const { scope } = callerScope('users')
    const where = filters.all ? '' : `WHERE status='pending'`
    let rows = getDb().prepare(`SELECT id, user_id, name, phone, status, requested_at, resolved_at, resolved_by
      FROM app_password_reset_requests ${where} ORDER BY requested_at DESC LIMIT 200`).all() as Array<{ user_id: string }>
    if (!scope.global) { const mine = new Set((await fetchAppUsers(scope.branchId)).map(u => u.user_id)); rows = rows.filter(r => mine.has(r.user_id)) }
    return { success: true, data: rows }
  })

  // Re-send temp password for a reset request: the invite endpoint issues a new temp password and
  // resolves the pending request; we return an opaque dispatch id for the click-to-chat step.
  safeHandle(ipcMain, 'appAccess:resendTempPassword', async (_e, requestId: string) => {
    const { scope } = callerScope('users')
    const req = getDb().prepare(`SELECT id, user_id, phone FROM app_password_reset_requests WHERE id=?`).get(String(requestId)) as
      { id: string; user_id: string; phone: string | null } | undefined
    if (!req) throw new Error('Reset request not found')
    const users = await fetchAppUsers(scopeParam(scope))
    const user = users.find(u => u.user_id === req.user_id)
    if (!user) throw new Error('App account not found in the cloud')
    if (user.status === 'disabled') throw new Error('This account is disabled. Enable it first.')
    const cands = localCandidates()
    const cand = user.agent_code
      ? cands.find(c => c.kind === 'agent' && String(c.code).toUpperCase() === user.agent_code!.toUpperCase())
      : cands.find(c => c.kind !== 'agent' && normalizePhone(c.phone) && normalizePhone(c.phone) === normalizePhone(user.phone))
    if (!cand) throw new Error('No matching customer or agent found on this POS for that account')
    const [result] = await runInvite([cand.agent_id ? { agent_id: cand.agent_id } : { customer_id: cand.customer_id }], scopeParam(scope))
    if (!result?.ok) return { success: false, error: 'Could not prepare the message (' + (result?.skipped_reason || 'unknown') + ')' }
    return { success: true, data: result }
  })
}
