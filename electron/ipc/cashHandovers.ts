// v1.2 (POS admin): agent cash collected and handed over — per agent, who they collected from and when, the handovers (requested / accepted, voucher).
// Same permission and branch scope as the staff dashboard; the cloud applies the branch limit again from `scope_branch_id`. Exports are written where the user chooses.
import { BrowserWindow, app, dialog, type IpcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import { getDb } from '../database'
import { createCompanyStore } from '../services/companyWorkspace'
import { CloudApi } from '../services/cloudApi'
import { logAudit } from '../services/auditLog'
import { safeHandle } from './ipcHandler'
import { decryptSecret } from './settings'
import { appScopeFor, can, scopeParam, type AppScope } from '../services/appScope'
import { buildCashHtml, buildCashWorkbook, type CashReportData } from '../services/cashHandoverExport'

const store = createCompanyStore()
type Json = Record<string, unknown>

function scopeFor(): { caller: Json; scope: AppScope } {
  const caller = (store.get('auth_user') as Json | undefined) || {}
  const perms = ((caller.role as Json)?.permissions as Json) || (caller.permissions as Json) || {}
  const scope = appScopeFor(perms, (caller.branch_id as string) || null)
  if (!caller.id || !scope || !can(scope, 'reports')) throw new Error('You do not have permission to view agent cash and handovers')
  return { caller, scope }
}
function getCloud(): CloudApi {
  const s = (store.get('app_settings') as Json) || {}
  const baseUrl = String(s.cloud_api_url || '').trim()
  const apiKey = decryptSecret(s.cloud_api_key).trim()
  if (!baseUrl || !apiKey) throw new Error('This device is not connected to the cloud (Settings > Cloud Sync)')
  return new CloudApi({ baseUrl, apiKey, deviceId: (store.get('device_id') as string | undefined) ?? null })
}
const text = (v: unknown) => (v ? String(v) : undefined)
async function load(input: Json, scope: AppScope): Promise<CashReportData> {
  return getCloud().cashHandovers<CashReportData>({
    range: text(input?.range), from: text(input?.from), to: text(input?.to), branch_id: text(input?.branch_id), agent_id: text(input?.agent_id), scope_branch_id: scopeParam(scope),
  })
}

export function registerCashHandoverHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'cashHandovers:get', async (_e, input: Json) => {
    const { scope } = scopeFor()
    return { success: true, data: await load(input || {}, scope) }
  })

  // filter lists: branches and agents this user may pick (a branch role sees its own branch only)
  safeHandle(ipcMain, 'cashHandovers:options', async () => {
    const { scope } = scopeFor()
    const db = getDb()
    const own = scopeParam(scope)
    const branches = db.prepare(`SELECT id, name FROM branches WHERE COALESCE(is_active,1) = 1 ${own ? 'AND id = ?' : ''} ORDER BY name`).all(...(own ? [own] : []))
    const agents = db.prepare(`SELECT id, name, code, branch_id FROM agents ${own ? 'WHERE branch_id = ?' : ''} ORDER BY name`).all(...(own ? [own] : []))
    return { success: true, data: { branches, agents } }
  })

  safeHandle(ipcMain, 'cashHandovers:export', async (_e, input: Json) => {
    const { caller, scope } = scopeFor()
    const format = input?.format === 'pdf' ? 'pdf' : 'xlsx'
    const rep = await load(input || {}, scope)
    const win = BrowserWindow.getFocusedWindow() ?? undefined
    const name = `agent-cash-${rep.range.from}${rep.range.from === rep.range.to ? '' : `_to_${rep.range.to}`}`
    const saved = await dialog.showSaveDialog(win as BrowserWindow, {
      title: format === 'pdf' ? 'Save agent cash report (PDF)' : 'Save agent cash report (Excel)', defaultPath: `${name}.${format}`,
      filters: format === 'pdf' ? [{ name: 'PDF Document', extensions: ['pdf'] }] : [{ name: 'Excel workbook', extensions: ['xlsx'] }],
    })
    if (saved.canceled || !saved.filePath) return { success: false, cancelled: true }
    if (format === 'xlsx') fs.writeFileSync(saved.filePath, buildCashWorkbook(rep))
    else {
      const tmp = path.join(app.getPath('temp'), `agent-cash-${Date.now()}.html`)
      let pdf: BrowserWindow | undefined
      try {
        fs.writeFileSync(tmp, buildCashHtml(rep), 'utf-8')
        pdf = new BrowserWindow({ width: 1200, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } })
        await pdf.loadFile(tmp)
        fs.writeFileSync(saved.filePath, await pdf.webContents.printToPDF({ printBackground: true, pageSize: 'A4', landscape: true, margins: { top: 0.3, bottom: 0.3, left: 0.3, right: 0.3 } }))
      } finally { pdf?.close(); try { fs.unlinkSync(tmp) } catch { /* best effort */ } }
    }
    logAudit(getDb(), { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'AGENT_CASH_REPORT_EXPORTED', tableName: 'agents', recordId: null,
      newValues: { format, from: rep.range.from, to: rep.range.to, agents: rep.agents.length, collections: rep.collections.length, handovers: rep.handovers.length } })
    return { success: true, data: { filePath: saved.filePath } }
  })
}
