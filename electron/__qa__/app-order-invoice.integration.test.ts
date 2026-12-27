// Convert-app-order-to-invoice integration tests (locked prices, idempotency,
// FIFO + profit, short stock, price-override rules). Same harness as
// security-fixes.integration.test.ts; run via `npm run test:integration`.
import { beforeAll, describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import bcrypt from 'bcryptjs'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-order-qa-'))

// registry is shared between the mocked 'electron' module's ipcMain (used by
// files like batches.ts that import ipcMain directly at module scope) and
// the fakeIpcMain object passed explicitly to handlers that take ipcMain as
// a parameter (products.ts, purchases.ts, orders.ts, chits.ts,
// commissions.ts) — both paths must land in the same map or `call()` won't
// find handlers registered via the direct-import style.
const hoisted = vi.hoisted(() => ({
  registry: new Map<string, (...args: unknown[]) => unknown>(),
  openedUrls: [] as string[],
}))

vi.mock('electron', () => {
  return {
    app: { getPath: () => tmpDir, isPackaged: false, whenReady: () => Promise.resolve(), on: () => {} },
    ipcMain: {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) => { hoisted.registry.set(channel, fn) },
      on: () => {},
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
    },
    net: { request: () => ({ on: () => {}, write: () => {}, end: () => {}, setHeader: () => {} }) },
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
    BrowserWindow: class {},
    shell: { openExternal: async (url: string) => { hoisted.openedUrls.push(url) } },
    protocol: { registerFileProtocol: () => {}, handle: () => {} },
    Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
  }
})

const sharedStoreData: Record<string, unknown> = {}
vi.mock('electron-store', () => {
  class FakeStore {
    get(key: string, def?: unknown) { return key in sharedStoreData ? sharedStoreData[key] : def }
    set(key: string, val: unknown) { sharedStoreData[key] = val }
    delete(key: string) { delete sharedStoreData[key] }
  }
  return { default: FakeStore }
})

const fakeIpcMain = {
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => { hoisted.registry.set(channel, fn) },
  on: () => {},
} as unknown as import('electron').IpcMain

async function call(channel: string, ...args: unknown[]): Promise<any> {
  const fn = hoisted.registry.get(channel)
  if (!fn) throw new Error(`No handler registered for channel: ${channel}`)
  return fn({} as any, ...args)
}

function setSession(session: Record<string, unknown> | null) {
  sharedStoreData.auth_user = session
}

function makeSession(opts: { id: string; branchId?: string | null; permissions: Record<string, unknown> }) {
  return {
    id: opts.id, name: opts.id, branch_id: opts.branchId ?? null,
    role: { permissions: opts.permissions },
    scope: { level: opts.permissions.all ? 'owner' : 'branch', branchId: opts.branchId ?? null, agentId: null },
  }
}

let db: import('better-sqlite3').Database

beforeAll(async () => {
  const { initDatabase, getDb } = await import('../database')
  await initDatabase()
  db = getDb()

  const { registerBatchHandlers } = await import('../ipc/batches')
  const { registerProductHandlers } = await import('../ipc/products')
  const { registerPurchaseHandlers } = await import('../ipc/purchases')
  const { registerStockHandlers } = await import('../ipc/stocks')
  const { registerOrderHandlers } = await import('../ipc/orders')
  const { registerChitHandlers } = await import('../ipc/chits')
  const { registerCommissionHandlers } = await import('../ipc/commissions')
  const { registerAgentHandlers } = await import('../ipc/agents')
  const { registerAdminHandlers } = await import('../ipc/admin')
  const { registerRegionHandlers } = await import('../ipc/regions')
  const { registerAuthHandlers } = await import('../ipc/auth')
  const { registerInvoiceHandlers } = await import('../ipc/invoices')
  const { registerReturnHandlers } = await import('../ipc/returns')
  const { registerBranchTransferHandlers } = await import('../ipc/branchTransfers')
  const { registerNotificationHandlers } = await import('../ipc/notifications')
  registerBatchHandlers()
  registerProductHandlers(fakeIpcMain)
  registerPurchaseHandlers(fakeIpcMain)
  registerStockHandlers(fakeIpcMain)
  registerOrderHandlers(fakeIpcMain)
  registerChitHandlers(fakeIpcMain)
  registerCommissionHandlers(fakeIpcMain)
  registerAgentHandlers(fakeIpcMain)
  registerAdminHandlers(fakeIpcMain)
  registerRegionHandlers(fakeIpcMain)
  registerAuthHandlers(fakeIpcMain)
  registerInvoiceHandlers(fakeIpcMain)
  registerReturnHandlers()
  registerBranchTransferHandlers(fakeIpcMain)
  registerNotificationHandlers()
})

