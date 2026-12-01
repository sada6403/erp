// Super Admin: settle wallet payments the cloud refused, and the "require internet for wallet payments" setting.
import type { IpcMain } from 'electron'
import { getDb } from '../database'
import { createCompanyStore } from '../services/companyWorkspace'
import { logAudit } from '../services/auditLog'
import { enqueuSync } from '../services/syncQueue'
import { getSyncService } from '../services/syncService'
import { closeRejectedLines } from '../services/walletLedger'
import { WALLET_ONLINE_ONLY_KEY, walletCloud, walletRequiresInternet } from '../services/walletOnline'
import { safeHandle } from './ipcHandler'

const store = createCompanyStore()
type Json = Record<string, unknown>

function requireAdmin(): Json {
  const caller = (store.get('auth_user') as Json | undefined) || {}
  const perms = ((caller.role as Json)?.permissions as Json) || (caller.permissions as Json) || {}
  if (!caller.id || !perms.all) throw new Error('Only Super Admin can manage wallet payments')
  return caller
}

const NOTES: Record<string, string> = {
  collected: 'Collected from the customer', written_off: 'Written off', sale_cancelled: 'Sale cancelled', applied: 'Accepted by the cloud',
}
/** Takes settled items off this till's sync list. */
function closeSettled(items: Array<Json>): void {
  for (const item of items) {
    const note = NOTES[String(item.status)]
    if (note) closeRejectedLines(getDb(), [String(item.transaction_id)], note)
  }
}

export function registerWalletAdminHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'wallet:reviews:list', async (_e, status: 'open' | 'all' = 'open') => {
    requireAdmin()
    const { items } = await walletCloud().walletReviews('all')
    closeSettled(items)
    return { success: true, data: status === 'all' ? items : items.filter(item => item.status === 'open') }
  })

  safeHandle(ipcMain, 'wallet:reviews:resolve', async (_e, id: string, input: { action?: string; reason?: string; method?: string; reference?: string } = {}) => {
    const caller = requireAdmin()
    const action = input.action === 'collected' || input.action === 'written_off' ? input.action : null
    if (!action) return { success: false, error: 'Choose to collect from the customer or write off' }
    const reason = String(input.reason || '').trim()
    if (reason.length < 3) return { success: false, error: 'A reason is required (at least 3 characters)' }
    if (action === 'collected' && !['cash', 'card', 'bank_transfer'].includes(String(input.method))) {
      return { success: false, error: 'Choose how the money was collected' }
    }
    const { item } = await walletCloud().walletReviewResolve(String(id), {
      action, reason, resolved_by: String(caller.id),
      ...(action === 'collected' ? { method: String(input.method), reference: String(input.reference || '').trim() || undefined } : {}),
    })
    closeSettled([item])
    logAudit(getDb(), {
      userId: String(caller.id), branchId: (caller.branch_id as string) || null, action: 'SMARTBUY_WALLET_REVIEW_RESOLVED',
      tableName: 'smartbuy_wallet_transactions', recordId: String(item.transaction_id),
      newValues: { status: item.status, reason, method: item.collection_method, amount: item.amount },
    })
    getSyncService().runSoon() // bring the corrected payment and wallet down to this till
    return { success: true, data: item }
  })

  safeHandle(ipcMain, 'wallet:settings:get', () => {
    requireAdmin()
    return { success: true, data: { online_only: walletRequiresInternet(getDb()) } }
  })

  safeHandle(ipcMain, 'wallet:settings:save', async (_e, input: { online_only?: boolean } = {}) => {
    const caller = requireAdmin()
    const db = getDb()
    const value = input.online_only === true ? '1' : '0'
    const existing = db.prepare('SELECT id FROM app_settings WHERE setting_key=?').get(WALLET_ONLINE_ONLY_KEY) as { id: string } | undefined
    const id = existing?.id || WALLET_ONLINE_ONLY_KEY
    if (existing) db.prepare(`UPDATE app_settings SET value=?, updated_at=datetime('now') WHERE id=?`).run(value, id)
    else db.prepare('INSERT INTO app_settings (id, setting_key, value) VALUES (?,?,?)').run(id, WALLET_ONLINE_ONLY_KEY, value)
    await enqueuSync('app_settings', id, existing ? 'UPDATE' : 'INSERT', { id, setting_key: WALLET_ONLINE_ONLY_KEY, value })
    logAudit(db, {
      userId: String(caller.id), branchId: (caller.branch_id as string) || null, action: 'APP_SETTINGS_SAVED',
      tableName: 'app_settings', recordId: id, newValues: { [WALLET_ONLINE_ONLY_KEY]: value },
    })
    return { success: true, data: { online_only: value === '1' } }
  })
}
