// Ledger-authoritative Smart Buy wallet over the POS sync API: recalculation, refusals, duplicate wallets, holds and
// the collect / write-off decisions. Run through `npm test` (fresh seeded tenant + local dev server + local MySQL).
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import mysql from 'mysql2/promise'

const seedFile = process.env.SEED_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.seed-output.json')
if (!existsSync(seedFile)) throw new Error('Run `npm test` (fresh tenant) or `npm run seed:app` first.')
const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
const BASE = process.env.TEST_BASE_URL || seed.base_url
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`

async function api(method, p, body, key = seed.pos_api_key) {
  const res = await fetch(`${BASE}/api/sync${p}`, {
    method, headers: { 'x-forwarded-for': ip(), 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const push = (table, record, operation = 'INSERT', eventId = randomUUID()) =>
  api('POST', '/push', { table, operation, recordId: record.id, record, eventId })

let c
const customers = []
const invoices = []
const q = async (sql, params) => (await c.query(sql, params))[0]

async function customer(name) {
  const id = randomUUID()
  customers.push(id)
  await q('INSERT INTO customers (id, name, phone) VALUES (?, ?, ?)', [id, name, `07${Math.floor(10000000 + Math.random() * 89999999)}`])
  return id
}
const line = (customerId, walletId, type, amount, over = {}) => ({
  id: randomUUID(), wallet_id: walletId, customer_id: customerId, transaction_type: type, amount, balance_after: 999999,
  source: type === 'debit' ? 'pos_purchase' : 'redemption_downgrade', ...over,
})
/** A customer whose cloud wallet holds `amount`. */
async function funded(amount, name = 'Wallet Test') {
  const customerId = await customer(name)
  const walletId = randomUUID()
  const r = await push('smartbuy_wallet_transactions', line(customerId, walletId, 'credit', amount))
  assert.equal(r.status, 200, JSON.stringify(r.json))
  return { customerId, walletId }
}
async function invoice(status = 'completed') {
  const id = randomUUID()
  invoices.push(id)
  const [branch] = await q('SELECT id FROM branches LIMIT 1')
  const [user] = await q('SELECT id FROM users LIMIT 1')
  await q(`INSERT INTO invoices (id, invoice_number, branch_id, cashier_id, bill_type, status, subtotal, total_amount) VALUES (?,?,?,?,'RETAIL',?,100,100)`,
    [id, `WT-${id.slice(0, 8)}`, branch.id, user.id, status])
  return id
}
const balance = async (customerId) => Number((await q('SELECT balance FROM smartbuy_wallet WHERE customer_id = ?', [customerId]))[0].balance)
const reviews = (txn) => q('SELECT * FROM smartbuy_wallet_reviews WHERE transaction_id = ?', [txn])
const lines = (customerId) => q('SELECT * FROM smartbuy_wallet_transactions WHERE customer_id = ?', [customerId])

/** A refused spend of 80 on a bill, for a wallet that holds 50. Optionally with the sale's payment synced. */
async function refused({ withPayment = true } = {}) {
  const { customerId, walletId } = await funded(50, 'Refused Test')
  const invoiceId = await invoice()
  const debit = line(customerId, walletId, 'debit', 80, { invoice_id: invoiceId })
  assert.equal((await push('smartbuy_wallet_transactions', debit)).status, 409)
  const payment = { id: randomUUID(), invoice_id: invoiceId, method: 'smartbuy_wallet', amount: 80, wallet_transaction_id: debit.id }
  if (withPayment) assert.equal((await push('payments', payment)).status, 200)
  const [review] = await reviews(debit.id)
  return { customerId, walletId, invoiceId, debit, payment, review }
}

before(async () => {
  c = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  await api('GET', '/wallet/reviews') // first POS request: creates the new tables on this tenant
})
after(async () => {
  if (!c) return
  for (const table of ['smartbuy_wallet_reviews', 'smartbuy_wallet_holds', 'smartbuy_wallet_transactions', 'smartbuy_wallet']) {
    if (customers.length) await q(`DELETE FROM ${table} WHERE customer_id IN (?)`, [customers])
  }
  if (invoices.length) { await q('DELETE FROM payments WHERE invoice_id IN (?)', [invoices]); await q('DELETE FROM invoices WHERE id IN (?)', [invoices]) }
  if (customers.length) await q('DELETE FROM customers WHERE id IN (?)', [customers])
  await c.end()
})

test('WAL-01 the pushed balance is ignored: the cloud balance is the sum of the lines', async () => {
  const { customerId, walletId } = await funded(100)
  assert.equal(await balance(customerId), 100)
  assert.equal((await push('smartbuy_wallet_transactions', line(customerId, walletId, 'debit', 30))).status, 200)
  // a till that has not seen the spend pushes its old absolute balance
  const stale = await push('smartbuy_wallet', { id: walletId, customer_id: customerId, balance: 100 }, 'UPDATE')
  assert.equal(stale.status, 200, JSON.stringify(stale.json))
  assert.deepEqual(stale.json.wallet, { id: walletId, customer_id: customerId, balance: 70 })
  assert.equal(await balance(customerId), 70)
  const rows = await lines(customerId)
  assert.deepEqual(rows.map(r => Number(r.balance_after)).sort((a, b) => a - b), [70, 100], 'balance_after is the cloud\'s own figure')
})

test('WAL-02 two tills spend the same money at once: exactly one is accepted, the other becomes a review item', async () => {
  const { customerId, walletId } = await funded(100)
  const spends = [line(customerId, walletId, 'debit', 70), line(customerId, walletId, 'debit', 70)]
  const results = await Promise.all(spends.map(s => push('smartbuy_wallet_transactions', s)))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409], JSON.stringify(results.map(r => r.json)))
  const bad = results.findIndex(r => r.status === 409)
  assert.equal(results[bad].json.code, 'WALLET_REJECTED')
  assert.match(results[bad].json.error, /^WALLET_REJECTED: /)
  assert.deepEqual(results[bad].json.wallet, { id: walletId, customer_id: customerId, balance: 30 })
  assert.equal(await balance(customerId), 30)
  assert.equal((await lines(customerId)).length, 2)
  const items = await reviews(spends[bad].id)
  assert.equal(items.length, 1)
  assert.equal(items[0].status, 'open')
  assert.equal(Number(items[0].amount), 70)
  // retrying keeps one item
  assert.equal((await push('smartbuy_wallet_transactions', spends[bad])).status, 409)
  assert.equal((await reviews(spends[bad].id)).length, 1)
})

test('WAL-03 accepted history cannot be changed or deleted; repeating it is harmless', async () => {
  const { customerId, walletId } = await funded(100)
  const spend = line(customerId, walletId, 'debit', 40)
  const event = randomUUID()
  const first = await push('smartbuy_wallet_transactions', spend, 'INSERT', event)
  const replay = await push('smartbuy_wallet_transactions', spend, 'INSERT', event)
  const again = await push('smartbuy_wallet_transactions', spend)
  for (const r of [first, replay, again]) { assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.wallet.balance, 60) }
  assert.equal((await push('smartbuy_wallet_transactions', { ...spend, amount: 1 })).status, 409)
  assert.equal((await push('smartbuy_wallet_transactions', { ...spend, transaction_type: 'credit' })).status, 409)
  assert.equal((await push('smartbuy_wallet_transactions', { id: spend.id }, 'DELETE')).status, 409)
  assert.equal((await push('smartbuy_wallet', { id: walletId }, 'DELETE')).status, 409)
  assert.equal((await lines(customerId)).length, 2)
  assert.equal(await balance(customerId), 60)
  // not money: refused as invalid, with no review item
  assert.equal((await push('smartbuy_wallet_transactions', line(customerId, walletId, 'debit', -5))).status, 400)
})

test('WAL-04 a second wallet id for the same customer is merged into the first', async () => {
  const { customerId, walletId } = await funded(100)
  const other = randomUUID()
  const row = await push('smartbuy_wallet', { id: other, customer_id: customerId, balance: 500 })
  assert.equal(row.status, 200, JSON.stringify(row.json))
  assert.deepEqual(row.json.wallet, { id: walletId, customer_id: customerId, balance: 100 })
  const credit = line(customerId, other, 'credit', 25)
  assert.equal((await push('smartbuy_wallet_transactions', credit)).json.wallet.balance, 125)
  assert.equal((await q('SELECT COUNT(*) n FROM smartbuy_wallet WHERE customer_id = ?', [customerId]))[0].n, 1)
  assert.ok((await lines(customerId)).every(r => r.wallet_id === walletId))
  // a partial update for an id the cloud does not know asks for the whole row
  const partial = await push('smartbuy_wallet', { id: randomUUID(), balance: 5 }, 'UPDATE')
  assert.equal(partial.status, 400)
  assert.match(partial.json.error, /Sync target is missing/)
})

test('WAL-05 a refund only returns an accepted, not yet refunded, payment', async () => {
  const { customerId, walletId } = await funded(100)
  const invoiceId = await invoice()
  const refund = (amount, inv = invoiceId) => line(customerId, walletId, 'credit', amount, { source: 'invoice_reversal', invoice_id: inv })
  assert.equal((await push('smartbuy_wallet_transactions', refund(10))).status, 409, 'nothing was paid on this bill')
  // the sale's payment reaches the cloud before its ledger line: accepting the line makes tills pull the payment again
  const spend = line(customerId, walletId, 'debit', 60, { invoice_id: invoiceId })
  const payment = { id: randomUUID(), invoice_id: invoiceId, method: 'smartbuy_wallet', amount: 60, wallet_transaction_id: spend.id }
  assert.equal((await push('payments', payment)).status, 200)
  await q(`UPDATE payments SET updated_at = '2020-01-01' WHERE id = ?`, [payment.id])
  assert.equal((await push('smartbuy_wallet_transactions', spend)).status, 200)
  assert.ok(new Date((await q('SELECT updated_at FROM payments WHERE id = ?', [payment.id]))[0].updated_at).getFullYear() > 2020)
  assert.equal((await push('smartbuy_wallet_transactions', refund(61))).status, 409)
  assert.equal((await push('smartbuy_wallet_transactions', refund(60))).status, 200)
  assert.equal((await push('smartbuy_wallet_transactions', refund(60))).status, 409, 'already refunded')
  assert.equal(await balance(customerId), 100)
  assert.equal((await q('SELECT COUNT(*) n FROM smartbuy_wallet_reviews WHERE customer_id = ?', [customerId]))[0].n, 0)
})

test('WAL-06 write off: needs a reason, backs the sale, leaves the balance, and cannot be decided twice', async () => {
  const { customerId, debit, payment, review } = await refused()
  await q(`UPDATE payments SET updated_at = '2020-01-01' WHERE id = ?`, [payment.id])
  assert.equal((await api('POST', `/wallet/reviews/${review.id}`, { action: 'written_off' })).status, 400)
  assert.equal((await api('POST', `/wallet/reviews/${review.id}`, { action: 'written_off', reason: '  ' })).status, 400)
  const listed = (await api('GET', '/wallet/reviews')).json.items.find(i => i.id === review.id)
  assert.equal(listed.customer_name, 'Refused Test')
  assert.ok(listed.invoice_number.startsWith('WT-'))
  const done = await api('POST', `/wallet/reviews/${review.id}`, { action: 'written_off', reason: 'Manager approved', resolved_by: 'admin-1' })
  assert.equal(done.status, 200, JSON.stringify(done.json))
  assert.equal(done.json.item.status, 'written_off')
  assert.equal(done.json.item.reason, 'Manager approved')
  assert.equal(await balance(customerId), 50)
  const rows = await lines(customerId)
  assert.ok(rows.some(r => r.id === debit.id && r.transaction_type === 'debit' && Number(r.amount) === 80))
  assert.ok(rows.some(r => r.source === 'wallet_write_off' && Number(r.amount) === 80))
  const [paid] = await q('SELECT * FROM payments WHERE id = ?', [payment.id])
  assert.equal(paid.wallet_transaction_id, debit.id)
  assert.ok(new Date(paid.updated_at).getFullYear() > 2020, 'tills pull the payment again')
  assert.equal((await api('POST', `/wallet/reviews/${review.id}`, { action: 'written_off', reason: 'Manager approved' })).status, 200)
  assert.equal((await lines(customerId)).length, rows.length)
  assert.equal((await api('POST', `/wallet/reviews/${review.id}`, { action: 'collected', reason: 'again', method: 'cash' })).status, 409)
  // the till's own retry of the debit is now simply accepted, and cancelling the sale refunds nothing
  assert.equal((await push('smartbuy_wallet_transactions', debit)).status, 200)
  assert.equal((await push('smartbuy_wallet_transactions', line(customerId, debit.wallet_id, 'credit', 80, { source: 'invoice_reversal', invoice_id: debit.invoice_id }))).status, 409)
  assert.equal(await balance(customerId), 50)
})

test('WAL-07 collect: waits for the sale to sync, turns its payment into the collected one, refuses the debit for good', async () => {
  const { customerId, debit, payment, review } = await refused({ withPayment: false })
  const decision = { action: 'collected', reason: 'Paid at counter', method: 'cash', reference: 'R-17' }
  assert.equal((await api('POST', `/wallet/reviews/${review.id}`, { action: 'collected', reason: 'x'.repeat(5) })).status, 400, 'method required')
  const early = await api('POST', `/wallet/reviews/${review.id}`, decision)
  assert.equal(early.status, 409)
  assert.equal(early.json.code, 'SALE_NOT_SYNCED')
  assert.equal((await push('payments', payment)).status, 200)
  const done = await api('POST', `/wallet/reviews/${review.id}`, decision)
  assert.equal(done.status, 200, JSON.stringify(done.json))
  const [paid] = await q('SELECT * FROM payments WHERE id = ?', [payment.id])
  assert.equal(paid.method, 'cash')
  assert.equal(paid.reference, 'R-17')
  assert.equal(paid.wallet_transaction_id, null)
  assert.equal(Number(paid.amount), 80)
  // money added later must not let the old debit go through as well
  assert.equal((await push('smartbuy_wallet_transactions', line(customerId, debit.wallet_id, 'credit', 500))).status, 200)
  const retry = await push('smartbuy_wallet_transactions', debit)
  assert.equal(retry.status, 409)
  assert.match(retry.json.error, /already closed/)
  assert.equal(await balance(customerId), 550)
})

test('WAL-08 a debit that becomes covered is applied; a cancelled sale closes its item; a manual debit can be collected', async () => {
  const covered = await refused()
  assert.equal((await push('smartbuy_wallet_transactions', line(covered.customerId, covered.walletId, 'credit', 100))).status, 200)
  assert.equal((await push('smartbuy_wallet_transactions', covered.debit)).status, 200)
  assert.equal((await reviews(covered.debit.id))[0].status, 'applied')
  assert.equal(await balance(covered.customerId), 70)

  const cancelled = await refused()
  assert.equal((await push('invoices', { id: cancelled.invoiceId, status: 'cancelled' }, 'UPDATE')).status, 200)
  assert.equal((await reviews(cancelled.debit.id))[0].status, 'sale_cancelled')
  assert.equal((await push('smartbuy_wallet_transactions', cancelled.debit)).status, 409)

  const { customerId, walletId } = await funded(10)
  const manual = line(customerId, walletId, 'debit', 40, { source: 'manual_usage' })
  assert.equal((await push('smartbuy_wallet_transactions', manual)).status, 409)
  const [item] = await reviews(manual.id)
  const done = await api('POST', `/wallet/reviews/${item.id}`, { action: 'collected', reason: 'Paid in cash', method: 'cash' })
  assert.equal(done.status, 200, JSON.stringify(done.json))
  assert.equal(await balance(customerId), 10)
})

test('WAL-09 holds reserve money for an online till and are used up or released', async () => {
  const { customerId, walletId } = await funded(100)
  const hold = (id, amount) => api('POST', '/wallet/hold', { transaction_id: id, customer_id: customerId, amount })
  const a = randomUUID(), b = randomUUID()
  const parallel = await Promise.all([hold(a, 70), hold(b, 70)])
  assert.deepEqual(parallel.map(r => r.status).sort(), [200, 409], JSON.stringify(parallel.map(r => r.json)))
  const [held, free] = parallel[0].status === 200 ? [a, b] : [b, a]
  assert.equal((await hold(held, 70)).status, 200, 'asking again for the same payment is allowed')
  // an offline till cannot spend the reserved money
  assert.equal((await push('smartbuy_wallet_transactions', line(customerId, walletId, 'debit', 40))).status, 409)
  assert.equal((await push('smartbuy_wallet_transactions', line(customerId, walletId, 'debit', 70, { id: held }))).status, 200)
  assert.equal((await q('SELECT COUNT(*) n FROM smartbuy_wallet_holds WHERE customer_id = ?', [customerId]))[0].n, 0)
  assert.equal((await hold(free, 30)).status, 200)
  assert.equal((await hold(randomUUID(), 1)).status, 409)
  assert.equal((await api('POST', '/wallet/release', { transaction_id: free })).status, 200)
  assert.equal((await hold(randomUUID(), 30)).status, 200)
  assert.equal((await hold(held, 1)).status, 409, 'that payment is already recorded')
  assert.equal((await api('POST', '/wallet/hold', { transaction_id: randomUUID(), customer_id: await customer('No Wallet'), amount: 1 })).status, 409)
})

test('WAL-10 wallet routes need the POS key', async () => {
  for (const key of [null, 'wrong', seed.app_key]) {
    assert.equal((await api('GET', '/wallet/reviews', undefined, key)).status, 401)
    assert.equal((await api('POST', '/wallet/hold', { transaction_id: randomUUID(), customer_id: randomUUID(), amount: 1 }, key)).status, 401)
    assert.equal((await api('POST', '/wallet/release', { transaction_id: randomUUID() }, key)).status, 401)
    assert.equal((await api('POST', `/wallet/reviews/${randomUUID()}`, { action: 'written_off', reason: 'no' }, key)).status, 401)
  }
  assert.equal((await api('POST', `/wallet/reviews/${randomUUID()}`, { action: 'written_off', reason: 'not there' })).status, 404)
})

test('WAL-11 many uploads for one wallet at once: none is lost to a deadlock and the balance is exact', async () => {
  const { customerId, walletId } = await funded(1000, 'Stress Test')
  // 10 new spends of 10 and 10 new credits of 5, all at the same moment, each a ledger line the cloud has never seen.
  const sends = [
    ...Array.from({ length: 10 }, () => line(customerId, walletId, 'debit', 10)),
    ...Array.from({ length: 10 }, () => line(customerId, walletId, 'credit', 5)),
  ]
  const results = await Promise.all(sends.map(l => push('smartbuy_wallet_transactions', l)))
  assert.deepEqual(results.map(r => r.status), sends.map(() => 200), JSON.stringify(results.filter(r => r.status !== 200).map(r => r.json)))
  assert.equal(await balance(customerId), 1000 - 100 + 50)
  assert.equal((await lines(customerId)).length, 21)
})
