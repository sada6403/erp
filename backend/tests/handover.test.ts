// v1.2 cash handover: the agent's cash position (Smart Buy cash + COD), one pending request at a time, the manager sees who it was collected from,
// accepts (voucher, position back to 0) or rejects (cash freed), only the agent's own manager can decide, and the POS admin report adds it up.
// FAKE people and money; a throw-away test tenant; everything created here is removed afterwards.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { hashPassword } from '../lib/app/security'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
const PW = 'Test@1234'
let conn: Connection
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method: string, p: string, o: { token?: string; body?: unknown; pos?: boolean } = {}) {
  const h: Record<string, string> = { 'x-forwarded-for': ip() }
  if (o.pos) h['x-api-key'] = seed.pos_api_key; else h['x-app-key'] = seed.app_key
  if (o.token) h.authorization = `Bearer ${o.token}`
  if (o.body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: o.body === undefined ? undefined : JSON.stringify(o.body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
type P = { agent: string; user: string; token: string; name: string }
const people: Record<'mgr' | 'fo1' | 'fo2' | 'mgr2' | 'fo3', P> = {} as never
const made = { agents: [] as string[], users: [] as string[], contribs: [] as string[], orders: [] as string[] }
let scheme = '', member = '', n = 0

async function person(key: keyof typeof people, level: string, boss: P | null, phone: string) {
  const agent = randomUUID(), user = randomUUID()
  made.agents.push(agent); made.users.push(user)
  await conn.query(`INSERT INTO agents (id, code, name, branch_id, status) VALUES (?,?,?,?, 'active')`, [agent, `HT-${key}-${agent.slice(0, 4)}`, `Test ${key}`, seed.branches.main])
  await conn.query(`INSERT INTO app_users (id, phone, name, password_hash, must_change_password, agent_id, roles, status, created_by_source) VALUES (?,?,?,?,0,?,?, 'active', 'test')`,
    [user, phone, `Test ${key}`, await hashPassword(PW), agent, JSON.stringify(['agent'])])
  await conn.query(`INSERT INTO staff_assignments (id, staff_id, level_key, scope_type, scope_id, reports_to_staff_id) VALUES (?,?,?,?,?,?)`,
    [randomUUID(), agent, level, level === 'branch_manager' ? 'branch' : 'self', level === 'branch_manager' ? seed.branches.main : null, boss?.agent ?? null])
  const login = await call('POST', '/auth/login', { body: { identifier: phone, password: PW } })
  assert.equal(login.status, 200, JSON.stringify(login.json))
  people[key] = { agent, user, token: login.json.tokens.access_token, name: `Test ${key}` }
}
/** a cash Smart Buy collection recorded through the app by `agent` (what POST /agent/collections leaves behind) */
async function sbCash(agent: string, amount: number, status = 'pending_verification') {
  const id = randomUUID(); made.contribs.push(id)
  const receipt = `HT-${Date.now()}-${n++}`
  await conn.query(`INSERT INTO chit_contributions (id, scheme_id, member_id, cycle_no, contribution_type, amount, method, receipt_number, status, collected_by_agent_id, branch_id, commission_amount, credit_applied, late_fee_applied, paid_at)
    VALUES (?,?,?,?, 'cycle', ?, 'cash', ?, ?, ?, ?, 0,0,0, NOW())`, [id, scheme, member, 90 + n, amount, receipt, status, agent, seed.branches.main])
  await conn.query(`INSERT INTO app_collections (contribution_id, agent_id, member_id, receipt_number) VALUES (?,?,?,?)`, [id, agent, member, receipt])
  return id
}
async function codCash(agent: string, amount: number) {
  const id = randomUUID(); made.orders.push(id)
  await conn.query(`INSERT INTO customer_orders (id, order_number, branch_id, customer_name, status, payment_status, total_amount, paid_amount, payment_method, assigned_agent_id, delivered_at, cod_cash_collected)
    VALUES (?,?,?,?, 'delivered', 'paid', ?, ?, 'cod', ?, NOW(), ?)`, [id, `HT-ORD-${Date.now()}-${n++}`, seed.branches.main, 'Test COD Customer', amount, amount, agent, amount])
  return id
}
const cash = (k: keyof typeof people) => call('GET', '/agent/cash', { token: people[k].token })
const request = (k: keyof typeof people, ev = randomUUID()) => call('POST', '/agent/cash/handovers', { token: people[k].token, body: { client_event_id: ev } })
const decide = (who: keyof typeof people, id: string, body: unknown) => call('POST', `/staff/handovers/${id}/decision`, { token: people[who].token, body })

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  await conn.query(`SET time_zone = '+00:00'`)
  await call('GET', '/agent/cash', { token: 'x' }) // first touch of the schema
  await person('mgr', 'branch_manager', null, '0774000001')
  await person('fo1', 'field_officer', people.mgr, '0774000002')
  await person('fo2', 'field_officer', people.mgr, '0774000003')
  await person('mgr2', 'branch_manager', null, '0774000004')
  await person('fo3', 'field_officer', people.mgr2, '0774000005')
  scheme = seed.scheme_id
  member = (await rows(`SELECT id FROM chit_members WHERE scheme_id = ? LIMIT 1`, [scheme]))[0].id
  await sbCash(people.fo1.agent, 2000); await sbCash(people.fo1.agent, 1500, 'approved'); await codCash(people.fo1.agent, 800)
  await sbCash(people.fo3.agent, 500)
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const hos = (await rows(`SELECT id FROM cash_handovers WHERE agent_id IN (?)`, [made.agents])).map(r => r.id)
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  await del(`DELETE FROM cash_handover_items WHERE handover_id IN (?)`, hos)
  await del(`DELETE FROM cash_handovers WHERE id IN (?)`, hos)
  await del(`DELETE FROM agent_remittances WHERE agent_id IN (?)`, made.agents)
  await del(`DELETE FROM app_collections WHERE contribution_id IN (?)`, made.contribs)
  await del(`DELETE FROM chit_contributions WHERE id IN (?)`, made.contribs)
  await del(`DELETE FROM customer_orders WHERE id IN (?)`, made.orders)
  await del(`DELETE FROM app_notifications WHERE user_id IN (?)`, made.users)
  await del(`DELETE FROM notification_jobs WHERE user_id IN (?)`, made.users)
  await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, made.users)
  await del(`DELETE FROM app_users WHERE id IN (?)`, made.users)
  await del(`DELETE FROM staff_assignments WHERE staff_id IN (?)`, made.agents)
  await del(`DELETE FROM agents WHERE id IN (?)`, made.agents)
  await conn.end()
})

