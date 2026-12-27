// P6c: bulk staff import (preview + commit), the office-staff record, and the branch-scope guard for delegated admins.
// The sheet's salary / bank / target columns never reach this file: the POS keeps them in its own payroll table. What arrives is
// name, mobile, NIC, branch, region, position and join date. The NIC is turned into a keyed hash and the number is not kept or logged.
import { randomUUID } from 'crypto'
import type { AppCompany } from './context'
import { fail, reqStr } from './http'
import { canonicalNic, nicHmac } from './nicVerify'
import { generateTempPassword, hashPassword, normalizePhone } from './security'
import { sendSms } from '../sms/smsService'
import { LEVELS, loadOrg, writeAudit, type LevelKey } from './staffLib'
import { kindOfLevel, levelForPosition, parseJoinDate, cleanName, clean, pickBoss, type BossCandidate, type StaffKind, type StaffLevelKey } from './staffImportMap'

type Row = Record<string, unknown>
export type ImportRowIn = { row?: number; no?: number | null; join_date?: string | null; name?: string; region?: string | null; branch?: string; position?: string; nic?: string; mobile?: string }
export type PreviewStatus = 'ok' | 'duplicate' | 'error'
export type PreviewRow = {
  row: number; no: number | null; status: PreviewStatus; problems: string[]; warnings: string[]
  name: string; mobile: string | null; branch_id: string | null; branch_name: string | null; region_name: string | null; region_exists: boolean
  position: string; level: StaffLevelKey | null; kind: StaffKind | null; join_date: string | null; reports_to_row: number | null; reports_to_name: string | null
}
const MAX_ROWS = 500
const ROW_KEYS = new Set(['row', 'no', 'join_date', 'name', 'region', 'branch', 'position', 'nic', 'mobile'])
/** Salary, bank, target and address columns must never be sent here: a row with any other field is refused whole. */
function checkRows(input: unknown): ImportRowIn[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_ROWS) fail(400, 'VALIDATION', `rows must have 1-${MAX_ROWS} entries`)
  for (const r of input) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail(400, 'VALIDATION', 'each row must be an object')
    const extra = Object.keys(r).filter(k => !ROW_KEYS.has(k))
    if (extra.length) fail(400, 'VALIDATION', `Unexpected field on a row: ${extra.slice(0, 3).join(', ')}. Pay, bank and address details are not sent to the cloud.`)
  }
  return input as ImportRowIn[]
}
const norm = (s: unknown) => clean(s).toLowerCase()

export async function branchOfAgent(company: AppCompany, agentId: string): Promise<string | null> {
  const r = await company.tp.query<Row>(`SELECT branch_id FROM agents WHERE id = ?`, [agentId])
  return r.rows[0]?.branch_id ? String(r.rows[0].branch_id) : null
}

/** The branch an app account belongs to: its agent's branch, else its customer's. */
export async function branchOfAppUser(company: AppCompany, userId: string): Promise<{ found: boolean; branchId: string | null }> {
  const u = await company.tp.query<Row>(`SELECT agent_id, customer_id FROM app_users WHERE id = ? AND deleted_at IS NULL`, [userId])
  const row = u.rows[0]
  if (!row) return { found: false, branchId: null }
  if (row.agent_id) return { found: true, branchId: await branchOfAgent(company, String(row.agent_id)) }
  if (row.customer_id) {
    const c = await company.tp.query<Row>(`SELECT branch_id FROM customers WHERE id = ?`, [String(row.customer_id)])
    return { found: true, branchId: c.rows[0]?.branch_id ? String(c.rows[0].branch_id) : null }
  }
  return { found: true, branchId: null }
}

