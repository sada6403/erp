// M6: an agent buys for one of their own Smart Buy members. NIC + registered mobile must both match (NIC kept only as a keyed
// hash), the order is a pending app order placed by the agent, the Smart Buy wallet is reserved for products only, and the
// customer's own checkout can use the wallet too. Adds fixtures to the seeded tenant and removes them, so `npm test` runs it apart.
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import mysql from 'mysql2/promise'
import { plantOtp } from './_walletOtp.mjs'

const seedFile = process.env.SEED_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.seed-output.json')
if (!existsSync(seedFile)) throw new Error('Run `npm test` (fresh tenant) or `npm run seed:app` first.')
const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
const BASE = process.env.TEST_BASE_URL || seed.base_url
const V1 = `${BASE}/api/app/v1`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

async function call(method, p, { key = seed.app_key, token, body, form, headers = {} } = {}) {
  const h = { 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`, ...headers }
  if (key) h['x-app-key'] = key
  if (token) h.authorization = `Bearer ${token}`
  if (body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const login = async (identifier) => (await call('POST', '/auth/login', { body: { identifier, password: seed.password } })).json.tokens.access_token
const posPush = (table, operation, recordId, record) => fetch(`${BASE}/api/sync/push`, {
  method: 'POST', headers: { 'x-api-key': seed.pos_api_key, 'content-type': 'application/json' },
  body: JSON.stringify({ table, operation, recordId, record, eventId: `evt-${randomUUID()}` }),
})

let db, agent, customerTok, agentUserId
const ids = { customers: [], members: [], schemes: [], agents: [], joins: [], wallets: [], orders: [], appUsers: [] }
const fx = {} // fixtures by name
const NIC_NEW = '199012304567', NIC_OLD = '901234567V' // the same person
const q = async (sql, p) => (await db.query(sql, p))[0]
const pending = (over = {}) => ({ items: [{ product_id: seed.product_ids[8], quantity: 4 }], ...over }) // Tomato Seed Packet 4 x 150 = 600

async function member(name, phone, { nic = null, purged = false, wallet = 0, agentId = seed.agent_id, address = '7 Fixture Lane, Colombo' } = {}) {
  const customer = randomUUID(), scheme = randomUUID(), mid = randomUUID()
  ids.customers.push(customer); ids.schemes.push(scheme); ids.members.push(mid)
  await q(`INSERT INTO customers (id, name, phone, address, is_active) VALUES (?,?,?,?,1)`, [customer, name, phone, address])
  const [branch] = await q('SELECT id FROM branches LIMIT 1')
  await q(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, agent_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [scheme, `BF-${scheme.slice(0, 6)}`, `Fixture ${name}`, branch.id, agentId, 5, 5, 'monthly', 1000, 5000, new Date(Date.now() - 20 * 86400000), 'active'])
  await q(`INSERT INTO chit_members (id, scheme_id, customer_id, agent_id, join_order, contributions_paid, status) VALUES (?,?,?,?,?,?,?)`, [mid, scheme, customer, agentId, 1, 0, 'active'])
  if (nic !== null) {
    const jid = randomUUID(); ids.joins.push(jid)
    await q(`INSERT INTO smartbuy_join_requests (id, source, submitted_by_user_id, agent_id, scheme_id, full_name, phone, nic_number, client_event_id, status, member_id, customer_id, purged_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [jid, 'agent', 'test', agentId, scheme, name, phone, purged ? '' : nic, `bf-${jid.slice(0, 20)}`, 'approved', mid, customer, purged ? new Date() : null])
  }
  if (wallet > 0) {
    const wid = randomUUID(); ids.wallets.push(wid)
    await q(`INSERT INTO smartbuy_wallet (id, customer_id, balance) VALUES (?,?,?)`, [wid, customer, wallet])
    await q(`INSERT INTO smartbuy_wallet_transactions (id, wallet_id, customer_id, transaction_type, amount, balance_after, source) VALUES (?,?,?,?,?,?,?)`, [randomUUID(), wid, customer, 'credit', wallet, wallet, 'seed'])
  }
  return { customer, member: mid, scheme, phone }
}