test('HO-01 the cash position adds Smart Buy cash and COD cash, and names the manager', async () => {
  const r = await cash('fo1')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const p = r.json.position
  assert.deepEqual([p.sb_cash, p.cod_cash, p.to_hand_over, p.pending_handover, p.collected_total], [3500, 800, 4300, 0, 4300])
  assert.equal(p.items.length, 3)
  assert.equal(r.json.manager_name, 'Test mgr')
  assert.equal((await call('GET', '/agent/cash', { token: people.fo3.token })).json.position.collected_total, 500, 'own cash only')
  assert.equal((await call('GET', '/agent/cash')).status, 401)
})

test('HO-02 handover: one pending request per agent, the same attempt returns the same request, cash moves to "awaiting manager"', async () => {
  const ev = randomUUID()
  const a = await request('fo1', ev)
  assert.equal(a.status, 201, JSON.stringify(a.json))
  assert.deepEqual([a.json.status, a.json.amount, a.json.sb_amount, a.json.cod_amount, a.json.items_count], ['pending', 4300, 3500, 800, 3])
  assert.equal((await request('fo1', ev)).status, 200)
  const again = await request('fo1')
  assert.equal(again.status, 409); assert.equal(again.json.error.code, 'HANDOVER_PENDING')
  const p = (await cash('fo1')).json.position
  assert.deepEqual([p.to_hand_over, p.pending_handover, p.collected_total], [0, 4300, 4300])
  assert.equal((await rows(`SELECT COUNT(*) n FROM cash_handovers WHERE agent_id = ?`, [people.fo1.agent]))[0].n, 1)
  const none = await request('fo2'); assert.equal(none.status, 409); assert.equal(none.json.error.code, 'NOTHING_TO_HAND_OVER')
})