/** `scope_branch_id` is sent by the POS for a branch-scoped (delegated) admin. A person outside that branch answers 404, like the app's own scope rule. */
export function scopeBranchOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  return reqStr(v, 'scope_branch_id', 1, 191)
}
export async function assertUserInBranch(company: AppCompany, scopeBranch: string | null, userId: string): Promise<void> {
  if (!scopeBranch) return
  const b = await branchOfAppUser(company, userId)
  if (!b.found || b.branchId !== scopeBranch) fail(404, 'NOT_FOUND', 'Not found')
}
export async function assertAgentInBranch(company: AppCompany, scopeBranch: string | null, agentId: string): Promise<void> {
  if (!scopeBranch) return
  if ((await branchOfAgent(company, agentId)) !== scopeBranch) fail(404, 'NOT_FOUND', 'Not found')
}
export async function assertCustomerInBranch(company: AppCompany, scopeBranch: string | null, customerId: string): Promise<void> {
  if (!scopeBranch) return
  const c = await company.tp.query<Row>(`SELECT branch_id FROM customers WHERE id = ?`, [customerId])
  if (!c.rows[0] || String(c.rows[0].branch_id ?? '') !== scopeBranch) fail(404, 'NOT_FOUND', 'Not found')
}

export async function isOfficeStaffUser(db: { query: (sql: string, v?: unknown[]) => Promise<{ rows: unknown[] }> }, userId: string): Promise<boolean> {
  try {
    const r = await db.query(`SELECT 1 FROM app_users u JOIN staff_profiles p ON p.agent_id = u.agent_id WHERE u.id = ? AND p.kind = 'office' LIMIT 1`, [userId])
    return r.rows.length > 0
  } catch { return false } // tables not there yet: nobody is office staff
}

type Plan = { prows: PreviewRow[]; ctx: Ctx }
type Ctx = {
  branches: { id: string; name: string; code: string | null }[]
  regions: { id: string; name: string; zone_id: string | null }[]
  cands: BossCandidate[]
  names: Map<string, string>
}

async function loadCtx(company: AppCompany): Promise<Ctx> {
  const tp = company.tp
  const branches = (await tp.query<Row>(`SELECT id, name, code FROM branches WHERE COALESCE(is_active,1) = 1`)).rows.map(r => ({ id: String(r.id), name: String(r.name), code: r.code ? String(r.code) : null }))
  const regions = (await tp.query<Row>(`SELECT id, name, zone_id FROM regions`).catch(() => ({ rows: [] as Row[] }))).rows.map(r => ({ id: String(r.id), name: String(r.name), zone_id: r.zone_id ? String(r.zone_id) : null }))
  const org = await loadOrg(company)
  const cands: BossCandidate[] = [...org.byStaff.values()].map(a => ({ staffId: a.staffId, level: a.level as StaffLevelKey, scopeId: a.scopeId }))
  const ag = (await tp.query<Row>(`SELECT id, name FROM agents`)).rows
  return { branches, regions, cands, names: new Map(ag.map(r => [String(r.id), String(r.name)])) }
}

/** Existing people that this row would duplicate: same mobile (app account or agent) or same NIC (keyed hash, or an agent's NIC on file). */
async function findDuplicates(company: AppCompany, mobile: string | null, nicCanon: string | null): Promise<string[]> {
  const tp = company.tp, out: string[] = []
  if (mobile) {
    if ((await tp.query(`SELECT 1 FROM app_users WHERE phone = ? AND deleted_at IS NULL LIMIT 1`, [mobile])).rows.length) out.push('An app account already uses this mobile number')
    const ag = await tp.query<Row>(`SELECT phone FROM agents WHERE phone IS NOT NULL AND phone <> '' AND RIGHT(REPLACE(REPLACE(phone,' ',''),'-',''),9) = ? LIMIT 1`, [mobile.slice(-9)])
    if (ag.rows.length) out.push('A staff record already uses this mobile number')
  }
  if (nicCanon) {
    const h = nicHmac(nicCanon)
    if ((await tp.query(`SELECT 1 FROM staff_profiles WHERE nic_hmac = ? LIMIT 1`, [h]).catch(() => ({ rows: [] }))).rows.length) out.push('This NIC is already on file for another staff member')
    const old = await tp.query<Row>(`SELECT nic FROM agents WHERE nic IS NOT NULL AND TRIM(nic) <> ''`)
    if (old.rows.some(r => canonicalNic(r.nic) === nicCanon)) out.push('This NIC is already on file for another staff record')
  }
  return out
}

