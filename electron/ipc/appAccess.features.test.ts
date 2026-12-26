// The feature-switch IPC handlers answer { success, data } like every other appAccess call. (They used to return the raw cloud body, so the
// Features tab of the POS never left "Loading..." and a switch change always looked like a failure.)
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  appFeatures: vi.fn(),
}))
vi.mock('electron', () => ({ dialog: {}, shell: {}, app: { getPath: () => '/unused' } }))
vi.mock('../database', () => ({ getDb: () => ({}) }))
vi.mock('../services/companyWorkspace', () => ({ createCompanyStore: () => ({ get: (k: string) => state.store[k] }) }))
vi.mock('../services/auditLog', () => ({ logAudit: vi.fn() }))
vi.mock('./settings', () => ({ decryptSecret: (v: unknown) => String(v ?? '') }))
vi.mock('../services/cloudApi', () => ({ CloudApi: class { appFeatures = state.appFeatures } }))
import { registerAppAccessHandlers } from './appAccess'

const handlers = new Map<string, (...a: unknown[]) => Promise<any>>()
const call = (ch: string, ...a: unknown[]) => handlers.get(ch)!({}, ...a)

beforeEach(() => {
  handlers.clear(); state.appFeatures.mockReset()
  state.store = {
    auth_user: { id: 'sa', name: 'Super', role: { permissions: { all: true } } },
    app_settings: { cloud_api_url: 'http://localhost:3999', cloud_api_key: 'k' },
  }
  registerAppAccessHandlers({ handle: (c: string, fn: (...a: unknown[]) => Promise<any>) => handlers.set(c, fn) } as never)
})

describe('appAccess feature switches', () => {
  it('get: wraps the cloud grid in { success, data }', async () => {
    const grid = { catalog: [{ group: 'agent', features: [{ feature: 'add_member', enabled: true }] }], overrides: [] }
    state.appFeatures.mockResolvedValue(grid)
    expect(await call('appAccess:features:get')).toEqual({ success: true, data: grid })
    expect(state.appFeatures).toHaveBeenCalledWith('GET', '')
  })
  it('setRole and setUser: success wrapper, and a cloud error becomes { success: false, error }', async () => {
    state.appFeatures.mockResolvedValue({ ok: true })
    expect(await call('appAccess:features:setRole', { role: 'agent', feature: 'add_member', enabled: false })).toEqual({ success: true, data: { ok: true } })
    expect(await call('appAccess:features:setUser', { user_id: 'u1', feature: 'add_member', restricted: true })).toEqual({ success: true, data: { ok: true } })
    state.appFeatures.mockRejectedValue(new Error('cloud said no'))
    expect(await call('appAccess:features:setRole', { role: 'agent', feature: 'add_member', enabled: true })).toEqual({ success: false, error: 'cloud said no' })
  })
})
