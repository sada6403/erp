// P7 (POS admin): staff & sales dashboard / reports, and editing one staff record. Reports come from the cloud (which applies the scope again from
// `scope_branch_id`); exports are built here in the main process and written where the user chooses. Pay / bank / target of a person stay in the local
// staff_payroll table: they are saved here, never sent to the cloud and never written to a log (the audit entry lists field NAMES only).
import { BrowserWindow, app, dialog, type IpcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import { getDb } from '../database'
import { createCompanyStore } from '../services/companyWorkspace'
import { CloudApi } from '../services/cloudApi'
import { logAudit } from '../services/auditLog'
import { safeHandle } from './ipcHandler'
import { decryptSecret } from './settings'
import { appScopeFor, can, canManagePay, inScope, scopeParam, type AppScope } from '../services/appScope'
import { buildReportHtml, buildWorkbook, type RegistrationLine, type StaffReportData } from '../services/staffReportExport'
import { cleanPayEdit, PAY_FIELDS, type PayEdit } from '../services/staffPay'

const store = createCompanyStore()
type Json = Record<string, unknown>

const authUser = (): Json => (store.get('auth_user') as Json | undefined) || {}
function scopeFor(ability: 'users' | 'reports'): { caller: Json; scope: AppScope } {
  const caller = authUser()
  const perms = ((caller.role as Json)?.permissions as Json) || (caller.permissions as Json) || {}
  const scope = appScopeFor(perms, (caller.branch_id as string) || null)
  if (!caller.id || !scope || !can(scope, ability)) throw new Error(ability === 'reports' ? 'You do not have permission to view the staff dashboard' : 'You do not have permission to edit staff')
  return { caller, scope }
}
const by = (c: Json) => String(c.full_name || c.name || c.email || c.id || '')
function getCloud(): CloudApi {
  const s = (store.get('app_settings') as Json) || {}
  const baseUrl = String(s.cloud_api_url || '').trim()
  const apiKey = decryptSecret(s.cloud_api_key).trim()
  if (!baseUrl || !apiKey) throw new Error('This device is not connected to the cloud (Settings > Cloud Sync)')
  return new CloudApi({ baseUrl, apiKey, deviceId: (store.get('device_id') as string | undefined) ?? null })
}
async function loadReport(input: Json, scope: AppScope): Promise<StaffReportData> {
  const sp = scopeParam(scope)
  const rep = await getCloud().staffReport<StaffReportData>({
    range: input?.range ? String(input.range) : undefined, from: input?.from ? String(input.from) : undefined, to: input?.to ? String(input.to) : undefined,
    group_by: input?.group_by ? String(input.group_by) : undefined, scope_branch_id: sp,
  })
  return rep
}
async function loadRegistrations(input: Json, scope: AppScope): Promise<RegistrationLine[]> {
  const r = await getCloud().staffRegistrations<{ items: RegistrationLine[] }>({
    range: input?.range ? String(input.range) : undefined, from: input?.from ? String(input.from) : undefined, to: input?.to ? String(input.to) : undefined, scope_branch_id: scopeParam(scope),
  })
  return r.items ?? []
}
const stamp = (rep: StaffReportData) => `staff-report-${rep.range.from_day}${rep.range.from_day === rep.range.to_day ? '' : `_to_${rep.range.to_day}`}`

export function registerStaffReportHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'staffReport:get', async (_e, input: Json) => {
    const { scope } = scopeFor('reports')
    return { success: true, data: { ...(await loadReport(input || {}, scope)), can_edit: can(scope, 'users') } }
  })

  // M7: Smart Buy customers registered by agents (with the fee and the agent's meeting notes), same permission and branch scope as the report.
  safeHandle(ipcMain, 'staffReport:registrations', async (_e, input: Json) => {
    const { scope } = scopeFor('reports')
    return { success: true, data: { items: await loadRegistrations(input || {}, scope) } }
  })

  safeHandle(ipcMain, 'staffReport:export', async (_e, input: Json) => {
    const { caller, scope } = scopeFor('reports')
    const format = input?.format === 'pdf' ? 'pdf' : 'xlsx'
    const rep = await loadReport(input || {}, scope)
    const regs = await loadRegistrations(input || {}, scope).catch(() => [] as RegistrationLine[]) // older cloud: no registrations list
    const win = BrowserWindow.getFocusedWindow() ?? undefined
    const saved = await dialog.showSaveDialog(win as BrowserWindow, {
      title: format === 'pdf' ? 'Save staff report (PDF)' : 'Save staff report (Excel)', defaultPath: `${stamp(rep)}.${format}`,
      filters: format === 'pdf' ? [{ name: 'PDF Document', extensions: ['pdf'] }] : [{ name: 'Excel workbook', extensions: ['xlsx'] }],
    })
    if (saved.canceled || !saved.filePath) return { success: false, cancelled: true }
    if (format === 'xlsx') fs.writeFileSync(saved.filePath, buildWorkbook(rep, new Date(), regs))
    else {
      const tmp = path.join(app.getPath('temp'), `staff-report-${Date.now()}.html`)
      let pdf: BrowserWindow | undefined
      try {
        fs.writeFileSync(tmp, buildReportHtml(rep, new Date(), regs), 'utf-8')
        pdf = new BrowserWindow({ width: 1200, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } })
        await pdf.loadFile(tmp)
        fs.writeFileSync(saved.filePath, await pdf.webContents.printToPDF({ printBackground: true, pageSize: 'A4', landscape: true, margins: { top: 0.3, bottom: 0.3, left: 0.3, right: 0.3 } }))
      } finally { pdf?.close(); try { fs.unlinkSync(tmp) } catch { /* best effort */ } }
    }
    logAudit(getDb(), { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'STAFF_REPORT_EXPORTED', tableName: 'agents', recordId: null,
      newValues: { format, range: rep.range.preset, from: rep.range.from_day, to: rep.range.to_day, group_by: rep.group_by, rows: rep.staff.length, registrations: regs.length } })
    return { success: true, data: { filePath: saved.filePath } }
  })

  // ── edit one staff record ──
  safeHandle(ipcMain, 'staffEdit:get', async (_e, agentId: string) => {
    const { scope } = scopeFor('users')
    const a = getDb().prepare(`SELECT id, code, name, phone, branch_id, region_id, status FROM agents WHERE id = ?`).get(String(agentId)) as { id: string; branch_id: string | null } & Json | undefined
    if (!a || !inScope(scope, a.branch_id)) throw new Error('Staff record not found')
    const hier = await getCloud().staffAssignments(scopeParam(scope)).catch(() => null)
    const pos = hier?.items.find(i => String(i.staff_id) === a.id)
    // the pay row is read only for a Super Admin; it never leaves the main process for anyone else
    const pay = canManagePay(scope) ? getDb().prepare(`SELECT ${PAY_FIELDS.join(', ')} FROM staff_payroll WHERE agent_id = ?`).get(a.id) as Json | undefined : undefined
    const branches = getDb().prepare(`SELECT id, name FROM branches WHERE COALESCE(is_active,1) = 1 ORDER BY name`).all()
    const regions = getDb().prepare(`SELECT id, name FROM regions ORDER BY name`).all()
    return { success: true, data: {
      agent: a, level: pos ? String(pos.level) : null, reports_to: pos ? (pos.reports_to as string) || null : null, pay: canManagePay(scope) ? (pay ?? null) : null,
      bosses: (hier?.agents ?? []).filter(x => String(x.id) !== a.id).map(x => ({ id: String(x.id), name: String(x.name), code: (x.code as string) || null })),
      branches: scope.global ? branches : (branches as Array<{ id: string }>).filter(b => b.id === scope.branchId), regions,
      can: { branch: scope.global, level: scope.global, level_field_officer_only: !scope.global, pay: canManagePay(scope) },
    } }
  })

  safeHandle(ipcMain, 'staffEdit:save', async (_e, input: Json) => {
    const { caller, scope } = scopeFor('users')
    const db = getDb()
    const id = String(input?.agent_id || '')
    const cur = db.prepare(`SELECT id, branch_id FROM agents WHERE id = ?`).get(id) as { id: string; branch_id: string | null } | undefined
    if (!cur || !inScope(scope, cur.branch_id)) throw new Error('Staff record not found')
    // pay, bank, salary and target are Super Admin only: a branch admin's call that carries any is refused, nothing is saved
    if (input?.pay && !canManagePay(scope)) throw new Error('Only a Super Admin can view or change pay, bank, salary and target')
    const pay: PayEdit | null = input?.pay ? cleanPayEdit(input.pay as Json) : null
    // the cloud takes only what the form changed; a branch admin's call carries their branch, which the cloud checks again
    const body: Json = { agent_id: id, actor: by(caller), ...(scopeParam(scope) ? { scope_branch_id: scopeParam(scope) } : {}) }
    for (const k of ['name', 'phone', 'branch_id', 'region_id', 'level_key', 'reports_to_staff_id']) if (input && Object.prototype.hasOwnProperty.call(input, k)) body[k] = input[k]
    if (!scope.global) { delete body.branch_id } // a branch admin cannot move people between branches
    const res = await getCloud().staffUpdate<{ changed: string[]; agent: { name: string; phone: string | null; branch_id: string | null; region_id: string | null } }>(body)
    // keep this POS in step straight away (the 30-second sync brings the same values)
    const a = res.agent
    db.prepare(`UPDATE agents SET name = ?, phone = ?, branch_id = ?, region_id = ?, updated_at = datetime('now') WHERE id = ?`).run(a.name, a.phone, a.branch_id, a.region_id, id)
    const payChanged: string[] = []
    if (pay) {
      const old = (db.prepare(`SELECT ${PAY_FIELDS.join(', ')} FROM staff_payroll WHERE agent_id = ?`).get(id) as PayEdit | undefined) ?? null
      for (const f of PAY_FIELDS) if (f in pay && (old?.[f] ?? null) !== (pay[f] ?? null)) payChanged.push(f)
      if (payChanged.length) {
        const merged = { ...(old ?? Object.fromEntries(PAY_FIELDS.map(f => [f, null]))), ...pay }
        db.prepare(`INSERT OR REPLACE INTO staff_payroll (agent_id, ${PAY_FIELDS.join(', ')}) VALUES (@agent_id, ${PAY_FIELDS.map(f => '@' + f).join(', ')})`).run({ agent_id: id, ...merged })
      }
    }
    // names of what changed, never values: the mobile number and the pay figures stay out of the log
    if (res.changed.length || payChanged.length) logAudit(db, { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'STAFF_EDITED', tableName: 'agents', recordId: id,
      newValues: { changed: res.changed, pay_fields_changed: payChanged, ...(scopeParam(scope) ? { scope_branch_id: scopeParam(scope) } : {}) } })
    return { success: true, data: { changed: res.changed, pay_changed: payChanged.length } }
  })
}
