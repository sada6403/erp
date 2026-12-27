// The product form's fields ("Sold by", brand, wholesale price, "Not for sale", …) must be saved on create and on edit, and
// queued for sync.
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

  it('saves every other form field on create, the same way edit does', async () => {
    const fields = {
      brand: 'QA Brand', wholesale_price: 650.5, not_for_sale: 1, rack_no: 'R2', sort_name: 'SOFA', isbn: '00123',
      alert_qty: 0, weight: 12.5, enable_emi: 1, is_manage_stock: 0, fast_product: 1, sale_as_latest_price: 1,
      employee_commission: 2, commission_type: 'percent', custom_field1: 'Wood', custom_field2: 'Brown', custom_field3: 'Large',
    }
    const res = await call('products:create', { name: 'Full Form', sku: 'UNIT-FULL', selling_price: 700, cost_price: 500, ...fields })
    expect(res.success).toBe(true)
    const read = (id: string) => db.prepare(`SELECT ${Object.keys(fields).join(', ')} FROM products WHERE id=?`).get(id)
    expect(read(res.data.id)).toEqual(fields)
    expect(JSON.parse(queued(res.data.id)!)).toMatchObject(fields)
  })

  it('accepts true/false for the switches and keeps column defaults for fields not sent', async () => {
    const flags = await call('products:create', { name: 'Hidden', sku: 'UNIT-HIDDEN', selling_price: 10, not_for_sale: true, is_manage_stock: false })
    expect(db.prepare('SELECT not_for_sale, is_manage_stock FROM products WHERE id=?').get(flags.data.id)).toEqual({ not_for_sale: 1, is_manage_stock: 0 })
    const bare = await call('products:create', { name: 'Bare', sku: 'UNIT-BARE', selling_price: 10 })
    expect(db.prepare('SELECT brand, wholesale_price, not_for_sale, is_manage_stock, alert_qty, commission_type FROM products WHERE id=?').get(bare.data.id))
      .toEqual({ brand: null, wholesale_price: 0, not_for_sale: 0, is_manage_stock: 1, alert_qty: 5, commission_type: 'fixed' })
  })

  it('defaults to whole items, also for an unknown value', async () => {
    const plain = await call('products:create', { name: 'Soap', sku: 'UNIT-SOAP', selling_price: 100, cost_price: 70 })
    const junk = await call('products:create', { name: 'Soap 2', sku: 'UNIT-SOAP2', sale_by: 'volume', selling_price: 100, cost_price: 70 })
    expect(row(plain.data.id)).toEqual({ unit: 'pcs', sale_by: 'normal' })
    expect(row(junk.data.id)).toEqual({ unit: 'pcs', sale_by: 'normal' })
  })
})