function seedBranch(id: string, name: string, code: string) {
  db.prepare(`INSERT OR IGNORE INTO branches (id, name, code, address, phone, is_active) VALUES (?,?,?,?,?,1)`)
    .run(id, name, code, 'addr', '0000000000')
}
function seedRole(id: string, name: string) {
  db.prepare(`INSERT OR IGNORE INTO roles (id, name) VALUES (?,?)`).run(id, name)
}
function seedUser(id: string, branchId: string | null) {
  seedRole('qa-sec-role', 'QA Security Role')
  db.prepare(`INSERT OR IGNORE INTO users (id, branch_id, role_id, name, email, password_hash) VALUES (?,?,?,?,?,'x')`)
    .run(id, branchId, 'qa-sec-role', id, `${id}@qa.test`)
}
function seedProduct(id: string, price: number) {
  db.prepare(`INSERT OR IGNORE INTO products (id, category_id, supplier_id, sku, name, unit, cost_price, selling_price, tax_rate, branch_id) VALUES (?,NULL,NULL,?,?,'pcs',?,?,0,NULL)`)
    .run(id, id, id, price * 0.7, price)
}
function seedSupplier(id: string) {
  db.prepare(`INSERT OR IGNORE INTO suppliers (id, name) VALUES (?,?)`).run(id, id)
}


const BR = 'ao-branch'
const ADMIN = makeSession({ id: 'u-ao-admin', permissions: { all: true } })
const CASHIER = makeSession({ id: 'u-ao-cashier', branchId: BR, permissions: { pos: true } })

function seedBase() {
  seedBranch(BR, 'AO Branch', 'AOB')
  seedUser('u-ao-admin', null)
  seedUser('u-ao-cashier', BR)
  db.prepare(`INSERT OR IGNORE INTO customers (id, name, phone) VALUES ('ao-cust','AO Customer','0770000001')`).run()
}
function seedStockedProduct(id: string, price: number, batches: { qty: number; cost: number; date: string }[]) {
  seedProduct(id, price)
  const total = batches.reduce((s, b) => s + b.qty, 0)
  db.prepare(`INSERT INTO stocks (id,product_id,branch_id,quantity,damaged_qty) VALUES (?,?,?,?,0)`).run(`st-${id}`, id, BR, total)
  batches.forEach((b, i) => db.prepare(`INSERT INTO product_batches (id,product_id,branch_id,batch_number,quantity,original_quantity,cost_price,purchase_date,historical_cost_known,status)
    VALUES (?,?,?,?,?,?,?,?,1,'available')`).run(`bt-${id}-${i}`, id, BR, `B${i}`, b.qty, b.qty, b.cost, b.date))
}
function seedAppOrder(id: string, productId: string, qty: number, lockedPrice: number, extra: Record<string, unknown> = {}) {
  db.prepare(`INSERT INTO customer_orders (id,order_number,branch_id,customer_id,customer_name,status,payment_status,total_amount,channel,payment_method,delivery_fee)
    VALUES (?,?,?,?,?,?,?,?,'app',?,?)`).run(id, `ORD-${id}`, BR, 'ao-cust', 'AO Customer', extra.status ?? 'confirmed', extra.payment_status ?? 'unpaid', qty * lockedPrice + Number(extra.delivery_fee ?? 0), extra.payment_method ?? 'cod', Number(extra.delivery_fee ?? 0))
  db.prepare(`INSERT INTO customer_order_items (id,order_id,product_id,quantity,unit_price,line_total) VALUES (?,?,?,?,?,?)`)
    .run(`${id}-i1`, id, productId, qty, lockedPrice, qty * lockedPrice)
}

