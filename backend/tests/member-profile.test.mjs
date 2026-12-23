// M5: an agent reads one of their own Smart Buy members (profile, cycles, wallet, bills, draws). Read-only, scoped to the
// calling agent, NIC masked and never stored on the customers table. Adds fixtures to the seeded tenant and removes them,
// so `npm test` runs it apart from the other suites (the app-api suite counts the seeded agent's members and wallet).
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
const V1 = `${process.env.TEST_BASE_URL || seed.base_url}/api/app/v1`

async function call(method, p, { key = seed.app_key, token, body } = {}) {
  const headers = { 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` }
  if (key) headers['x-app-key'] = key
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const login = async (identifier) => (await call('POST', '/auth/login', { body: { identifier, password: seed.password } })).json.tokens.access_token

let db, agent, customer
const ids = { invoices: [], contributions: [], joins: [], members: [], schemes: [], customers: [], agents: [], walletTx: [], payments: [] }
let members // by customer name
let walletBefore
let billsBefore // Anula may already have bills from the other suites; the checks below are about what this file adds

before(async () => {
  db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  await db.query("SET time_zone = '+00:00'")
  agent = await login(seed.logins.agent.identifier)
  customer = await login(seed.logins.customer_smartbuy.identifier)
  const list = await call('GET', '/agent/members', { token: agent })
  members = Object.fromEntries(list.json.items.map(m => [m.customer_name, m.member_id]))
  billsBefore = (await call('GET', `/agent/members/${members['Anula Perera']}/profile`, { token: agent })).json.bills
  const q = async (sql, p) => (await db.query(sql, p))[0]
  const [anula] = await q(`SELECT m.id, m.customer_id, m.scheme_id FROM chit_members m JOIN customers c ON c.id = m.customer_id WHERE c.name = 'Anula Perera'`)
  const [branch] = await q('SELECT id FROM branches LIMIT 1')
  const [user] = await q('SELECT id FROM users LIMIT 1')
  const [wallet] = await q('SELECT id, balance FROM smartbuy_wallet WHERE customer_id = ?', [anula.customer_id])
  walletBefore = { id: wallet.id, balance: wallet.balance }

  // Anula: a bill of 3000 (paid 2000, due 1000) with 500 paid from the wallet; a cancelled bill and a quotation that must not count.
  const bill = async (status, billType, total, paid, due) => {
    const id = randomUUID(); ids.invoices.push(id)
    await q(`INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, bill_type, status, subtotal, total_amount, paid_amount, due_amount) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [id, `MP-${id.slice(0, 8)}`, branch.id, anula.customer_id, user.id, billType, status, total, total, paid, due])
    return id
  }
  const good = await bill('completed', 'RETAIL', 3000, 2000, 1000)
  await bill('cancelled', 'RETAIL', 999, 999, 0)
  await bill('draft', 'QUOTATION', 777, 0, 777)
  await q(`INSERT INTO invoice_items (id, invoice_id, product_id, quantity, unit_price, line_total) VALUES (?,?,?,?,?,?)`, [randomUUID(), good, seed.product_ids[0], 2, 1500, 3000])
  const debitId = randomUUID(); ids.walletTx.push(debitId)
  await q(`INSERT INTO smartbuy_wallet_transactions (id, wallet_id, customer_id, transaction_type, amount, balance_after, source, invoice_id) VALUES (?,?,?,?,?,?,?,?)`,
    [debitId, wallet.id, anula.customer_id, 'debit', 500, 1000, 'pos_purchase', good])
  await q('UPDATE smartbuy_wallet SET balance = 1000 WHERE id = ?', [wallet.id])
  const payId = randomUUID(); ids.payments.push(payId)
  await q(`INSERT INTO payments (id, invoice_id, method, amount, wallet_transaction_id) VALUES (?,?,?,?,?)`, [payId, good, 'smartbuy_wallet', 500, debitId])
  // ... and a collection waiting for the branch to verify, for the current cycle
  const contribution = randomUUID(); ids.contributions.push(contribution)
  await q(`INSERT INTO chit_contributions (id, scheme_id, member_id, cycle_no, amount, method, receipt_number, status) VALUES (?,?,?,?,?,?,?,?)`,
    [contribution, anula.scheme_id, anula.id, 3, 2000, 'cash', 'MP-RC-1', 'pending_verification'])

  // NIC lives only on the join request: Kamal's is still inside its retention window, Sunil's was wiped.
  for (const [name, nic, purged] of [['Kamal Silva', '951234567V', false], ['Sunil Jayasinghe', '', true]]) {
    const [m] = await q(`SELECT m.id FROM chit_members m JOIN customers c ON c.id = m.customer_id WHERE c.name = ?`, [name])
    const id = randomUUID(); ids.joins.push(id)
    await q(`INSERT INTO smartbuy_join_requests (id, source, submitted_by_user_id, agent_id, scheme_id, full_name, phone, nic_number, client_event_id, status, member_id, purged_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, 'agent', 'test', seed.agent_id, anula.scheme_id, name, '0770000000', nic, `mp-${id.slice(0, 20)}`, 'approved', m.id, purged ? new Date() : null])
  }

  // Another agent's member: must be invisible to the seeded agent.
  const otherAgent = randomUUID(), otherCustomer = randomUUID(), otherScheme = randomUUID(), otherMember = randomUUID()
  ids.agents.push(otherAgent); ids.customers.push(otherCustomer); ids.schemes.push(otherScheme); ids.members.push(otherMember)
  await q(`INSERT INTO agents (id, code, name, phone, branch_id, status) VALUES (?,?,?,?,?,?)`, [otherAgent, 'AGMP2', 'Other Agent', '0779990099', branch.id, 'active'])
  await q(`INSERT INTO customers (id, name, phone, is_active) VALUES (?,?,?,1)`, [otherCustomer, 'Hidden Person', '0771110099'])
  await q(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, agent_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [otherScheme, 'SB-MP2', 'Other Scheme', branch.id, otherAgent, 2, 2, 'weekly', 1000, 2000, new Date(Date.now() - 20 * 86400000), 'active'])
  await q(`INSERT INTO chit_members (id, scheme_id, customer_id, agent_id, join_order, contributions_paid, status) VALUES (?,?,?,?,?,?,?)`, [otherMember, otherScheme, otherCustomer, otherAgent, 1, 0, 'active'])
  members.__other = otherMember
})

after(async () => {
  const del = async (table, list) => list.length && db.query(`DELETE FROM ${table} WHERE id IN (?)`, [list]).catch(() => {})
  await del('payments', ids.payments)
  await del('smartbuy_wallet_transactions', ids.walletTx)
  await db.query('UPDATE smartbuy_wallet SET balance = ? WHERE id = ?', [walletBefore.balance, walletBefore.id])
  await del('invoice_items', []); if (ids.invoices.length) await db.query('DELETE FROM invoice_items WHERE invoice_id IN (?)', [ids.invoices])
  await del('invoices', ids.invoices)
  await del('chit_contributions', ids.contributions)
  await del('smartbuy_join_requests', ids.joins)
  await del('chit_members', ids.members)
  await del('chit_schemes', ids.schemes)
  await del('customers', ids.customers)
  await del('agents', ids.agents)
  await db.end()
})

const get = (id, part, token = agent) => call('GET', `/agent/members/${id}/${part}`, { token })

test('MP-01 profile: personal details, scheme, branch', async () => {
  const r = await get(members['Anula Perera'], 'profile')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const p = r.json.personal
  assert.equal(p.name, 'Anula Perera')
  assert.equal(p.phone, '0771110001')
  assert.equal(p.address, '10 Temple Road, Colombo 05')
  assert.equal(p.scheme_name, 'Garden Saver 4x4')
  assert.equal(p.scheme_number, 'SB-0001')
  assert.equal(p.member_no, 1)
  assert.equal(p.member_status, 'active')
  assert.ok(p.branch_name, 'branch name')
  assert.equal(p.nic_masked, null, 'no join request, so no NIC')
})

test('MP-02 profile: contributions (paid vs pending, next due, overdue)', async () => {
  const c = (await get(members['Anula Perera'], 'profile')).json.contributions
  assert.equal(c.frequency, 'monthly')
  assert.equal(c.installment_amount, 5000)
  assert.equal(c.cycles_total, 4)
  assert.equal(c.cycles_paid, 2)
  assert.equal(c.paid_total, 10000)
  assert.equal(c.current.cycle_no, 3)
  assert.equal(c.current.pending, 2000, 'collected, waiting for the branch')
  assert.equal(c.current.settled, 0)
  assert.equal(c.next_due.cycle_no, 3)
  assert.ok(c.next_due.amount > 0 && c.next_due.due_date)
  assert.equal(c.overdue.arrears, 0, 'cycles 1 and 2 are paid')
  assert.equal(typeof c.overdue.is_overdue, 'boolean')
  assert.ok(c.last_payment.at)
})

test('MP-03 profile: bills count only real sales (not cancelled, not quotations)', async () => {
  const b = (await get(members['Anula Perera'], 'profile')).json.bills
  // The cancelled bill (999) and the quotation (777) added by this file must not count; only the 3000 sale does.
  assert.deepEqual(b, { count: billsBefore.count + 1, billed: billsBefore.billed + 3000, paid: billsBefore.paid + 2000, due: billsBefore.due + 1000 })
})

test('MP-04 profile: draws and wins', async () => {
  const anula = (await get(members['Anula Perera'], 'profile')).json.draws
  assert.equal(anula.draws_held, 2)
  assert.equal(anula.won, true)
  assert.equal(anula.won_cycle_no, 2)
  assert.equal(anula.credited_to_wallet, 0)
  const sunil = (await get(members['Sunil Jayasinghe'], 'profile')).json.draws
  assert.equal(sunil.won, false)
  assert.equal(sunil.won_cycle_no, null)
})

test('MP-05 profile: wallet balance, credited, used, products bought', async () => {
  const w = (await get(members['Anula Perera'], 'profile')).json.wallet
  assert.deepEqual(w, { balance: 1000, credited_total: 1500, used_total: 500, products_bought: 1 })
  const none = (await get(members['Kamal Silva'], 'profile')).json.wallet
  assert.deepEqual(none, { balance: 0, credited_total: 0, used_total: 0, products_bought: 0 })
})

test('MP-06 NIC: masked while kept, empty once wiped, never the full number, never on the customers table', async () => {
  const kamal = await get(members['Kamal Silva'], 'profile')
  assert.equal(kamal.json.personal.nic_masked, '******567V')
  assert.ok(!JSON.stringify(kamal.json).includes('951234567'), 'full NIC must not appear anywhere in the response')
  assert.equal((await get(members['Sunil Jayasinghe'], 'profile')).json.personal.nic_masked, null)
  const [cols] = await db.query("SHOW COLUMNS FROM customers LIKE 'nic%'")
  assert.equal(cols.length, 0, 'the cloud customers table has no NIC column')
})

test('MP-07 cycles: newest first, paid cycles marked, the pending collection shown', async () => {
  const r = await get(members['Anula Perera'], 'cycles')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.items.map(i => i.cycle_no), [3, 2, 1])
  assert.equal(r.json.items[1].status, 'paid')
  assert.equal(r.json.items[2].status, 'paid')
  const current = r.json.items[0]
  assert.equal(current.pending, 2000)
  assert.equal(current.paid, 0)
  assert.equal(current.balance, 3000)
  assert.ok(['partial', 'overdue'].includes(current.status), current.status)
})

test('MP-08 wallet: lines and the products bought with it', async () => {
  const r = await get(members['Anula Perera'], 'wallet')
  assert.equal(r.status, 200)
  assert.equal(r.json.balance, 1000)
  assert.equal(r.json.credited_total, 1500)
  assert.equal(r.json.used_total, 500)
  assert.deepEqual(r.json.transactions.map(t => [t.type, t.amount]).sort(), [['credit', 1500], ['debit', 500]])
  assert.equal(r.json.purchases.length, 1)
  assert.equal(r.json.purchases[0].wallet_amount, 500)
  assert.match(r.json.purchases[0].invoice_number, /^MP-/)
  assert.equal(r.json.purchases[0].items.length, 1)
  assert.equal(r.json.purchases[0].items[0].quantity, 2)
})

test('MP-09 bills: totals and rows, wallet part shown, paging', async () => {
  const r = await get(members['Anula Perera'], 'bills')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.totals, { count: billsBefore.count + 1, billed: billsBefore.billed + 3000, paid: billsBefore.paid + 2000, due: billsBefore.due + 1000 })
  assert.equal(r.json.items.length, billsBefore.count + 1)
  const mine = r.json.items.filter(i => i.invoice_number.startsWith('MP-'))
  assert.equal(mine.length, 1, 'the cancelled bill and the quotation are not listed')
  assert.equal(mine[0].total, 3000)
  assert.equal(mine[0].paid_by_wallet, 500)
  assert.equal(mine[0].due, 1000)
  assert.equal(r.json.next_cursor, null)
  const paged = await call('GET', `/agent/members/${members['Anula Perera']}/bills?limit=1`, { token: agent })
  assert.equal(paged.json.items.length, 1)
  assert.equal(paged.json.next_cursor, billsBefore.count + 1 > 1 ? '1' : null)
})

test('MP-10 draws: the member\'s own win named, other winners masked', async () => {
  const r = await get(members['Anula Perera'], 'draws')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.items.map(d => d.cycle_no), [2, 1])
  assert.equal(r.json.items[0].is_member, true)
  assert.equal(r.json.items[0].winner_label, 'Anula Perera')
  assert.equal(r.json.items[1].is_member, false)
  assert.ok(!/Fernando/.test(r.json.items[1].winner_label), r.json.items[1].winner_label)
  assert.match(r.json.items[1].winner_label, /Member #3/)
  assert.equal(r.json.win.won_cycle_no, 2)
})

test('MP-11 another agent\'s member is a 404 on every route and leaks nothing', async () => {
  for (const part of ['profile', 'cycles', 'wallet', 'bills', 'draws']) {
    const r = await get(members.__other, part)
    assert.equal(r.status, 404, part)
    assert.ok(!JSON.stringify(r.json).includes('Hidden Person'), part)
  }
  assert.equal((await get('00000000-0000-0000-0000-000000000000', 'profile')).status, 404)
})

test('MP-12 customers get 403, no token 401, wrong app key 401', async () => {
  const id = members['Anula Perera']
  for (const part of ['profile', 'cycles', 'wallet', 'bills', 'draws']) {
    assert.equal((await get(id, part, customer)).status, 403, part)
    assert.equal((await call('GET', `/agent/members/${id}/${part}`)).status, 401, part)
    assert.equal((await call('GET', `/agent/members/${id}/${part}`, { key: 'npk_wrong', token: agent })).status, 401, part)
  }
})

test('MP-13 the routes only read: nothing in the tenant changes', async () => {
  const counts = async () => (await db.query(`SELECT
    (SELECT COUNT(*) FROM chit_contributions) c, (SELECT COUNT(*) FROM smartbuy_wallet_transactions) w, (SELECT COUNT(*) FROM invoices) i,
    (SELECT COUNT(*) FROM smartbuy_join_requests) j, (SELECT balance FROM smartbuy_wallet WHERE id = '${walletBefore.id}') b`))[0][0]
  const before = await counts()
  for (const part of ['profile', 'cycles', 'wallet', 'bills', 'draws']) await get(members['Anula Perera'], part)
  assert.deepEqual(await counts(), before)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = await call(method, `/agent/members/${members['Anula Perera']}/profile`, { token: agent, body: {} })
    assert.ok([404, 405].includes(r.status), `${method} -> ${r.status}`)
  }
})