const verify = (m, nic, phone, token = agent) => call('POST', `/agent/members/${m.member}/proxy-session`, { token, body: { nic, phone } })
const session = async (m, nic = NIC_NEW, phone = m.phone) => {
  const r = await verify(m, nic, phone)
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return r.json.session_id
}
const order = async (sid, body, key = randomUUID(), token = agent) => {
  if (body.wallet_amount > 0 && body.wallet_otp === undefined) { // spending the wallet needs the member's code; plant a known one
    const [s] = await q('SELECT customer_id FROM agent_proxy_sessions WHERE id = ?', [sid])
    if (s) body = { ...body, wallet_otp: (await plantOtp(db, s.customer_id)).code }
  }
  return call('POST', `/agent/proxy/${sid}/orders`, { token, body, headers: { 'idempotency-key': key } })
}
const clearInbox = async () => {
  await db.query(`DELETE FROM app_notifications WHERE user_id = ? AND title IN ('Order placed for your customer','Order confirmed','Order cancelled')`, [agentUserId]).catch(() => {})
}
const holds = async (customer) => (await q('SELECT transaction_id, amount FROM smartbuy_wallet_holds WHERE customer_id = ? AND expires_at > NOW()', [customer]))
const balance = async (customer) => Number((await q('SELECT balance FROM smartbuy_wallet WHERE customer_id = ?', [customer]))[0].balance)

before(async () => {
  db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  await db.query("SET time_zone = '+00:00'")
  agent = await login(seed.logins.agent.identifier)
  customerTok = await login(seed.logins.customer_smartbuy.identifier)
  agentUserId = (await q('SELECT id FROM app_users WHERE agent_id = ?', [seed.agent_id]))[0].id
  await clearInbox()
  fx.main = await member('Proxy Buyer', '0772220001', { nic: NIC_NEW, wallet: 1000 }) // NIC still on the join request, no hash yet
  fx.purged = await member('Proxy Purged', '0772220002', { nic: '', purged: true })
  fx.lock = await member('Proxy Lock', '0772220003', { nic: NIC_NEW })
  fx.nowallet = await member('Proxy NoWallet', '0772220004', { nic: NIC_NEW })
  // Another agent's member must be out of reach.
  const otherAgent = randomUUID(); ids.agents.push(otherAgent)
  const [branch] = await q('SELECT id FROM branches LIMIT 1')
  await q(`INSERT INTO agents (id, code, name, phone, branch_id, status) VALUES (?,?,?,?,?,?)`, [otherAgent, 'AGBF2', 'Other Agent', '0779990088', branch.id, 'active'])
  fx.other = await member('Proxy Hidden', '0772220005', { nic: NIC_NEW, agentId: otherAgent })
})

after(async () => {
  const del = async (table, col, list) => list.length && db.query(`DELETE FROM ${table} WHERE ${col} IN (?)`, [list]).catch(() => {})
  const orderRows = await q('SELECT id FROM customer_orders WHERE placed_by_agent_id = ? OR id IN (?)', [seed.agent_id, ids.orders.length ? ids.orders : ['none']])
  const orderIds = orderRows.map(r => r.id)
  await del('stock_reservations', 'order_id', orderIds)
  await del('customer_order_items', 'order_id', orderIds)
  await del('customer_orders', 'id', orderIds)
  await db.query('DELETE FROM smartbuy_wallet_holds WHERE customer_id IN (?)', [ids.customers]).catch(() => {})
  await db.query('DELETE FROM wallet_spend_otps WHERE customer_id IN (?)', [ids.customers.length ? ids.customers : ['-']]).catch(() => {})
  await del('smartbuy_wallet_transactions', 'wallet_id', ids.wallets)
  await del('smartbuy_wallet', 'id', ids.wallets)
  await del('smartbuy_nic_verifiers', 'request_id', ids.joins)
  await del('smartbuy_nic_verifiers', 'request_id', ids.customers.map(c => `customer:${c}`))
  await del('audit_logs', 'record_id', ids.customers)
  await del('smartbuy_join_requests', 'id', ids.joins)
  await del('agent_proxy_sessions', 'member_id', ids.members)
  await del('agent_proxy_attempts', 'member_id', ids.members)
  await del('chit_members', 'id', ids.members)
  await del('chit_schemes', 'id', ids.schemes)
  await del('customers', 'id', ids.customers)
  await del('agents', 'id', ids.agents)
  await clearInbox()
  await db.end()
})

