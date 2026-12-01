// Ledger-authoritative Smart Buy wallet, two tills against the local cloud: till A is the real POS (SQLite + SyncService +
// IPC handlers), till B is simulated with raw POS sync pushes. Covers upload order, refusals, collect / write off,
// cancellations, duplicate wallets, redemption reversal, and the "require internet for wallet payments" setting.
// Run: ELECTRON_RUN_AS_NODE=1 electron vitest run --project=integration electron/__qa__/integration-app/wallet-sync.integration.test.ts
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BASE_URL, cloudDb, createPos, startTenant, stopTenant, type CloudDb, type Pos, type Seed } from './harness'

const hoisted = vi.hoisted(() => ({
  state: { data: {} as Record<string, any>, directory: '' },
  registry: new Map<string, (...args: unknown[]) => unknown>(),
}))
const state = hoisted.state
vi.mock('electron-store', () => ({ default: class {
  get(key: string, fallback?: unknown) { return state.data[key] ?? fallback }
  set(key: string, value: unknown) { state.data[key] = value }
  delete(key: string) { delete state.data[key] }
} }))
vi.mock('electron', () => ({
  app: { getPath: () => state.directory, isPackaged: false, whenReady: () => Promise.resolve(), on: () => {} },
  ipcMain: { handle: () => {}, on: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { openExternal: async () => {} }, protocol: { registerFileProtocol: () => {}, handle: () => {} },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
  net: { fetch: (...a: Parameters<typeof fetch>) => fetch(...a) },
}))
vi.mock('../../services/licenseService', () => ({ isDeviceLocked: () => false, reportDeviceRevoked: vi.fn() }))
const fakeIpcMain = { handle: (c: string, fn: (...a: unknown[]) => unknown) => { hoisted.registry.set(c, fn) }, on: () => {} } as unknown as import('electron').IpcMain
const ipc = async (channel: string, ...args: unknown[]): Promise<any> => {
  const fn = hoisted.registry.get(channel)
  if (!fn) throw new Error(`No handler registered for channel: ${channel}`)
  return fn({} as any, ...args)
}
const ok = async (channel: string, ...args: unknown[]): Promise<any> => {
  const r = await ipc(channel, ...args)
  expect(r.success, `${channel}: ${JSON.stringify(r)}`).toBe(true)
  return r.data
}

let seed: Seed, pos: Pos, db: CloudDb, product: { id: string; tax_rate: number; selling_price: number }

// ── Till B and the cloud ───────────────────────────────────────────────────────
async function tillB(table: string, record: Record<string, unknown>, operation = 'INSERT') {
  const res = await fetch(`${BASE_URL}/api/sync/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': seed.pos_api_key, 'x-device-id': 'till-b', 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` },
    body: JSON.stringify({ table, operation, recordId: record.id, record, eventId: randomUUID() }),
  })
  return { status: res.status, json: await res.json().catch(() => null) as any }
}
const ledgerLine = (customerId: string, walletId: string, type: 'credit' | 'debit', amount: number) => ({
  id: randomUUID(), wallet_id: walletId, customer_id: customerId, transaction_type: type, amount, balance_after: 0,
  source: type === 'credit' ? 'redemption_downgrade' : 'manual_usage',
})
const spendOnTillB = async (c: { customerId: string; walletId: string }, amount: number) => {
  const r = await tillB('smartbuy_wallet_transactions', ledgerLine(c.customerId, c.walletId, 'debit', amount))
  expect(r.status, JSON.stringify(r.json)).toBe(200)
}
async function newCustomer(name: string): Promise<string> {
  const id = randomUUID()
  await db.exec('INSERT INTO customers (id, name, phone) VALUES (?, ?, ?)', [id, name, `07${Math.floor(10000000 + Math.random() * 89999999)}`])
  return id
}
/** A customer with `amount` in the cloud wallet, already pulled to till A. */
async function funded(amount: number, name: string) {
  const customerId = await newCustomer(name)
  const walletId = randomUUID()
  expect((await tillB('smartbuy_wallet_transactions', ledgerLine(customerId, walletId, 'credit', amount))).status).toBe(200)
  await pos.syncUntil(() => balance(customerId) === amount && Boolean(pos.get('SELECT 1 FROM smartbuy_wallet_transactions WHERE customer_id=?', customerId)))
  return { customerId, walletId }
}
const cloudBalance = async (customerId: string) => Number((await db.one('SELECT balance FROM smartbuy_wallet WHERE customer_id = ?', [customerId]))?.balance)
const cloudLines = (customerId: string) => db.query('SELECT * FROM smartbuy_wallet_transactions WHERE customer_id = ?', [customerId])
const cloudReview = (txn: string) => db.one('SELECT * FROM smartbuy_wallet_reviews WHERE transaction_id = ?', [txn])

