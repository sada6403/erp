// POS admin: agent collections per week and month, and the activity log. Company key only, Sri Lanka day boundaries.
// Run through `npm test` (fresh seeded tenant + local dev server + local MySQL). Uses its own agents and a past period.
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

async function get(p, headers = { 'x-api-key': seed.pos_api_key }) {
  const res = await fetch(`${V1}${p}`, { headers: { 'x-forwarded-for': ip(), ...headers } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const db = () => mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })

const run = randomUUID().slice(0, 8)
const A = randomUUID(), B = randomUUID(), OFF = randomUUID()
const codeA = `ACT-A-${run}`
const schemeId = randomUUID()
const customers = [randomUUID(), randomUUID(), randomUUID()]
const members = [randomUUID(), randomUUID(), randomUUID()]
const phones = ['0760001111', '0760002222', '0760003333', '0760004444']
const ids = {}

async function insert(c, table, row) {
  const keys = Object.keys(row)
  await c.query(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, Object.values(row))
}

before(async () => {
  const c = await db()
  try {
    for (const [id, code, name, status] of [[A, codeA, 'Activity Agent A', 'active'], [B, `ACT-B-${run}`, 'Activity Agent B', 'active'], [OFF, `ACT-C-${run}`, 'Activity Agent Off', 'inactive']]) {
      await insert(c, 'agents', { id, code, name, branch_id: seed.branches.main, status })
    }
    for (let i = 0; i < 3; i++) await insert(c, 'customers', { id: customers[i], name: `Member ${i + 1}`, phone: phones[i], is_active: 1 })
    await insert(c, 'chit_schemes', { id: schemeId, scheme_number: `ACT-${run}`, name: 'Activity Scheme', branch_id: seed.branches.main, member_count: 10, cycle_count: 10, contribution_amount: 1000, chit_value: 10000, start_date: '2019-01-01 00:00:00' })
    const member = (i, createdAt, status) => insert(c, 'chit_members', { id: members[i], scheme_id: schemeId, customer_id: customers[i], agent_id: A, join_order: i + 1, status, created_at: createdAt })
    await member(0, '2019-03-05 05:00:00', 'active')
    await member(1, '2019-01-10 05:00:00', 'active')
    await member(2, '2019-03-20 05:00:00', 'withdrawn')
    const money = async (key, amount, status, paidAt) => {
      ids[key] = randomUUID()
      await insert(c, 'chit_contributions', { id: ids[key], scheme_id: schemeId, member_id: members[1], cycle_no: 1, amount, status, receipt_number: `${key}-${run}`, paid_at: paidAt })
      await c.query(`UPDATE chit_contributions SET collected_by_agent_id = ? WHERE id = ?`, [A, ids[key]])
    }
    await money('weekStart', 1000, 'approved', '2019-03-03 18:30:00') // Monday 4 March 00:00 in Sri Lanka
    await money('sundayBefore', 500, 'approved', '2019-03-03 18:29:59')
    await money('waiting', 700, 'pending_verification', '2019-03-05 06:00:00')
    await money('rejected', 900, 'rejected', '2019-03-05 07:00:00')
    await money('february', 300, 'approved', '2019-02-28 18:29:59') // 28 February 23:59 in Sri Lanka
    await money('nextWeek', 200, 'approved', '2019-03-10 18:30:00') // Monday 11 March 00:00
    const visit = (staff, at, extra = {}) => insert(c, 'field_visits', { id: randomUUID(), staff_id: staff, visited_at: at, outcome: 'follow_up', client_event_id: randomUUID(), ...extra })
    await visit(A, '2019-03-06 04:00:00', { prospect_name: 'New Prospect', prospect_phone: phones[3], gps_missing: 1, notes: 'Call again' })
    await visit(A, '2019-03-20 04:00:00', { customer_id: customers[0] })
    const order = (key, status, deliveredAt) => insert(c, 'customer_orders', { id: randomUUID(), order_number: `${key}-${run}`, branch_id: seed.branches.main, customer_name: 'Member 1', customer_phone: phones[0], status, total_amount: 1500, delivered_at: deliveredAt, assigned_agent_id: A })
    await order('DEL', 'delivered', '2019-03-07 05:00:00')
    await order('OPEN', 'dispatched', null)
    const invoice = (key, over) => insert(c, 'invoices', { id: randomUUID(), invoice_number: `${key}-${run}`, branch_id: seed.branches.main, cashier_id: randomUUID(), customer_id: customers[0], status: 'completed', total_amount: 2500, created_at: '2019-03-08 05:00:00', ...over })
    await invoice('INV-ID', { agent_id: A })
    await invoice('INV-CODE', { agent_code: codeA, created_at: '2019-03-08 06:00:00' })
    await invoice('INV-VOID', { agent_id: A, status: 'cancelled' })
  } finally { await c.end() }
})

after(async () => {
  const c = await db()
  try {
    await c.query(`DELETE FROM chit_contributions WHERE scheme_id = ?`, [schemeId])
    await c.query(`DELETE FROM chit_members WHERE scheme_id = ?`, [schemeId])
    await c.query(`DELETE FROM chit_schemes WHERE id = ?`, [schemeId])
    await c.query(`DELETE FROM field_visits WHERE staff_id IN (?, ?)`, [A, B])
    await c.query(`DELETE FROM customer_orders WHERE assigned_agent_id = ?`, [A])
    await c.query(`DELETE FROM invoices WHERE invoice_number LIKE ?`, [`%-${run}`])
    await c.query(`DELETE FROM customers WHERE id IN (?, ?, ?)`, customers)
    await c.query(`DELETE FROM agents WHERE id IN (?, ?, ?)`, [A, B, OFF])
  } finally { await c.end() }
})

test('STAFF-ACT-01 both reports need the POS company key; an app key or no key is refused', async () => {
  for (const p of ['/admin/staff/collections', `/admin/staff/activity?staff_id=${A}&from=2019-03-04&to=2019-03-10`]) {
    assert.equal((await get(p, {})).status, 401)
    assert.equal((await get(p, { 'x-app-key': seed.app_key })).status, 401)
    assert.equal((await get(p, { 'x-api-key': 'not-a-key' })).status, 401)
  }
})

test('STAFF-ACT-02 bad dates and unknown agents are refused', async () => {
  for (const q of ['week=2019-02-30', 'week=yesterday', 'month=2019-13']) assert.equal((await get(`/admin/staff/collections?${q}`)).status, 400, q)
  const log = (q) => get(`/admin/staff/activity?${q}`)
  assert.equal((await log('from=2019-03-04&to=2019-03-10')).status, 400)
  assert.equal((await log(`staff_id=${A}&from=2019-03-10&to=2019-03-04`)).status, 400)
  assert.equal((await log(`staff_id=${A}&from=2019-03-01&to=2019-06-01`)).status, 200, '93 days')
  assert.equal((await log(`staff_id=${A}&from=2019-03-01&to=2019-06-02`)).status, 400, '94 days')
  assert.equal((await log(`staff_id=${randomUUID()}&from=2019-03-04&to=2019-03-10`)).status, 404)
})

test('STAFF-ACT-03 week (Monday to Sunday, Sri Lanka) and month totals; waiting and rejected stay apart', async () => {
  const r = await get('/admin/staff/collections?week=2019-03-06&month=2019-03')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.week, { start: '2019-03-04', end: '2019-03-10' })
  assert.equal(r.json.month, '2019-03')
  const a = r.json.items.find(i => i.agent_id === A)
  assert.equal(a.code, codeA)
  assert.equal(a.members, 2, 'the withdrawn member is not counted')
  assert.deepEqual(a.week, { confirmed: 1000, confirmed_count: 1, waiting: 700, waiting_count: 1, rejected_count: 1, new_members: 1, visits: 1, deliveries: 1 })
  assert.deepEqual(a.month, { confirmed: 1700, confirmed_count: 3, waiting: 700, waiting_count: 1, rejected_count: 1, new_members: 2, visits: 2, deliveries: 1 })
  const b = r.json.items.find(i => i.agent_id === B)
  assert.equal(b.month.confirmed, 0, 'an active agent with nothing is still listed')
  assert.ok(!r.json.items.some(i => i.agent_id === OFF), 'an inactive agent with nothing is not listed')
  const sunday = await get('/admin/staff/collections?week=2019-03-10&month=2019-03')
  assert.deepEqual(sunday.json.week, r.json.week)
  const before = await get('/admin/staff/collections?week=2019-03-03&month=2019-02')
  assert.deepEqual(before.json.week, { start: '2019-02-25', end: '2019-03-03' })
  const prev = before.json.items.find(i => i.agent_id === A)
  assert.equal(prev.week.confirmed, 800, '28 February and 3 March')
  assert.equal(prev.month.confirmed, 300)
})

