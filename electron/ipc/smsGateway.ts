import type { IpcMain } from 'electron'
import { getDb } from '../database'
import { createCompanyStore } from '../services/companyWorkspace'
import { CloudApi } from '../services/cloudApi'
import { logAudit } from '../services/auditLog'
import { safeHandle } from './ipcHandler'
import { decryptSecret } from './settings'
import { auditBroadcast, auditSettingsChange, cleanSettingsPatch, cleanTexts, looksLikeLkMobile, type Json } from '../services/smsGatewayUtil'

const store = createCompanyStore()

function authUser(): Json { return (store.get('auth_user') as Json | undefined) || {} }
function requireAdmin(): Json {
  const caller = authUser()
  const perms = ((caller.role as Json)?.permissions as Json) || (caller.permissions as Json) || {}
  if (!caller.id || !perms.all) throw new Error('Only Super Admin can manage the SMS gateway')
  return caller
}
function getCloud(): CloudApi {
  const s = (store.get('app_settings') as Json) || {}
  const baseUrl = String(s.cloud_api_url || '').trim()
  const apiKey = decryptSecret(s.cloud_api_key).trim()
  if (!baseUrl || !apiKey) throw new Error('This device is not connected to the cloud (Settings > Cloud Sync)')
  return new CloudApi({ baseUrl, apiKey, deviceId: (store.get('device_id') as string | undefined) ?? null })
}
const who = (c: Json) => String(c.full_name || c.name || c.email || c.id || '').slice(0, 100) || null
function audit(caller: Json, action: string, recordId: string | null, newValues: unknown) {
  logAudit(getDb(), { userId: (caller.id as string) || null, branchId: (caller.branch_id as string) || null, action, tableName: 'sms_settings', recordId, newValues })
}

export function registerSmsGatewayHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'smsGateway:getSettings', async () => { requireAdmin(); return { success: true, data: await getCloud().smsAdmin('GET', '/settings') } })

  safeHandle(ipcMain, 'smsGateway:saveSettings', async (_e, input: Json = {}) => {
    const caller = requireAdmin()
    const patch = cleanSettingsPatch(input, who(caller))
    const data = await getCloud().smsAdmin('PUT', '/settings', patch)
    audit(caller, 'SMS_SETTINGS_CHANGED', 'default', auditSettingsChange(patch)) // never the token
    return { success: true, data }
  })

  safeHandle(ipcMain, 'smsGateway:test', async (_e, phone: string) => {
    const caller = requireAdmin()
    if (!looksLikeLkMobile(String(phone || ''))) throw new Error('Enter a Sri Lankan mobile number such as 0771234567')
    const data = await getCloud().smsAdmin('POST', '/test', { phone: String(phone) }, 45_000)
    audit(caller, 'SMS_TEST_SENT', null, { result: (data as Json).result, units: (data as Json).units }) // not the number
    return { success: true, data }
  })

  safeHandle(ipcMain, 'smsGateway:balance', async () => { requireAdmin(); return { success: true, data: await getCloud().smsAdmin('POST', '/balance', {}, 30_000) } })
  safeHandle(ipcMain, 'smsGateway:templates', async () => { requireAdmin(); return { success: true, data: await getCloud().smsAdmin('GET', '/templates') } })

  safeHandle(ipcMain, 'smsGateway:saveTemplate', async (_e, key: string, input: Json = {}) => {
    const caller = requireAdmin()
    const body: Json = { updated_by: who(caller) }
    if (input.enabled !== undefined) body.enabled = input.enabled === true
    if (input.texts !== undefined) body.texts = cleanTexts(input.texts)
    const data = await getCloud().smsAdmin('PUT', `/templates/${encodeURIComponent(String(key))}`, body)
    audit(caller, 'SMS_TEMPLATE_CHANGED', String(key), { enabled: body.enabled, texts_changed: body.texts !== undefined })
    return { success: true, data }
  })

  safeHandle(ipcMain, 'smsGateway:estimate', async (_e, texts: unknown) => {
    requireAdmin()
    return { success: true, data: await getCloud().smsAdmin('POST', '/estimate', { texts: cleanTexts(texts) }) }
  })

  safeHandle(ipcMain, 'smsGateway:log', async (_e, filters: Json = {}) => {
    requireAdmin()
    const q = new URLSearchParams()
    if (filters.status) q.set('status', String(filters.status))
    if (filters.event) q.set('event', String(filters.event))
    q.set('limit', String(Math.min(500, Math.max(1, Number(filters.limit) || 100))))
    return { success: true, data: await getCloud().smsAdmin('GET', `/log?${q.toString()}`) }
  })

  safeHandle(ipcMain, 'smsGateway:suppressions', async () => { requireAdmin(); return { success: true, data: await getCloud().smsAdmin('GET', '/suppressions') } })

  safeHandle(ipcMain, 'smsGateway:addSuppression', async (_e, input: Json = {}) => {
    const caller = requireAdmin()
    if (!looksLikeLkMobile(String(input.phone || ''))) throw new Error('Enter a Sri Lankan mobile number such as 0771234567')
    const kind = input.kind === 'optout' ? 'optout' : 'blacklist'
    const data = await getCloud().smsAdmin('POST', '/suppressions', { phone: String(input.phone), kind, reason: input.reason ? String(input.reason).slice(0, 200) : undefined, created_by: who(caller) })
    audit(caller, 'SMS_SUPPRESSION_ADDED', null, { kind }) // not the number
    return { success: true, data }
  })

  safeHandle(ipcMain, 'smsGateway:removeSuppression', async (_e, id: string) => {
    const caller = requireAdmin()
    const data = await getCloud().smsAdmin('DELETE', `/suppressions/${encodeURIComponent(String(id))}`)
    audit(caller, 'SMS_SUPPRESSION_REMOVED', String(id), null)
    return { success: true, data }
  })

  safeHandle(ipcMain, 'smsGateway:broadcast', async (_e, input: Json = {}) => {
    const caller = requireAdmin()
    const audience = String(input.audience || '')
    const body = { audience, texts: cleanTexts(input.texts), dry_run: input.confirm === true ? false : true, confirm: input.confirm === true, batch_id: input.confirm === true ? String(input.batch_id || '') : undefined }
    const data = await getCloud().smsAdmin<Json>('POST', '/broadcast', body, 120_000)
    if (body.confirm) audit(caller, 'SMS_BROADCAST_SENT', body.batch_id || null, auditBroadcast({ audience, batch_id: body.batch_id }, data)) // not the message
    return { success: true, data }
  })

  // Hand-over code at the counter / door: re-send it, or check what the customer read out.
  safeHandle(ipcMain, 'smsGateway:resendDeliveryCode', async (_e, orderId: string) => {
    const caller = requireAdmin()
    const data = await getCloud().smsAdmin('POST', '/delivery-code', { order_id: String(orderId) })
    audit(caller, 'DELIVERY_CODE_RESENT', String(orderId), null)
    return { success: true, data }
  })
  safeHandle(ipcMain, 'smsGateway:verifyDeliveryCode', async (_e, orderId: string, code: string) => {
    requireAdmin()
    return { success: true, data: await getCloud().smsAdmin('POST', '/delivery-code/verify', { order_id: String(orderId), code: String(code || '').trim() }) }
  })
}