test('BF-01 NIC and mobile must both match; the answer never says which was wrong', async () => {
  const wrongNic = await verify(fx.main, '851111111V', '0772220001')
  const wrongPhone = await verify(fx.main, NIC_NEW, '0779999999')
  const both = await verify(fx.main, '851111111V', '0779999999')
  for (const r of [wrongNic, wrongPhone, both]) {
    assert.equal(r.status, 403)
    assert.equal(r.json.error.code, 'VERIFICATION_FAILED')
  }
  assert.equal(wrongNic.json.error.message, wrongPhone.json.error.message)
  const ok = await verify(fx.main, NIC_NEW, '0772220001')
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
  assert.match(ok.json.session_id, /^[0-9a-f]{48}$/)
  assert.equal(ok.json.customer_name, 'Proxy Buyer')
  assert.equal(ok.json.wallet.available, 1000)
  assert.equal(ok.json.address.line1, '7 Fixture Lane, Colombo')
})

test('BF-02 the old and the new NIC form of one person match; phone may be typed with +94', async () => {
  assert.equal((await verify(fx.main, NIC_OLD, '+94772220001')).status, 201)
  assert.equal((await verify(fx.main, ` ${NIC_NEW.slice(0, 4)}-${NIC_NEW.slice(4)} `, '077 222 0001')).status, 201)
  assert.equal((await verify(fx.main, '901234567', '0772220001')).status, 403) // not a NIC
})

test('BF-03 only the agent\'s OWN members: someone else\'s member is a 404, a customer or no token is refused', async () => {
  const r = await verify(fx.other, NIC_NEW, '0772220005')
  assert.equal(r.status, 404)
  assert.equal((await call('POST', `/agent/members/${fx.main.member}/proxy-session`, { token: customerTok, body: { nic: NIC_NEW, phone: '0772220001' } })).status, 403)
  assert.equal((await call('POST', `/agent/members/${fx.main.member}/proxy-session`, { body: { nic: NIC_NEW, phone: '0772220001' } })).status, 401)
  assert.equal((await call('POST', `/agent/members/${fx.main.member}/proxy-session`, { key: 'npk_wrong', token: agent, body: { nic: NIC_NEW, phone: '0772220001' } })).status, 401)
  assert.equal((await call('POST', `/agent/members/${fx.main.member}/proxy-session`, { token: agent, body: { nic: NIC_NEW, phone: '0772220001', extra: 1 } })).status, 400)
})

test('BF-04 five wrong tries lock that member for this agent, even for the right details', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await verify(fx.lock, '851111111V', '0772220003')).status, 403)
  const locked = await verify(fx.lock, NIC_NEW, '0772220003')
  assert.equal(locked.status, 429, JSON.stringify(locked.json))
  // another member is not affected
  assert.equal((await verify(fx.main, NIC_NEW, '0772220001')).status, 201)
})

test('BF-05 no NIC on file (wiped, never hashed) is refused with its own code, and does not count as a wrong try', async () => {
  const r = await verify(fx.purged, NIC_NEW, '0772220002')
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'NIC_NOT_ON_FILE')
  const [n] = await q(`SELECT COUNT(*) AS n FROM agent_proxy_attempts WHERE member_id = ?`, [fx.purged.member])
  assert.equal(Number(n.n), 0)
})