test('HO-03 the manager is notified and sees the full breakdown; people outside the team see nothing', async () => {
  const list = await call('GET', '/staff/handovers', { token: people.mgr.token })
  assert.equal(list.status, 200, JSON.stringify(list.json))
  assert.equal(list.json.pending_count, 1); assert.equal(list.json.pending_total, 4300)
  const id = list.json.items[0].id
  const d = await call('GET', `/staff/handovers/${id}`, { token: people.mgr.token })
  assert.equal(d.status, 200)
  assert.deepEqual(d.json.items.map((i: any) => [i.source, i.amount]).sort(), [['cod', 800], ['sb', 1500], ['sb', 2000]])
  assert.ok(d.json.items.every((i: any) => i.customer_name && i.collected_at))
  assert.equal((await rows(`SELECT 1 FROM app_notifications WHERE user_id = ? AND title = 'Cash handover request'`, [people.mgr.user])).length, 1)
  // outside the team / a peer / the agent themself
  assert.equal((await call('GET', `/staff/handovers/${id}`, { token: people.mgr2.token })).status, 404)
  assert.equal((await call('GET', '/staff/handovers', { token: people.mgr2.token })).json.items.length, 0)
  assert.equal((await decide('mgr2', id, { action: 'accept' })).status, 404)
  assert.equal((await decide('fo2', id, { action: 'accept' })).status, 404)
  assert.equal((await decide('fo1', id, { action: 'accept' })).status, 404)
  assert.equal((await rows(`SELECT status FROM cash_handovers WHERE id = ?`, [id]))[0].status, 'pending')
})

test('HO-04 accept: voucher issued, agent position back to 0, agent notified, POS remittance recorded, second accept is the same voucher', async () => {
  const id = (await call('GET', '/staff/handovers', { token: people.mgr.token })).json.items[0].id
  const bad = await decide('mgr', id, { action: 'maybe' }); assert.equal(bad.status, 400)
  const ok = await decide('mgr', id, { action: 'accept' })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(ok.json.status, 'accepted'); assert.match(ok.json.voucher_no, /^HV-\d{6}-\d{4}$/)
  assert.equal(ok.json.voucher.manager_name, 'Test mgr'); assert.equal(ok.json.voucher.amount, 4300); assert.equal(ok.json.voucher.items.length, 3)
  const r = await cash('fo1')
  assert.deepEqual([r.json.position.to_hand_over, r.json.position.pending_handover, r.json.position.collected_total], [0, 0, 0])
  assert.equal(r.json.last_accepted_id, id)
  assert.equal(r.json.history[0].status, 'accepted')
  const det = await call('GET', `/agent/cash/handovers/${id}`, { token: people.fo1.token })
  assert.equal(det.status, 200); assert.equal(det.json.voucher.voucher_no, ok.json.voucher_no)
  assert.equal((await call('GET', `/agent/cash/handovers/${id}`, { token: people.fo2.token })).status, 404, 'a colleague cannot read it')
  assert.equal((await rows(`SELECT 1 FROM app_notifications WHERE user_id = ? AND title = 'Handover successful'`, [people.fo1.user])).length, 1)
  const rem = await rows(`SELECT amount FROM agent_remittances WHERE agent_id = ?`, [people.fo1.agent])
  assert.equal(rem.length, 1); assert.equal(Number(rem[0].amount), 3500) // the Smart Buy part only
  const again = await decide('mgr', id, { action: 'accept' })
  assert.equal(again.status, 200); assert.equal(again.json.voucher_no, ok.json.voucher_no)
  const late = await decide('mgr', id, { action: 'reject', reason: 'x' }); assert.equal(late.status, 409); assert.equal(late.json.error.code, 'ALREADY_DECIDED')
  assert.equal((await rows(`SELECT COUNT(*) n FROM cash_handover_items WHERE handover_id = ?`, [id]))[0].n, 3, 'accepted items stay as the record')
})