// ── Till A ─────────────────────────────────────────────────────────────────────
const balance = (customerId: string) => pos.get<{ balance: number }>('SELECT balance FROM smartbuy_wallet WHERE customer_id=?', customerId)?.balance
const queueOf = (recordId: string) => pos.get<{ status: string; attempts: number; last_error: string | null }>(
  'SELECT status, attempts, last_error FROM sync_queue WHERE record_id=? ORDER BY rowid DESC LIMIT 1', recordId)
const debitOf = (invoiceId: string) => pos.get<{ id: string; rejected_at: string | null; wallet_id: string }>(
  `SELECT id, rejected_at, wallet_id FROM smartbuy_wallet_transactions WHERE invoice_id=? AND transaction_type='debit'`, invoiceId)!
const paymentOf = (invoiceId: string) => pos.get<{ method: string; wallet_transaction_id: string | null; amount: number }>(
  `SELECT method, wallet_transaction_id, amount FROM payments WHERE invoice_id=? AND amount > 0 ORDER BY method='cash'`, invoiceId)!
const unfinished = () => pos.get<{ n: number }>(`SELECT COUNT(*) n FROM sync_queue WHERE status NOT IN ('synced','rejected') AND table_name <> 'audit_logs'`)!.n

/** A retail sale on till A paid entirely from the wallet. */
async function sale(customerId: string, amount: number, quantity = 1) {
  const total = amount
  return ipc('invoices:create', {
    bill_type: 'RETAIL', customer_id: customerId, branch_id: seed.branches.main,
    items: [{ product_id: product.id, quantity, unit_price: Math.round((amount / (1 + product.tax_rate / 100)) * 100) / 100, discount_pct: 0, discount_amount: 0 }],
    subtotal: total, discount_amount: 0, tax_amount: 0, total_amount: total, paid_amount: total,
    payments: [], smartbuy_wallet: { amount },
  })
}
const sell = async (customerId: string, amount: number): Promise<string> => {
  const r = await sale(customerId, amount)
  expect(r.success, JSON.stringify(r)).toBe(true)
  return r.data.id
}
/** Till A and till B spend the same money: till B reaches the cloud first. */
async function refusedSale(name: string) {
  const c = await funded(100, name)
  const invoiceId = await sell(c.customerId, 80)
  await spendOnTillB(c, 70)
  await pos.sync()
  return { ...c, invoiceId, debit: debitOf(invoiceId) }
}

beforeAll(async () => {
  seed = startTenant()
  db = await cloudDb(seed)
  pos = await createPos(state, seed)
  // Existing sync limitation, not under test: updated_at has whole seconds and the pull checkpoint has milliseconds, so a
  // row written later in the same second as a pull is never sent to that till. This back-to-back test waits it out.
  const syncNow = pos.sync.bind(pos)
  pos.sync = async () => { const ms = await syncNow(); await new Promise(r => setTimeout(r, 1100)); return ms }
  const [{ registerInvoiceHandlers }, { registerChitHandlers }, { registerWalletAdminHandlers }] = await Promise.all([
    import('../../ipc/invoices'), import('../../ipc/chits'), import('../../ipc/walletAdmin'),
  ])
  registerInvoiceHandlers(fakeIpcMain); registerChitHandlers(fakeIpcMain); registerWalletAdminHandlers(fakeIpcMain)
  await pos.sync()
  const admin = pos.get<{ id: string; name: string }>('SELECT id, name FROM users ORDER BY created_at LIMIT 1')!
  state.data.auth_user = { id: admin.id, name: admin.name, branch_id: seed.branches.main, role: { permissions: { all: true } } }
  product = pos.get(`SELECT p.id, COALESCE(p.tax_rate,0) tax_rate, p.selling_price FROM products p JOIN stocks s ON s.product_id=p.id
    WHERE s.branch_id=? ORDER BY s.quantity DESC LIMIT 1`, seed.branches.main)!
  expect(product, 'a seeded product with stock').toBeTruthy()
}, 300_000)

