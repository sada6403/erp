// The product form's `sale_by` ("Sold by") must be saved on create and on edit, and queued for sync.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'units-qa-'))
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

let db: import('better-sqlite3').Database

beforeAll(async () => {
  const { initDatabase, getDb } = await import('../database')
  await initDatabase()
  db = getDb()
  const { registerProductHandlers } = await import('../ipc/products')
  registerProductHandlers({ handle: (c: string, fn: (...a: unknown[]) => unknown) => { hoisted.registry.set(c, fn) }, on: handle } as unknown as import('electron').IpcMain)
  store.auth_user = { id: 'units-admin', name: 'units-admin', branch_id: null, role: { permissions: { all: true } }, scope: { level: 'owner', branchId: null, agentId: null } }
})

const row = (id: string) => db.prepare('SELECT unit, sale_by FROM products WHERE id=?').get(id)
const queued = (id: string) => (db.prepare(`SELECT payload FROM sync_queue WHERE table_name='products' AND record_id=? ORDER BY rowid DESC LIMIT 1`).get(id) as { payload: string } | undefined)?.payload

describe('product unit and sold-by', () => {
  it('keeps a loose litre product loose from creation, and queues it for sync', async () => {
    const res = await call('products:create', { name: 'Loose Coconut Oil', sku: 'UNIT-OIL', unit: 'l', sale_by: 'weight', selling_price: 600, cost_price: 500 })
    expect(res.success).toBe(true)
    expect(row(res.data.id)).toEqual({ unit: 'l', sale_by: 'weight' })
    expect(JSON.parse(queued(res.data.id)!)).toMatchObject({ unit: 'l', sale_by: 'weight' })

    const edit = await call('products:update', res.data.id, { unit: 'packet', sale_by: 'normal' })
    expect(edit.success).toBe(true)
    expect(row(res.data.id)).toEqual({ unit: 'packet', sale_by: 'normal' })
  })

  it('defaults to whole items, also for an unknown value', async () => {
    const plain = await call('products:create', { name: 'Soap', sku: 'UNIT-SOAP', selling_price: 100, cost_price: 70 })
    const junk = await call('products:create', { name: 'Soap 2', sku: 'UNIT-SOAP2', sale_by: 'volume', selling_price: 100, cost_price: 70 })
    expect(row(plain.data.id)).toEqual({ unit: 'pcs', sale_by: 'normal' })
    expect(row(junk.data.id)).toEqual({ unit: 'pcs', sale_by: 'normal' })
  })
})