test('BF-06 the NIC is kept only as a keyed hash: made at join, still usable after the 30-day wipe, and never on customers', async () => {
  // a real join request through the API (agent submits for a new person)
  const scheme = fx.main.scheme
  const form = new FormData()
  const eventId = randomUUID()
  for (const [k, v] of Object.entries({ client_event_id: eventId, scheme_id: scheme, full_name: 'Hash Person', phone: '0772220010', nic_number: NIC_NEW, address: '9 Hash Road', branch_id: seed.branches.main })) form.append(k, v)
  form.append('nic_front', new Blob([PNG], { type: 'image/png' }), 'f.png'); form.append('nic_back', new Blob([PNG], { type: 'image/png' }), 'b.png')
  const joined = await call('POST', '/smartbuy/join-requests', { token: agent, form })
  assert.equal(joined.status, 201, JSON.stringify(joined.json))
  ids.joins.push(joined.json.id)
  const [v] = await q('SELECT nic_hmac FROM smartbuy_nic_verifiers WHERE request_id = ?', [joined.json.id])
  assert.match(v.nic_hmac, /^[0-9a-f]{64}$/)
  assert.ok(!v.nic_hmac.includes(NIC_NEW))
  // the POS approves it (member row created), then the 30-day wipe removes the NIC from the request
  const hp = await member('Hash Person', '0772220010')
  await q(`UPDATE smartbuy_join_requests SET status='approved', member_id=?, customer_id=?, nic_number='', purged_at=NOW() WHERE id=?`, [hp.member, hp.customer, joined.json.id])
  const ok = await verify(hp, NIC_OLD, '0772220010')
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
  assert.equal((await verify(hp, '851111111V', '0772220010')).status, 403)
  // vc16: a customers.nic column exists (agent registrations), but it only ever holds ciphertext, never this NIC in clear
  const cols = await q(`SELECT COLUMN_NAME c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'customers'`)
  const own = await q('SELECT nic FROM customers WHERE id = ?', [hp.customer])
  assert.ok(!own.some(r => r.nic && !String(r.nic).startsWith('nic1:')) && !JSON.stringify(own).includes(NIC_NEW))
  void cols
  // a request that still holds the NIC but has no hash yet (older request) gets one when first checked
  const [lazy] = await q(`SELECT request_id FROM smartbuy_nic_verifiers v JOIN smartbuy_join_requests j ON j.id = v.request_id WHERE j.member_id = ?`, [fx.main.member])
  assert.ok(lazy, 'verification of Proxy Buyer stored the hash it computed')
})

test('BF-07 a session is the agent\'s, ends on request, and stops at its expiry', async () => {
  const sid = await session(fx.main)
  const quote = await call('POST', `/agent/proxy/${sid}/quote`, { token: agent, body: { items: [{ product_id: seed.product_ids[8], quantity: 2 }] } })
  assert.equal(quote.status, 200, JSON.stringify(quote.json))
  assert.deepEqual(quote.json.payment_methods, ['cod'])
  assert.equal(quote.json.wallet.eligible, true)
  assert.equal(quote.json.wallet.max_usable, 300) // products only
  // a stranger (the customer's own login, a made-up id) cannot use it
  assert.equal((await call('POST', `/agent/proxy/${sid}/quote`, { token: customerTok, body: { items: [{ product_id: seed.product_ids[8], quantity: 2 }] } })).status, 403)
  assert.equal((await call('POST', `/agent/proxy/${'0'.repeat(48)}/quote`, { token: agent, body: { items: [{ product_id: seed.product_ids[8], quantity: 2 }] } })).status, 403)
  // expiry
  await q(`UPDATE agent_proxy_sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ?`, [sid])
  const gone = await call('POST', `/agent/proxy/${sid}/quote`, { token: agent, body: { items: [{ product_id: seed.product_ids[8], quantity: 2 }] } })
  assert.equal(gone.status, 403); assert.equal(gone.json.error.code, 'PROXY_SESSION_INVALID')
  // leaving the mode
  const s2 = await session(fx.main)
  assert.equal((await call('DELETE', `/agent/proxy/${s2}`, { token: agent })).status, 204)
  assert.equal((await order(s2, pending())).status, 403)
})