export async function previewImport(company: AppCompany, input: unknown): Promise<{ rows: PreviewRow[]; counts: { ok: number; duplicate: number; error: number } }> {
  const { prows } = await plan(company, checkRows(input))
  const counts = { ok: 0, duplicate: 0, error: 0 }
  for (const r of prows) counts[r.status]++
  return { rows: prows, counts }
}

async function plan(company: AppCompany, input: ImportRowIn[]): Promise<Plan> {
  const ctx = await loadCtx(company)
  const prows: PreviewRow[] = []
  const seenMobile = new Map<string, number>(), seenNic = new Map<string, number>()
  // people created by earlier rows of this same file count as bosses for the later ones
  const cands = [...ctx.cands]
  const order = input.map((r, i) => ({ r, i, level: levelForPosition(r?.position) }))
  // Directors / AGMs / managers first so their staff can report to them; the sheet order is kept for display.
  const rank = (l: StaffLevelKey | null) => (l ? LEVELS[l as LevelKey] : 99)
  const planned = new Map<string, { row: number; name: string }>()
  for (const { r, i, level } of [...order].sort((a, b) => rank(a.level) - rank(b.level) || a.i - b.i)) {
    const problems: string[] = [], warnings: string[] = []
    const name = cleanName(r?.name)
    if (!name) problems.push('Name is missing')
    const mobile = r?.mobile ? normalizePhone(String(r.mobile)) : null
    if (!mobile) problems.push('Mobile number is missing or not a valid Sri Lankan mobile')
    const nicCanon = r?.nic ? canonicalNic(r.nic) : null
    if (!nicCanon) problems.push('NIC is missing or not a valid Sri Lankan NIC')
    if (!level) problems.push(`Position "${clean(r?.position)}" is not one of Manager, Field Officer, Director, AGM`)
    const joinDate = r?.join_date ? parseJoinDate(r.join_date) : null
    if (r?.join_date && !joinDate) problems.push('Join date is not a valid date')
    const kind = level ? kindOfLevel(level) : null
    const br = ctx.branches.find(b => norm(b.name) === norm(r?.branch) || (b.code && norm(b.code) === norm(r?.branch)))
    // The company-wide levels (Director / AGM) do not belong to a branch.
    if (!br && !(kind === 'office' && !clean(r?.branch))) problems.push(r?.branch ? `Branch "${clean(r.branch)}" was not found` : 'Branch is missing')
    const reg = clean(r?.region) ? ctx.regions.find(x => norm(x.name) === norm(r?.region)) : undefined
    const dup: string[] = []
    if (mobile) { const at = seenMobile.get(mobile); if (at !== undefined) dup.push(`The same mobile number is on row ${at}`); else seenMobile.set(mobile, Number(r?.row ?? i + 1)) }
    if (nicCanon) { const at = seenNic.get(nicCanon); if (at !== undefined) dup.push(`The same NIC is on row ${at}`); else seenNic.set(nicCanon, Number(r?.row ?? i + 1)) }
    if (!problems.length) dup.push(...await findDuplicates(company, mobile, nicCanon))
    let bossId: string | null = null
    if (level && !problems.length && !dup.length) {
      bossId = pickBoss(level, { branchId: br?.id ?? null, regionId: reg?.id ?? null, zoneId: reg?.zone_id ?? null }, cands)
      if (!bossId && level !== 'director') warnings.push('Nobody above this person exists yet, so they start at the top of their team')
      const id = `planned:${i}`; planned.set(id, { row: Number(r?.row ?? i + 1), name })
      if (level === 'branch_manager') cands.push({ staffId: id, level, scopeId: br?.id ?? null })
      else if (level === 'director' || level === 'agm') cands.push({ staffId: id, level, scopeId: null })
    }
    if (clean(r?.region) && !reg) warnings.push(`Region "${clean(r?.region)}" does not exist and will be created`)
    prows[i] = {
      row: Number(r?.row ?? i + 1), no: r?.no === undefined || r?.no === null ? null : Number(r.no), status: problems.length ? 'error' : dup.length ? 'duplicate' : 'ok',
      problems: [...problems, ...dup], warnings, name, mobile, branch_id: br?.id ?? null, branch_name: br?.name ?? null,
      region_name: clean(r?.region) || null, region_exists: Boolean(reg), position: clean(r?.position), level, kind, join_date: joinDate,
      reports_to_row: bossId && planned.has(bossId) ? planned.get(bossId)!.row : null, reports_to_name: bossId ? (planned.get(bossId)?.name ?? ctx.names.get(bossId) ?? null) : null,
    }
  }
  return { prows, ctx }
}

