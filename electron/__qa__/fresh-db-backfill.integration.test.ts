// A brand-new POS database has nothing to backfill: the one-time sync backfill must skip tables that do not exist yet
// (credit_ledger is created further down in runMigrations) instead of logging "Backfill failed ... no such table".
import { describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-db-'))
vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false, whenReady: () => Promise.resolve(), on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  dialog: {}, net: {}, shell: {}, BrowserWindow: class {}, protocol: {}, Menu: {},
  safeStorage: { isEncryptionAvailable: () => false },
}))
const shared: Record<string, unknown> = {}
vi.mock('electron-store', () => ({ default: class {
  get(k: string, d?: unknown) { return k in shared ? shared[k] : d }
  set(k: string, v: unknown) { shared[k] = v }
  delete(k: string) { delete shared[k] }
} }))

describe('fresh database', () => {
  it('starts without a "Backfill failed" warning and still ends with credit_ledger created and the backfill flag set', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { initDatabase, getDb } = await import('../database')
    await initDatabase()
    const logged = errors.mock.calls.map((c) => c.map(String).join(' ')).filter((l) => l.includes('Backfill failed'))
    errors.mockRestore()
    expect(logged).toEqual([])
    expect(getDb().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='credit_ledger'").get()).toBeTruthy()
    expect(Object.values(shared).includes(true)).toBe(true)
  })
})
