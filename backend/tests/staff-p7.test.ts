// P7 + P6c staff edit: (1) editing a staff record from the POS admin is audited and scoped; a single AGM from "Add office staff" works and stays editable;
// (2) the staff & sales dashboard/report: figures, ranges, grouping, and who may see whom (office staff all, manager their team, field officer self,
// branch admin their branch) with no leak across branches. FAKE people and fake money only; everything created is removed afterwards.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { commitImport } from '../lib/app/staffImportLib'
import { hashPassword } from '../lib/app/security'
import { proratedTarget, resolveRange, groupRows, addUp } from '../lib/app/staffReportLib'
import { currentPeriod } from '../lib/app/staffLib'
import type { Q } from '../lib/sms/smsService'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
const PW = 'Test@1234'
let conn: Connection, q: Q, company: never
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method: string, p: string, o: { token?: string; body?: unknown; pos?: boolean; appKey?: string } = {}) {
  const h: Record<string, string> = { 'x-forwarded-for': ip() }
  if (o.pos) h['x-api-key'] = seed.pos_api_key; else h['x-app-key'] = o.appKey ?? seed.app_key
  if (o.token) h.authorization = `Bearer ${o.token}`
  if (o.body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: o.body === undefined ? undefined : JSON.stringify(o.body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}

const person = (row: number, name: string, position: string, branch: string, mobile: string, nic: string) =>
  ({ row, no: row, join_date: '01.11.2026', name, region: branch ? 'Test Region' : '', branch, position, nic, mobile })
const PEOPLE = {
  dir: person(1, 'Test Director', 'Director', '', '0771230801', '196112345678'),
  agm: person(2, 'Test Agm', 'AGM', '', '0771230802', '197212345678'),
  bmA: person(3, 'Test Manager A', 'Manager', 'Colombo Main', '0771230803', '198112345678'),
  foA1: person(4, 'Test Officer A1', 'Field Officer', 'Colombo Main', '0771230804', '199112345678'),
  foA2: person(5, 'Test Officer A2', 'Field Officer', 'Colombo Main', '0771230805', '199212345678'),
  bmK: person(6, 'Test Manager K', 'Manager', 'Kandy', '0771230806', '198212345678'),
  foK: person(7, 'Test Officer K', 'Field Officer', 'Kandy', '0771230807', '199312345678'),
}
let ids: Record<keyof typeof PEOPLE, string> = {} as never
let A = '', K = ''
const made = { customers: [] as string[], invoices: [] as string[], orders: [] as string[], schemes: [] as string[], members: [] as string[], users: [] as string[], extraAgents: [] as string[] }
const tokens: Record<string, string> = {}

async function appUser(agentId: string, phone: string) {
  const id = randomUUID(); made.users.push(id)
  await conn.query(`INSERT INTO app_users (id, phone, name, password_hash, must_change_password, agent_id, roles, status, created_by_source) VALUES (?,?,?,?,0,?,?, 'active', 'test')`,
    [id, phone, 'Test', await hashPassword(PW), agentId, JSON.stringify(['agent'])])
  const login = await call('POST', '/auth/login', { body: { identifier: phone, password: PW } })
  assert.equal(login.status, 200, JSON.stringify(login.json))
  return login.json.tokens.access_token as string
}
async function customer(name: string) {
  const id = randomUUID(); made.customers.push(id)
  await conn.query(`INSERT INTO customers (id, name, phone, is_active) VALUES (?,?,?,1)`, [id, name, `07712${String(Math.floor(Math.random() * 99999)).padStart(5, '0')}`])
  return id
}
async function invoice(agentId: string, branch: string, total: number, status: string, walletPart = 0, ago = 0) {
  const id = randomUUID(); made.invoices.push(id)
  const [{ id: cashier }] = await rows(`SELECT id FROM users LIMIT 1`) as [{ id: string }]
  await conn.query(`INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, status, subtotal, total_amount, paid_amount, due_amount, agent_id, created_at)
                    VALUES (?,?,?,?,?,?,?,?,?,0,?, DATE_SUB(NOW(), INTERVAL ? DAY))`, [id, `T7-${id.slice(0, 8)}`, branch, await customer('Inv Customer'), cashier, status, total, total, total, agentId, ago])
  if (walletPart) await conn.query(`INSERT INTO payments (id, invoice_id, method, amount, reference, paid_at) VALUES (?,?,'smartbuy_wallet',?, 'r', NOW())`, [randomUUID(), id, walletPart])
}
async function order(agentId: string, branch: string, status: string, onBehalf: boolean, total: number) {
  const id = randomUUID(); made.orders.push(id)
  const cust = await customer('Ord Customer')
  await conn.query(`INSERT INTO customer_orders (id, order_number, branch_id, customer_id, customer_name, customer_phone, customer_address, status, payment_status, total_amount, channel, placed_by_agent_id, on_behalf_of_customer_id)
                    VALUES (?,?,?,?, 'x', '0771', 'x', ?, 'unpaid', ?, 'app', ?, ?)`, [id, `T7-${id.slice(0, 6)}`, branch, cust, status, total, agentId, onBehalf ? cust : null])
}

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  await conn.query(`SET time_zone = '+00:00'`)
  q = { query: async (sql, v) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  company = { id: seed.company_id ?? 'c', dbSchema: seed.db_schema, name: 'Test', slug: 'test', tp: q } as never
  await call('GET', '/admin/app-features', { pos: true }) // creates staff_profiles and the other P6b tables
  A = (await rows(`SELECT id FROM branches WHERE name = 'Colombo Main'`))[0].id
  K = (await rows(`SELECT id FROM branches WHERE name = 'Kandy'`))[0].id
  const c = await commitImport(company, 'Test Admin', Object.values(PEOPLE))
  assert.equal(c.created, 7)
  for (const r of c.results) ids[Object.keys(PEOPLE)[r.row - 1] as keyof typeof PEOPLE] = r.agent_id as string

  // money and members (all fake)
  await invoice(ids.foA1, A, 1000, 'paid', 200)       // net 800 (wallet part is counted as a contribution, not a sale)
  await invoice(ids.foA1, A, 500, 'cancelled')         // not a sale
  await invoice(ids.foA1, A, 400, 'paid', 0, 1)        // yesterday
  await invoice(ids.foA2, A, 300, 'paid')
  await invoice(ids.foK, K, 7777, 'paid')              // Kandy: a marker amount nobody in branch A may ever see
  await order(ids.foA1, A, 'confirmed', true, 250)
  await order(ids.foA1, A, 'delivered', false, 100)
  await order(ids.foA1, A, 'cancelled', true, 999)
  const scheme = randomUUID(); made.schemes.push(scheme)
  const [{ id: user }] = await rows(`SELECT id FROM users LIMIT 1`) as [{ id: string }]
  void user
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, late_payment_days, status) VALUES (?,?,?,?,5,5,'monthly',1000,5000,'2026-01-01',5,'active')`,
    [scheme, `T7-${scheme.slice(0, 6)}`, 'T7 Scheme', A])
  const member = async (agentId: string) => {
    const mid = randomUUID(), cust = await customer('Member'); made.members.push(mid)
    await conn.query(`INSERT INTO chit_members (id, scheme_id, customer_id, agent_id, join_order, contributions_paid, status) VALUES (?,?,?,?,?,0,'active')`, [mid, scheme, cust, agentId, 100 + made.members.length])
    return mid
  }
  const pay = (mid: string, agentId: string, amount: number, status: string) => conn.query(
    `INSERT INTO chit_contributions (id, scheme_id, member_id, cycle_no, contribution_type, amount, status, paid_at, collected_by_agent_id) VALUES (?,?,?,1,'cycle',?,?, NOW(), ?)`, [randomUUID(), scheme, mid, amount, status, agentId])
  const m1 = await member(ids.foA1), m2 = await member(ids.foA1)       // m1 pays in full, m2 pays nothing -> overdue
  await pay(m1, ids.foA1, 1000, 'approved'); await pay(m2, ids.foA1, 300, 'pending_verification'); await pay(m2, ids.foA1, 50, 'rejected')
  await member(ids.foK)                                                  // Kandy member, unpaid, overdue
  await conn.query(`INSERT INTO staff_targets (id, staff_id, period, amount) VALUES (?,?,?,3100)`, [randomUUID(), ids.foA1, currentPeriod()])

  tokens.dir = await appUser(ids.dir, '0771230801')
  tokens.bmA = await appUser(ids.bmA, '0771230803')
  tokens.foA1 = await appUser(ids.foA1, '0771230804')
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const agentIds = [...(await rows(`SELECT agent_id FROM staff_profiles`)).map(r => r.agent_id as string), ...made.extraAgents]
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  await del(`DELETE FROM chit_contributions WHERE member_id IN (?)`, made.members)
  await del(`DELETE FROM chit_members WHERE id IN (?)`, made.members)
  await del(`DELETE FROM chit_schemes WHERE id IN (?)`, made.schemes)
  await del(`DELETE FROM payments WHERE invoice_id IN (?)`, made.invoices)
  await del(`DELETE FROM invoices WHERE id IN (?)`, made.invoices)
  await del(`DELETE FROM customer_orders WHERE id IN (?)`, made.orders)
  await del(`DELETE FROM customers WHERE id IN (?)`, made.customers)
  await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, made.users)
  await del(`DELETE FROM app_users WHERE id IN (?)`, made.users)
  await del(`DELETE FROM staff_targets WHERE staff_id IN (?)`, agentIds)
  await del(`DELETE FROM staff_assignments WHERE staff_id IN (?)`, agentIds)
  await del(`DELETE FROM agents WHERE id IN (?)`, agentIds)
  await conn.query(`DELETE FROM staff_profiles`)
  await conn.query(`DELETE FROM regions WHERE name = 'Test Region'`)
  await conn.query(`DELETE FROM audit_logs WHERE action IN ('staff_import_row','staff_import_committed','office_staff_created','staff_edited','staff_assignment_set')`)
  await conn.end()
})

// ── staff edit ───────────────────────────────────────────────────────────────────────────────
test('PE-01 "Add office staff" creates a single AGM that can then be edited in full (name, mobile, branch, region, level, reports-to), each change audited without the mobile or NIC', async () => {
  const add = await call('POST', '/admin/staff/office', { pos: true, body: { name: 'Test Agm Single', mobile: '0771230890', nic: '197112345670', position: 'AGM', join_date: '01.12.2026', created_by: 'Test Admin' } })
  assert.equal(add.status, 200, JSON.stringify(add.json))
  const id = add.json.agent_id as string; made.extraAgents.push(id)
  const a0 = (await rows(`SELECT position, branch_id, default_commission_pct FROM agents WHERE id = ?`, [id]))[0]
  assert.equal(a0.position, 'AGM'); assert.equal(a0.branch_id, null); assert.equal(Number(a0.default_commission_pct), 0)
  assert.equal((await rows(`SELECT level_key, scope_type FROM staff_assignments WHERE staff_id = ? AND active_to IS NULL`, [id]))[0].level_key, 'agm')

  const region = (await rows(`SELECT id FROM regions WHERE name = 'Test Region'`))[0].id
  const ed = await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: id, name: 'Test Agm Renamed', phone: '0771230891', branch_id: A, region_id: region, actor: 'Test Admin' } })
  assert.equal(ed.status, 200, JSON.stringify(ed.json))
  assert.deepEqual(ed.json.changed.sort(), ['branch', 'name', 'phone', 'region'])
  const a1 = (await rows(`SELECT name, phone, branch_id, region_id FROM agents WHERE id = ?`, [id]))[0]
  assert.deepEqual([a1.name, a1.phone, a1.branch_id, a1.region_id], ['Test Agm Renamed', '0771230891', A, region])
  // level + reports-to: AGM -> Manager reporting to the Director
  const lv = await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: id, level_key: 'manager', reports_to_staff_id: ids.dir, actor: 'Test Admin' } })
  assert.equal(lv.status, 200, JSON.stringify(lv.json))
  const asg = (await rows(`SELECT level_key, reports_to_staff_id FROM staff_assignments WHERE staff_id = ? AND active_to IS NULL`, [id]))[0]
  assert.deepEqual([asg.level_key, asg.reports_to_staff_id], ['manager', ids.dir])
  assert.equal((await rows(`SELECT position FROM agents WHERE id = ?`, [id]))[0].position, 'Manager', 'the position label follows the level')
  assert.equal((await rows(`SELECT COUNT(*) n FROM staff_assignments WHERE staff_id = ?`, [id]))[0].n, 2, 'history kept: the AGM row is closed, not overwritten')
  // audited: what changed, never the numbers
  const audit = await rows(`SELECT old_values, new_values, user_id FROM audit_logs WHERE action = 'staff_edited' AND record_id = ?`, [id])
  assert.equal(audit.length, 2)
  const text = JSON.stringify(audit)
  assert.ok(!text.includes('0771230890') && !text.includes('0771230891') && !text.includes('197112345670'), 'no mobile number or NIC in the audit log')
  assert.ok(audit.every(r => r.user_id === 'Test Admin'))
  assert.match(text, /"phone_changed":true/)
  // an unchanged save writes nothing
  const same = await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: id, name: 'Test Agm Renamed' } })
  assert.deepEqual(same.json.changed, [])
  assert.equal((await rows(`SELECT 1 FROM audit_logs WHERE action = 'staff_edited' AND record_id = ?`, [id])).length, 2)
})

test('PE-02 edit checks: a mobile number already in use is refused, a bad level / loop / unknown field / unknown branch is refused, and the app login follows a new mobile number', async () => {
  const dup = await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: ids.foA2, phone: PEOPLE.foA1.mobile } })
  assert.equal(dup.status, 409)
  assert.equal((await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: ids.foA2, phone: '12' } })).status, 400)
  assert.equal((await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: ids.foA2, salary: 5 } })).status, 400) // pay never goes to the cloud
  assert.equal((await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: ids.foA2, branch_id: 'nope' } })).status, 400)
  assert.equal((await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: ids.foA2, level_key: 'ceo' } })).status, 400)
  assert.equal((await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: ids.bmA, reports_to_staff_id: ids.foA1 } })).status, 400) // must report to a higher level
  assert.equal((await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: 'missing' } })).status, 404)
  const firstLogin = await call('POST', '/auth/login', { body: { identifier: '0771230804', password: PW } })
  const refresh = firstLogin.json.tokens.refresh_token as string
  const mv = await call('POST', '/admin/staff/update', { pos: true, body: { agent_id: ids.foA1, phone: '0771230899' } })
  assert.equal(mv.status, 200)
  assert.equal((await rows(`SELECT phone FROM app_users WHERE agent_id = ? AND deleted_at IS NULL`, [ids.foA1]))[0].phone, '0771230899')
  assert.equal((await call('POST', '/auth/login', { body: { identifier: '0771230804', password: PW } })).status, 401, 'the old number no longer signs in')
  assert.equal((await call('POST', '/auth/login', { body: { identifier: '0771230899', password: PW } })).status, 200)
  assert.equal((await call('POST', '/auth/refresh', { body: { refresh_token: refresh } })).status, 401, 'old sessions cannot be renewed')
  tokens.foA1 = (await call('POST', '/auth/login', { body: { identifier: '0771230899', password: PW } })).json.tokens.access_token
})

test('PE-03 a branch admin edits only their own branch: not another branch (404), cannot move people out, set another level, or touch a manager', async () => {
  const ed = (b: object) => call('POST', '/admin/staff/update', { pos: true, body: { scope_branch_id: A, ...b } })
  assert.equal((await ed({ agent_id: ids.foA2, name: 'Test Officer A2 Edited', actor: 'Branch Mgr' })).status, 200)
  assert.equal((await rows(`SELECT 1 FROM audit_logs WHERE action = 'staff_edited' AND record_id = ? AND new_values LIKE '%"scope_branch_id"%'`, [ids.foA2])).length, 1, 'the delegated change is audited with its branch')
  assert.equal((await ed({ agent_id: ids.foK, name: 'Hacked' })).status, 404)
  assert.equal((await rows(`SELECT name FROM agents WHERE id = ?`, [ids.foK]))[0].name, 'Test Officer K', 'untouched')
  assert.equal((await ed({ agent_id: ids.foA2, branch_id: K })).status, 403)
  assert.equal((await ed({ agent_id: ids.foA2, level_key: 'manager', reports_to_staff_id: ids.dir })).status, 403)
  assert.equal((await ed({ agent_id: ids.bmA, level_key: 'field_officer', reports_to_staff_id: ids.foA2 })).status, 403)
  assert.equal((await ed({ agent_id: ids.bmA, reports_to_staff_id: ids.agm })).status, 403) // a manager's own line is not theirs to change
  assert.equal((await ed({ agent_id: ids.foA2, reports_to_staff_id: ids.bmK })).status, 404) // boss in another branch
  assert.equal((await ed({ agent_id: ids.foA2, reports_to_staff_id: ids.bmA, level_key: 'field_officer' })).status, 200)
})

// ── dashboard / report ───────────────────────────────────────────────────────────────────────
const report = (o: { token?: string; pos?: boolean; q?: string }) => call('GET', `${o.pos ? '/admin/staff/report' : '/staff/report'}?${o.q ?? 'range=today'}`, { token: o.token, pos: o.pos })
const row = (json: any, id: string) => json.staff.find((s: any) => s.staff_id === id)

test('P7-01 a person\'s row: sales net of the wallet part and cancelled bills, orders incl. on-behalf (cancelled ones not), collections confirmed vs waiting, members, overdue, target vs actual', async () => {
  const r = await report({ pos: true, q: 'range=today' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const f = row(r.json, ids.foA1)
  assert.equal(f.sales_amount, 800); assert.equal(f.invoices, 1) // 1000 less 200 paid from the wallet; the cancelled 500 and yesterday's 400 are not in today
  assert.deepEqual([f.orders, f.on_behalf_orders, f.orders_amount], [2, 1, 350])
  assert.deepEqual([f.collections, f.collections_waiting], [1000, 300])
  assert.deepEqual([f.members, f.new_members, f.overdue], [2, 2, 1])
  assert.equal(f.achieved, 1800)
  const days = new Date(Date.UTC(Number(currentPeriod().slice(0, 4)), Number(currentPeriod().slice(5)), 0)).getUTCDate()
  assert.equal(f.target, Math.round((3100 / days) * 100) / 100)
  assert.equal(f.achievement_pct, Math.round((1800 / f.target) * 10000) / 100)
  assert.equal(f.level, 'field_officer'); assert.equal(f.branch_name, 'Colombo Main'); assert.equal(f.status, 'active')
})

test('P7-02 ranges: today, this week, this month and a custom range pick exactly the right days; bad ranges are refused; targets are prorated by day', async () => {
  const day = (offset: number) => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10)
  const y = day(-1), t = day(0)
  const yRow = row((await report({ pos: true, q: `range=custom&from=${y}&to=${y}` })).json, ids.foA1)
  assert.deepEqual([yRow.sales_amount, yRow.invoices, yRow.orders, yRow.collections], [400, 1, 0, 0], 'yesterday holds only yesterday\'s bill')
  const both = row((await report({ pos: true, q: `range=custom&from=${y}&to=${t}` })).json, ids.foA1)
  assert.equal(both.sales_amount, 1200)
  const wk = (await report({ pos: true, q: 'range=week' })).json
  assert.equal(wk.range.preset, 'week'); assert.equal(wk.range.days, 7)
  assert.equal(new Date(wk.range.from_day + 'T00:00:00Z').getUTCDay(), 1, 'a week starts on Monday')
  const sameWeek = (await report({ pos: true, q: `range=custom&from=${wk.range.from_day}&to=${wk.range.to_day}` })).json
  assert.deepEqual(wk.staff, sameWeek.staff, 'the week preset equals the same dates chosen by hand')
  const mo = (await report({ pos: true, q: 'range=month' })).json
  assert.equal(mo.range.from_day.slice(8), '01'); assert.equal(mo.range.from_day.slice(0, 7), currentPeriod())
  assert.equal(row(mo, ids.foA1).target, 3100, 'a whole month carries the whole monthly target')
  assert.ok(row(mo, ids.foA1).sales_amount >= 800)
  // a bill from 100 days ago is outside every preset
  await invoice(ids.foA2, A, 123456, 'paid', 0, 100)
  assert.ok(row((await report({ pos: true, q: 'range=month' })).json, ids.foA2).sales_amount < 123456)
  for (const bad of ['range=custom&from=2026-12-10&to=2026-12-01', 'range=custom&from=2026-01-01&to=2026-12-31', 'range=custom&from=2026-02-30&to=2026-03-01', 'range=custom&from=2026-12-01', 'range=year']) {
    assert.equal((await report({ pos: true, q: bad })).status, 400, bad)
  }
  // pure rules
  assert.equal(proratedTarget(new Map([['2026-12', 3100]]), '2026-12-01', '2026-12-10'), 1000)
  assert.equal(proratedTarget(new Map([['2026-11', 3000], ['2026-12', 3100]]), '2026-11-30', '2026-12-01'), 200)
  assert.equal(proratedTarget(new Map(), '2026-12-01', '2026-12-31'), 0)
  const w = resolveRange({ range: 'week' }, '2026-12-25'); assert.deepEqual([w.from_day, w.to_day], ['2026-12-21', '2026-12-27'])
  const m = resolveRange({ range: 'month' }, '2026-02-10'); assert.deepEqual([m.from_day, m.to_day], ['2026-02-01', '2026-02-28'])
  assert.equal(resolveRange({ range: 'today' }, '2026-12-25').days, 1)
})

test('P7-03 grouping by branch / region adds up the same people: group sums equal the totals, a branch group holds only its own people', async () => {
  const r = (await report({ pos: true, q: 'range=today&group_by=branch' })).json
  const sum = (k: string) => Math.round(r.groups.reduce((s: number, g: any) => s + g[k], 0) * 100) / 100
  for (const k of ['sales_amount', 'orders', 'collections', 'members', 'overdue', 'achieved', 'target', 'people']) assert.equal(sum(k), r.totals[k], k)
  const gA = r.groups.find((g: any) => g.key === A), gK = r.groups.find((g: any) => g.key === K)
  assert.equal(gA.sales_amount, 800 + 300); assert.equal(gK.sales_amount, 7777)
  assert.equal(gA.people, Number((await rows(`SELECT COUNT(*) n FROM agents WHERE branch_id = ?`, [A]))[0].n)); assert.equal(gK.people, Number((await rows(`SELECT COUNT(*) n FROM agents WHERE branch_id = ?`, [K]))[0].n))
  assert.deepEqual(gA.achieved, 800 + 300 + 1000)
  const reg = (await report({ pos: true, q: 'range=today&group_by=region' })).json
  assert.ok(reg.groups.every((g: any) => g.name && typeof g.sales_amount === 'number'))
  assert.equal(Math.round(reg.groups.reduce((s: number, g: any) => s + g.sales_amount, 0) * 100) / 100, reg.totals.sales_amount)
  assert.deepEqual((await report({ pos: true, q: 'range=today' })).json.groups, [], 'by staff there are no groups')
  assert.equal((await report({ pos: true, q: 'range=today&group_by=colour' })).status, 400)
  // pure helpers agree with the route
  assert.equal(groupRows(r.staff, 'branch').length, r.groups.length); assert.equal(addUp(r.staff).sales_amount, r.totals.sales_amount)
})

test('P7-04 who sees whom: office staff everyone, a manager only their branch team, a field officer only themself; a branch admin only their branch; nothing leaks across branches', async () => {
  const everyone = Object.values(ids)
  const dirR = await report({ token: tokens.dir })
  assert.equal(dirR.status, 200, JSON.stringify(dirR.json)); assert.equal(dirR.json.scope, 'all')
  for (const id of everyone) assert.ok(row(dirR.json, id), 'office staff see everyone')
  const mgr = await report({ token: tokens.bmA })
  assert.equal(mgr.status, 200); assert.equal(mgr.json.scope, 'ids')
  assert.deepEqual(mgr.json.staff.map((s: any) => s.staff_id).sort(), [ids.bmA, ids.foA1, ids.foA2].sort(), 'exactly the manager and the two officers below them')
  const leak = JSON.stringify(mgr.json)
  assert.ok(!/Kandy|Test Officer K|Test Manager K|7777/.test(leak), 'nothing of the other branch in the manager\'s answer')
  assert.equal(mgr.json.totals.sales_amount, Math.round((row(mgr.json, ids.foA1).sales_amount + row(mgr.json, ids.foA2).sales_amount + row(mgr.json, ids.bmA).sales_amount) * 100) / 100)
  const fo = await report({ token: tokens.foA1 })
  assert.equal(fo.status, 200); assert.deepEqual(fo.json.staff.map((s: any) => s.staff_id), [ids.foA1])
  assert.equal(fo.json.totals.sales_amount, 800)
  // an id, branch or scope in the request is never trusted
  const forged = await report({ token: tokens.foA1, q: `range=today&scope_branch_id=${K}&staff_id=${ids.foK}&branch_id=${K}` })
  assert.deepEqual(forged.json.staff.map((s: any) => s.staff_id), [ids.foA1])
  // no token / wrong App Key / the POS key on an app route
  assert.equal((await report({})).status, 401)
  assert.equal((await call('GET', '/staff/report?range=today', { token: tokens.dir, appKey: 'wrong' })).status, 401)
  const posOnApp = await fetch(`${V1}/staff/report?range=today`, { headers: { 'x-api-key': seed.pos_api_key, 'x-app-key': seed.app_key, 'x-forwarded-for': ip() } })
  assert.equal(posOnApp.status, 401)
  assert.equal((await fetch(`${V1}/admin/staff/report?range=today`, { headers: { 'x-api-key': 'nope', 'x-forwarded-for': ip() } })).status, 401, 'the POS report needs the POS key')
  // POS branch admin
  const bA = (await report({ pos: true, q: `range=today&scope_branch_id=${A}` })).json
  assert.equal(bA.scope, 'branch'); assert.ok(bA.staff.length >= 3)
  assert.ok(bA.staff.every((s: any) => s.branch_id === A), 'only people of their branch')
  assert.ok(!JSON.stringify(bA).includes('7777'))
  const bK = (await report({ pos: true, q: `range=today&scope_branch_id=${K}&group_by=branch` })).json
  assert.ok(bK.staff.every((s: any) => s.branch_id === K) && [ids.bmK, ids.foK].every(i => row(bK, i)))
  assert.equal(bK.totals.sales_amount, 7777); assert.equal(bK.groups.length, 1)
})