test('BF-08 the order is a pending app order placed by the agent for the customer (COD, no wallet)', async () => {
  const sid = await session(fx.nowallet)
  const key = randomUUID()
  const r = await order(sid, pending(), key)
  assert.equal(r.status, 201, JSON.stringify(r.json))
  ids.orders.push(r.json.id)
  assert.equal(r.json.status, 'pending')
  assert.equal(r.json.payment_method, 'cod')
  assert.equal(r.json.delivery_otp, null, 'the code stays with the customer, not the agent')
  assert.equal(r.json.wallet_amount, 0)
  const [o] = await q('SELECT * FROM customer_orders WHERE id = ?', [r.json.id])
  assert.equal(o.channel, 'app')
  assert.equal(o.status, 'pending')
  assert.equal(o.placed_by_agent_id, seed.agent_id)
  assert.equal(o.on_behalf_of_customer_id, fx.nowallet.customer)
  assert.equal(o.customer_id, fx.nowallet.customer)
  assert.equal(Number(o.needs_call_confirmation), 1)
  assert.equal(o.customer_name, 'Proxy NoWallet')
  assert.match(String(o.notes), /Placed by agent/)
  const list = await call('GET', `/agent/members/${fx.nowallet.member}/proxy-orders`, { token: agent })
  assert.equal(list.status, 200)
  assert.deepEqual(list.json.items.map(i => i.id), [r.json.id])
  assert.equal(list.json.items[0].cod_amount, Number(o.total_amount))
  // the agent was told
  const [n] = await q(`SELECT COUNT(*) AS n FROM app_notifications WHERE user_id = ? AND title = 'Order placed for your customer'`, [agentUserId])
  assert.ok(Number(n.n) >= 1)
  // same key, same request: the same order, once
  const again = await order(sid, pending(), key)
  assert.equal(again.status, 200)
  assert.equal(again.json.id, r.json.id)
  assert.equal((await order(sid, pending({ items: [{ product_id: seed.product_ids[8], quantity: 5 }] }), key)).status, 409)
  const [{ n: count }] = await q('SELECT COUNT(*) AS n FROM customer_orders WHERE placed_by_agent_id = ? AND on_behalf_of_customer_id = ?', [seed.agent_id, fx.nowallet.customer])
  assert.equal(Number(count), 1)
  // no wallet, no wallet payment; an order needs the key
  const noWallet = await order(sid, pending({ wallet_amount: 100 }))
  assert.equal(noWallet.status, 409); assert.equal(noWallet.json.error.code, 'WALLET_INSUFFICIENT')
  assert.equal((await call('POST', `/agent/proxy/${sid}/orders`, { token: agent, body: pending() })).status, 400)
  assert.equal((await order(sid, { ...pending(), payment_method: 'bank_transfer' })).status, 400)
})