type CommitOut = { row: number; ok: boolean; agent_id?: string; code?: string; level?: string; kind?: string; skipped_reason?: string }

/** Creates the agent record, the staff profile (NIC hash) and the hierarchy position for every row that is still valid and not a duplicate. */
export async function commitImport(company: AppCompany, actor: string | null, input: unknown, opts: { source?: string } = {}) {
  const rows = checkRows(input)
  const tp = company.tp
  const results: CommitOut[] = []
  const created = new Map<number, string>() // input index -> agent id (bosses are created first)
  // validate everything again on the server: the preview the admin saw is never trusted
  const order = rows.map((r, i) => ({ r, i, level: levelForPosition(r?.position) })).sort((a, b) => (a.level ? LEVELS[a.level as LevelKey] : 99) - (b.level ? LEVELS[b.level as LevelKey] : 99) || a.i - b.i)
  const ctx = await loadCtx(company)
  const cands = [...ctx.cands]
  const seenMobile = new Set<string>(), seenNic = new Set<string>()
  const out: CommitOut[] = new Array(rows.length)
  for (const { r, i, level } of order) {
    const rowNo = Number(r?.row ?? i + 1)
    const name = cleanName(r?.name), mobile = r?.mobile ? normalizePhone(String(r.mobile)) : null, nicCanon = r?.nic ? canonicalNic(r.nic) : null
    const kind = level ? kindOfLevel(level) : null
    const br = ctx.branches.find(b => norm(b.name) === norm(r?.branch) || (b.code && norm(b.code) === norm(r?.branch)))
    const joinDate = r?.join_date ? parseJoinDate(r.join_date) : null
    if (!name || !mobile || !nicCanon || !level || (r?.join_date && !joinDate) || (!br && !(kind === 'office' && !clean(r?.branch)))) { out[i] = { row: rowNo, ok: false, skipped_reason: 'INVALID' }; continue }
    if (seenMobile.has(mobile) || seenNic.has(nicCanon) || (await findDuplicates(company, mobile, nicCanon)).length) { out[i] = { row: rowNo, ok: false, skipped_reason: 'DUPLICATE' }; continue }
    seenMobile.add(mobile); seenNic.add(nicCanon)
    // region: use it, or create it
    let reg = clean(r?.region) ? ctx.regions.find(x => norm(x.name) === norm(r?.region)) : undefined
    if (!reg && clean(r?.region)) {
      const rid = randomUUID()
      await tp.query(`INSERT INTO regions (id, name, is_active) VALUES (?,?,1)`, [rid, clean(r.region)])
      reg = { id: rid, name: clean(r.region), zone_id: null }; ctx.regions.push(reg)
    }
    const agentId = randomUUID()
    const code = await nextCode(company, br?.code ?? br?.name ?? 'STAFF', Number(r?.no) || null)
    const bossId = level === 'director' ? null : pickBoss(level, { branchId: br?.id ?? null, regionId: reg?.id ?? null, zoneId: reg?.zone_id ?? null }, cands)
    await tp.query(
      `INSERT INTO agents (id, code, name, phone, branch_id, default_commission_pct, monthly_target, status, position, region_id, appointment_date, notes)
       VALUES (?,?,?,?,?,0,0,'active',?,?,?,?)`,
      [agentId, code, name, mobile, br?.id ?? null, clean(r?.position), reg?.id ?? null, joinDate, kind === 'office' ? 'Office staff (no commission)' : null])
    await tp.query(`INSERT INTO staff_profiles (agent_id, kind, nic_hmac, join_date, source_no, created_by) VALUES (?,?,?,?,?,?)`,
      [agentId, kind, nicHmac(nicCanon), joinDate, r?.no ? Number(r.no) : null, actor])
    const scopeType = level === 'director' || level === 'agm' ? 'company' : level === 'branch_manager' ? 'branch' : 'self'
    const aId = randomUUID()
    await tp.query(`INSERT INTO staff_assignments (id, staff_id, level_key, scope_type, scope_id, reports_to_staff_id) VALUES (?,?,?,?,?,?)`,
      [aId, agentId, level, scopeType, level === 'branch_manager' ? br?.id ?? null : null, bossId])
    if (level === 'branch_manager') cands.push({ staffId: agentId, level, scopeId: br?.id ?? null })
    else if (level === 'director' || level === 'agm') cands.push({ staffId: agentId, level, scopeId: null })
    created.set(i, agentId)
    // no NIC, no mobile, no salary in the audit row
    await writeAudit(company, actor, opts.source === 'office' ? 'office_staff_created' : 'staff_import_row', 'agents', agentId, null, { code, level, kind, branch_id: br?.id ?? null, reports_to: bossId })
    out[i] = { row: rowNo, ok: true, agent_id: agentId, code, level, kind: kind ?? undefined }
  }
  for (const o of out) results.push(o)
  await writeAudit(company, actor, 'staff_import_committed', 'agents', randomUUID(), null, { rows: rows.length, created: results.filter(x => x.ok).length, skipped: results.filter(x => !x.ok).length })
  return { results, created: results.filter(x => x.ok).length }
}

