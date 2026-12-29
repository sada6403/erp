// users.email is nullable in the cloud schema. The POS table used to say NOT NULL, so a cloud staff record without an
// email failed the local pull upsert every cycle and stayed stuck in background repair. A fresh POS database now accepts
// it, the pull stores it, and a local email-less user queues cleanly for sync.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const state = vi.hoisted(() => ({ data: {} as Record<string, any>, directory: '' }))
vi.mock('electron-store', () => ({ default: class {
  get(key: string, fallback?: unknown) { return state.data[key] ?? fallback }
  set(key: string, value: unknown) { state.data[key] = value }
  delete(key: string) { delete state.data[key] }
} }))
vi.mock('electron', () => ({
  app: { getPath: () => state.directory, isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('../ipc/settings', () => ({ decryptSecret: (v: unknown) => String(v || ''), CLOUD_BRANDING_KEYS: [], pushBrandingToCloud: vi.fn() }))
vi.mock('../services/licenseService', () => ({ isDeviceLocked: () => false, reportDeviceRevoked: vi.fn() }))

let db: any
let service: any
let roleId: string

describe('users.email nullable on a fresh POS database', () => {
  beforeAll(async () => {
    state.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'users-email-'))
    const database = await import('../database')
    await database.initDatabase()
    db = database.getDb()
    const module = await import('../services/syncService')
    vi.spyOn(module.getSyncService(), 'runSoon').mockImplementation(() => {})
    service = new module.SyncService()
    roleId = (db.prepare('SELECT id FROM roles LIMIT 1').get() as { id: string }).id
  })
  afterAll(() => { db.close() })
  beforeEach(() => {
    db.prepare('DELETE FROM sync_queue').run()
    db.prepare('DELETE FROM sync_pull_quarantine').run()
  })

  it('declares email as nullable and records the migration', () => {
    const email = (db.prepare('PRAGMA table_info(users)').all() as { name: string; notnull: number }[]).find(c => c.name === 'email')!
    expect(email.notnull).toBe(0)
    expect(db.prepare(`SELECT 1 FROM app_migrations WHERE name='users_email_nullable_v1'`).get()).toBeTruthy()
  })

  it('inserts users without an email, but still rejects a duplicate real email', () => {
    const add = (id: string, email: string | null) => db.prepare(
      `INSERT INTO users (id, role_id, name, email, password_hash) VALUES (?,?,?,?,?)`).run(id, roleId, `Name ${id}`, email, 'hash')
    add('u-null-1', null)
    add('u-null-2', null)
    add('u-mail-1', 'same@example.test')
    expect(() => add('u-mail-2', 'same@example.test')).toThrow(/UNIQUE/)
  })

  it('queues an email-less user for sync with email null', async () => {
    db.prepare(`INSERT INTO users (id, role_id, name, email, password_hash) VALUES (?,?,?,?,?)`).run('u-queue', roleId, 'No Email', null, 'hash')
    const { enqueueUserRow } = await import('../services/syncQueue')
    await enqueueUserRow('u-queue', 'INSERT')
    const queued = db.prepare(`SELECT operation, status, payload FROM sync_queue WHERE table_name='users' AND record_id='u-queue'`).get() as any
    expect(queued.operation).toBe('INSERT')
    expect(queued.status).toBe('pending')
    expect(JSON.parse(queued.payload).email).toBeNull()
  })

  it('pulls a cloud user with a null email without quarantining it', async () => {
    const cloudRow = {
      id: 'u-cloud-null', role_id: roleId, name: 'Cloud No Email', email: null, password_hash: 'cloud-hash',
      is_active: 1, created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-02T00:00:00.000Z',
    }
    const cloud = { changes: vi.fn().mockResolvedValue([cloudRow]), batchChanges: vi.fn().mockRejectedValue(new Error('no batch')) }
    await service.pullTables(cloud, ['users'])
    const local = db.prepare(`SELECT name, email FROM users WHERE id='u-cloud-null'`).get() as any
    expect(local).toEqual({ name: 'Cloud No Email', email: null })
    expect(db.prepare('SELECT COUNT(*) AS n FROM sync_pull_quarantine').get().n).toBe(0)
  })
})