test('BF-09 wallet: products only, reserved (not taken) at once, and never more than is free', async () => {
  const sid = await session(fx.main)
  const startBalance = await balance(fx.main.customer)
  assert.equal(startBalance, 1000)
  // 4 x 150 = 600 products; delivery fee is on top and cannot come from the wallet
  const tooMuch = await order(sid, pending({ wallet_amount: 650 }))
  assert.equal(tooMuch.status, 400, JSON.stringify(tooMuch.json))
  const r1 = await order(sid, pending({ wallet_amount: 600 }))
  assert.equal(r1.status, 201, JSON.stringify(r1.json))
  ids.orders.push(r1.json.id)
  assert.equal(r1.json.wallet_amount, 600)
  const [o1] = await q('SELECT wallet_amount, wallet_transaction_id, total_amount FROM customer_orders WHERE id = ?', [r1.json.id])
  assert.equal(Number(o1.wallet_amount), 600)
  assert.equal(Number(o1.total_amount) - 600, r1.json.delivery_fee) // the rest (delivery) is cash on delivery
  const h = await holds(fx.main.customer)
  assert.deepEqual(h.map(x => [x.transaction_id, Number(x.amount)]), [[o1.wallet_transaction_id, 600]])
  assert.equal(await balance(fx.main.customer), 1000, 'nothing is taken until the shop invoices the order')
  // 400 is still free: 500 is refused, 400 is fine
  const quote = await call('POST', `/agent/proxy/${sid}/quote`, { token: agent, body: { items: [{ product_id: seed.product_ids[8], quantity: 4 }] } })
  assert.equal(quote.json.wallet.reserved, 600)
  assert.equal(quote.json.wallet.max_usable, 400)
  const over = await order(sid, pending({ wallet_amount: 500 }))
  assert.equal(over.status, 409); assert.equal(over.json.error.code, 'WALLET_INSUFFICIENT')
  const r2 = await order(sid, pending({ wallet_amount: 400 }))
  assert.equal(r2.status, 201, JSON.stringify(r2.json))
  ids.orders.push(r2.json.id)
  // two orders at once that each fit but not together: exactly one wins
  const rest = await q('SELECT COUNT(*) AS n FROM smartbuy_wallet_holds WHERE customer_id = ?', [fx.main.customer])
  assert.equal(Number(rest[0].n), 2)
  assert.equal((await order(sid, pending({ wallet_amount: 0.01 }))).status, 409)
})

test('BF-10 the shop\'s decision reaches the agent (push + inbox) and a cancelled order frees the wallet', async () => {
  const [o] = await q(`SELECT id, order_number, wallet_transaction_id FROM customer_orders WHERE placed_by_agent_id = ? AND on_behalf_of_customer_id = ? AND wallet_amount = 600`, [seed.agent_id, fx.main.customer])
  const confirm = await posPush('customer_orders', 'UPDATE', o.id, { id: o.id, status: 'confirmed' })
  assert.equal(confirm.status, 200, await confirm.text())
  const [c] = await q(`SELECT COUNT(*) AS n FROM app_notifications WHERE user_id = ? AND title = 'Order confirmed' AND body LIKE ?`, [agentUserId, `%${o.order_number}%`])
  assert.equal(Number(c.n), 1)
  assert.equal((await holds(fx.main.customer)).length, 2, 'confirming does not free the money; invoicing (or cancelling) does')
  const cancel = await posPush('customer_orders', 'UPDATE', o.id, { id: o.id, status: 'cancelled' })
  assert.equal(cancel.status, 200, await cancel.text())
  assert.equal((await holds(fx.main.customer)).map(x => x.transaction_id).includes(o.wallet_transaction_id), false)
  const [t] = await q(`SELECT COUNT(*) AS n FROM app_notifications WHERE user_id = ? AND title = 'Order cancelled' AND body LIKE ?`, [agentUserId, `%${o.order_number}%`])
  assert.equal(Number(t.n), 1)
  const sid = await session(fx.main)
  const quote = await call('POST', `/agent/proxy/${sid}/quote`, { token: agent, body: { items: [{ product_id: seed.product_ids[8], quantity: 4 }] } })
  assert.equal(quote.json.wallet.max_usable, 600) // 1000 - the 400 still reserved
})