/** `<branch code>-<sheet no>` (e.g. JAF-02); if taken, the next free number. */
async function nextCode(company: AppCompany, branchCode: string, no: number | null): Promise<string> {
  const base = branchCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) || 'STAFF'
  let n = no && no > 0 ? no : 1
  for (let guard = 0; guard < 500; guard++, n++) {
    const code = `${base}-${String(n).padStart(2, '0')}`
    const hit = await company.tp.query(`SELECT 1 FROM agents WHERE UPPER(TRIM(code)) = ? LIMIT 1`, [code])
    if (!hit.rows.length) return code
  }
  fail(500, 'INTERNAL', 'Could not allocate a staff code')
}

// ── bulk login send (staff_invite SMS) ────────────────────────────────────────────────────────────
const TEMP_DAYS = 7
export type LoginSendResult = { agent_id: string; ok: boolean; code?: string; result: 'sent' | 'already_sent' | 'already_active' | 'no_valid_phone' | 'sms_off' | 'blocked' | 'not_found' | 'error' }

/**
 * For each staff member: a user id (their staff code) and a temporary password, texted by the SMS service (event staff_invite,
 * a transactional one, so opt-out does not apply). The password is saved only AFTER the text is queued, so a switched-off gateway
 * or a duplicate never changes anybody's password. It is never logged: the SMS log keeps the number masked and wipes the text once
 * it is sent. First login forces a new password. Asking again for someone already texted (and not yet logged in) sends nothing,
 * unless `resend` is set; someone who already works in the app is never touched.
 */