test('HO-05 reject needs a reason and frees the cash so the agent can hand it over again', async () => {
  await sbCash(people.fo1.agent, 1000)
  const h = await request('fo1'); assert.equal(h.status, 201)
  assert.equal(h.json.amount, 1000)
  const noReason = await decide('mgr', h.json.id, { action: 'reject' }); assert.equal(noReason.status, 400)
  const rej = await decide('mgr', h.json.id, { action: 'reject', reason: 'Count again' })
  assert.equal(rej.status, 200); assert.equal(rej.json.status, 'rejected')
  assert.equal((await cash('fo1')).json.position.to_hand_over, 1000)
  assert.equal((await rows(`SELECT COUNT(*) n FROM agent_remittances WHERE agent_id = ?`, [people.fo1.agent]))[0].n, 1, 'a rejection records no cash received')
  const again = await request('fo1'); assert.equal(again.status, 201)
  const acc = await decide('mgr', again.json.id, { action: 'accept' }); assert.equal(acc.status, 200)
  assert.notEqual(acc.json.voucher_no, (await rows(`SELECT voucher_no FROM cash_handovers WHERE agent_id = ? AND amount = 4300`, [people.fo1.agent]))[0].voucher_no)
})

test('HO-06 two requests at the same moment: exactly one is created and no cash is counted twice', async () => {
  await sbCash(people.fo2.agent, 700)
  const [a, b] = await Promise.all([request('fo2'), request('fo2')])
  assert.deepEqual([a.status, b.status].sort(), [201, 409])
  assert.equal((await rows(`SELECT COUNT(*) n FROM cash_handover_items hi JOIN cash_handovers h ON h.id = hi.handover_id WHERE h.agent_id = ?`, [people.fo2.agent]))[0].n, 1)
})

test('HO-07 POS admin report: per agent who/when/how much, date and agent filters, branch scope', async () => {
  const r = await call('GET', '/admin/cash-handovers?range=today', { pos: true })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const fo1 = r.json.agents.find((a: any) => a.agent_id === people.fo1.agent)
  assert.ok(fo1); assert.equal(fo1.collected, 5300); assert.equal(fo1.handed_over, 5300)
  assert.ok(r.json.collections.some((c: any) => c.agent_id === people.fo1.agent && c.source === 'cod' && c.customer_name === 'Test COD Customer' && c.handover_status === 'accepted'))
  assert.ok(r.json.handovers.some((h: any) => h.agent_id === people.fo1.agent && h.voucher_no))
  const one = await call('GET', `/admin/cash-handovers?range=today&agent_id=${people.fo3.agent}`, { pos: true })
  assert.deepEqual(one.json.agents.map((a: any) => a.agent_id), [people.fo3.agent]); assert.equal(one.json.agents[0].outstanding, 500)
  const other = await call('GET', `/admin/cash-handovers?range=today&branch_id=${seed.branches.kandy}`, { pos: true })
  assert.ok(!other.json.agents.some((a: any) => made.agents.includes(a.agent_id)), 'a different branch does not list them')
  const scoped = await call('GET', `/admin/cash-handovers?range=today&branch_id=${seed.branches.kandy}&scope_branch_id=${seed.branches.main}`, { pos: true })
  assert.ok(scoped.json.agents.some((a: any) => a.agent_id === people.fo1.agent), 'the POS user branch limit wins over the filter')
  assert.equal((await call('GET', '/admin/cash-handovers?range=today')).status, 401)
  assert.equal((await call('GET', '/admin/cash-handovers?from=2026-12-31&to=2026-12-01', { pos: true })).status, 400)
})
