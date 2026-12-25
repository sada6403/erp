// P6c addition: edit an existing staff (agent) record from the POS admin. Pay / bank / target are NOT handled here: the POS keeps them in its own
// local table and they never reach the cloud. What can change here: name, mobile, branch, region, level and reports-to.
// A delegated branch admin (scope_branch_id) can edit only people of their own branch, cannot move anyone to another branch and can only set the
// Field Officer level. Every change writes an audit row listing which fields changed; mobile numbers and NICs are never written to it.
import type { AppCompany } from './context'
import { fail, optStr } from './http'
import { normalizePhone } from './security'
import { LEVELS, LEVEL_KEYS, adminAssign, loadOrg, descendantsOf, writeAudit, type LevelKey } from './staffLib'
import { assertAgentInBranch, scopeBranchOf } from './staffImportLib'
import { cleanName } from './staffImportMap'

type Row = Record<string, unknown>
export const EDIT_FIELDS = ['agent_id', 'name', 'phone', 'branch_id', 'region_id', 'level_key', 'reports_to_staff_id', 'scope_branch_id', 'actor'] as const

const POSITION_FOR: Partial<Record<LevelKey, string>> = { director: 'Director', agm: 'AGM', manager: 'Manager', zonal_manager: 'Zonal Manager', regional_manager: 'Regional Manager', branch_manager: 'Manager', field_officer: 'Field Officer' }

export type EditedAgent = { id: string; code: string | null; name: string; phone: string | null; branch_id: string | null; region_id: string | null; position: string | null; level: string | null; reports_to: string | null }