describe('Convert app order to invoice', () => {
  beforeAll(() => { seedBase(); setSession(ADMIN) })
  const stockOf = (p: string) => (db.prepare('SELECT quantity q FROM stocks WHERE product_id=? AND branch_id=?').get(p, BR) as { q: number }).q

  it('uses the locked order price even if the product price changed, allocates FIFO and records correct profit', async () => {
    sharedStoreData.app_settings = { business_type: 'supermarket' }
    seedStockedProduct('ao-p1', 100, [{ qty: 4, cost: 60, date: '2026-01-01' }, { qty: 6, cost: 80, date: '2026-02-01' }])
    seedAppOrder('ao-o1', 'ao-p1', 6, 90)
    db.prepare(`UPDATE products SET selling_price=120 WHERE id='ao-p1'`).run() // price moved after the order

    const res = await call('orders:convertToInvoice', 'ao-o1')
    expect(res.success).toBe(true)
    const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(res.data.id) as any
    const item = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=?').get(res.data.id) as any
    expect(item.unit_price).toBe(90)
    expect(inv.total_amount).toBe(540)
    expect(inv.due_amount).toBe(540) // COD: due until collected
    expect(stockOf('ao-p1')).toBe(4)

    const allocs = db.prepare('SELECT * FROM sale_batch_allocations WHERE invoice_id=? ORDER BY unit_cost').all(res.data.id) as any[]
    expect(allocs.map(a => [a.quantity, a.unit_cost])).toEqual([[4, 60], [2, 80]])
    const cost = allocs.reduce((s, a) => s + a.quantity * a.unit_cost, 0)
    expect(540 - cost).toBe(140) // profit

    const order = db.prepare('SELECT * FROM customer_orders WHERE id=?').get('ao-o1') as any
    expect(order.invoice_id).toBe(res.data.id)
    expect(inv.source_order_id).toBe('ao-o1')
    expect(order.status).toBe('ready_for_delivery')
  })

  // What the cloud is sent about the order when it is invoiced (the outbox row for customer_orders).
  const queuedOrder = (orderId: string) => {
    const rows = db.prepare(`SELECT payload FROM sync_queue WHERE table_name='customer_orders' AND record_id=?`).all(orderId) as { payload: string }[]
    expect(rows).toHaveLength(1)
    return JSON.parse(rows[0].payload) as Record<string, unknown>
  }

  it('a shipped order is invoiced without moving its status, and only id, invoice_id and released_by are sent to the cloud', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-ks-p1', 50, [{ qty: 10, cost: 30, date: '2026-01-01' }])
    seedAppOrder('ao-ks-o1', 'ao-ks-p1', 2, 45, { status: 'dispatched' })
    // The delivery agent has moved the order on in the cloud; this PC still has the older local copy.
    const res = await call('orders:convertToInvoice', 'ao-ks-o1')
    expect(res.success).toBe(true)

    const order = db.prepare('SELECT status, invoice_id FROM customer_orders WHERE id=?').get('ao-ks-o1') as any
    expect(order.invoice_id).toBe(res.data.id)
    expect(order.status).toBe('dispatched') // not pulled back to ready_for_delivery
    expect(stockOf('ao-ks-p1')).toBe(8) // but the stock is taken

    const sent = queuedOrder('ao-ks-o1')
    expect(Object.keys(sent).sort()).toEqual(['id', 'invoice_id', 'released_by'])
    expect(sent.id).toBe('ao-ks-o1')
    expect(sent.invoice_id).toBe(res.data.id)
    expect(sent).not.toHaveProperty('status')
    expect(sent).not.toHaveProperty('payment_status')
  })

  it('an order that has not shipped is invoiced to ready_for_delivery and that status is sent to the cloud', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-ks-p2', 50, [{ qty: 10, cost: 30, date: '2026-01-01' }])
    seedAppOrder('ao-ks-o2', 'ao-ks-p2', 1, 45, { status: 'confirmed' })
    const res = await call('orders:convertToInvoice', 'ao-ks-o2')
    expect(res.success).toBe(true)
    expect((db.prepare('SELECT status FROM customer_orders WHERE id=?').get('ao-ks-o2') as any).status).toBe('ready_for_delivery')
    const sent = queuedOrder('ao-ks-o2')
    expect(sent.status).toBe('ready_for_delivery')
    expect(sent.invoice_id).toBe(res.data.id)
  })

  const walletOf = () => db.prepare(`SELECT id, balance FROM smartbuy_wallet WHERE customer_id='ao-cust'`).get() as { id: string; balance: number } | undefined
  const queueOrder = (table: string) => (db.prepare(`SELECT table_name, record_id FROM sync_queue WHERE table_name IN ('smartbuy_wallet_transactions','smartbuy_wallet','payments') ORDER BY rowid`).all() as { table_name: string; record_id: string }[])
    .filter(r => r.table_name === table)

  it('an app order paid partly from the Smart Buy wallet takes that money with the reserved ledger id and leaves the rest due', async () => {
    sharedStoreData.app_settings = { business_type: 'supermarket' }
    db.prepare(`INSERT OR REPLACE INTO smartbuy_wallet (id, customer_id, balance) VALUES ('ao-w','ao-cust',500)`).run()
    seedStockedProduct('ao-w-p1', 100, [{ qty: 10, cost: 60, date: '2026-01-01' }])
    seedAppOrder('ao-w-o1', 'ao-w-p1', 4, 100, { delivery_fee: 50 }) // 400 of products + 50 delivery
    db.prepare(`UPDATE customer_orders SET wallet_amount=200, wallet_transaction_id='wtx-ao-w1' WHERE id='ao-w-o1'`).run()

    const res = await call('orders:convertToInvoice', 'ao-w-o1')
    expect(res.success, JSON.stringify(res)).toBe(true)
    const inv = db.prepare('SELECT total_amount, paid_amount, due_amount FROM invoices WHERE id=?').get(res.data.id) as any
    expect(inv).toMatchObject({ total_amount: 450, paid_amount: 200, due_amount: 250 }) // delivery and the rest: cash on delivery
    const debit = db.prepare(`SELECT * FROM smartbuy_wallet_transactions WHERE id='wtx-ao-w1'`).get() as any
    expect(debit).toMatchObject({ transaction_type: 'debit', amount: 200, invoice_id: res.data.id, customer_id: 'ao-cust' })
    const pays = db.prepare('SELECT method, amount, wallet_transaction_id FROM payments WHERE invoice_id=?').all(res.data.id) as any[]
    expect(pays).toEqual([{ method: 'smartbuy_wallet', amount: 200, wallet_transaction_id: 'wtx-ao-w1' }])
    expect(walletOf()!.balance).toBe(300)
    // the ledger line goes to the cloud before the wallet row (the cloud recomputes the balance from the ledger)
    const rows = db.prepare(`SELECT table_name FROM sync_queue WHERE table_name IN ('smartbuy_wallet_transactions','smartbuy_wallet') ORDER BY rowid`).all() as any[]
    expect(rows.map(r => r.table_name).slice(-2)).toEqual(['smartbuy_wallet_transactions', 'smartbuy_wallet'])
    expect(queueOrder('smartbuy_wallet_transactions').some(r => r.record_id === 'wtx-ao-w1')).toBe(true)
  })

  it('when the wallet cannot cover its part on this PC, nothing is invoiced and the order stays as it was', async () => {
    sharedStoreData.app_settings = {}
    db.prepare(`UPDATE smartbuy_wallet SET balance=10 WHERE customer_id='ao-cust'`).run()
    seedStockedProduct('ao-w-p2', 100, [{ qty: 10, cost: 60, date: '2026-01-01' }])
    seedAppOrder('ao-w-o2', 'ao-w-p2', 2, 100)
    db.prepare(`UPDATE customer_orders SET wallet_amount=150, wallet_transaction_id='wtx-ao-w2' WHERE id='ao-w-o2'`).run()
    const res = await call('orders:convertToInvoice', 'ao-w-o2')
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/wallet.*Nothing was invoiced/i)
    expect(db.prepare(`SELECT COUNT(*) c FROM invoices WHERE source_order_id='ao-w-o2'`).get()).toEqual({ c: 0 })
    expect(stockOf('ao-w-p2')).toBe(10)
    expect(walletOf()!.balance).toBe(10)
  })

  it('creates exactly one invoice on a double click', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-p2', 50, [{ qty: 10, cost: 30, date: '2026-01-01' }])
    seedAppOrder('ao-o2', 'ao-p2', 2, 45)
    const [a, b] = await Promise.all([call('orders:convertToInvoice', 'ao-o2'), call('orders:convertToInvoice', 'ao-o2')])
    expect(a.success && b.success).toBe(true)
    expect(a.data.id).toBe(b.data.id)
    expect([a.data.already_existed, b.data.already_existed].sort()).toEqual([false, true])
    expect((db.prepare('SELECT COUNT(*) c FROM invoices WHERE source_order_id=?').get('ao-o2') as any).c).toBe(1)
    expect(stockOf('ao-p2')).toBe(8)
  })

  it('blocks conversion when stock is short and leaves nothing behind', async () => {
    sharedStoreData.app_settings = { business_type: 'supermarket' }
    seedStockedProduct('ao-p3', 10, [{ qty: 1, cost: 5, date: '2026-01-01' }])
    seedAppOrder('ao-o3', 'ao-p3', 3, 10)
    const res = await call('orders:convertToInvoice', 'ao-o3')
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/Not enough stock/)
    expect((db.prepare('SELECT COUNT(*) c FROM invoices WHERE source_order_id=?').get('ao-o3') as any).c).toBe(0)
    expect(stockOf('ao-p3')).toBe(1)
    expect((db.prepare('SELECT invoice_id FROM customer_orders WHERE id=?').get('ao-o3') as any).invoice_id).toBeNull()
  })

  it('refuses non-app orders and unconfirmed orders', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-p4', 10, [{ qty: 5, cost: 5, date: '2026-01-01' }])
    seedAppOrder('ao-o4', 'ao-p4', 1, 10, { status: 'pending' })
    expect((await call('orders:convertToInvoice', 'ao-o4')).success).toBe(false)
    seedAppOrder('ao-o5', 'ao-p4', 1, 10)
    db.prepare(`UPDATE customer_orders SET channel='pos' WHERE id='ao-o5'`).run()
    expect((await call('orders:convertToInvoice', 'ao-o5')).error).toMatch(/Only app orders/)
  })

  it('price change needs a price-edit role, a reason, and writes an audit row', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-p6', 100, [{ qty: 10, cost: 50, date: '2026-01-01' }])
    seedAppOrder('ao-o6', 'ao-p6', 1, 100)
    const change = [{ item_id: 'ao-o6-i1', unit_price: 80 }]

    setSession(CASHIER)
    expect((await call('orders:convertToInvoice', 'ao-o6', { price_overrides: change, reason: 'goodwill' })).error).toMatch(/price-edit/)
    setSession(ADMIN)
    expect((await call('orders:convertToInvoice', 'ao-o6', { price_overrides: change })).error).toMatch(/reason/)

    const ok = await call('orders:convertToInvoice', 'ao-o6', { price_overrides: change, reason: 'goodwill discount' })
    expect(ok.success).toBe(true)
    expect((db.prepare('SELECT unit_price p FROM invoice_items WHERE invoice_id=?').get(ok.data.id) as any).p).toBe(80)
    const audit = db.prepare(`SELECT * FROM audit_logs WHERE action='APP_ORDER_PRICE_OVERRIDE' AND record_id=?`).get(ok.data.id) as any
    expect(audit).toBeTruthy()
    expect(String(audit.new_values)).toContain('goodwill discount')
  })

  it('bank-slip order verified as paid is invoiced as paid; later "paid" settles a COD invoice', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-p7', 100, [{ qty: 10, cost: 50, date: '2026-01-01' }])
    seedAppOrder('ao-o7', 'ao-p7', 1, 100, { payment_status: 'paid', payment_method: 'bank_transfer' })
    const paid = await call('orders:convertToInvoice', 'ao-o7')
    const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(paid.data.id) as any
    expect([inv.paid_amount, inv.due_amount]).toEqual([100, 0])
    expect((db.prepare('SELECT method FROM payments WHERE invoice_id=?').get(paid.data.id) as any).method).toBe('bank_transfer')

    seedAppOrder('ao-o8', 'ao-p7', 1, 100)
    const cod = await call('orders:convertToInvoice', 'ao-o8')
    expect((db.prepare('SELECT due_amount d FROM invoices WHERE id=?').get(cod.data.id) as any).d).toBe(100)
    await call('orders:updateStatus', 'ao-o8', 'delivered', { payment_status: 'paid' })
    const after = db.prepare('SELECT paid_amount p, due_amount d FROM invoices WHERE id=?').get(cod.data.id) as any
    expect([after.p, after.d]).toEqual([100, 0])
  })

  it('COD due on the invoice equals the order total including the delivery fee, shown separately', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-p9', 100, [{ qty: 10, cost: 50, date: '2026-01-01' }])
    seedAppOrder('ao-o9', 'ao-p9', 2, 100, { delivery_fee: 350 })
    const res = await call('orders:convertToInvoice', 'ao-o9')
    const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(res.data.id) as any
    const ord = db.prepare('SELECT total_amount t FROM customer_orders WHERE id=?').get('ao-o9') as any
    expect(ord.t).toBe(550)
    expect(inv.total_amount).toBe(550)
    expect(inv.due_amount).toBe(ord.t)
    expect(inv.delivery_fee).toBe(350)
    expect(inv.subtotal).toBe(200)
    expect(stockOf('ao-p9')).toBe(8) // no stock line for the fee
    expect((db.prepare('SELECT COUNT(*) c FROM invoice_items WHERE invoice_id=?').get(res.data.id) as any).c).toBe(1)
    await call('orders:updateStatus', 'ao-o9', 'delivered', { payment_status: 'paid' })
    const after = db.prepare('SELECT paid_amount p, due_amount d FROM invoices WHERE id=?').get(res.data.id) as any
    expect([after.p, after.d]).toEqual([550, 0])
  })

  it('cannot be dispatched before it is invoiced; one that left without an invoice is invoiced without moving it back', async () => {
    sharedStoreData.app_settings = {}
    setSession(ADMIN)
    seedStockedProduct('ao-p21', 100, [{ qty: 5, cost: 50, date: '2026-01-01' }])
    const statusOf = (id: string) => (db.prepare('SELECT status s FROM customer_orders WHERE id=?').get(id) as { s: string }).s

    seedAppOrder('ao-o21', 'ao-p21', 2, 100, { status: 'ready_for_delivery' })
    expect(await call('orders:updateStatus', 'ao-o21', 'dispatched')).toMatchObject({ success: false, error: 'Convert to invoice first' })
    expect([statusOf('ao-o21'), stockOf('ao-p21')]).toEqual(['ready_for_delivery', 5])
    expect((await call('orders:convertToInvoice', 'ao-o21')).success).toBe(true)
    expect((await call('orders:updateStatus', 'ao-o21', 'dispatched')).success).toBe(true)
    expect([statusOf('ao-o21'), stockOf('ao-p21')]).toEqual(['dispatched', 3])

    seedAppOrder('ao-o22', 'ao-p21', 1, 100, { status: 'in_transit' })
    db.prepare('DELETE FROM sync_queue').run()
    expect((await call('orders:convertToInvoice', 'ao-o22')).success).toBe(true)
    expect([statusOf('ao-o22'), stockOf('ao-p21')]).toEqual(['in_transit', 2])
    const pushed = db.prepare("SELECT payload FROM sync_queue WHERE table_name='customer_orders' AND record_id='ao-o22'").get() as { payload: string }
    expect(JSON.parse(pushed.payload)).toHaveProperty('invoice_id')
    expect(JSON.parse(pushed.payload)).not.toHaveProperty('status')
    expect((await call('orders:updateStatus', 'ao-o22', 'delivered')).success).toBe(true)
  })

  it('re-checks the server first, so a stale screen cannot revive a cancelled order or deduct stock', async () => {
    setSession(ADMIN)
    seedStockedProduct('ao-p31', 100, [{ qty: 5, cost: 50, date: '2026-01-01' }])
    const { CloudApi } = await import('../services/cloudApi')
    const { getSyncService } = await import('../services/syncService')
    const background = vi.spyOn(getSyncService(), 'runSoon').mockImplementation(() => undefined)
    const server = vi.spyOn(CloudApi.prototype, 'related')
    sharedStoreData.app_settings = { cloud_api_url: 'http://127.0.0.1:9', cloud_api_key: 'test-key' }
    const orderRow = (id: string) => db.prepare('SELECT status, invoice_id FROM customer_orders WHERE id=?').get(id)
    const invoices = (id: string) => (db.prepare('SELECT COUNT(*) c FROM invoices WHERE source_order_id=?').get(id) as { c: number }).c
    const queued = (id: string) => (db.prepare('SELECT COUNT(*) c FROM sync_queue WHERE record_id=?').get(id) as { c: number }).c
    const untouched = (id: string, status: string) => {
      expect([orderRow(id), invoices(id), queued(id), stockOf('ao-p31')]).toEqual([{ status, invoice_id: null }, 0, 0, 5])
    }
    try {
      seedAppOrder('ao-o31', 'ao-p31', 1, 100)
      server.mockResolvedValue([{ id: 'ao-o31', status: 'cancelled' }])
      const refused = await call('orders:convertToInvoice', 'ao-o31', { expected_status: 'confirmed' })
      expect(refused).toMatchObject({ success: false, changed: true })
      expect(refused.error).toMatch(/Nothing was invoiced\. Changed to cancelled on the server/)
      server.mockResolvedValue([{ id: 'ao-o31', status: 'dispatched' }])
      expect((await call('orders:convertToInvoice', 'ao-o31')).error).toMatch(/Changed to dispatched on the server/)
      server.mockResolvedValue([{ id: 'ao-o31', status: 'confirmed', invoice_id: 'made-elsewhere' }])
      expect((await call('orders:convertToInvoice', 'ao-o31')).error).toMatch(/Invoiced on another device/)
      untouched('ao-o31', 'confirmed')

      // a background sync brings the cancellation in while the server is being asked
      seedAppOrder('ao-o32', 'ao-p31', 1, 100)
      server.mockImplementation(async () => {
        db.prepare("UPDATE customer_orders SET status='cancelled' WHERE id='ao-o32'").run()
        return [{ id: 'ao-o32', status: 'confirmed' }]
      })
      expect(await call('orders:convertToInvoice', 'ao-o32')).toMatchObject({ success: false, changed: true })
      untouched('ao-o32', 'cancelled')
      // already cancelled on this PC while the screen still showed it confirmed
      server.mockClear()
      expect((await call('orders:convertToInvoice', 'ao-o32', { expected_status: 'confirmed' })).error).toMatch(/Changed to cancelled since this screen loaded/)
      expect(server).not.toHaveBeenCalled()

      // the server agrees: invoiced once, even on a double click
      server.mockResolvedValue([{ id: 'ao-o31', status: 'confirmed' }])
      const [a, b] = await Promise.all([call('orders:convertToInvoice', 'ao-o31'), call('orders:convertToInvoice', 'ao-o31')])
      expect([a.success, b.success, a.data.id === b.data.id, a.warning]).toEqual([true, true, true, undefined])
      expect([invoices('ao-o31'), stockOf('ao-p31')]).toEqual([1, 4])

      // offline: still invoiced, with a warning
      seedAppOrder('ao-o33', 'ao-p31', 1, 100)
      server.mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'))
      expect((await call('orders:convertToInvoice', 'ao-o33')).warning).toMatch(/Could not check the server/)
      expect([invoices('ao-o33'), stockOf('ao-p31')]).toEqual([1, 3])
    } finally {
      server.mockRestore()
      background.mockRestore()
      sharedStoreData.app_settings = {}
    }
  })

  it('app order with a taxed product gives the same invoice as a counter sale (subtotal, tax, total)', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-p10', 100, [{ qty: 20, cost: 50, date: '2026-01-01' }])
    db.prepare(`UPDATE products SET tax_rate=10 WHERE id='ao-p10'`).run()

    // Counter sale: 2 x 100 + 10% tax on top.
    setSession(ADMIN)
    const counter = await call('invoices:create', {
      bill_type: 'RETAIL', branch_id: BR, customer_id: 'ao-cust', paid_amount: 220,
      items: [{ product_id: 'ao-p10', quantity: 2, unit_price: 100, discount_pct: 0 }],
      payments: [{ method: 'cash', amount: 220 }],
    })
    expect(counter.success).toBe(true)
    const c = db.prepare('SELECT subtotal, tax_amount, total_amount FROM invoices WHERE id=?').get(counter.data.id) as any
    expect([c.subtotal, c.tax_amount, c.total_amount]).toEqual([200, 20, 220])

    // App order: the server locked the final price 110 (net 100 + 10%), with the snapshot columns.
    seedAppOrder('ao-o10', 'ao-p10', 2, 110)
    db.prepare(`UPDATE customer_order_items SET net_unit_price=100, tax_rate=10, tax_amount=20 WHERE order_id='ao-o10'`).run()
    db.prepare(`UPDATE products SET selling_price=130 WHERE id='ao-p10'`).run() // price moved after the order
    const res = await call('orders:convertToInvoice', 'ao-o10')
    expect(res.success).toBe(true)
    const a = db.prepare('SELECT subtotal, tax_amount, total_amount, due_amount FROM invoices WHERE id=?').get(res.data.id) as any
    const item = db.prepare('SELECT unit_price, tax_amount, line_total FROM invoice_items WHERE invoice_id=?').get(res.data.id) as any
    expect([a.subtotal, a.tax_amount, a.total_amount]).toEqual([c.subtotal, c.tax_amount, c.total_amount])
    expect(a.due_amount).toBe(220) // what the customer saw and the agent collects
    expect([item.unit_price, item.tax_amount, item.line_total]).toEqual([100, 20, 220])
  })

  it('legacy app order without a snapshot keeps the tax inside the locked price', async () => {
    sharedStoreData.app_settings = {}
    seedStockedProduct('ao-p11', 110, [{ qty: 10, cost: 50, date: '2026-01-01' }])
    db.prepare(`UPDATE products SET tax_rate=10 WHERE id='ao-p11'`).run()
    seedAppOrder('ao-o11', 'ao-p11', 2, 110)
    const res = await call('orders:convertToInvoice', 'ao-o11')
    const inv = db.prepare('SELECT total_amount, tax_amount FROM invoices WHERE id=?').get(res.data.id) as any
    expect([inv.total_amount, inv.tax_amount]).toEqual([220, 20])
  })
})