test('BF-11 the customer\'s own checkout can pay with the wallet too (products only)', async () => {
  const ident = seed.logins.customer_smartbuy.identifier
  const [{ customer_id: anula }] = await q('SELECT customer_id FROM app_users WHERE phone = ? OR member_no = ? OR email = ? LIMIT 1', [ident, ident, ident])
  const before = await q('SELECT COALESCE(SUM(amount),0) AS h FROM smartbuy_wallet_holds WHERE customer_id = ?', [anula])
  const body = { items: [{ product_id: seed.product_ids[8], quantity: 2 }], address: { recipient_name: 'Anula', phone: '0771110001', line1: '10 Temple Road', city: 'Colombo' }, payment_method: 'cod', wallet_amount: 300 }
  const quote = await call('POST', '/checkout/quote', { token: customerTok, body: { items: body.items } })
  assert.equal(quote.json.wallet.eligible, true)
  assert.ok(quote.json.wallet.max_usable >= 300)
  body.wallet_otp = (await plantOtp(db, anula)).code
  const tooMuch = await call('POST', '/orders', { token: customerTok, body: { ...body, wallet_amount: 301 }, headers: { 'idempotency-key': randomUUID() } })
  assert.equal(tooMuch.status, 400)
  const r = await call('POST', '/orders', { token: customerTok, body, headers: { 'idempotency-key': randomUUID() } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  ids.orders.push(r.json.id)
  assert.equal(r.json.wallet_amount, 300)
  const [o] = await q('SELECT wallet_transaction_id, placed_by_agent_id FROM customer_orders WHERE id = ?', [r.json.id])
  assert.equal(o.placed_by_agent_id, null)
  const after = await q('SELECT COALESCE(SUM(amount),0) AS h FROM smartbuy_wallet_holds WHERE customer_id = ?', [anula])
  assert.equal(Number(after[0].h) - Number(before[0].h), 300)
  // the customer cancels: the reservation is gone
  assert.equal((await call('POST', `/orders/${r.json.id}/cancel`, { token: customerTok })).status, 200)
  const back = await q('SELECT COALESCE(SUM(amount),0) AS h FROM smartbuy_wallet_holds WHERE customer_id = ?', [anula])
  assert.equal(Number(back[0].h), Number(before[0].h))
  // a customer with no wallet cannot use one
  const other = await login(seed.logins.other_customer.identifier)
  const oi = seed.logins.other_customer.identifier
  const [{ customer_id: otherCustomerId }] = await q('SELECT customer_id FROM app_users WHERE phone = ? OR member_no = ? OR email = ? LIMIT 1', [oi, oi, oi])
  const none = await call('POST', '/orders', { token: other, body: { ...body, wallet_otp: (await plantOtp(db, otherCustomerId)).code }, headers: { 'idempotency-key': randomUUID() } })
  assert.equal(none.status, 409); assert.equal(none.json.error.code, 'WALLET_INSUFFICIENT')
})

test('BF-12 two orders at once that each fit the wallet but not together: exactly one gets the money', async () => {
  const sid = await session(fx.main) // 600 is free here (1000, less the 400 order from BF-09)
  const body = pending({ wallet_amount: 400 })
  const results = await Promise.all([order(sid, body), order(sid, body), order(sid, body)])
  const won = results.filter(r => r.status === 201), lost = results.filter(r => r.status === 409 || r.status === 400)
  assert.equal(won.length, 1, JSON.stringify(results.map(r => r.status)))
  assert.equal(lost.length, 2)
  for (const r of won) ids.orders.push(r.json.id)
  // a code authorises one spend, so a loser either found the code already used or the money already reserved
  assert.ok(lost.every(r => ['WALLET_INSUFFICIENT', 'WALLET_OTP_INVALID'].includes(r.json.error.code)))
  const total = (await holds(fx.main.customer)).reduce((s, h) => s + Number(h.amount), 0)
  assert.ok(total <= 1000, `reserved ${total} of 1000`)
})

const adminNic = (customer, method, body) => fetch(`${BASE}/api/app/v1/admin/members/${customer}/nic`, {
  method, headers: { 'x-api-key': seed.pos_api_key, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
}).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))

test('BF-13 an admin can enter the NIC of a counter-added member (no join request); only a keyed hash is kept', async () => {
  const m = await member('Counter Member', '0772220013') // added at the counter: no join request at all
  assert.equal((await verify(m, NIC_NEW, m.phone)).json.error.code, 'NIC_NOT_ON_FILE')
  assert.deepEqual((await adminNic(m.customer, 'GET')).json, { on_file: false, entered_by_admin: false })

  // Needs the POS key, a real NIC, and a Smart Buy member.
  assert.equal((await fetch(`${BASE}/api/app/v1/admin/members/${m.customer}/nic`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"nic":"199012304567"}' })).status, 401)
  assert.equal((await adminNic(m.customer, 'PUT', { nic: '12345' })).status, 400)
  assert.equal((await adminNic(randomUUID(), 'PUT', { nic: NIC_NEW })).status, 404)
  const plain = randomUUID(); ids.customers.push(plain)
  await q(`INSERT INTO customers (id, name, phone, is_active) VALUES (?,?,?,1)`, [plain, 'Not A Member', '0772220099'])
  assert.equal((await adminNic(plain, 'PUT', { nic: NIC_NEW })).status, 404)

  const put = await adminNic(m.customer, 'PUT', { nic: '901234567v', entered_by: 'Test Admin' }) // old form, lower-case
  assert.equal(put.status, 200, JSON.stringify(put.json))
  assert.deepEqual(put.json, { on_file: true, entered_by_admin: true })
  const [v] = await q('SELECT nic_hmac FROM smartbuy_nic_verifiers WHERE request_id = ?', [`customer:${m.customer}`])
  assert.match(v.nic_hmac, /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(await q('SELECT * FROM audit_logs WHERE record_id = ?', [m.customer])).includes('901234567'), 'the NIC is not in the audit log')

  // The agent can now verify: old and new form of the same NIC both work, a wrong one is refused, the phone is still required.
  assert.equal((await verify(m, NIC_NEW, m.phone)).status, 201)
  assert.equal((await verify(m, NIC_OLD, m.phone)).status, 201)
  assert.equal((await verify(m, '199099999999', m.phone)).json.error.code, 'VERIFICATION_FAILED')
  assert.equal((await verify(m, NIC_NEW, '0770000000')).json.error.code, 'VERIFICATION_FAILED')

  // An admin entry can be corrected; the old NIC then stops working.
  assert.equal((await adminNic(m.customer, 'PUT', { nic: '198811112222' })).status, 200)
  assert.equal((await verify(m, NIC_NEW, m.phone)).json.error.code, 'VERIFICATION_FAILED')
  assert.equal((await verify(m, '198811112222', m.phone)).status, 201)

  // A NIC that came from the member's own join request is never overwritten from the POS.
  assert.equal((await adminNic(fx.main.customer, 'PUT', { nic: '198811112222' })).status, 409)
  assert.equal((await verify(fx.main, NIC_NEW, fx.main.phone)).status, 201)
})

test('BF-14 the agent asks for the wallet code through a verified session; it goes to the member, never the agent; no SMS = no code', async () => {
  await q('DELETE FROM wallet_spend_otps WHERE customer_id = ?', [fx.main.customer]) // the earlier orders left planted codes
  const sid = await session(fx.main)
  const none = await call('POST', `/agent/proxy/${sid}/wallet-otp`, { token: agent, body: {} })
  assert.equal(none.status, 503, JSON.stringify(none.json)) // the test tenant's text gateway is off: nothing can be sent, so nothing is issued
  assert.equal(none.json.error.code, 'SMS_UNAVAILABLE')
  assert.equal((await q('SELECT 1 FROM wallet_spend_otps WHERE customer_id = ? AND used_at IS NULL', [fx.main.customer])).length, 0)
  assert.equal((await call('POST', `/agent/proxy/${randomUUID()}/wallet-otp`, { token: agent, body: {} })).status, 403) // an unknown session says nothing more
  assert.equal((await call('POST', `/agent/proxy/${sid}/wallet-otp`, { token: customerTok, body: {} })).status, 403)
})