test('STAFF-ACT-04 activity log: only the chosen days, newest first, cancelled invoices and phone numbers left out', async () => {
  const r = await get(`/admin/staff/activity?staff_id=${A}&from=2019-03-04&to=2019-03-10`)
  assert.equal(r.status, 200)
  assert.equal(r.json.truncated, false)
  const { items } = r.json
  const refs = (type) => items.filter(i => i.type === type).map(i => i.ref).sort()
  assert.deepEqual(refs('collection'), [`rejected-${run}`, `waiting-${run}`, `weekStart-${run}`])
  assert.deepEqual(refs('sale'), [`INV-CODE-${run}`, `INV-ID-${run}`])
  assert.deepEqual(refs('delivery'), [`DEL-${run}`])
  assert.equal(items.filter(i => i.type === 'member').length, 1)
  const visit = items.find(i => i.type === 'visit')
  assert.deepEqual([visit.who, visit.status, visit.note], ['New Prospect', 'follow_up', 'No GPS · Call again'])
  const first = items.find(i => i.ref === `weekStart-${run}`)
  assert.deepEqual([first.at, first.amount, first.status, first.who, first.note], ['2019-03-03T18:30:00.000Z', 1000, 'approved', 'Member 2', 'Activity Scheme'])
  assert.deepEqual(items.map(i => i.at), items.map(i => i.at).sort().reverse())
  const text = JSON.stringify(r.json)
  for (const p of phones) assert.ok(!text.includes(p), 'no phone numbers')
})

test('STAFF-ACT-05 a long list is cut to the newest 200 of a type and says so', async () => {
  const c = await db()
  try {
    const rows = Array.from({ length: 201 }, (_, i) => [randomUUID(), B, new Date(Date.UTC(2018, 4, 10, 0, i)).toISOString().slice(0, 19).replace('T', ' '), 'visited', randomUUID()])
    await c.query(`INSERT INTO field_visits (id, staff_id, visited_at, outcome, client_event_id) VALUES ?`, [rows])
  } finally { await c.end() }
  const r = await get(`/admin/staff/activity?staff_id=${B}&from=2018-05-10&to=2018-05-10`)
  assert.equal(r.json.items.length, 200)
  assert.equal(r.json.truncated, true)
  assert.equal(r.json.items[0].at, '2018-05-10T03:20:00.000Z')
})