export async function sendStaffLogins(company: AppCompany, actor: string | null, agentIds: string[], opts: { resend?: boolean; scopeBranch?: string | null } = {}): Promise<{ results: LoginSendResult[]; counts: Record<string, number> }> {
  if (!agentIds.length || agentIds.length > 200) fail(400, 'VALIDATION', 'agent_ids must have 1-200 entries')
  const tp = company.tp
  const results: LoginSendResult[] = []
  const minute = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
  for (const agentId of [...new Set(agentIds)]) {
    const push = (result: LoginSendResult['result'], extra: Partial<LoginSendResult> = {}) => results.push({ agent_id: agentId, ok: result === 'sent', result, ...extra })
    try {
      if (opts.scopeBranch && (await branchOfAgent(company, agentId)) !== opts.scopeBranch) { push('not_found'); continue }
      const a = (await tp.query<Row>(`SELECT id, code, name, phone FROM agents WHERE id = ? AND COALESCE(status,'active') = 'active'`, [agentId])).rows[0]
      if (!a) { push('not_found'); continue }
      const phone = a.phone ? normalizePhone(String(a.phone)) : null
      if (!phone) { push('no_valid_phone', { code: String(a.code) }); continue }
      const ex = (await tp.query<Row>(`SELECT id, roles, must_change_password, last_login_at FROM app_users WHERE (agent_id = ? OR phone = ?) AND deleted_at IS NULL ORDER BY (agent_id = ?) DESC LIMIT 1`, [agentId, phone, agentId])).rows[0]
      if (ex && Number(ex.must_change_password) === 0 && ex.last_login_at) { push('already_active', { code: String(a.code) }); continue }
      const key = opts.resend ? `a:${agentId}:r:${minute}` : `a:${agentId}`
      if (!opts.resend) {
        const prev = await tp.query(`SELECT 1 FROM sms_log WHERE event_key = 'staff_invite' AND dedupe_key = ? AND status IN ('queued','sending','sent') LIMIT 1`, [`staff_invite:${key}`])
        if (prev.rows.length) { push('already_sent', { code: String(a.code) }); continue }
      }
      const temp = generateTempPassword()
      const sent = await sendSms(tp, { event: 'staff_invite', phone, vars: { id: String(a.code), password: temp }, key, userId: ex ? String(ex.id) : null })
      if (sent === 'duplicate') { push('already_sent', { code: String(a.code) }); continue }
      if (sent === 'gateway_off' || sent === 'event_off') { push('sms_off', { code: String(a.code) }); continue }
      if (sent === 'suppressed') { push('blocked', { code: String(a.code) }); continue }
      if (sent !== 'queued') { push('no_valid_phone', { code: String(a.code) }); continue }
      const hash = await hashPassword(temp)
      try {
        if (ex) {
          const merged = Array.from(new Set([...(JSON.parse(String(ex.roles || '[]')) as string[]), 'agent']))
          await tp.query(`UPDATE app_users SET name = ?, password_hash = ?, must_change_password = 1, temp_password_expires_at = DATE_ADD(NOW(), INTERVAL ${TEMP_DAYS} DAY), roles = ?, agent_id = ?, status = 'active', failed_logins = 0, locked_until = NULL WHERE id = ?`,
            [String(a.name), hash, JSON.stringify(merged), agentId, String(ex.id)])
          await tp.query(`UPDATE app_refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL`, [String(ex.id)]).catch(() => undefined)
        } else {
          await tp.query(`INSERT INTO app_users (id, phone, name, password_hash, must_change_password, temp_password_expires_at, agent_id, roles, status, created_by_source)
                          VALUES (?,?,?,?,1,DATE_ADD(NOW(), INTERVAL ${TEMP_DAYS} DAY),?,?,'active','invite')`, [randomUUID(), phone, String(a.name), hash, agentId, JSON.stringify(['agent'])])
        }
      } catch (e) {
        // the text is queued with a password that was not saved: stop it before it goes out
        await tp.query(`UPDATE sms_log SET status = 'failed', to_enc = NULL, body_enc = NULL, last_error = 'login not saved' WHERE dedupe_key = ? AND status = 'queued'`, [`staff_invite:${key}`]).catch(() => undefined)
        throw e
      }
      await writeAudit(company, actor, 'staff_login_sent', 'agents', agentId, null, { code: String(a.code), resend: Boolean(opts.resend) }) // never the password
      push('sent', { code: String(a.code) })
    } catch (e) {
      console.error('[staff-invite] failed for one person:', (e as Error).message?.slice(0, 120))
      push('error')
    }
  }
  const counts: Record<string, number> = {}
  for (const r of results) counts[r.result] = (counts[r.result] ?? 0) + 1
  await writeAudit(company, actor, 'staff_logins_batch', 'agents', randomUUID(), null, { asked: agentIds.length, ...counts })
  return { results, counts }
}
