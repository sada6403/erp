// App Control settings (real SQLite, sync queue) and the agent collections reports (cloud calls with a stubbed network).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appctl-qa-'))
const hoisted = vi.hoisted(() => ({ registry: new Map<string, (...args: unknown[]) => unknown>() }))
const handle = vi.hoisted(() => () => {})

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false, whenReady: () => Promise.resolve(), on: handle },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { hoisted.registry.set(channel, fn) }, on: handle },
  dialog: {},
  net: { request: () => ({ on: handle, write: handle, end: handle, setHeader: handle }) },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  BrowserWindow: class {},
  shell: {},
  protocol: { registerFileProtocol: handle, handle },
  Menu: { setApplicationMenu: handle, buildFromTemplate: () => ({}) },
}))

const store: Record<string, unknown> = {}
vi.mock('electron-store', () => ({
  default: class {
    get(key: string, def?: unknown) { return key in store ? store[key] : def }
    set(key: string, val: unknown) { store[key] = val }
    delete(key: string) { delete store[key] }
  },
}))

async function call(channel: string, ...args: unknown[]): Promise<any> {
  const fn = hoisted.registry.get(channel)
  if (!fn) throw new Error(`No handler registered for channel: ${channel}`)
  return fn({} as any, ...args)
}
const admin = () => { store.auth_user = { id: 'admin-u', name: 'Admin', role: { permissions: { all: true } } } }
const cashier = () => { store.auth_user = { id: 'cashier-u', name: 'Cashier', role: { permissions: { pos: true } } } }

let db: import('better-sqlite3').Database
const values = () => Object.fromEntries((db.prepare('SELECT setting_key, value FROM app_settings').all() as Array<{ setting_key: string; value: string }>).map(r => [r.setting_key, r.value]))
const queued = () => (db.prepare(`SELECT payload FROM sync_queue WHERE table_name='app_settings'`).all() as Array<{ payload: string }>).map(r => JSON.parse(r.payload).setting_key).sort()

beforeAll(async () => {
  const { initDatabase, getDb } = await import('../database')
  await initDatabase()
  db = getDb()
  const { getSyncService } = await import('../services/syncService')
  vi.spyOn(getSyncService(), 'runSoon').mockImplementation(() => undefined) // no background pushes during these tests
  const ipc = { handle: (c: string, fn: (...a: unknown[]) => unknown) => { hoisted.registry.set(c, fn) }, on: handle } as unknown as import('electron').IpcMain
  ;(await import('../ipc/onlineStore')).registerOnlineStoreHandlers(ipc)
  ;(await import('../ipc/salesTeam')).registerSalesTeamHandlers(ipc)
  db.prepare(`INSERT INTO branches (id, name, code, is_active) VALUES ('br-open','Open','ACO',1), ('br-shut','Shut','ACS',0)`).run()
  db.prepare(`INSERT INTO roles (id, name) VALUES ('role-appctl','App Control QA')`).run()
  db.prepare(`INSERT INTO users (id, name, email, password_hash, role_id) VALUES ('admin-u','Admin','admin-u@x.test','x','role-appctl')`).run()
})
beforeEach(() => {
  delete store.app_settings
  db.exec(`DELETE FROM app_settings; DELETE FROM sync_queue; DELETE FROM audit_logs`)
  admin()
})
afterAll(() => { vi.unstubAllGlobals() })

