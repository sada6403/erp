// P6b over HTTP: role + per-person switches are enforced on the route (403 FEATURE_OFF), shown in /me, audited, restrict-only.
// Restricts features of the seeded tenant's agent/customer and restores them, so `npm test` runs it apart.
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
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`

async function call(method, p, { token, body, pos = false, headers = {} } = {}) {
  const h = { 'x-forwarded-for': ip(), ...headers }
  if (pos) h['x-api-key'] = seed.pos_api_key
  else h['x-app-key'] = seed.app_key
  if (token) h.authorization = `Bearer ${token}`
  if (body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const login = async (identifier) => (await call('POST', '/auth/login', { body: { identifier, password: seed.password } })).json.tokens.access_token
const adm = (m, p, body) => call(m, `/admin/app-features${p}`, { pos: true, body })
const setRole = (role, feature, enabled) => adm('PUT', '/role', { role, feature, enabled, updated_by: 'Test Admin' })
const setUser = (user_id, feature, restricted) => adm('PUT', '/user', { user_id, feature, restricted, updated_by: 'Test Admin' })

let db, agent, customer, agentUserId, customerUserId
const q = async (sql, p) => (await db.query(sql, p))[0]
const cleanup = async () => {
  await q('DELETE FROM app_role_features').catch(() => {})
  await q('DELETE FROM app_user_feature_overrides').catch(() => {})
  await q(`DELETE FROM audit_logs WHERE action LIKE 'APP_FEATURE_%'`).catch(() => {})
}

before(async () => {
  db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  agent = await login(seed.logins.agent.identifier)
  customer = await login(seed.logins.customer_smartbuy.identifier)
  await adm('GET', '') // creates the two tables
  await cleanup()
  agentUserId = seed.logins.agent.user_id ?? (await q('SELECT id FROM app_users WHERE agent_id = ?', [seed.agent_id]))[0].id
  customerUserId = seed.logins.customer_smartbuy.user_id
})
after(async () => { await cleanup(); await db.end() })

const me = async (token) => (await call('GET', '/me', { token })).json

test('FA-01 defaults: nothing restricted, the agent has every agent + manager feature, routes work as before', async () => {
  const g = (await adm('GET', '')).json
  assert.equal(g.catalog.length, 4)
  assert.equal(g.catalog.every(c => c.features.every(f => f.enabled)), true)
  assert.deepEqual(g.overrides, [])
  const m = await me(agent)
  for (const f of ['buy_for_customer', 'add_member', 'collections', 'billing', 'deliveries', 'visits', 'commission']) assert.ok(m.features.includes(f), f)
  assert.equal(m.features.includes('wallet_checkout'), false) // not an agent feature
  assert.equal((await call('GET', '/agent/commission', { token: agent })).status, 200)
  assert.equal((await call('GET', '/visits/today', { token: agent })).status, 200)
})

test('FA-02 role switch: route answers 403 FEATURE_OFF, /me hides it, other features and other roles are untouched, audited', async () => {
  const r = await setRole('agent', 'commission', false)
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const blocked = await call('GET', '/agent/commission', { token: agent })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.json.error.code, 'FEATURE_OFF')
  assert.equal((await me(agent)).features.includes('commission'), false)
  assert.equal((await call('GET', '/visits/today', { token: agent })).status, 200)
  assert.equal((await me(customer)).features.includes('wallet_checkout'), true)
  const rows = await q(`SELECT action, record_id, new_values FROM audit_logs WHERE action = 'APP_FEATURE_ROLE_RESTRICTED'`)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].record_id, 'agent:commission')
  assert.match(JSON.stringify(rows[0].new_values), /Test Admin/)
  // the same switch again changes nothing and writes no second audit row
  await setRole('agent', 'commission', false)
  assert.equal((await q(`SELECT 1 FROM audit_logs WHERE action = 'APP_FEATURE_ROLE_RESTRICTED'`)).length, 1)
  // restore: back on, audited
  assert.equal((await setRole('agent', 'commission', true)).status, 200)
  assert.equal((await call('GET', '/agent/commission', { token: agent })).status, 200)
  assert.equal((await q(`SELECT 1 FROM audit_logs WHERE action = 'APP_FEATURE_ROLE_RESTORED'`)).length, 1)
})

test('FA-03 per-person switch: only that person is blocked; lifting it restores access; audited', async () => {
  assert.equal((await setUser(agentUserId, 'visits', true)).status, 200)
  const blocked = await call('GET', '/visits/today', { token: agent })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.json.error.code, 'FEATURE_OFF')
  assert.equal((await me(agent)).features.includes('visits'), false)
  const v = (await adm('GET', `?user_id=${agentUserId}`)).json
  const vis = v.features.find(f => f.feature === 'visits')
  assert.deepEqual([vis.role_off, vis.person_off, vis.effective], [false, true, false])
  assert.equal((await adm('GET', '')).json.overrides.length, 1)
  assert.equal((await q(`SELECT 1 FROM audit_logs WHERE action = 'APP_FEATURE_USER_RESTRICTED'`)).length, 1)
  assert.equal((await setUser(agentUserId, 'visits', false)).status, 200)
  assert.equal((await call('GET', '/visits/today', { token: agent })).status, 200)
  assert.equal((await q(`SELECT 1 FROM audit_logs WHERE action = 'APP_FEATURE_USER_RESTORED'`)).length, 1)
})

test('FA-04 restrict-only: no way to grant. Restricting a feature the person lacks, a mismatched role, an "on" flag or unknown fields are all refused', async () => {
  assert.equal((await setUser(customerUserId, 'commission', true)).status, 400) // a customer has no commission feature
  assert.equal((await setRole('customer', 'commission', false)).status, 400) // feature belongs to another role
  assert.equal((await setRole('nope', 'commission', false)).status, 400)
  assert.equal((await adm('PUT', '/user', { user_id: agentUserId, feature: 'visits', enabled: true })).status, 400) // no grant field
  assert.equal((await adm('PUT', '/role', { role: 'agent', feature: 'visits', enabled: true, grant: ['x'] })).status, 400)
  assert.equal((await setUser(randomUUID(), 'visits', true)).status, 404)
  // a role restriction cannot be "overridden on" for one person: switching the role off wins whatever the person row says
  await setRole('agent', 'visits', false)
  assert.equal((await setUser(agentUserId, 'visits', false)).status, 200) // lifting a person restriction is not a grant
  assert.equal((await call('GET', '/visits/today', { token: agent })).status, 403)
  await setRole('agent', 'visits', true)
  // admin routes need the POS key
  assert.equal((await call('GET', '/admin/app-features', { token: agent })).status >= 400, true)
})

test('FA-05 several gated routes answer 403 when their feature is off', async () => {
  const cases = [
    ['collections', 'GET', '/agent/collections/today'],
    ['deliveries', 'GET', '/agent/deliveries'],
    ['team_view', 'GET', '/staff/team'],
    ['buy_for_customer', 'POST', `/agent/members/${randomUUID()}/proxy-session`],
  ]
  for (const [f] of cases) await setRole(f === 'team_view' ? 'manager' : 'agent', f, false)
  for (const [f, m, p] of cases) {
    const r = await call(m, p, { token: agent, body: m === 'POST' ? {} : undefined })
    assert.equal(r.status, 403, `${f} ${r.status}`)
    assert.equal(r.json.error.code, 'FEATURE_OFF', f)
  }
  for (const [f] of cases) await setRole(f === 'team_view' ? 'manager' : 'agent', f, true)
  assert.equal((await call('GET', '/agent/collections/today', { token: agent })).status, 200)
})

test('FA-06 wallet: off for the customer = no wallet offer at quote and 403 when paying with it', async () => {
  const items = [{ product_id: seed.product_ids[8], quantity: 2 }]
  await setUser(customerUserId, 'wallet_checkout', true)
  assert.equal((await me(customer)).features.includes('wallet_checkout'), false)
  const quote = await call('POST', '/checkout/quote', { token: customer, body: { items } })
  assert.equal(quote.status, 200)
  assert.equal(quote.json.wallet.eligible, false)
  const order = await call('POST', '/orders', { token: customer, headers: { 'idempotency-key': randomUUID() },
    body: { items, address: { recipient_name: 'T', phone: '0771110001', line1: '1 Road', city: 'Colombo' }, payment_method: 'cod', wallet_amount: 100 } })
  assert.equal(order.status, 403)
  assert.equal(order.json.error.code, 'FEATURE_OFF')
  await setUser(customerUserId, 'wallet_checkout', false)
  assert.equal((await me(customer)).features.includes('wallet_checkout'), true)
})

test('FA-07 add_member off: an agent cannot submit a join request (403) but the route stays for others', async () => {
  await setRole('agent', 'add_member', false)
  const r = await call('POST', '/smartbuy/join-requests', { token: agent, body: {} })
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'FEATURE_OFF')
  await setRole('agent', 'add_member', true)
  const r2 = await call('POST', '/smartbuy/join-requests', { token: agent, body: {} })
  assert.notEqual(r2.json?.error?.code, 'FEATURE_OFF')
})
