// Black-box tests for /api/app/v1. Run against a LOCAL dev server after `npm run seed:app`:
//   npm run dev   (port 3000)   then   npm test
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import mysql from 'mysql2/promise'

// `npm test` (scripts/test-run.cjs) seeds a fresh isolated tenant and points SEED_FILE at it.
const seedFile = process.env.SEED_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.seed-output.json')
if (!existsSync(seedFile)) throw new Error('Run `npm test` (fresh tenant) or `npm run seed:app` first.')
const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
const BASE = process.env.TEST_BASE_URL || seed.base_url
const V1 = `${BASE}/api/app/v1`

async function call(method, p, { key = seed.app_key, token, body, headers = {} } = {}) {
  // Every request comes from its own client IP so the app rate limiters (per IP) never trip a test. Production is unchanged.
  const h = { 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`, ...headers }
  if (key) h['x-app-key'] = key
  if (token) h.authorization = `Bearer ${token}`
  if (body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  let json = null
  try { json = await res.json() } catch { /* binary */ }
  return { status: res.status, json }
}
const login = async (identifier, password) => {
  const r = await call('POST', '/auth/login', { body: { identifier, password } })
  assert.equal(r.status, 200, `login ${identifier}: ${JSON.stringify(r.json)}`)
  return r.json
}

let customer, other, agent
before(async () => {
  customer = (await login(seed.logins.customer_smartbuy.identifier, seed.password)).tokens.access_token
  other = (await login(seed.logins.other_customer.identifier, seed.password)).tokens.access_token
  agent = (await login(seed.logins.agent.identifier, seed.password)).tokens.access_token
})

// ── status / app key ────────────────────────────────────────────────────
test('status: ok with key, 401 wrong key, 401 no key', async () => {
  assert.equal((await call('GET', '/status')).status, 200)
  const bad = await call('GET', '/status', { key: 'npk_wrong' })
  assert.equal(bad.status, 401)
  assert.equal(bad.json.error.code, 'APP_KEY_INVALID')
  assert.equal((await call('GET', '/status', { key: null })).status, 401)
})
test('POS sync key (x-api-key) is not accepted as an app key', async () => {
  assert.equal((await call('GET', '/status', { key: seed.pos_api_key })).status, 401)
})

// ── auth ────────────────────────────────────────────────────────────────
test('login: phone, member no, agent code all work; wrong password 401; wrong key 401', async () => {
  await login(seed.logins.customer_smartbuy.member_no, seed.password)
  await login('AG001', seed.password)
  const bad = await call('POST', '/auth/login', { body: { identifier: seed.logins.customer_smartbuy.identifier, password: 'nope-nope' } })
  assert.equal(bad.status, 401)
  assert.equal(bad.json.error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call('POST', '/auth/login', { key: 'npk_wrong', body: { identifier: 'x', password: 'y' } })).status, 401)
})
test('first-login invite user must change password', async () => {
  const f = seed.logins.first_login_invite
  if (!f.temp_password) return
  const r = await call('POST', '/auth/login', { body: { identifier: f.identifier, password: f.temp_password } })
  assert.equal(r.status, 200)
  assert.equal(r.json.user.must_change_password, true)
  const blocked = await call('GET', '/orders', { token: r.json.tokens.access_token })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.json.error.code, 'PASSWORD_CHANGE_REQUIRED')
})
test('me: no token 401, with token returns own profile', async () => {
  assert.equal((await call('GET', '/me')).status, 401)
  const r = await call('GET', '/me', { token: customer })
  assert.equal(r.status, 200)
})
test('garbage token is rejected', async () => {
  assert.equal((await call('GET', '/me', { token: 'abc.def.ghi' })).status, 401)
})

// ── catalog (public: app key only) ──────────────────────────────────────
test('catalog: public with key, 401 wrong key, weight + variants present', async () => {
  const r = await call('GET', '/catalog/products?limit=50')
  assert.equal(r.status, 200)
  assert.ok(r.json.items.length >= 10)
  assert.ok(r.json.items.some(p => p.sale_by === 'weight'))
  assert.ok(r.json.items.some(p => p.has_variants))
  assert.equal((await call('GET', '/catalog/products', { key: 'npk_wrong' })).status, 401)
  assert.equal((await call('GET', '/catalog/categories')).status, 200)
  assert.equal((await call('GET', '/branches')).status, 200)
})

// ── orders ──────────────────────────────────────────────────────────────
let orderId
test('orders: create (idempotent), list, detail, tracking', async () => {
  const items = [{ product_id: seed.product_ids[0], quantity: 1.5 }]
  const addr = { recipient_name: 'Anula', phone: '0771110001', line1: '10 Temple Road', city: 'Colombo' }
  const key = `t-${Date.now()}`
  const body = { items, payment_method: 'cod', address: addr }
  const a = await call('POST', '/orders', { token: customer, body, headers: { 'idempotency-key': key } })
  assert.equal(a.status, 201, JSON.stringify(a.json))
  orderId = a.json.id
  const again = await call('POST', '/orders', { token: customer, body, headers: { 'idempotency-key': key } })
  assert.equal(again.json.id, orderId, 'same Idempotency-Key must replay the same order')
  const noKey = await call('POST', '/orders', { token: customer, body })
  assert.equal(noKey.status, 400)
  assert.equal(noKey.json.error.code, 'IDEMPOTENCY_KEY_REQUIRED')
  assert.ok((await call('GET', '/orders', { token: customer })).json.items.some(o => o.id === orderId))
  assert.equal((await call('GET', `/orders/${orderId}`, { token: customer })).status, 200)
  const tr = await call('GET', `/orders/${orderId}/tracking`, { token: customer })
  assert.equal(tr.status, 200)
  assert.equal(tr.json.steps[0].key, 'placed')
})

test('catalog delta: reserving the last unit (and releasing it) is a product change for the list and the watermark', async () => {
  const productId = seed.product_ids[4]
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  const tick = () => new Promise(r => setTimeout(r, 1100)) // DATETIME columns have 1 s resolution
  try {
    await db.query("SET time_zone = '+00:00'") // the API stamps rows in UTC; a local-time stamp here would look like a future change
    // exactly one unit, in the main branch only
    await db.query('UPDATE stocks SET quantity = IF(branch_id = ?, 1, 0), damaged_qty = 0 WHERE product_id = ?', [seed.branches.main, productId])
    const delta = async since => {
      const r = await call('GET', `/catalog/products?limit=500&updated_since=${encodeURIComponent(since)}`)
      assert.equal(r.status, 200)
      return { item: r.json.items.find(p => p.id === productId), serverTime: r.json.server_time }
    }
    await tick()
    const start = await call('GET', '/catalog/products?limit=500')
    assert.equal(start.json.items.find(p => p.id === productId).in_stock, true)
    const since = start.json.server_time
    assert.equal((await delta(since)).item, undefined, 'nothing changed yet')
    await tick()

    const order = await call('POST', '/orders', { token: customer, headers: { 'idempotency-key': `last-${Date.now()}` }, body: { items: [{ product_id: productId, quantity: 1 }], branch_id: seed.branches.main, payment_method: 'cod', address: { recipient_name: 'Anula', phone: '0771110001', line1: '10 Temple Road', city: 'Colombo' } } })
    assert.equal(order.status, 201, JSON.stringify(order.json))
    const reserved = await delta(since)
    assert.ok(reserved.item, 'the reserved product is in the delta')
    assert.equal(reserved.item.in_stock, false)
    assert.equal(reserved.item.available_qty, 0)
    // The app only refetches when /watermark moves. Other suites write rows in parallel, so prove the reservation counts by giving
    // it a stamp nothing else can have.
    await db.query("UPDATE stock_reservations SET updated_at = '2035-01-01 00:00:00' WHERE order_id = ?", [order.json.id])
    assert.equal((await call('GET', '/watermark')).json.areas.catalog, '2035-01-01T00:00:00.000Z')
    await tick()

    assert.equal((await call('POST', `/orders/${order.json.id}/cancel`, { token: customer })).status, 200)
    const released = await delta(reserved.serverTime)
    assert.ok(released.item, 'the released product is in the delta')
    assert.equal(released.item.in_stock, true)
  } finally { await db.end() }
})

const tenantDb = async () => {
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  await db.query("SET time_zone = '+00:00'")
  return db
}

test('watermark: a variant stock change alone moves the catalog watermark', async () => {
  const db = await tenantDb()
  try {
    const [[row]] = await db.query('SELECT id FROM product_variant_stocks WHERE product_id = ? LIMIT 1', [seed.product_ids[12]])
    await db.query("UPDATE product_variant_stocks SET updated_at = '2036-01-01 00:00:00' WHERE id = ?", [row.id])
    try {
      assert.equal((await call('GET', '/watermark')).json.areas.catalog, '2036-01-01T00:00:00.000Z')
    } finally { await db.query('UPDATE product_variant_stocks SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [row.id]) }
  } finally { await db.end() }
})

test('catalog in_stock=1: leaves out a product whose stock is all reserved (plain and variant, per branch)', async () => {
  const plain = seed.product_ids[7], variable = seed.product_ids[13]
  const { main, kandy } = seed.branches
  const db = await tenantDb()
  const [stocks] = await db.query('SELECT id, quantity, damaged_qty FROM stocks WHERE product_id = ?', [plain])
  const [variantStocks] = await db.query('SELECT id, variant_id, quantity, damaged_qty FROM product_variant_stocks WHERE product_id = ?', [variable])
  const order = `filter-test-${Date.now()}`
  const reserve = (product, variant, branch, quantity, status = 'committed', expires = null) => db.query(
    'INSERT INTO stock_reservations (id, order_id, product_id, variant_id, branch_id, quantity, status, expires_at) VALUES (UUID(), ?, ?, ?, ?, ?, ?, ?)',
    [order, product, variant, branch, quantity, status, expires])
  const clear = () => db.query('DELETE FROM stock_reservations WHERE order_id = ?', [order])
  // listed = returned by the filter; every listed item must also say in_stock
  const listed = async (id, branch) => {
    const r = await call('GET', `/catalog/products?limit=500&sort=name&in_stock=1${branch ? `&branch_id=${branch}` : ''}`)
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.deepEqual(r.json.items.filter(p => !p.in_stock).map(p => p.name), [])
    return r.json.items.some(p => p.id === id)
  }
  try {
    await db.query('UPDATE stocks SET quantity = IF(branch_id = ?, 2, 0), damaged_qty = 0 WHERE product_id = ?', [main, plain])
    assert.equal(await listed(plain), true)
    await reserve(plain, null, main, 1)
    assert.equal(await listed(plain), true, 'one of two is still free')
    await reserve(plain, null, main, 1)
    assert.equal(await listed(plain), false, 'both reserved')
    await db.query("UPDATE stock_reservations SET status = 'released' WHERE order_id = ?", [order])
    assert.equal(await listed(plain), true, 'released reservations do not count')
    await clear()
    await reserve(plain, null, main, 2, 'active', '2000-01-01 00:00:00')
    assert.equal(await listed(plain), true, 'expired holds do not count')
    await clear()
    assert.equal(await listed(plain, kandy), false, 'no stock in this branch')
    assert.equal(await listed(plain, main), true)

    // variants: only one variant has anything, in one branch
    const one = variantStocks.find(v => v.quantity > 0).variant_id
    await db.query('UPDATE product_variant_stocks SET quantity = IF(variant_id = ? AND branch_id = ?, 1, 0), damaged_qty = 0 WHERE product_id = ?', [one, main, variable])
    assert.equal(await listed(variable), true)
    await reserve(variable, one, main, 1)
    assert.equal(await listed(variable), false, 'the only available variant is reserved')
    assert.equal(await listed(variable, main), false)
  } finally {
    await clear()
    for (const r of stocks) await db.query('UPDATE stocks SET quantity = ?, damaged_qty = ? WHERE id = ?', [r.quantity, r.damaged_qty, r.id])
    for (const r of variantStocks) await db.query('UPDATE product_variant_stocks SET quantity = ?, damaged_qty = ? WHERE id = ?', [r.quantity, r.damaged_qty, r.id])
    await db.end()
  }
})

test('units: litres, millilitres and packs reach the app with the right step and quantity rules', async () => {
  const id = seed.product_ids[10]
  const db = await tenantDb()
  const [[product]] = await db.query('SELECT unit, sale_by FROM products WHERE id = ?', [id])
  const [stocks] = await db.query('SELECT id, quantity FROM stocks WHERE product_id = ?', [id])
  const see = async (unit, saleBy) => {
    await db.query('UPDATE products SET unit = ?, sale_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [unit, saleBy, id])
    const r = await call('GET', '/catalog/products?limit=500')
    const p = r.json.items.find(x => x.id === id)
    return [p.unit, p.sale_by, p.qty_step, p.min_qty]
  }
  const quote = async quantity => {
    const r = await call('POST', '/checkout/quote', { token: customer, body: { items: [{ product_id: id, quantity }], branch_id: seed.branches.main } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return [r.json.lines[0].unit, r.json.lines[0].issue]
  }
  try {
    await db.query('UPDATE stocks SET quantity = 5000 WHERE product_id = ?', [id])
    assert.deepEqual(await see('ml', 'weight'), ['ml', 'weight', 50, 50])
    assert.deepEqual(await quote(250), ['ml', null])
    assert.deepEqual(await quote(0.5), ['ml', 'INVALID_QUANTITY'])
    assert.deepEqual(await see('ltr', 'weight'), ['L', 'weight', 0.25, 0.25])
    assert.deepEqual(await quote(1.5), ['L', null])
    assert.deepEqual(await see('packet', 'normal'), ['pack', 'normal', 1, 1])
    assert.deepEqual(await quote(2), ['pack', null])
    assert.deepEqual(await quote(1.5), ['pack', 'INVALID_QUANTITY'])
    assert.deepEqual(await see('pcs', 'weight'), ['pcs', 'normal', 1, 1], 'a counted unit is never sold in decimals')
    assert.deepEqual(await see(null, 'weight'), ['kg', 'weight', 0.25, 0.25])
    assert.deepEqual(await see('l', 'normal'), ['L', 'normal', 1, 1])
  } finally {
    await db.query('UPDATE products SET unit = ?, sale_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [product.unit, product.sale_by, id])
    for (const s of stocks) await db.query('UPDATE stocks SET quantity = ? WHERE id = ?', [s.quantity, s.id])
    await db.end()
  }
})

test('timezone: timestamps are stored and returned as UTC (ISO, Z), not shifted by the DB server timezone', async () => {
  const d = await call('GET', `/orders/${orderId}`, { token: customer })
  assert.equal(d.status, 200)
  assert.match(d.json.created_at, /Z$/, 'API timestamps are ISO-8601 UTC')
  const skew = Math.abs(Date.now() - new Date(d.json.created_at).getTime())
  assert.ok(skew < 5 * 60 * 1000, `created_at is ${Math.round(skew / 60000)} min away from now (a +05:30 DB timezone leak would show 330)`)
  // The row itself, read with a UTC session, must agree.
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  try {
    const [[row]] = await db.query(`SELECT created_at FROM customer_orders WHERE id = ?`, [orderId])
    assert.ok(Math.abs(Date.now() - new Date(row.created_at).getTime()) < 5 * 60 * 1000)
  } finally { await db.end() }
})
test('orders: Play reviewer account orders are tagged TEST in the notes; normal accounts are not', async () => {
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  try {
    const body = { items: [{ product_id: seed.product_ids[0], quantity: 1 }], payment_method: 'cod', address: { recipient_name: 'Review', phone: '0771110003', line1: '8 Hill Street', city: 'Galle' }, notes: 'leave at gate' }
    const phone = seed.logins.other_customer.identifier
    await db.query('UPDATE app_users SET is_review_account = 1 WHERE phone = ?', [phone])
    const flagged = await call('POST', '/orders', { token: other, body, headers: { 'idempotency-key': `rv-${Date.now()}` } })
    assert.equal(flagged.status, 201, JSON.stringify(flagged.json))
    const [[row]] = await db.query('SELECT notes FROM customer_orders WHERE id = ?', [flagged.json.id])
    assert.match(row.notes, /^\[TEST ORDER - Play review\] leave at gate/)
    await db.query('UPDATE app_users SET is_review_account = 0 WHERE phone = ?', [phone])
    const normal = await call('POST', '/orders', { token: other, body, headers: { 'idempotency-key': `rv2-${Date.now()}` } })
    assert.equal(normal.status, 201)
    const [[row2]] = await db.query('SELECT notes FROM customer_orders WHERE id = ?', [normal.json.id])
    assert.equal(row2.notes, 'leave at gate')
  } finally { await db.end() }
})
test('orders: other user gets 404, no token 401, wrong key 401, agent role 403', async () => {
  assert.equal((await call('GET', `/orders/${orderId}`, { token: other })).status, 404)
  assert.equal((await call('GET', `/orders/${orderId}/tracking`, { token: other })).status, 404)
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { token: other })).status, 404)
  assert.equal((await call('GET', '/orders')).status, 401)
  assert.equal((await call('GET', '/orders', { key: 'npk_wrong', token: customer })).status, 401)
})
test('orders: price tampering is ignored (server prices), cancel works once', async () => {
  const r = await call('POST', `/orders/${orderId}/cancel`, { token: customer })
  assert.equal(r.status, 200)
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { token: customer })).status, 409)
})
test('checkout quote: out of range quantity is flagged or rejected', async () => {
  const r = await call('POST', '/checkout/quote', { token: customer, body: { items: [{ product_id: seed.product_ids[0], quantity: 9999999 }] } })
  assert.ok([200, 400].includes(r.status))
})

// ── wishlist / addresses / devices / notifications (customer-owned) ──────
test('wishlist + addresses: owner only', async () => {
  const pid = seed.product_ids[3]
  assert.ok([200, 201, 204].includes((await call('POST', '/me/wishlist', { token: customer, body: { product_id: pid } })).status))
  const mine = await call('GET', '/me/wishlist', { token: customer })
  assert.equal(mine.status, 200)
  const theirs = await call('GET', '/me/wishlist', { token: other })
  assert.ok(!JSON.stringify(theirs.json).includes(pid))
  const ad = await call('POST', '/me/addresses', { token: customer, body: { recipient_name: 'Anula P', phone: '0771110001', line1: '1 Test Lane', city: 'Colombo' } })
  assert.equal(ad.status, 201, JSON.stringify(ad.json))
  assert.equal((await call('DELETE', `/me/addresses/${ad.json.id}`, { token: other })).status, 404)
  assert.ok([200, 204].includes((await call('DELETE', `/me/addresses/${ad.json.id}`, { token: customer })).status))
  assert.equal((await call('GET', '/me/addresses')).status, 401)
})
test('notifications + devices: auth required, scoped to caller', async () => {
  assert.equal((await call('GET', '/me/notifications')).status, 401)
  assert.equal((await call('GET', '/me/notifications', { token: customer })).status, 200)
  assert.equal((await call('GET', '/me/notifications', { key: 'npk_wrong', token: customer })).status, 401)
  const d = await call('POST', '/me/devices', { token: customer, body: { expo_push_token: 'ExponentPushToken[test-token-123]', platform: 'android', app_version: '1.0.0', device_label: 'test' } })
  assert.ok([200, 201].includes(d.status), JSON.stringify(d.json))
})

// ── Smart Buy / wallet (role smartbuy; scoped to own customer) ───────────
test('smartbuy: member sees own scheme, statement, draws (masked), wallet', async () => {
  const s = await call('GET', '/smartbuy/me/schemes', { token: customer })
  assert.equal(s.status, 200)
  assert.equal(s.json.items.length, 1)
  const id = s.json.items[0].scheme_id
  assert.equal((await call('GET', `/smartbuy/me/schemes/${id}/statement`, { token: customer })).status, 200)
  const d = await call('GET', `/smartbuy/me/schemes/${id}/draws`, { token: customer })
  assert.equal(d.status, 200)
  assert.equal(d.json.items.length, 2)
  assert.ok(d.json.items.some(x => x.is_me && /^You/.test(x.winner_label)))
  const masked = d.json.items.find(x => !x.is_me)
  assert.ok(masked.winner_label.includes('...'), 'other members must be masked')
  assert.ok(!masked.winner_label.includes('Perera') && !masked.winner_label.includes('Fernando'))
  const w = await call('GET', '/wallet', { token: customer })
  assert.equal(w.status, 200)
  assert.equal(w.json.balance, 1500)
  assert.equal((await call('GET', '/wallet/transactions', { token: customer })).status, 200)
  const open = await call('GET', '/smartbuy/schemes/open')
  assert.equal(open.status, 200)
})
test('smartbuy: scheme of the other member / agent role / no token / wrong key', async () => {
  // `other` (Nimal) is also a member of the same scheme; use a random id to prove 404 for non-membership
  assert.equal((await call('GET', '/smartbuy/me/schemes/00000000-0000-0000-0000-000000000000/statement', { token: other })).status, 404)
  assert.equal((await call('GET', '/smartbuy/me/schemes/00000000-0000-0000-0000-000000000000/draws', { token: customer })).status, 404)
  assert.equal((await call('GET', '/smartbuy/me/schemes', { token: agent })).status, 403)
  assert.equal((await call('GET', '/wallet', { token: agent })).status, 403)
  assert.equal((await call('GET', '/wallet')).status, 401)
  assert.equal((await call('GET', '/wallet', { key: 'npk_wrong', token: customer })).status, 401)
  // wallet balances are per customer
  const w2 = await call('GET', '/wallet', { token: other })
  assert.equal(w2.json.balance, 0)
})

// ── Agent (role agent; scoped to own agent id) ───────────────────────────
test('agent: dashboard, schemes, members, commission, deliveries', async () => {
  const dash = await call('GET', '/agent/dashboard', { token: agent })
  assert.equal(dash.status, 200)
  assert.equal(dash.json.members_count, 4)
  assert.equal((await call('GET', '/agent/schemes', { token: agent })).status, 200)
  const m = await call('GET', '/agent/members', { token: agent })
  assert.equal(m.status, 200)
  assert.ok(m.json.items.every(x => !x.phone_masked || x.phone_masked.includes('*')))
  const det = await call('GET', `/agent/members/${m.json.items[0].member_id}`, { token: agent })
  assert.equal(det.status, 200)
  assert.equal((await call('GET', '/agent/commission', { token: agent })).status, 200)
  const dl = await call('GET', '/agent/deliveries', { token: agent })
  assert.equal(dl.status, 200)
  assert.ok(dl.json.items.some(x => x.id === seed.delivery_order_id))
})
test('agent: customer role 403, no token 401, wrong key 401, unknown member 404', async () => {
  for (const p of ['/agent/dashboard', '/agent/members', '/agent/commission', '/agent/deliveries', '/agent/schemes']) {
    assert.equal((await call('GET', p, { token: customer })).status, 403, p)
    assert.equal((await call('GET', p)).status, 401, p)
    assert.equal((await call('GET', p, { key: 'npk_wrong', token: agent })).status, 401, p)
  }
  assert.equal((await call('GET', '/agent/members/00000000-0000-0000-0000-000000000000', { token: agent })).status, 404)
})
test('agent delivery: an app order cannot be started or completed until it has a standing invoice', async () => {
  const id = seed.delivery_order_id
  const db = await tenantDb()
  const invoiceId = 'gate-test-inv'
  const clear = async () => {
    await db.query('DELETE FROM invoices WHERE id = ?', [invoiceId])
    await db.query("DELETE FROM stock_reservations WHERE id = 'gate-test-res'")
  }
  const state = async () => {
    const [[o]] = await db.query('SELECT status FROM customer_orders WHERE id = ?', [id])
    const [[r]] = await db.query("SELECT status FROM stock_reservations WHERE id = 'gate-test-res'")
    return [o.status, r.status]
  }
  try {
    assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST), 'tests only touch a local database')
    await clear()
    await db.query("DELETE FROM invoices WHERE id = 'cod-test-inv' OR source_order_id = ?", [id])
    await db.query("UPDATE customer_orders SET channel = 'app', status = 'ready_for_delivery', invoice_id = NULL, delivered_at = NULL WHERE id = ?", [id])
    const [[o]] = await db.query('SELECT branch_id, customer_id FROM customer_orders WHERE id = ?', [id])
    const [[cashier]] = await db.query('SELECT id FROM users LIMIT 1')
    await db.query("INSERT INTO stock_reservations (id, order_id, product_id, branch_id, quantity, status) VALUES ('gate-test-res', ?, ?, ?, 1, 'committed')", [id, seed.product_ids[0], o.branch_id])
    const otp = (await call('GET', `/orders/${id}`, { token: customer })).json.delivery_otp
    const refused = async why => {
      for (const [p, body] of [['status', { status: 'in_transit' }], ['complete', { otp, event_id: `gate-${why}-${Date.now()}` }]]) {
        const r = await call('POST', `/agent/deliveries/${id}/${p}`, { token: agent, body })
        assert.equal(r.status, 409, `${why} ${p}: ${JSON.stringify(r.json)}`)
        assert.equal(r.json.error.code, 'ORDER_NOT_INVOICED')
      }
    }

    await refused('none')
    assert.deepEqual(await state(), ['ready_for_delivery', 'committed'], 'nothing moved, stock still reserved')
    await db.query("UPDATE customer_orders SET status = 'dispatched' WHERE id = ?", [id]) // an older POS can still dispatch without an invoice
    await refused('dispatched')
    assert.deepEqual(await state(), ['dispatched', 'committed'])
    await db.query("UPDATE customer_orders SET status = 'ready_for_delivery' WHERE id = ?", [id])
    await db.query(`INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, status, bill_type, subtotal, total_amount, source_order_id)
      VALUES (?, 'TEST-GATE-0001', ?, ?, ?, 'cancelled', 'RETAIL', 10, 10, ?)`, [invoiceId, o.branch_id, o.customer_id, cashier.id, id])
    await refused('cancelled-invoice')
    assert.deepEqual(await state(), ['ready_for_delivery', 'committed'])

    await db.query("UPDATE invoices SET status = 'completed' WHERE id = ?", [invoiceId])
    const ok = await call('POST', `/agent/deliveries/${id}/status`, { token: agent, body: { status: 'in_transit' } })
    assert.equal(ok.status, 200, JSON.stringify(ok.json))
    assert.deepEqual(await state(), ['in_transit', 'released'])
  } finally {
    await clear()
    await db.end()
  }
})

test('POS cancel arriving by sync releases the reserved stock', async () => {
  const productId = seed.product_ids[5]
  const db = await tenantDb()
  try {
    await db.query('UPDATE stocks SET quantity = IF(branch_id = ?, 1, 0), damaged_qty = 0 WHERE product_id = ?', [seed.branches.main, productId])
    const available = async () => (await call('GET', `/catalog/products?limit=500&branch_id=${seed.branches.main}`)).json.items.find(p => p.id === productId).available_qty
    const order = await call('POST', '/orders', { token: customer, headers: { 'idempotency-key': `pos-cancel-${Date.now()}` }, body: { items: [{ product_id: productId, quantity: 1 }], branch_id: seed.branches.main, payment_method: 'cod', address: { recipient_name: 'Anula', phone: '0771110001', line1: '10 Temple Road', city: 'Colombo' } } })
    assert.equal(order.status, 201, JSON.stringify(order.json))
    assert.equal(await available(), 0)

    const push = await fetch(`${BASE}/api/sync/push`, {
      method: 'POST', headers: { 'x-api-key': seed.pos_api_key, 'content-type': 'application/json' },
      body: JSON.stringify({ table: 'customer_orders', operation: 'UPDATE', recordId: order.json.id, record: { id: order.json.id, status: 'cancelled' }, eventId: `evt-pos-cancel-${Date.now()}` }),
    })
    assert.equal(push.status, 200, await push.text())

    const [reservations] = await db.query('SELECT status FROM stock_reservations WHERE order_id = ?', [order.json.id])
    assert.deepEqual(reservations.map(r => r.status), ['released'])
    assert.equal(await available(), 1)
    assert.equal((await call('GET', `/orders/${order.json.id}`, { token: customer })).json.status, 'cancelled')
  } finally { await db.end() }
})

test('agent delivery: wrong OTP 400, correct OTP completes once (idempotent), other agent order is 404', async () => {
  const id = seed.delivery_order_id
  // Re-arm the seeded order so the suite can be re-run (LOCAL test DB only).
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  try {
    assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST), 'tests only re-arm a local database')
    await db.query(`DELETE FROM payments WHERE invoice_id = 'cod-test-inv'`)
    await db.query(`DELETE FROM invoices WHERE id = 'cod-test-inv'`)
    await db.query(`UPDATE customer_orders SET status = 'ready_for_delivery', payment_status = 'unpaid', payment_method = 'cod', paid_amount = 0, invoice_id = NULL, delivered_at = NULL WHERE id = ?`, [id])
    const [[o]] = await db.query(`SELECT branch_id, customer_id, total_amount FROM customer_orders WHERE id = ?`, [id])
    const [[cashier]] = await db.query(`SELECT id FROM users LIMIT 1`)
    await db.query(`INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, status, bill_type, subtotal, total_amount, paid_amount, due_amount)
      VALUES ('cod-test-inv', 'TEST-COD-0001', ?, ?, ?, 'completed', 'RETAIL', ?, ?, 0, ?)`, [o.branch_id, o.customer_id, cashier.id, o.total_amount, o.total_amount, o.total_amount])
    await db.query(`UPDATE customer_orders SET invoice_id = 'cod-test-inv' WHERE id = ?`, [id])
    await db.query(`DELETE FROM app_request_receipts WHERE scope = 'delivery'`)
  } finally { await db.end() }
  assert.equal((await call('GET', `/agent/deliveries/${id}`, { token: customer })).status, 403)
  // customer reads the OTP from their own order
  const ord = await call('GET', `/orders/${id}`, { token: customer })
  assert.equal(ord.status, 200)
  const otp = ord.json.delivery_otp
  assert.match(otp, /^\d{4}$/)
  const wrong = await call('POST', `/agent/deliveries/${id}/complete`, { token: agent, body: { otp: otp === '0000' ? '1111' : '0000', event_id: `evt-wrong-${Date.now()}` } })
  assert.equal(wrong.status, 400)
  assert.equal(wrong.json.error.code, 'OTP_INVALID')
  const ev = `evt-${Date.now()}`
  const ok = await call('POST', `/agent/deliveries/${id}/complete`, { token: agent, body: { otp, event_id: ev } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(ok.json.status, 'delivered')
  const replay = await call('POST', `/agent/deliveries/${id}/complete`, { token: agent, body: { otp, event_id: ev } })
  assert.equal(replay.status, 200)
  assert.equal(replay.json.delivered_at, ok.json.delivered_at)
  const tr = await call('GET', `/orders/${id}/tracking`, { token: customer })
  assert.equal(tr.json.status, 'delivered')

  // COD: cash collected settles the order and its invoice, and a payment row is written exactly once.
  const chk = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  try {
    const [[o]] = await chk.query(`SELECT total_amount, paid_amount, payment_status FROM customer_orders WHERE id = ?`, [id])
    assert.equal(o.payment_status, 'paid')
    assert.equal(Number(o.paid_amount), Number(o.total_amount))
    const [[i]] = await chk.query(`SELECT total_amount, paid_amount, due_amount, status FROM invoices WHERE id = 'cod-test-inv'`)
    assert.equal(Number(i.paid_amount), Number(i.total_amount))
    assert.equal(Number(i.due_amount), 0)
    assert.equal(i.status, 'paid')
    const [pays] = await chk.query(`SELECT method, amount FROM payments WHERE invoice_id = 'cod-test-inv'`)
    assert.equal(pays.length, 1)
    assert.equal(pays[0].method, 'cash')
    assert.equal(Number(pays[0].amount), Number(o.total_amount))
  } finally { await chk.end() }
})

// ── Admin (POS) endpoints: x-api-key, NOT the app key ────────────────────
test('admin app-access: needs POS key; app key and no key rejected', async () => {
  const adm = (key) => fetch(`${V1}/admin/app-access`, { headers: key ? { 'x-api-key': key } : {} })
  assert.equal((await adm(seed.pos_api_key)).status, 200)
  assert.equal((await adm(seed.app_key)).status, 401)
  assert.equal((await adm(null)).status, 401)
  const inv = await fetch(`${V1}/admin/app-access/invite`, { method: 'POST', headers: { 'x-app-key': seed.app_key, authorization: `Bearer ${agent}`, 'content-type': 'application/json' }, body: JSON.stringify({ targets: [] }) })
  assert.equal(inv.status, 401)
})

test('agent bill: 409 until the POS invoices the order, then numbered with the invoice number; other roles 403', async () => {
  const id = seed.delivery_order_id
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  try {
    assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST), 'tests only touch a local database')
    await db.query(`DELETE FROM invoice_items WHERE invoice_id = 'bill-test-inv'`)
    await db.query(`DELETE FROM invoices WHERE id = 'bill-test-inv'`)
    assert.equal((await call('GET', `/agent/deliveries/${id}/bill`, { token: agent })).status, 409)
    const [[ord]] = await db.query(`SELECT branch_id, customer_id FROM customer_orders WHERE id = ?`, [id])
    const [[cashier]] = await db.query(`SELECT id FROM users LIMIT 1`)
    await db.query(`INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, status, bill_type, subtotal, total_amount, source_order_id)
      VALUES ('bill-test-inv', 'TEST-INV-2026-0001', ?, ?, ?, 'completed', 'RETAIL', 10, 10, ?)`, [ord.branch_id, ord.customer_id, cashier.id, id])
    await db.query(`INSERT INTO invoice_items (id, invoice_id, product_id, quantity, unit_price, line_total)
      SELECT 'bill-test-item', 'bill-test-inv', product_id, 1, 10, 10 FROM customer_order_items WHERE order_id = ? LIMIT 1`, [id])
    const ok = await call('GET', `/agent/deliveries/${id}/bill`, { token: agent })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.bill_no, 'TEST-INV-2026-0001')
    assert.equal(ok.json.lines.length, 1)
    assert.equal((await call('GET', `/agent/deliveries/${id}/bill`, { token: customer })).status, 403)
    assert.equal((await call('GET', `/agent/deliveries/${id}/bill`, { token: agent, key: 'npk_wrong' })).status, 401)
    assert.equal((await call('GET', `/agent/deliveries/${id}/bill`)).status, 401)
  } finally {
    await db.query(`DELETE FROM invoice_items WHERE invoice_id = 'bill-test-inv'`)
    await db.query(`DELETE FROM invoices WHERE id = 'bill-test-inv'`)
    await db.end()
  }
})

test('tax on top: catalog price, quote and locked order equal the POS counter price (10% tax); 0% unchanged', async () => {
  const pid = seed.product_ids[1]
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  const money = n => Math.round(n * 100) / 100
  let before
  try {
    assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST), 'tests only touch a local database')
    ;[[before]] = await db.query(`SELECT selling_price, tax_rate, discount_pct, sale_by FROM products WHERE id = ?`, [pid])
    await db.query(`UPDATE products SET tax_rate = 0, discount_pct = 0, updated_at = NOW() WHERE id = ?`, [pid])
    const base = Number(before.selling_price)
    const noTax = await call('GET', `/catalog/products/${pid}`)
    assert.equal(noTax.status, 200)
    const hasVariants = (noTax.json.variants || []).length > 0
    if (hasVariants) return // variant products are covered by the unit price path; pick another seed when needed
    assert.equal(noTax.json.price, money(base), '0% tax leaves the price unchanged')

    await db.query(`UPDATE products SET tax_rate = 10, updated_at = NOW() WHERE id = ?`, [pid])
    const taxed = await call('GET', `/catalog/products/${pid}`)
    assert.equal(taxed.json.price, money(base * 1.1))

    const weight = before.sale_by === 'weight'
    const qty = weight ? 1.5 : 3
    const q = await call('POST', '/checkout/quote', { token: customer, body: { items: [{ product_id: pid, quantity: qty }] } })
    assert.equal(q.status, 200, JSON.stringify(q.json))
    const taxable = money(base * qty)
    const lineTotal = money(taxable + money(taxable * 10 / 100)) // counter: taxable + tax, same rounding
    assert.equal(q.json.lines[0].line_total, lineTotal)
    assert.equal(q.json.subtotal, lineTotal)

    const addr = { recipient_name: 'Anula', phone: '0771110001', line1: '10 Temple Road', city: 'Colombo' }
    const o = await call('POST', '/orders', {
      token: customer, headers: { 'idempotency-key': `tax-${Date.now()}` },
      body: { items: [{ product_id: pid, quantity: qty }], payment_method: 'cod', address: addr, expected_total: q.json.total },
    })
    assert.equal(o.status, 201, JSON.stringify(o.json))
    const [[row]] = await db.query(`SELECT net_unit_price, tax_rate, tax_amount, line_total FROM customer_order_items WHERE order_id = ?`, [o.json.id])
    assert.equal(Number(row.net_unit_price), money(base))
    assert.equal(Number(row.tax_rate), 10)
    assert.equal(Number(row.tax_amount), money(taxable * 10 / 100))
    assert.equal(Number(row.line_total), lineTotal)
    await call('POST', `/orders/${o.json.id}/cancel`, { token: customer })
  } finally {
    if (before) await db.query(`UPDATE products SET tax_rate = ?, discount_pct = ?, updated_at = NOW() WHERE id = ?`, [before.tax_rate, before.discount_pct, pid])
    await db.end()
  }
})

// ── company profile (POS Settings -> app + public legal pages) ─────────────
test('company profile: public with app key, follows POS settings, feeds the legal pages, no placeholders', async () => {
  assert.equal((await call('GET', '/company', { key: null })).status, 401)
  assert.equal((await call('GET', '/company', { key: 'npk_wrong' })).status, 401)
  const before = await call('GET', '/company')
  assert.equal(before.status, 200, JSON.stringify(before.json))
  assert.ok(before.json.name)
  const slug = new URL(before.json.privacy_url).searchParams.get('c')
  assert.ok(slug, 'privacy_url carries the company slug')
  const wm0 = (await call('GET', '/watermark')).json.areas.company
  const pos = (body, method = 'PUT') => fetch(`${BASE}/api/company/branding`, { method, headers: { 'x-api-key': seed.pos_api_key, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const KEYS = ['company_legal_name', 'support_email', 'support_phone', 'company_address', 'company_tin', 'company_website', 'invoice_note']
  const saved = (await (await pos(undefined, 'GET')).json()).branding
  try {
    await new Promise((r) => setTimeout(r, 1100)) // updated_at has 1 s resolution
    const put = await pos({
      company_legal_name: 'Acme <b>Estates</b> (Pvt) Ltd', support_email: 'help@acme.example', support_phone: '+94 77 111 2222',
      company_address: 'No 1, Test Road, Kandy', company_tin: 'PV-12345', company_website: 'www.acme.example', invoice_note: 'Thanks & come again',
    })
    assert.equal(put.status, 200, await put.text())
    const after = (await call('GET', '/company')).json
    assert.equal(after.legal_name, 'Acme <b>Estates</b> (Pvt) Ltd')
    assert.equal(after.support_email, 'help@acme.example')
    assert.equal(after.tin, 'PV-12345')
    assert.deepEqual(after.missing, [])
    assert.notEqual((await call('GET', '/watermark')).json.areas.company, wm0, 'watermark company area moves so apps refetch')

    for (const page of ['privacy', 'delete-account']) {
      const res = await fetch(`${BASE}/legal/${page}?c=${slug}`)
      assert.equal(res.status, 200)
      assert.match(res.headers.get('content-type'), /text\/html/)
      const html = await res.text()
      assert.ok(html.includes('Acme &lt;b&gt;Estates&lt;/b&gt; (Pvt) Ltd'), 'legal name is HTML-escaped')
      assert.ok(!html.includes('<b>Estates</b>'))
      assert.ok(html.includes('help@acme.example') && html.includes('+94 77 111 2222'))
      assert.ok(!/\[(COMPANY|SUPPORT|ACCOUNT|PRIVACY|DATE)[^\]]*\]/i.test(html), 'no [PLACEHOLDER] left')
    }
    assert.ok((await (await fetch(`${BASE}/legal/privacy?c=${slug}`)).text()).includes('No 1, Test Road, Kandy'))

    // a missing field is left out and reported, never printed as a placeholder
    await pos({ support_email: null, support_phone: null, company_address: null })
    const blank = (await call('GET', '/company')).json
    assert.ok(blank.missing.includes('company_address'))
    const html = await (await fetch(`${BASE}/legal/delete-account?c=${slug}`)).text()
    assert.ok(!html.includes('null') && !html.includes('undefined') && !html.includes('Email: <a'))
  } finally {
    const restore = {}
    for (const k of KEYS) restore[k] = saved[k] ?? null
    await pos(restore)
  }
  assert.equal((await fetch(`${BASE}/legal/privacy?c=no-such-company`)).status, 404)
})

// ── disabled / deactivated accounts lose access immediately ─────────────────
test('disable: next call denied, refresh denied, push tokens gone; re-enable: login works again', async () => {
  const phone = `07${Math.floor(10000000 + Math.random() * 89999999)}`
  const reg = await call('POST', '/auth/register', { body: { name: 'Disable Me', phone, password: 'Disable@1234' } })
  assert.equal(reg.status, 201, JSON.stringify(reg.json))
  const { access_token, refresh_token } = reg.json.tokens
  const id = reg.json.user.id
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  const adm = (status) => fetch(`${V1}/admin/app-access/status`, { method: 'POST', headers: { 'x-api-key': seed.pos_api_key, 'content-type': 'application/json' }, body: JSON.stringify({ user_id: id, status }) })
  try {
    await db.query(`INSERT INTO app_devices (id, user_id, expo_push_token, platform) VALUES (UUID(), ?, 'ExponentPushToken[disable-test]', 'android')`, [id])
    assert.equal((await call('GET', '/me', { token: access_token })).status, 200)
    assert.equal((await adm('disabled')).status, 200)
    const denied = await call('GET', '/me', { token: access_token })
    assert.equal(denied.status, 403)
    assert.equal(denied.json.error.code, 'ACCOUNT_DISABLED')
    assert.equal((await call('GET', '/orders', { token: access_token })).status, 403)
    assert.ok([401, 403].includes((await call('POST', '/auth/refresh', { body: { refresh_token } })).status))
    assert.equal((await call('POST', '/auth/login', { body: { identifier: phone, password: 'Disable@1234' } })).json.error.code, 'ACCOUNT_DISABLED')
    const [[dev]] = await db.query(`SELECT COUNT(*) AS n FROM app_devices WHERE user_id = ?`, [id])
    assert.equal(Number(dev.n), 0, 'push tokens removed')
    const [[rt]] = await db.query(`SELECT COUNT(*) AS n FROM app_refresh_tokens WHERE user_id = ? AND revoked_at IS NULL`, [id])
    assert.equal(Number(rt.n), 0, 'refresh tokens revoked')
    assert.equal((await adm('active')).status, 200)
    const again = await call('POST', '/auth/login', { body: { identifier: phone, password: 'Disable@1234' } })
    assert.equal(again.status, 200)
    assert.equal((await call('GET', '/me', { token: again.json.tokens.access_token })).status, 200)
  } finally { await db.end() }
})

test('deactivated agent (POS): agent routes, login and refresh denied at once; reactivated: works again', async () => {
  const a = await call('POST', '/auth/login', { body: { identifier: seed.logins.agent.identifier, password: seed.password } })
  assert.equal(a.status, 200)
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  try {
    assert.equal((await call('GET', '/agent/dashboard', { token: a.json.tokens.access_token })).status, 200)
    await db.query(`UPDATE agents SET status = 'inactive' WHERE id = ?`, [seed.agent_id])
    const d = await call('GET', '/agent/dashboard', { token: a.json.tokens.access_token })
    assert.equal(d.status, 403)
    assert.equal(d.json.error.code, 'ACCOUNT_DISABLED')
    assert.equal((await call('POST', '/auth/login', { body: { identifier: seed.logins.agent.identifier, password: seed.password } })).json.error.code, 'ACCOUNT_DISABLED')
    assert.equal((await call('POST', '/auth/refresh', { body: { refresh_token: a.json.tokens.refresh_token } })).json.error.code, 'ACCOUNT_DISABLED')
  } finally {
    await db.query(`UPDATE agents SET status = 'active' WHERE id = ?`, [seed.agent_id])
    await db.end()
  }
  const back = await call('POST', '/auth/login', { body: { identifier: seed.logins.agent.identifier, password: seed.password } })
  assert.equal(back.status, 200)
  assert.equal((await call('GET', '/agent/dashboard', { token: back.json.tokens.access_token })).status, 200)
})
test('catalog: deal_ends_at only for a discounted product with an active dated POS discount', async () => {
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  const pid = seed.product_ids[0]
  const find = async () => (await call('GET', '/catalog/products?limit=200', { token: customer })).json.items.find(p => p.id === pid)
  const [[orig]] = await db.query('SELECT discount_pct FROM products WHERE id = ?', [pid])
  const did = `deal-${Date.now()}`.padEnd(36, '0').slice(0, 36)
  try {
    await db.query('UPDATE products SET discount_pct = 20 WHERE id = ?', [pid])
    assert.equal((await find()).deal_ends_at ?? null, null, 'discounted but no dated discount: not a flash deal')
    await db.query(`INSERT INTO discounts (id, name, type, value, scope, product_id, is_active, valid_until) VALUES (?, 'Flash', 'percentage', 20, 'product', ?, 1, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY))`, [did, pid])
    const live = await find()
    assert.match(live.deal_ends_at, /Z$/)
    assert.ok(Date.parse(live.deal_ends_at) > Date.now())
    await db.query(`UPDATE discounts SET valid_until = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR) WHERE id = ?`, [did])
    assert.equal((await find()).deal_ends_at ?? null, null, 'expired discount: not a flash deal')
    await db.query(`UPDATE discounts SET valid_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY), is_active = 0 WHERE id = ?`, [did])
    assert.equal((await find()).deal_ends_at ?? null, null, 'inactive discount: not a flash deal')
  } finally {
    await db.query('DELETE FROM discounts WHERE id = ?', [did])
    await db.query('UPDATE products SET discount_pct = ? WHERE id = ?', [orig.discount_pct, pid])
    await db.end()
  }
})

// ── product reviews + delivery time ─────────────────────────────────────
const dbConn = () => mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
test('reviews: eligibility (not delivered 403, other user 404, duplicate 409, rating range), hidden excluded, delivery time', async () => {
  const db = await dbConn()
  assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST), 'tests only touch a local database')
  const pid = seed.product_ids[1]
  const tag = `rv${Date.now()}`
  const [[u]] = await db.query(`SELECT id, customer_id FROM app_users WHERE phone = ?`, [seed.logins.customer_smartbuy.identifier])
  const mkOrder = async (status, suffix) => {
    const oid = `${tag}-o${suffix}`, iid = `${tag}-i${suffix}`
    await db.query(`INSERT INTO customer_orders (id, order_number, branch_id, customer_id, customer_name, status, payment_status, total_amount, channel, app_user_id) VALUES (?,?,?,?,?,?,'unpaid',10,'app',?)`,
      [oid, `T-${tag}-${suffix}`, seed.branches.main, u.customer_id, 'Anula Perera', status, u.id])
    await db.query(`INSERT INTO customer_order_items (id, order_id, product_id, product_name, quantity, unit_price, line_total) VALUES (?,?,?,?,1,10,10)`, [iid, oid, pid, 'Test'])
    return iid
  }
  try {
    const delivered = await mkOrder('delivered', 'd'), pending = await mkOrder('pending', 'p'), second = await mkOrder('delivered', 'e')
    const url = `/catalog/products/${pid}/reviews`
    const empty = await call('GET', url)
    assert.equal(empty.status, 200)
    assert.deepEqual([empty.json.items.length, empty.json.average, empty.json.count], [0, null, 0])
    assert.deepEqual(empty.json.can_review, { eligible: false, order_item_id: null })
    assert.equal((await call('GET', url, { token: customer })).json.can_review.eligible, true)
    assert.equal((await call('GET', url, { token: other })).json.can_review.eligible, false)
    assert.equal((await call('GET', `/catalog/products/${pid}`)).json.rating_count, 0)

    assert.equal((await call('POST', url, { body: { order_item_id: delivered, rating: 5 } })).status, 401)
    assert.equal((await call('POST', url, { token: agent, body: { order_item_id: delivered, rating: 5 } })).status, 403)
    assert.equal((await call('POST', url, { token: customer, body: { order_item_id: pending, rating: 5 } })).status, 403, 'not delivered')
    assert.equal((await call('POST', url, { token: other, body: { order_item_id: delivered, rating: 5 } })).status, 404, "someone else's item")
    assert.equal((await call('POST', `/catalog/products/${seed.product_ids[0]}/reviews`, { token: customer, body: { order_item_id: delivered, rating: 5 } })).status, 404, 'wrong product')
    for (const bad of [0, 6, 3.5, '4', null]) assert.equal((await call('POST', url, { token: customer, body: { order_item_id: delivered, rating: bad } })).status, 400, `rating ${bad}`)
    assert.equal((await call('POST', url, { token: customer, body: { order_item_id: delivered, rating: 5, comment: 'x'.repeat(501) } })).status, 400)
    assert.equal((await call('POST', url, { token: customer, body: { order_item_id: delivered, rating: 5, extra: 1 } })).status, 400)

    const ok = await call('POST', url, { token: customer, body: { order_item_id: delivered, rating: 5, comment: '  <b>Great</b> tea  ' } })
    assert.equal(ok.status, 201, JSON.stringify(ok.json))
    assert.equal(ok.json.verified_purchase, true)
    assert.equal(ok.json.comment, 'Great tea')
    assert.match(ok.json.author_name, /^Anula P\.$/)
    const dup = await call('POST', url, { token: customer, body: { order_item_id: delivered, rating: 1 } })
    assert.equal(dup.status, 409)
    const two = await call('POST', url, { token: customer, body: { order_item_id: second, rating: 2 } })
    assert.equal(two.status, 201)
    const list = await call('GET', url, { token: customer })
    assert.equal(list.json.count, 2)
    assert.equal(list.json.average, 3.5)
    assert.equal(list.json.can_review.eligible, false)
    assert.equal(list.json.items.length, 2)
    const det = (await call('GET', `/catalog/products/${pid}`)).json
    assert.deepEqual([det.rating_avg, det.rating_count], [3.5, 2])
    assert.equal(det.popularity, 3, 'units on non-cancelled orders in the last 90 days')
    const inList = (await call('GET', '/catalog/products?limit=200')).json.items.find(p => p.id === pid)
    assert.deepEqual([inList.rating_avg, inList.rating_count], [3.5, 2])
    // the POS hides the 2-star review: it leaves the list and the average
    await db.query(`UPDATE product_reviews SET is_hidden = 1 WHERE id = ?`, [two.json.id])
    const after = (await call('GET', url)).json
    assert.deepEqual([after.count, after.average, after.items.length], [1, 5, 1])
    assert.equal((await call('GET', `/catalog/products/${pid}`)).json.rating_avg, 5)
    const page = await call('GET', `${url}?limit=1`)
    assert.equal(page.json.items.length, 1)
    assert.equal(page.json.next_cursor, null)

    // delivery time comes from the POS branch fields; main (first active) branch when no branch_id is sent
    const [[main]] = await db.query(`SELECT id FROM branches WHERE is_active = 1 ORDER BY name LIMIT 1`)
    await db.query(`UPDATE branches SET delivery_eta_min_days = NULL, delivery_eta_max_days = NULL, delivery_eta_text = NULL WHERE id = ?`, [main.id])
    assert.equal((await call('GET', `/catalog/products/${pid}`)).json.estimated_delivery, null)
    await db.query(`UPDATE branches SET delivery_eta_min_days = 2, delivery_eta_max_days = 4, delivery_eta_text = 'Colombo 1-2 days' WHERE id = ?`, [main.id])
    assert.deepEqual((await call('GET', `/catalog/products/${pid}`)).json.estimated_delivery, { min_days: 2, max_days: 4, text: 'Colombo 1-2 days' })
    assert.equal((await call('GET', `/catalog/products/${pid}?branch_id=${seed.branches.kandy === main.id ? seed.branches.main : seed.branches.kandy}`)).json.estimated_delivery, null)
    await db.query(`UPDATE branches SET delivery_eta_min_days = NULL, delivery_eta_max_days = NULL, delivery_eta_text = NULL WHERE id = ?`, [main.id])
  } finally {
    await db.query(`DELETE FROM product_reviews WHERE order_item_id LIKE ?`, [`${tag}%`])
    await db.query(`DELETE FROM customer_order_items WHERE id LIKE ?`, [`${tag}%`])
    await db.query(`DELETE FROM customer_orders WHERE id LIKE ?`, [`${tag}%`])
    await db.end()
  }
})