export async function editStaff(company: AppCompany, body: Record<string, unknown>): Promise<{ agent: EditedAgent; changed: string[] }> {
  const tp = company.tp
  const agentId = optStr(body.agent_id, 'agent_id', 191) ?? fail(400, 'VALIDATION', 'agent_id is required')
  const scope = scopeBranchOf(body.scope_branch_id)
  const actor = optStr(body.actor, 'actor', 100)
  await assertAgentInBranch(company, scope, agentId)
  const cur = (await tp.query<Row>(`SELECT id, code, name, phone, branch_id, region_id, position FROM agents WHERE id = ?`, [agentId])).rows[0]
  if (!cur) fail(404, 'NOT_FOUND', 'Not found')
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k)
  const before = { name: String(cur.name), branch_id: cur.branch_id ? String(cur.branch_id) : null, region_id: cur.region_id ? String(cur.region_id) : null, position: cur.position ? String(cur.position) : null }
  const sets: string[] = []; const vals: unknown[] = []
  const changed: string[] = []

  if (has('name')) {
    const name = cleanName(body.name)
    if (!name) fail(400, 'VALIDATION', 'Enter a name')
    if (name !== before.name) { sets.push('name = ?'); vals.push(name); changed.push('name') }
  }
  let newPhone: string | null = null
  if (has('phone')) {
    const p = normalizePhone(String(body.phone ?? ''))
    if (!p) fail(400, 'VALIDATION', 'Enter a valid mobile number')
    const sameAsNow = cur.phone && normalizePhone(String(cur.phone)) === p
    if (!sameAsNow) {
      const used = await tp.query(`SELECT 1 FROM app_users WHERE phone = ? AND deleted_at IS NULL AND (agent_id IS NULL OR agent_id <> ?) LIMIT 1`, [p, agentId])
      const other = await tp.query(`SELECT 1 FROM agents WHERE id <> ? AND phone IS NOT NULL AND phone <> '' AND RIGHT(REPLACE(REPLACE(phone,' ',''),'-',''),9) = ? LIMIT 1`, [agentId, p.slice(-9)])
      if (used.rows.length || other.rows.length) fail(409, 'CONFLICT', 'This mobile number is already used by someone else')
      sets.push('phone = ?'); vals.push(p); newPhone = p; changed.push('phone')
    }
  }
  let branchId = before.branch_id
  if (has('branch_id')) {
    const b = optStr(body.branch_id, 'branch_id', 191)
    if (scope && b !== scope) fail(403, 'FORBIDDEN', 'A branch admin cannot move someone to another branch')
    if (b) { if (!(await tp.query(`SELECT 1 FROM branches WHERE id = ? LIMIT 1`, [b])).rows.length) fail(400, 'VALIDATION', 'Unknown branch') }
    if (b !== before.branch_id) { sets.push('branch_id = ?'); vals.push(b); branchId = b; changed.push('branch') }
  }
  if (has('region_id')) {
    const r = optStr(body.region_id, 'region_id', 191)
    if (r) { if (!(await tp.query(`SELECT 1 FROM regions WHERE id = ? LIMIT 1`, [r])).rows.length) fail(400, 'VALIDATION', 'Unknown region') }
    if (r !== before.region_id) { sets.push('region_id = ?'); vals.push(r); changed.push('region') }
  }

  // level / reports-to
  const org = await loadOrg(company)
  const mine = org.byStaff.get(agentId)
  let level: LevelKey | null = mine?.level ?? null
  let reportsTo: string | null = mine?.reportsTo ?? null
  let reassign = false
  if (has('level_key')) {
    const lk = String(body.level_key ?? '')
    if (!(LEVEL_KEYS as string[]).includes(lk)) fail(400, 'VALIDATION', 'Unknown level')
    if (scope && (lk !== 'field_officer' || (mine && mine.level !== 'field_officer'))) fail(403, 'FORBIDDEN', 'A branch admin can only set the Field Officer level, and cannot change a manager')
    if (lk !== level) { level = lk as LevelKey; reassign = true; changed.push('level') }
  }
  if (has('reports_to_staff_id')) {
    const rt = optStr(body.reports_to_staff_id, 'reports_to_staff_id', 191)
    if (scope && mine && mine.level !== 'field_officer') fail(403, 'FORBIDDEN', 'A branch admin cannot change a manager')
    if (rt) await assertAgentInBranch(company, scope, rt)
    if (rt !== reportsTo) { reportsTo = rt; reassign = true; changed.push('reports_to') }
  }
  // a branch manager's scope is their branch: moving them moves the scope too
  if (level === 'branch_manager' && changed.includes('branch') && !reassign) reassign = true
  if (reassign) {
    if (!level) fail(400, 'VALIDATION', 'Choose a level')
    if (level === 'director') reportsTo = null
    else if (!reportsTo) fail(400, 'VALIDATION', 'Choose who this person reports to')
    if (reportsTo && (reportsTo === agentId || descendantsOf(org, agentId).includes(reportsTo))) fail(400, 'VALIDATION', 'That would create a loop')
    if (level === 'branch_manager' && !branchId) fail(400, 'VALIDATION', 'A branch manager needs a branch')
    if (reportsTo) {
      const boss = org.byStaff.get(reportsTo)
      if (!boss) fail(400, 'VALIDATION', 'The manager is not on the hierarchy')
      if (boss.rank >= LEVELS[level]) fail(400, 'VALIDATION', 'A person must report to a higher level')
    }
  }

  // all checks passed: write
  if (sets.length) await tp.query(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`, [...vals, agentId])
  if (level && POSITION_FOR[level] && changed.includes('level')) {
    await tp.query(`UPDATE agents SET position = ? WHERE id = ?`, [POSITION_FOR[level], agentId])
  }
  if (reassign && level) {
    const scopeType = level === 'director' || level === 'agm' ? 'company' : level === 'branch_manager' ? 'branch' : level === 'field_officer' ? 'self' : 'company'
    await adminAssign(company, actor, { staff_id: agentId, level_key: level, ...(reportsTo ? { reports_to_staff_id: reportsTo } : {}), scope_type: scopeType, ...(level === 'branch_manager' && branchId ? { scope_id: branchId } : {}) })
  }
  if (newPhone) {
    // the mobile number is the login: the app account follows it and old sessions end
    await tp.query(`UPDATE app_users SET phone = ? WHERE agent_id = ? AND deleted_at IS NULL`, [newPhone, agentId])
    await tp.query(`UPDATE app_refresh_tokens SET revoked_at = NOW() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM app_users WHERE agent_id = ?)`, [agentId]).catch(() => undefined)
  }
  const after = (await tp.query<Row>(`SELECT id, code, name, phone, branch_id, region_id, position FROM agents WHERE id = ?`, [agentId])).rows[0]
  if (changed.length) {
    await writeAudit(company, actor, 'staff_edited', 'agents', agentId,
      { name: before.name, branch_id: before.branch_id, region_id: before.region_id, position: before.position, level: mine?.level ?? null, reports_to: mine?.reportsTo ?? null },
      { changed, name: String(after.name), branch_id: after.branch_id ? String(after.branch_id) : null, region_id: after.region_id ? String(after.region_id) : null, position: after.position ? String(after.position) : null, level, reports_to: reportsTo, phone_changed: changed.includes('phone'), ...(scope ? { scope_branch_id: scope } : {}) })
  }
  return {
    changed,
    agent: { id: agentId, code: after.code ? String(after.code) : null, name: String(after.name), phone: after.phone ? String(after.phone) : null, branch_id: after.branch_id ? String(after.branch_id) : null,
      region_id: after.region_id ? String(after.region_id) : null, position: after.position ? String(after.position) : null, level, reports_to: reportsTo },
  }
}