describe('app settings from App Control', () => {
  it('shows the same defaults as the server for settings nobody has saved', async () => {
    const r = await call('onlineStore:settings:get')
    expect(r.data).toMatchObject({ bank_transfer_enabled: '1', bank_transfer_instructions: '', default_branch_id: '', estimated_delivery_days: '2' })
  })

  it('writes and queues only the settings that were sent', async () => {
    db.prepare(`INSERT INTO app_settings (id, setting_key, value) VALUES ('delivery_flat_fee','delivery_flat_fee','250')`).run()
    const r = await call('onlineStore:settings:save', { bank_transfer_instructions: '  TK Fresh Choice\n001-234  ', bank_transfer_enabled: '0', estimated_delivery_days: '', default_branch_id: 'br-open' })
    expect(r).toEqual({ success: true })
    expect(values()).toEqual({ delivery_flat_fee: '250', bank_transfer_instructions: 'TK Fresh Choice\n001-234', bank_transfer_enabled: '0', estimated_delivery_days: '0', default_branch_id: 'br-open' })
    expect(queued()).toEqual(['bank_transfer_enabled', 'bank_transfer_instructions', 'default_branch_id', 'estimated_delivery_days'])
    expect((await call('onlineStore:settings:save', { default_branch_id: '' })).success).toBe(true)
    expect(values().default_branch_id).toBe('')
  })

  it('refuses a bad delivery date or an inactive or unknown branch, saving nothing', async () => {
    for (const bad of [{ estimated_delivery_days: '-1' }, { estimated_delivery_days: '1.5' }, { estimated_delivery_days: '91' }, { default_branch_id: 'br-shut' }, { default_branch_id: 'nope' }]) {
      const r = await call('onlineStore:settings:save', { bank_transfer_enabled: '0', ...bad })
      expect(r.success, JSON.stringify(bad)).toBe(false)
    }
    expect(values()).toEqual({})
    expect(queued()).toEqual([])
  })

  it('M7: the Smart Buy membership fee is saved (rounded to cents, synced), 0 is allowed, and a negative / blank / huge / non-number fee is refused', async () => {
    const ok = await call('onlineStore:settings:save', { smartbuy_membership_fee: ' 1250.555 ' })
    expect(ok.success).toBe(true); expect(values().smartbuy_membership_fee).toBe('1250.56'); expect(queued()).toContain('smartbuy_membership_fee')
    expect((await call('onlineStore:settings:save', { smartbuy_membership_fee: '0' })).success).toBe(true); expect(values().smartbuy_membership_fee).toBe('0')
    for (const bad of ['-1', '', 'abc', '1000001']) expect((await call('onlineStore:settings:save', { smartbuy_membership_fee: bad })).success, bad).toBe(false)
    expect(values().smartbuy_membership_fee).toBe('0')
  })

  it('does nothing for an empty change and is for Super Admin only', async () => {
    expect((await call('onlineStore:settings:save', {})).success).toBe(true)
    expect((db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number }).n).toBe(0)
    cashier()
    expect((await call('onlineStore:settings:save', { bank_transfer_enabled: '0' })).success).toBe(false)
    expect(values()).toEqual({})
  })
})

describe('agent collections and activity', () => {
  const connect = () => { store.app_settings = { cloud_api_url: 'https://cloud.example.test', cloud_api_key: 'test-key' } }
  const server = (status: number, body: string) => {
    const fetch = vi.fn(async () => new Response(body, { status }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('asks the server with the week, month, agent and days, using the company key', async () => {
    connect()
    const fetch = server(200, JSON.stringify({ items: [] }))
    expect(await call('salesTeam:collections', { week: '2026-11-30', month: '2026-11' })).toEqual({ success: true, data: { items: [] } })
    await call('salesTeam:activity', { staff_id: 'a 1', from: '2026-11-01', to: '2026-11-30' })
    const urls = (fetch.mock.calls as unknown as Array<[string, RequestInit]>).map(c => c[0])
    expect(urls).toEqual([
      'https://cloud.example.test/api/app/v1/admin/staff/collections?week=2026-11-30&month=2026-11',
      'https://cloud.example.test/api/app/v1/admin/staff/activity?staff_id=a+1&from=2026-11-01&to=2026-11-30',
    ])
    expect(((fetch.mock.calls as unknown as Array<[string, RequestInit]>)[0][1].headers as Record<string, string>)['x-api-key']).toBe('test-key')
  })

  it('explains a server that does not have the report yet, and passes real server errors on', async () => {
    connect()
    server(404, '<!DOCTYPE html><html>not found</html>')
    const old = await call('salesTeam:collections', {})
    expect(old.success).toBe(false)
    expect(old.error).toMatch(/does not have this report yet/)
    server(400, JSON.stringify({ error: { code: 'VALIDATION', message: 'Choose at most 93 days' } }))
    expect((await call('salesTeam:activity', { staff_id: 'a', from: 'x', to: 'y' })).error).toBe('Choose at most 93 days')
  })

  it('needs Super Admin and a cloud connection', async () => {
    expect((await call('salesTeam:collections', {})).error).toMatch(/not connected to the cloud/)
    connect()
    const fetch = server(200, '{}')
    cashier()
    expect((await call('salesTeam:collections', {})).success).toBe(false)
    expect((await call('salesTeam:activity', { staff_id: 'a', from: '2026-11-01', to: '2026-11-02' })).success).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})