afterAll(async () => {
  await db?.close()
  stopTenant(seed)
})

describe('wallet sync, two tills', () => {
  it('a sale uploads its ledger line before the wallet row, and the cloud computes the balance', async () => {
    const c = await funded(100, 'Order Test')
    const invoiceId = await sell(c.customerId, 60)
    const debit = debitOf(invoiceId)
    const order = pos.all<{ table_name: string }>(
      `SELECT table_name FROM sync_queue WHERE status='pending' AND table_name IN ('smartbuy_wallet','smartbuy_wallet_transactions') ORDER BY rowid`)
    expect(order.map(o => o.table_name)).toEqual(['smartbuy_wallet_transactions', 'smartbuy_wallet'])

    // before the upload the till shows what it has not sent yet
    const before = await ok('chits:wallet:detail', c.customerId)
    expect(before.wallet).toMatchObject({ balance: 40, cloud_balance: 100, unsent_count: 1, unsent_net: -60 })
    expect(before.transactions.find((t: any) => t.id === debit.id).cloud_status).toBe('unsent')

    await pos.sync()
    expect(await cloudBalance(c.customerId)).toBe(40)
    expect(balance(c.customerId)).toBe(40)
    const after = await ok('chits:wallet:detail', c.customerId)
    expect(after.wallet).toMatchObject({ balance: 40, cloud_balance: 40, unsent_count: 0 })
    expect((await db.one(`SELECT wallet_transaction_id FROM payments WHERE invoice_id = ?`, [invoiceId]))?.wallet_transaction_id).toBe(debit.id)
  })

  it('money spent on the other till is shown with this till\'s unsent lines on top', async () => {
    const c = await funded(100, 'Unsent Test')
    await sell(c.customerId, 30)
    await spendOnTillB(c, 20)
    await pos.sync()
    expect(await cloudBalance(c.customerId)).toBe(50)
    expect(balance(c.customerId)).toBe(50)
  })

  it('a refused spend stops counting, is not retried, and is raised to the admin', async () => {
    const r = await refusedSale('Refused Collect')
    expect(await cloudBalance(r.customerId)).toBe(30)
    expect(balance(r.customerId)).toBe(30)
    expect(debitOf(r.invoiceId).rejected_at).toBeTruthy()
    expect(queueOf(r.debit.id)).toMatchObject({ status: 'rejected', attempts: 1 })
    expect(queueOf(r.debit.id)!.last_error).toMatch(/^WALLET_REJECTED/)
    expect((await cloudReview(r.debit.id))?.status).toBe('open')
    expect(pos.all(`SELECT * FROM notifications WHERE type='wallet_payment_rejected'`).length).toBe(1)
    expect(unfinished()).toBe(0)

    await pos.sync(); await pos.sync()
    expect(queueOf(r.debit.id)).toMatchObject({ status: 'rejected', attempts: 1 })
    expect(balance(r.customerId)).toBe(30)
    expect(debitOf(r.invoiceId).rejected_at).toBeTruthy()
    expect(paymentOf(r.invoiceId)).toMatchObject({ method: 'smartbuy_wallet', amount: 80 })

    const detail = await ok('chits:wallet:detail', r.customerId)
    expect(detail.transactions.find((t: any) => t.id === r.debit.id).cloud_status).toBe('refused')
    const usage = await ok('chits:wallet:usage', { customerId: r.customerId })
    expect(usage.map((u: any) => u.id)).not.toContain(r.debit.id)

    // collect from the customer
    const reviews = await ok('wallet:reviews:list')
    const item = reviews.find((x: any) => x.transaction_id === r.debit.id)
    expect(item).toMatchObject({ amount: 80, ledger_balance: 30, customer_name: 'Refused Collect' })
    expect((await ipc('wallet:reviews:resolve', item.id, { action: 'collected', method: 'cash', reason: '' })).success).toBe(false)
    expect((await ipc('wallet:reviews:resolve', item.id, { action: 'collected', reason: 'Paid at counter' })).success).toBe(false)
    await ok('wallet:reviews:resolve', item.id, { action: 'collected', method: 'cash', reason: 'Paid at counter' })
    expect(queueOf(r.debit.id)!.status).toBe('synced')
    await pos.syncUntil(() => paymentOf(r.invoiceId).method === 'cash')
    expect(paymentOf(r.invoiceId)).toMatchObject({ method: 'cash', amount: 80, wallet_transaction_id: null })
    expect(balance(r.customerId)).toBe(30)
    expect(await cloudBalance(r.customerId)).toBe(30)
    expect((await cloudReview(r.debit.id))?.status).toBe('collected')
    expect(pos.get(`SELECT 1 FROM audit_logs WHERE action='SMARTBUY_WALLET_REVIEW_RESOLVED' AND record_id=?`, r.debit.id)).toBeTruthy()
  })

  it('write off: the sale stays wallet-paid, a credit and the debit arrive, the balance does not move', async () => {
    const r = await refusedSale('Refused WriteOff')
    const item = (await ok('wallet:reviews:list')).find((x: any) => x.transaction_id === r.debit.id)
    await ok('wallet:reviews:resolve', item.id, { action: 'written_off', reason: 'Owner approved' })
    await pos.syncUntil(() => !debitOf(r.invoiceId).rejected_at
      && Boolean(pos.get(`SELECT 1 FROM smartbuy_wallet_transactions WHERE invoice_id=? AND source='wallet_write_off'`, r.invoiceId))
      && paymentOf(r.invoiceId).wallet_transaction_id === r.debit.id)
    expect(balance(r.customerId)).toBe(30)
    expect(await cloudBalance(r.customerId)).toBe(30)
    expect(queueOf(r.debit.id)!.status).toBe('synced')

    // cancelling the written-off sale returns nothing: the customer never paid it
    await ok('invoices:cancel', r.invoiceId, 'test')
    await pos.sync()
    expect(balance(r.customerId)).toBe(30)
    expect(await cloudBalance(r.customerId)).toBe(30)
    expect((await cloudLines(r.customerId)).filter(l => l.source === 'invoice_reversal')).toHaveLength(0)
  })

  it('cancelling a sale whose payment was refused refunds nothing and closes the item', async () => {
    const r = await refusedSale('Refused Cancel')
    await ok('invoices:cancel', r.invoiceId, 'customer left')
    expect(queueOf(r.debit.id)!.status).toBe('synced')
    await pos.sync()
    expect(balance(r.customerId)).toBe(30)
    expect(await cloudBalance(r.customerId)).toBe(30)
    expect((await cloudReview(r.debit.id))?.status).toBe('sale_cancelled')
    expect((await cloudLines(r.customerId)).filter(l => l.source === 'invoice_reversal')).toHaveLength(0)
  })

  it('sale and cancellation made before any upload both reach the cloud', async () => {
    const c = await funded(100, 'Offline Cancel')
    const invoiceId = await sell(c.customerId, 45)
    await ok('invoices:cancel', invoiceId, 'wrong item')
    expect(balance(c.customerId)).toBe(100)
    await pos.sync()
    expect(await cloudBalance(c.customerId)).toBe(100)
    expect(balance(c.customerId)).toBe(100)
    expect((await cloudLines(c.customerId)).map(l => l.source).sort()).toEqual(['invoice_reversal', 'pos_purchase', 'redemption_downgrade'])
    expect(unfinished()).toBe(0)
  })

  it('refused sale cancelled before the refusal is known: debit and refund are both refused or ignored, nothing is created', async () => {
    const c = await funded(100, 'Offline Refused Cancel')
    const invoiceId = await sell(c.customerId, 80)
    await ok('invoices:cancel', invoiceId, 'wrong item')
    await spendOnTillB(c, 70)
    for (let i = 0; i < 3; i++) await pos.sync()
    expect(await cloudBalance(c.customerId)).toBe(30)
    expect(balance(c.customerId)).toBe(30)
    const review = await cloudReview(debitOf(invoiceId).id)
    expect(review?.status ?? 'none').not.toBe('open')
    expect(unfinished()).toBe(0)
  })

  it('a wallet created on both tills is merged into the cloud one', async () => {
    const customerId = await newCustomer('Duplicate Wallet')
    await pos.syncUntil(() => Boolean(pos.get('SELECT 1 FROM customers WHERE id=?', customerId)))
    // till A creates its own wallet while offline; till B's reaches the cloud first
    const localId = randomUUID()
    const line = ledgerLine(customerId, localId, 'credit', 40)
    const { enqueuSync } = await import('../../services/syncQueue')
    pos.db.prepare('INSERT INTO smartbuy_wallet (id, customer_id, balance) VALUES (?,?,40)').run(localId, customerId)
    pos.db.prepare(`INSERT INTO smartbuy_wallet_transactions (id, wallet_id, customer_id, transaction_type, amount, balance_after, source)
      VALUES (@id,@wallet_id,@customer_id,@transaction_type,@amount,40,@source)`).run(line)
    await enqueuSync('smartbuy_wallet_transactions', line.id, 'INSERT', { ...line, balance_after: 40 })
    await enqueuSync('smartbuy_wallet', localId, 'INSERT', { id: localId, customer_id: customerId, balance: 40 })
    const cloudId = randomUUID()
    expect((await tillB('smartbuy_wallet_transactions', ledgerLine(customerId, cloudId, 'credit', 25))).status).toBe(200)
    await pos.syncUntil(() => balance(customerId) === 65 && unfinished() === 0)
    expect(pos.all('SELECT id FROM smartbuy_wallet WHERE customer_id=?', customerId)).toEqual([{ id: cloudId }])
    expect(pos.all('SELECT DISTINCT wallet_id FROM smartbuy_wallet_transactions WHERE customer_id=?', customerId)).toEqual([{ wallet_id: cloudId }])
    expect(await db.query('SELECT id FROM smartbuy_wallet WHERE customer_id = ?', [customerId])).toEqual([{ id: cloudId }])
    expect(await cloudBalance(customerId)).toBe(65)
    expect(pos.all('PRAGMA foreign_key_check(smartbuy_wallet_transactions)')).toEqual([])
  })

  it('redemption reversal reaches the cloud (wallet line, stock, commission)', async () => {
    const template = await ok('chits:templates:create', {
      scheme_name: 'Wallet Reversal', monthly_contribution_amount: 1000, duration_months: 2, minimum_members: 2, product_value: 100000,
    })
    const scheme = await ok('chits:create', {
      name: 'Wallet Reversal', template_id: template.id, branch_id: seed.branches.main, member_count: 2, early_redemption_count: 2, early_redemption_amount: 1000,
    })
    const first = await ok('chits:members:add', scheme.id, { customer_name: 'Reversal One', customer_phone: '0771230001' })
    await ok('chits:members:add', scheme.id, { customer_name: 'Reversal Two', customer_phone: '0771230002' })
    await ok('chits:members:earlyRedeem', first.id, { amount: 1000, method: 'cash' })
    await ok('chits:members:recordRedemption', first.id, { product_id: product.id, qty: 1 })
    const member = pos.get<any>('SELECT * FROM chit_members WHERE id=?', first.id)!
    const customerId = String(member.customer_id)
    const credit = Number(member.wallet_credit_created)
    expect(credit, 'a cheaper product leaves wallet credit').toBeGreaterThan(0)
    await pos.syncUntil(() => unfinished() === 0, 5)
    expect(await cloudBalance(customerId)).toBe(credit)

    await ok('chits:members:reverseRedemption', first.id, 'wrong product')
    await pos.syncUntil(() => unfinished() === 0, 5)
    expect(balance(customerId)).toBe(0)
    expect(await cloudBalance(customerId)).toBe(0)
    expect((await cloudLines(customerId)).filter(l => l.source === 'redemption_reversed')).toHaveLength(1)
    expect((await db.one('SELECT status FROM invoices WHERE id = ?', [member.redemption_invoice_id]))?.status).toBe('cancelled')
    expect(await db.one(`SELECT 1 x FROM stock_movements WHERE reference_order_id = ? AND notes LIKE 'Redemption reversed%'`, [member.redemption_invoice_id])).toBeTruthy()
    for (const line of pos.all<{ id: string }>('SELECT id FROM commission_ledger WHERE member_id=?', first.id)) {
      expect((await db.one('SELECT status FROM commission_ledger WHERE id = ?', [line.id]))?.status).toBe('cancelled')
    }
  })

  it('a reversal line an earlier version never uploaded is queued once after an update', async () => {
    const c = await funded(100, 'Legacy Reversal')
    const id = randomUUID()
    // exactly what 2.11.3 left behind: local line and balance, no upload queued
    pos.db.prepare(`INSERT INTO smartbuy_wallet_transactions (id, wallet_id, customer_id, transaction_type, amount, balance_after, source)
      VALUES (?,?,?,'debit',35,65,'redemption_reversed')`).run(id, c.walletId, c.customerId)
    pos.db.prepare('UPDATE smartbuy_wallet SET balance=65 WHERE id=?').run(c.walletId)
    const { SyncService } = await import('../../services/syncService')
    expect(await new SyncService().runOnce()).toBe(true)
    await pos.syncUntil(() => unfinished() === 0)
    expect(await cloudBalance(c.customerId)).toBe(65)
    expect(balance(c.customerId)).toBe(65)
    const { requeueUnsentReversalLines } = await import('../../services/walletLedger')
    expect(await requeueUnsentReversalLines(pos.db)).toBe(0)
  })

  it('"require internet for wallet payments": off by default, then confirms with the cloud before the sale', async () => {
    expect(await ok('wallet:settings:get')).toEqual({ online_only: false })
    const c = await funded(100, 'Online Only')
    const settings = state.data.app_settings
    const offline = { ...settings, cloud_api_url: 'http://127.0.0.1:9' }
    // off: an offline sale works
    state.data.app_settings = offline
    await sell(c.customerId, 10)
    state.data.app_settings = settings
    await pos.sync()

    await ok('wallet:settings:save', { online_only: true })
    await pos.sync()
    expect((await db.one(`SELECT value FROM app_settings WHERE setting_key = 'wallet_online_only'`))?.value).toBe('1')
    const holds = async () => Number((await db.one('SELECT COUNT(*) n FROM smartbuy_wallet_holds WHERE customer_id = ?', [c.customerId]))?.n)
    const invoiceCount = () => pos.get<{ n: number }>('SELECT COUNT(*) n FROM invoices WHERE customer_id=?', c.customerId)!.n

    // offline: refused, nothing saved
    state.data.app_settings = offline
    const count = invoiceCount()
    await expect(sale(c.customerId, 10)).resolves.toMatchObject({ success: false, error: expect.stringMatching(/needs the internet/) })
    expect(invoiceCount()).toBe(count)
    expect(balance(c.customerId)).toBe(90)
    state.data.app_settings = settings

    // online: the hold is taken, then used up by the uploaded line
    const invoiceId = await sell(c.customerId, 50)
    expect(await holds()).toBe(1)
    // the other till cannot take the reserved money
    expect((await tillB('smartbuy_wallet_transactions', ledgerLine(c.customerId, c.walletId, 'debit', 60))).status).toBe(409)
    await pos.sync()
    expect(await holds()).toBe(0)
    expect(await cloudBalance(c.customerId)).toBe(40)
    expect(debitOf(invoiceId).rejected_at).toBeNull()

    // a sale that fails after the hold frees it
    const failed = await sale(c.customerId, 20, 0)
    expect(failed.success).toBe(false)
    expect(await holds()).toBe(0)

    // the till still shows 40, but the other till has spent it: refused before the sale
    await spendOnTillB(c, 40)
    const refused = await sale(c.customerId, 30)
    expect(refused).toMatchObject({ success: false, error: expect.stringMatching(/needs the internet and a cloud confirmation/) })
    expect(await holds()).toBe(0)
    expect(invoiceCount()).toBe(count + 1)

    // the manual deduction follows the same rule
    state.data.app_settings = offline
    expect((await ipc('chits:wallet:debit', c.customerId, 5, 'test')).success).toBe(false)
    state.data.app_settings = settings
    await ok('wallet:settings:save', { online_only: false })
    await pos.sync()
  })

  it('only Super Admin can see or settle refused payments or change the setting', async () => {
    const admin = state.data.auth_user
    state.data.auth_user = { ...admin, role: { permissions: { pos: true, employees: true } } }
    for (const [channel, ...args] of [['wallet:reviews:list'], ['wallet:reviews:resolve', 'x', { action: 'written_off', reason: 'no' }], ['wallet:settings:get'], ['wallet:settings:save', { online_only: true }]] as const) {
      expect((await ipc(channel, ...args)).success, channel).toBe(false)
    }
    state.data.auth_user = admin
  })
})
