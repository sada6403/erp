// POS order management: paged/filtered list, order detail, batch confirm / dispatch, cancel, the invoice-before-dispatch
// rule and the server re-check, against a real SQLite database.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orders-qa-'))
const hoisted = vi.hoisted(() => ({ registry: new Map<string, (...args: unknown[]) => unknown>() }))
const handle = vi.hoisted(() => () => {})

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false, whenReady: () => Promise.resolve(), on: handle },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { hoisted.registry.set(channel, fn) }, on: handle },
  dialog: { showSaveDialog: async () => ({ canceled: true, filePath: undefined }) }, // the PDF test stops at the save dialog: reaching it means access was granted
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

const BR_A = 'branch-a', BR_B = 'branch-b'
const session = (id: string, branch: string | null, permissions: Record<string, unknown>) => {
  store.auth_user = { id, name: id, branch_id: branch, role: { permissions }, scope: { level: permissions.all ? 'owner' : 'branch', branchId: branch, agentId: null } }
}
const admin = () => session('admin-u', null, { all: true })
const cashierA = () => session('cashier-a', BR_A, { pos: true })

let db: import('better-sqlite3').Database

function insert(table: string, row: Record<string, unknown>) {
  const keys = Object.keys(row)
  db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(k => `@${k}`).join(',')})`).run(row)
}
let seq = 0
function order(id: string, over: Record<string, unknown> = {}) {
  insert('customer_orders', {
    id, order_number: `N-${id}`, branch_id: BR_A, customer_name: `Customer ${id}`, status: 'pending', payment_status: 'unpaid',
    total_amount: 100, channel: 'pos', created_at: `2026-11-10 08:00:${String(seq++ % 60).padStart(2, '0')}`, ...over,
  })
}
const statusOf = (id: string) => (db.prepare('SELECT status FROM customer_orders WHERE id=?').get(id) as { status: string }).status
const count = (sql: string, ...p: unknown[]) => (db.prepare(sql).get(...p) as { n: number }).n
const list = async (filters: Record<string, unknown> = {}) => {
  const r = await call('orders:list', filters)
  expect(r.success).toBe(true)
  return { ...r, ids: r.data.map((o: any) => o.id) as string[] }
}

beforeAll(async () => {
  const { initDatabase, getDb } = await import('../database')
  await initDatabase()
  db = getDb()
  const { getSyncService } = await import('../services/syncService')
  vi.spyOn(getSyncService(), 'runSoon').mockImplementation(() => undefined) // no background pushes during these tests
  const { registerOrderHandlers } = await import('../ipc/orders')
  registerOrderHandlers({ handle: (c: string, fn: (...a: unknown[]) => unknown) => { hoisted.registry.set(c, fn) }, on: handle } as unknown as import('electron').IpcMain)

  for (const [id, code] of [[BR_A, 'OQA'], [BR_B, 'OQB']]) insert('branches', { id, name: id, code, is_active: 1 })
  insert('roles', { id: 'role-orders', name: 'Orders QA' })
  for (const id of ['admin-u', 'cashier-a']) insert('users', { id, name: id === 'admin-u' ? 'Asha Admin' : 'Kumar Cashier', email: `${id}@x.test`, password_hash: 'x', role_id: 'role-orders', branch_id: BR_A })
  insert('customers', { id: 'cust-1', name: 'Nimal Perera', phone: '0771234567', email: 'nimal@x.test' })
  insert('agents', { id: 'agent-1', code: 'AG9', name: 'Delivery Dan', phone: '0700000000', branch_id: BR_A, status: 'active' })
  insert('products', { id: 'p-rice', name: 'Rice (renamed)', sku: 'R1', unit: 'g', cost_price: 1, selling_price: 2 })
  insert('products', { id: 'p-soap', name: 'Soap', sku: 'S1', unit: 'packet', cost_price: 1, selling_price: 2 })
  insert('products', { id: 'p-blank', name: 'Blank', sku: 'B1', unit: '', cost_price: 1, selling_price: 2 })
  insert('product_uom', { id: 'uom-1', product_id: 'p-rice', uom_name: 'kg', is_base: 1 })
})
beforeEach(() => {
  delete store.app_settings // not connected to a cloud unless a test says so
  db.exec(`DELETE FROM customer_order_items; DELETE FROM invoices; DELETE FROM customer_orders; DELETE FROM sync_queue; DELETE FROM audit_logs`)
  admin()
})

const invoice = (id: string, number: string, over: Record<string, unknown> = {}) => insert('invoices', {
  id, invoice_number: number, branch_id: BR_A, cashier_id: 'admin-u', bill_type: 'RETAIL', status: 'completed', total_amount: 100, paid_amount: 40, due_amount: 60, ...over,
})

describe('orders:list', () => {
  it('pages newest first, reports the total and never points past the last page', async () => {
    for (let i = 0; i < 23; i++) order(`o${String(i).padStart(2, '0')}`, { created_at: `2026-11-${String(i + 1).padStart(2, '0')} 08:00:00`, delivery_otp_hash: 'secret' })
    const first = await list({ page_size: 10 })
    expect([first.total, first.page, first.data.length, first.ids[0]]).toEqual([23, 1, 10, 'o22'])
    const last = await list({ page_size: 10, page: 3 })
    expect(last.ids).toEqual(['o02', 'o01', 'o00'])
    expect((await list({ page_size: 10, page: 99 })).page).toBe(3)
    expect((await list({ page_size: 1 })).page_size).toBe(10)
    expect(first.data[0]).not.toHaveProperty('delivery_otp_hash')
  })

  it('sorts and filters by Sri Lanka day across both stored timestamp formats', async () => {
    order('utc-late', { created_at: '2026-11-29T20:00:00.000Z' }) // 30 Nov 01:30 in Colombo
    order('plain', { created_at: '2026-11-29 10:00:00' })         // 29 Nov 15:30
    order('next', { created_at: '2026-11-30 19:00:00' })          // 1 Dec 00:30
    expect((await list()).ids).toEqual(['next', 'utc-late', 'plain'])
    expect((await list({ date_from: '2026-11-30', date_to: '2026-11-30' })).ids).toEqual(['utc-late'])
    expect((await list({ date_to: '2026-11-29' })).ids).toEqual(['plain'])
    expect((await list({ date_from: 'junk' })).total).toBe(3)
  })

  it('searches number, customer, phone, payment reference and invoice number, treating % and _ as text', async () => {
    order('a', { customer_name: 'Nimal 100% Perera', customer_phone: '0771234567', payment_reference: 'BANK-55' })
    order('b', { customer_name: 'Sunil', channel: 'app', invoice_id: 'inv-b' })
    order('c', { customer_name: 'Kamal_S' })
    invoice('inv-b', 'RT-0042')
    invoice('inv-c', 'RT-0099', { source_order_id: 'c' })
    expect((await list({ search: 'N-b' })).ids).toEqual(['b'])
    expect((await list({ search: '12345' })).ids).toEqual(['a'])
    expect((await list({ search: 'bank-55' })).ids).toEqual(['a'])
    expect((await list({ search: 'RT-0042' })).ids).toEqual(['b'])
    expect((await list({ search: '0099' })).ids).toEqual(['c'])
    expect((await list({ search: '%' })).ids).toEqual(['a'])
    expect((await list({ search: '_' })).ids).toEqual(['c'])
    expect((await list({ search: "x' OR 1=1 --" })).total).toBe(0)
  })

  it('combines filters, and keeps a branch user inside their branch whatever they ask for', async () => {
    order('a1', { status: 'confirmed', channel: 'app' })
    order('a2')
    order('b1', { branch_id: BR_B, status: 'confirmed' })
    expect((await list({ status: 'confirmed' })).ids.sort()).toEqual(['a1', 'b1'])
    expect((await list({ status: 'confirmed', channel: 'app' })).ids).toEqual(['a1'])
    expect((await list({ branch_id: BR_B })).ids).toEqual(['b1'])
    cashierA()
    expect((await list()).ids.sort()).toEqual(['a1', 'a2'])
    expect((await list({ branch_id: BR_B })).ids.sort()).toEqual(['a1', 'a2'])
    session('stock-only', BR_A, { inventory: true })
    expect((await call('orders:list', {})).success).toBe(false)
    expect((await call('orders:get', 'a1')).success).toBe(false)
  })
})

describe('orders:exportPdf (Super Admin + branch managers, own branch)', () => {
  const manager = (branch: string | null) => session('mgr-' + branch, branch, { employees: true, pos: true })
  it('a Super Admin and the branch manager of the order\'s branch reach the save dialog', async () => {
    order('pdf-a', { branch_id: BR_A })
    expect(await call('orders:exportPdf', 'pdf-a')).toEqual({ success: false, cancelled: true })
    manager(BR_A)
    expect(await call('orders:exportPdf', 'pdf-a')).toEqual({ success: false, cancelled: true })
  })
  it('a branch manager cannot export another branch\'s order, and a manager with no branch cannot export at all', async () => {
    order('pdf-b', { branch_id: BR_B })
    manager(BR_A)
    expect(await call('orders:exportPdf', 'pdf-b')).toEqual({ success: false, error: 'Order not found' })
    manager(null)
    expect((await call('orders:exportPdf', 'pdf-b')).success).toBe(false)
    expect((await call('orders:exportPdf', 'pdf-b')).cancelled).toBeUndefined()
  })
  it('a cashier and a stock-only user are refused even for their own branch', async () => {
    order('pdf-c', { branch_id: BR_A })
    cashierA()
    expect((await call('orders:exportPdf', 'pdf-c')).error).toMatch(/Super Admin or a branch manager/)
    session('stock-only', BR_A, { inventory: true })
    expect((await call('orders:exportPdf', 'pdf-c')).success).toBe(false)
  })
})

describe('orders:get', () => {
  it('returns lines with the order-time name and the POS unit, customer, agent, invoice and who placed it', async () => {
    order('app1', { channel: 'app', customer_id: 'cust-1', customer_name: 'Recipient Rani', customer_address: '12 Temple Rd', assigned_agent_id: 'agent-1', delivery_fee: 150, delivery_otp_hash: 'secret', invoice_id: 'inv-1' })
    invoice('inv-1', 'RT-0001')
    const item = (id: string, product_id: string, over: Record<string, unknown> = {}) => insert('customer_order_items', { id, order_id: 'app1', product_id, quantity: 1, unit_price: 10, line_total: 10, ...over })
    item('i1', 'p-rice', { quantity: 0.25, product_name: 'Rice (as ordered)' })
    item('i2', 'p-soap')
    item('i3', 'p-blank', { variant_name: 'Large' })
    const { data } = await call('orders:get', 'app1')
    expect(data.items.map((i: any) => [i.product_name, i.quantity, i.unit])).toEqual([['Rice (as ordered)', 0.25, 'kg'], ['Soap', 1, 'packet'], ['Blank', 1, 'pcs']])
    expect(data).toMatchObject({ customer_name: 'Recipient Rani', account_name: 'Nimal Perera', customer_address: '12 Temple Rd', assigned_agent_name: 'Delivery Dan', assigned_agent_code: 'AG9', branch_name: BR_A, invoice_number: 'RT-0001' })
    expect(data.invoice).toMatchObject({ paid_amount: 40, due_amount: 60 })
    expect(data.placed_by).toEqual({ type: 'customer_app', name: 'Nimal Perera' })
    expect(data.on_behalf_of).toBeNull()
    expect(data).not.toHaveProperty('delivery_otp_hash')
  })

  it('a line whose product left the catalog and has no order-time name says so plainly (not "Unknown product"); a present product gives name, photo and no flag', async () => {
    order('gone', { channel: 'app' })
    db.pragma('foreign_keys = OFF') // such lines exist on real PCs: the product was deleted after the order was saved (sync inserts them with the check off)
    insert('customer_order_items', { id: 'g1', order_id: 'gone', product_id: 'p-deleted-long-ago', quantity: 2, unit_price: 10, line_total: 20 })
    insert('customer_order_items', { id: 'g2', order_id: 'gone', product_id: 'p-rice', quantity: 1, unit_price: 10, line_total: 10 })
    insert('customer_order_items', { id: 'g3', order_id: 'gone', product_id: 'p-deleted-long-ago', quantity: 1, unit_price: 5, line_total: 5, product_name: '  Carrot  ' })
    db.pragma('foreign_keys = ON')
    const { data } = await call('orders:get', 'gone')
    const by = (id: string) => data.items.find((i: any) => i.id === id)
    expect(by('g1')).toMatchObject({ product_name: 'Product no longer in the catalog', product_missing: 1, product_image: null, quantity: 2, line_total: 20 })
    expect(by('g2')).toMatchObject({ product_name: 'Rice (renamed)', product_missing: 0 })
    expect(by('g3')).toMatchObject({ product_name: 'Carrot', product_missing: 1 }) // the order-time name still wins when the product itself is gone
  })

  it('names the field agent who placed an order for a customer, and the customer it was placed for', async () => {
    order('app-by-agent', { channel: 'app', customer_id: 'cust-1', customer_name: 'Recipient Rani', placed_by_agent_id: 'agent-1', on_behalf_of_customer_id: 'cust-1' })
    const { data } = await call('orders:get', 'app-by-agent')
    expect(data.placed_by).toEqual({ type: 'agent', name: 'Delivery Dan' })
    expect(data.on_behalf_of).toBe('Nimal Perera')
  })

  it('names the staff member for a counter order and hides another branch', async () => {
    cashierA()
    const created = await call('orders:create', { customer_name: 'Walk In', items: [{ product_id: 'p-soap', quantity: 2, unit_price: 5 }] })
    const { data } = await call('orders:get', created.data.id)
    expect(data.placed_by).toEqual({ type: 'pos_staff', name: 'Kumar Cashier' })
    expect(data.on_behalf_of).toBe('Walk In')
    expect(data.history).toEqual([expect.objectContaining({ kind: 'status', status: 'pending', by: 'Kumar Cashier' })])
    order('other', { branch_id: BR_B })
    expect(await call('orders:get', 'other')).toEqual({ success: false, error: 'Order not found' })
    expect(await call('orders:get', 'missing')).toEqual({ success: false, error: 'Order not found' })
  })

  it('builds one timeline from the cloud history and this PC’s log, without counting a change twice', async () => {
    order('h', {
      channel: 'app', status: 'pending', created_at: '2026-11-10T08:00:00.000Z',
      status_history: JSON.stringify([{ status: 'pending', at: '2026-11-10T08:00:00.000Z' }]),
    })
    await call('orders:updateStatus', 'h', 'confirmed')
    await call('orders:assignAgent', 'h', 'agent-1')
    // the cloud appends its own entry for the confirmation, then the delivery agent's change made on the phone
    db.prepare('UPDATE customer_orders SET status=?, status_history=? WHERE id=?').run('in_transit', JSON.stringify([
      { status: 'pending', at: '2026-11-10T08:00:00.000Z' }, { status: 'confirmed', at: '2099-01-01T00:00:00.000Z' }, { status: 'in_transit', at: '2099-01-02T00:00:00.000Z' },
    ]), 'h')
    const { data } = await call('orders:get', 'h')
    expect(data.history.map((e: any) => [e.kind, e.status ?? e.detail, e.by])).toEqual([
      ['status', 'pending', null], ['status', 'confirmed', 'Asha Admin'], ['agent', 'Delivery Dan', 'Asha Admin'], ['status', 'in_transit', null],
    ])
  })

  it('still shows the current status and dispatch time of an order with no recorded history', async () => {
    order('bare', { status: 'delivered', dispatch_at: '2026-11-11 09:00:00', delivered_at: '2026-11-12 09:00:00' })
    order('odd', { status: 'preparing' })
    expect((await call('orders:get', 'bare')).data.history.map((e: any) => e.status)).toEqual(['pending', 'dispatched', 'delivered'])
    expect((await call('orders:get', 'odd')).data.history.at(-1)).toMatchObject({ status: 'preparing', at: null })
  })
})

describe('orders:bulkUpdateStatus', () => {
  const bulk = (ids: string[], action: string, options?: Record<string, unknown>) => call('orders:bulkUpdateStatus', ids, action, options)
  const reasons = (data: any) => Object.fromEntries(data.skipped.map((s: any) => [s.id, s.reason]))

  it('previews without writing, then confirms only what it previewed, with audit and sync per order', async () => {
    order('p1'); order('p2'); order('done', { status: 'delivered' })
    order('call', { channel: 'app', needs_call_confirmation: 1 })
    const ids = ['p1', 'p2', 'done', 'call', 'ghost', 'p1']
    const preview = (await bulk(ids, 'confirm', { preview: true })).data
    expect(preview.eligible.map((o: any) => o.id)).toEqual(['p1', 'p2'])
    expect(reasons(preview)).toEqual({ done: 'Already delivered', call: 'Call the customer to confirm first', ghost: 'Order not found' })
    expect(preview.needs_call).toBe(1)
    expect(count("SELECT COUNT(*) n FROM customer_orders WHERE status='confirmed'")).toBe(0)
    expect(count('SELECT COUNT(*) n FROM sync_queue')).toBe(0)
    expect(count('SELECT COUNT(*) n FROM audit_logs')).toBe(0)

    const done = (await bulk(ids, 'confirm')).data
    expect(done.eligible.map((o: any) => o.id)).toEqual(['p1', 'p2'])
    expect([statusOf('p1'), statusOf('p2'), statusOf('call'), statusOf('done')]).toEqual(['confirmed', 'confirmed', 'pending', 'delivered'])
    expect(db.prepare("SELECT approved_by FROM customer_orders WHERE id='p1'").get()).toEqual({ approved_by: 'admin-u' })
    expect(count("SELECT COUNT(*) n FROM sync_queue WHERE table_name='customer_orders' AND record_id IN ('p1','p2')")).toBe(2)
    expect(count(`SELECT COUNT(*) n FROM audit_logs WHERE action='ORDER_STATUS_UPDATED' AND new_values LIKE '%"bulk":true%'`)).toBe(2)

    expect((await bulk(['call'], 'confirm', { include_call_flagged: true })).data.eligible).toHaveLength(1)
    expect(statusOf('call')).toBe('confirmed')
  })

  it('dispatches confirmed orders, but never an app order that has no invoice yet', async () => {
    order('pos', { status: 'confirmed' })
    order('packed', { status: 'ready_for_delivery' })
    order('new', { status: 'pending' })
    order('gone', { status: 'cancelled' })
    order('app-raw', { channel: 'app', status: 'confirmed' })
    order('app-linked', { channel: 'app', status: 'confirmed', invoice_id: 'inv-l' })
    order('app-source', { channel: 'app', status: 'processing' })
    invoice('inv-l', 'RT-1')
    invoice('inv-s', 'RT-2', { source_order_id: 'app-source' })
    const { data } = await bulk(['pos', 'packed', 'new', 'gone', 'app-raw', 'app-linked', 'app-source'], 'dispatch')
    expect(data.eligible.map((o: any) => o.id)).toEqual(['pos', 'packed', 'app-linked', 'app-source'])
    expect(reasons(data)).toEqual({ new: 'Not confirmed yet', gone: 'Already cancelled', 'app-raw': 'Convert to invoice first' })
    expect(statusOf('app-raw')).toBe('confirmed')
    expect(count("SELECT COUNT(*) n FROM customer_orders WHERE status='dispatched' AND dispatch_at IS NOT NULL")).toBe(4)
  })

  it('refuses other branches, other roles, unknown actions and oversized selections', async () => {
    order('mine'); order('theirs', { branch_id: BR_B })
    cashierA()
    const { data } = await bulk(['mine', 'theirs'], 'confirm')
    expect(reasons(data)).toEqual({ theirs: 'Order not found' })
    expect([statusOf('mine'), statusOf('theirs')]).toEqual(['confirmed', 'pending'])
    expect((await bulk(['mine'], 'cancel')).success).toBe(false)
    expect((await bulk(['mine'], 'toString')).success).toBe(false)
    expect((await bulk([], 'confirm')).success).toBe(false)
    expect((await bulk(Array.from({ length: 201 }, (_, i) => `x${i}`), 'confirm')).success).toBe(false)
    session('stock-only', BR_A, { inventory: true })
    expect((await bulk(['mine'], 'dispatch')).success).toBe(false)
    expect(statusOf('mine')).toBe('confirmed')
  })
})

describe('an app order needs a standing invoice before it ships', () => {
  it('refuses every shipping status without one, and says what to do when the invoice was cancelled', async () => {
    order('raw', { channel: 'app', status: 'ready_for_delivery' })
    for (const next of ['dispatched', 'in_transit', 'delivered']) {
      expect(await call('orders:updateStatus', 'raw', next)).toEqual({ success: false, error: 'Convert to invoice first' })
    }
    order('void', { channel: 'app', status: 'ready_for_delivery', invoice_id: 'inv-v' })
    invoice('inv-v', 'RT-9', { status: 'cancelled' })
    expect((await call('orders:updateStatus', 'void', 'dispatched')).error).toBe('Invoice RT-9 was cancelled: cancel this order')
    expect((await call('orders:bulkUpdateStatus', ['void'], 'dispatch')).data.skipped[0].reason).toMatch(/was cancelled/)
    expect([statusOf('raw'), statusOf('void')]).toEqual(['ready_for_delivery', 'ready_for_delivery'])
    expect(count('SELECT COUNT(*) n FROM sync_queue')).toBe(0)

    order('counter', { status: 'ready_for_delivery' })
    expect((await call('orders:updateStatus', 'counter', 'dispatched')).success).toBe(true)
  })
})

describe('orders:cancel', () => {
  const cancel = (id: string, reason: unknown = 'Customer phoned', options?: Record<string, unknown>) => call('orders:cancel', id, reason, options)
  const manager = () => session('manager-a', BR_A, { pos: true, employees: true })

  it('lets a manager cancel their branch’s order with a reason, which is synced, audited and shown in the history', async () => {
    insert('users', { id: 'manager-a', name: 'Mala Manager', email: 'manager-a@x.test', password_hash: 'x', role_id: 'role-orders', branch_id: BR_A })
    order('c1', { channel: 'app', status: 'confirmed' })
    manager()
    expect(await cancel('c1', '  Out of stock  ')).toEqual({ success: true, warning: undefined })
    expect(statusOf('c1')).toBe('cancelled')
    const pushed = db.prepare("SELECT payload FROM sync_queue WHERE table_name='customer_orders' AND record_id='c1'").get() as { payload: string }
    expect(JSON.parse(pushed.payload)).toMatchObject({ status: 'cancelled' })
    const audit = db.prepare("SELECT new_values, user_id FROM audit_logs WHERE action='ORDER_CANCELLED' AND record_id='c1'").get() as { new_values: string; user_id: string }
    expect([audit.user_id, JSON.parse(audit.new_values)]).toEqual(['manager-a', { status: 'cancelled', reason: 'Out of stock', previous_status: 'confirmed' }])
    expect((await call('orders:get', 'c1')).data.history.at(-1)).toMatchObject({ status: 'cancelled', detail: 'Out of stock', by: 'Mala Manager' })
    // a cancelled order stays cancelled
    expect((await cancel('c1')).error).toBe('This order is already cancelled')
    expect((await call('orders:updateStatus', 'c1', 'confirmed')).error).toBe('This order is already cancelled')
    expect((await call('orders:bulkUpdateStatus', ['c1'], 'confirm')).data.eligible).toEqual([])
    expect(statusOf('c1')).toBe('cancelled')
  })

  it('refuses cashiers, other branches, a missing reason, finished orders and a status change through the other buttons', async () => {
    order('mine'); order('theirs', { branch_id: BR_B }); order('done', { status: 'delivered' })
    cashierA()
    expect((await cancel('mine')).error).toMatch(/Manager access/)
    manager()
    expect((await cancel('theirs')).success).toBe(false)
    for (const bad of ['', '  a ', null, 'x'.repeat(501)]) expect((await cancel('mine', bad)).error).toMatch(/reason/)
    expect((await cancel('done')).error).toBe('This order is already delivered')
    expect((await call('orders:updateStatus', 'mine', 'cancelled')).success).toBe(false)
    expect((await cancel('mine', 'Duplicate', { expected_status: 'confirmed' })).changed).toBe(true)
    expect([statusOf('mine'), statusOf('theirs'), statusOf('done')]).toEqual(['pending', 'pending', 'delivered'])
    expect(count('SELECT COUNT(*) n FROM sync_queue')).toBe(0)
  })

  it('waits for the invoice to be cancelled, so invoiced stock is not left deducted', async () => {
    order('inv', { channel: 'app', status: 'ready_for_delivery', invoice_id: 'inv-c1' })
    expect((await cancel('inv')).error).toMatch(/not synced/)
    invoice('inv-c1', 'RT-77', { source_order_id: 'inv' })
    expect((await cancel('inv')).error).toBe('Cancel invoice RT-77 first, so its stock is returned')
    db.prepare("UPDATE invoices SET status='cancelled' WHERE id='inv-c1'").run()
    expect((await cancel('inv')).success).toBe(true)
    expect(statusOf('inv')).toBe('cancelled')
  })
})

describe('server re-check before a status change', () => {
  let related: import('vitest').MockInstance
  const server = (rows: Record<string, unknown>[]) => related.mockResolvedValue(rows)
  const at = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, status, ...over })
  const unsent = (id: string) => insert('sync_queue', { id: `q-${id}`, table_name: 'customer_orders', record_id: id, operation: 'UPDATE', payload: '{}', status: 'pending' })

  beforeEach(async () => {
    const { CloudApi } = await import('../services/cloudApi')
    related?.mockRestore()
    related = vi.spyOn(CloudApi.prototype, 'related')
    store.app_settings = { cloud_api_url: 'http://127.0.0.1:9', cloud_api_key: 'test-key' }
  })

  it('saves when the server agrees, and skips with a warning when the order moved there', async () => {
    order('same'); order('gone')
    server([at('same', 'pending')])
    expect(await call('orders:updateStatus', 'same', 'confirmed', { expected_status: 'pending' })).toEqual({ success: true, warning: undefined })
    expect(related).toHaveBeenLastCalledWith('customer_orders', 'id', ['same'], 6000)
    server([at('gone', 'cancelled')])
    const res = await call('orders:updateStatus', 'gone', 'confirmed')
    expect(res).toMatchObject({ success: false, changed: true })
    expect(res.error).toMatch(/Changed to cancelled on the server/)
    expect(statusOf('gone')).toBe('pending')
    expect(count("SELECT COUNT(*) n FROM sync_queue WHERE record_id='gone'")).toBe(0)
  })

  it('skips only the moved orders of a batch, asking once for the preview and once to apply', async () => {
    order('a'); order('b'); order('c'); order('d', { status: 'confirmed' })
    server([at('a', 'pending'), at('b', 'cancelled'), at('c', 'pending', { invoice_id: 'elsewhere' })])
    const options = { expected: { a: 'pending', b: 'pending', c: 'pending', d: 'pending' } }
    const preview = (await call('orders:bulkUpdateStatus', ['a', 'b', 'c', 'd'], 'confirm', { ...options, preview: true })).data
    expect(preview.eligible.map((o: any) => o.id)).toEqual(['a'])
    const done = (await call('orders:bulkUpdateStatus', ['a', 'b', 'c', 'd'], 'confirm', options)).data
    expect(done.eligible.map((o: any) => o.id)).toEqual(['a'])
    expect(Object.fromEntries(done.skipped.map((s: any) => [s.id, s.reason]))).toEqual({
      b: expect.stringMatching(/Changed to cancelled on the server/), c: expect.stringMatching(/Invoiced on another device/),
      d: 'Changed to confirmed since this screen loaded',
    })
    expect(related).toHaveBeenCalledTimes(2)
    expect(related.mock.calls[1][2]).toEqual(['a', 'b', 'c'])
    expect([statusOf('a'), statusOf('b'), statusOf('c')]).toEqual(['confirmed', 'pending', 'pending'])
  })

  it('does not mistake this PC’s own unsent change for someone else’s', async () => {
    order('ahead', { status: 'confirmed' }); order('stale', { status: 'confirmed' }); order('closed', { status: 'confirmed' }); order('new')
    unsent('ahead'); unsent('closed'); unsent('new')
    server([at('ahead', 'pending'), at('stale', 'pending'), at('closed', 'cancelled')])
    const { data } = await call('orders:bulkUpdateStatus', ['ahead', 'stale', 'closed'], 'dispatch')
    expect(data.eligible.map((o: any) => o.id)).toEqual(['ahead'])
    expect(data.skipped.map((s: any) => s.id)).toEqual(['stale', 'closed'])
    // created on this PC and not sent yet: the server cannot know it
    expect((await call('orders:updateStatus', 'new', 'confirmed')).success).toBe(true)
    order('lost')
    expect((await call('orders:updateStatus', 'lost', 'confirmed')).error).toMatch(/Not found on the server/)
  })

  it('still works offline, and says the check could not be made', async () => {
    order('off'); order('off2')
    related.mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'))
    expect((await call('orders:updateStatus', 'off', 'confirmed')).warning).toMatch(/Could not check the server/)
    expect((await call('orders:bulkUpdateStatus', ['off2'], 'confirm')).data.warning).toMatch(/Could not check the server/)
    expect([statusOf('off'), statusOf('off2')]).toEqual(['confirmed', 'confirmed'])
  })

  it('leaves an order alone when a background sync moves it while the server is being asked', async () => {
    order('race')
    related.mockImplementation(async () => {
      db.prepare("UPDATE customer_orders SET status='cancelled' WHERE id='race'").run()
      return [at('race', 'pending')]
    })
    expect(await call('orders:updateStatus', 'race', 'confirmed')).toMatchObject({ success: false, changed: true })
    expect(statusOf('race')).toBe('cancelled')
  })

  it('also guards cancelling, and asks nothing when the PC is not connected to a cloud', async () => {
    order('x', { status: 'confirmed' })
    server([at('x', 'delivered')])
    expect(await call('orders:cancel', 'x', 'No longer wanted')).toMatchObject({ success: false, changed: true })
    expect(statusOf('x')).toBe('confirmed')
    related.mockClear()
    delete store.app_settings
    expect((await call('orders:cancel', 'x', 'No longer wanted')).success).toBe(true)
    expect(related).not.toHaveBeenCalled()
  })
})
