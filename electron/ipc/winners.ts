// v1.4 (POS admin): announce the winner of a Smart Buy draw and approve the award.
// Announce tells the scheme's members in the app (the winner gets their own message and sees the award on their dashboard);
// approve credits the winner's Smart Buy wallet ONCE (the cloud ledger refuses a second credit). Super Admin only, like awarding a prize.
import type { IpcMain } from 'electron'
import { getDb } from '../database'
import { createCompanyStore } from '../services/companyWorkspace'
import { CloudApi } from '../services/cloudApi'
import { logAudit } from '../services/auditLog'
import { safeHandle } from './ipcHandler'
import { decryptSecret } from './settings'
import { appScopeFor, can, type AppScope } from '../services/appScope'

const store = createCompanyStore()
type Json = Record<string, unknown>

function callerScope(): { caller: Json; scope: AppScope } {
  const caller = (store.get('auth_user') as Json | undefined) || {}
  const perms = ((caller.role as Json)?.permissions as Json) || (caller.permissions as Json) || {}
  const scope = appScopeFor(perms, (caller.branch_id as string) || null)
  if (!caller.id || !scope) throw new Error('You do not have permission to manage winners')
  return { caller, scope }
}
function getCloud(): CloudApi {
  const s = (store.get('app_settings') as Json) || {}
  const baseUrl = String(s.cloud_api_url || '').trim()
  const apiKey = decryptSecret(s.cloud_api_key).trim()
  if (!baseUrl || !apiKey) throw new Error('This device is not connected to the cloud (Settings > Cloud Sync)')
  return new CloudApi({ baseUrl, apiKey, deviceId: (store.get('device_id') as string | undefined) ?? null })
}
const who = (c: Json) => String(c.full_name || c.name || c.email || c.id || 'POS admin').slice(0, 100)
const text = (v: unknown) => (v ? String(v) : undefined)

export function registerWinnerHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'winners:list', async (_e, input: Json) => {
    const { scope } = callerScope()
    if (!can(scope, 'global') && !can(scope, 'reports')) throw new Error('You do not have permission to view winners')
    return { success: true, data: await getCloud().winners({ scheme_id: text(input?.scheme_id) }) }
  })

  safeHandle(ipcMain, 'winners:announce', async (_e, input: Json) => {
    const { caller, scope } = callerScope()
    if (!can(scope, 'global')) throw new Error('Only the Super Admin can announce winners')
    const draw_id = text(input?.draw_id), member_id = text(input?.member_id)
    if (!draw_id || !member_id) throw new Error('Pick a winner first')
    const amount = input?.award_amount === undefined || input?.award_amount === null || input?.award_amount === '' ? undefined : Number(input.award_amount)
    if (amount !== undefined && (!Number.isFinite(amount) || amount < 0)) throw new Error('Award amount is not valid')
    const video_url = text(input?.video_url)?.trim()
    if (video_url && !/^https?:\/\/\S+$/i.test(video_url)) throw new Error('The video link must start with http:// or https://')
    const data = await getCloud().winnerAnnounce<{ announcement_id: string; already: boolean; notified: number }>({ draw_id, member_id, ...(amount !== undefined ? { award_amount: amount } : {}), ...(video_url ? { video_url } : {}), by: who(caller) })
    if (!data.already) logAudit(getDb(), { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'SMARTBUY_WINNER_ANNOUNCED', tableName: 'chit_draws', recordId: draw_id, newValues: { member_id, award_amount: amount ?? null, announcement_id: data.announcement_id, notified: data.notified, video_url: video_url ?? null } })
    return { success: true, data }
  })

  safeHandle(ipcMain, 'winners:approve', async (_e, input: Json) => {
    const { caller, scope } = callerScope()
    if (!can(scope, 'global')) throw new Error('Only the Super Admin can approve an award')
    const id = text(input?.announcement_id)
    if (!id) throw new Error('Pick an announced winner first')
    const data = await getCloud().winnerApprove<{ announcement_id: string; already: boolean; credited_amount: number; wallet_balance: number }>(id, { by: who(caller) })
    if (!data.already) logAudit(getDb(), { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action: 'SMARTBUY_WINNER_AWARD_APPROVED', tableName: 'winner_announcements', recordId: id, newValues: { credited_amount: data.credited_amount } })
    return { success: true, data }
  })
}
