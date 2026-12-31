// v1.5: scheme assignment (open / assigned), seats remaining, the scheme's commission added to the agent when they add a customer, and customers
// added before schemes were mandatory (no member row) showing in the list and being placed into a scheme. FAKE people and money; a throw-away tenant.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { staffSchemes } from '../lib/app/schemeAccessLib'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
let conn: Connection, tok = ''
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method: string, p: string, body?: unknown, token = tok) {
  const res = await fetch(`${V1}${p}`, { method, headers: { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
async function add(fields: Record<string, string>) {
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v)
  const res = await fetch(`${V1}/agent/registrations/add`, { method: 'POST', headers: { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, authorization: `Bearer ${tok}` }, body: fd })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
let mob = 0
const form = (scheme_id: string, over: Record<string, string> = {}) => ({ client_event_id: randomUUID(), scheme_id, full_name: 'Test Scheme Add', phone: `0774000${String(100 + mob++)}`, address: '5 Test Lane, Colombo', ...over })

const agentId = seed.agent_id as string
let otherAgent = '', openS = '', assignedMine = '', assignedOther = '', capS = ''
const customers: string[] = [], orphanRows: string[] = []

async function scheme(name: string, o: { type?: string; pct?: number; cap?: number; chit?: number } = {}) {
  const id = randomUUID()
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, agent_commission_pct, assignment_type, start_date, status)
    VALUES (?,?,?,?,?,12,'monthly',2000,?,?,?,'2026-01-01','active')`, [id, `SA-${id.slice(0, 6)}`, name, seed.branches.main, o.cap ?? 50, o.chit ?? 24000, o.pct ?? 0, o.type ?? 'open'])
  return id
}

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  tok = (await call('POST', '/auth/login', { identifier: seed.logins.agent.identifier, password: seed.password }, 'x')).json.tokens.access_token
  otherAgent = randomUUID()
  await conn.query(`INSERT INTO agents (id, code, name, branch_id, status) VALUES (?,?,?,?, 'active')`, [otherAgent, `SX-${otherAgent.slice(0, 4)}`, 'Other Assigned Agent', seed.branches.main])
  openS = await scheme('SA open 24k', { pct: 5 })
  assignedMine = await scheme('SA assigned to me', { type: 'assigned' })
  assignedOther = await scheme('SA assigned to other', { type: 'assigned' })
  capS = await scheme('SA two seats', { cap: 2, pct: 0 })
  await conn.query(`INSERT INTO scheme_agent_assignments (id, scheme_id, agent_id) VALUES (?,?,?), (?,?,?)`, [randomUUID(), assignedMine, agentId, randomUUID(), assignedOther, otherAgent])
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const sch = [openS, assignedMine, assignedOther, capS]
  const mem = await rows(`SELECT id, customer_id FROM chit_members WHERE scheme_id IN (?)`, [sch])
  const cust = Array.from(new Set([...mem.map(m => m.customer_id), ...customers]))
  const au = cust.length ? await rows(`SELECT id FROM app_users WHERE customer_id IN (?)`, [cust]) : []
  const regs = await rows(`SELECT id FROM smartbuy_registrations WHERE scheme_id IN (?)`, [sch])
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  await del(`DELETE FROM commission_approval_logs WHERE commission_id IN (SELECT id FROM commission_ledger WHERE scheme_id IN (?))`, sch).catch(() => undefined)
  await del(`DELETE FROM commission_ledger WHERE scheme_id IN (?)`, sch)
  await del(`DELETE FROM app_collections WHERE contribution_id IN (?)`, regs.map(r => r.id))
  await del(`DELETE FROM chit_members WHERE scheme_id IN (?)`, sch)
  await del(`DELETE FROM smartbuy_registrations WHERE scheme_id IN (?)`, sch)
  await del(`DELETE FROM agent_added_customers WHERE customer_id IN (?)`, cust)
  await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, au.map(r => r.id))
  await del(`DELETE FROM app_users WHERE id IN (?)`, au.map(r => r.id))
  await del(`DELETE FROM customers WHERE id IN (?)`, cust)
  await del(`DELETE FROM scheme_agent_assignments WHERE scheme_id IN (?)`, sch)
  await del(`DELETE FROM chit_schemes WHERE id IN (?)`, sch)
  await conn.query(`DELETE FROM agents WHERE id = ?`, [otherAgent])
  await conn.end()
})

test('SC-01 the agent sees every open scheme and only the assigned schemes that are theirs, with seats and commission', async () => {
  const r = await call('GET', '/agent/schemes')
  assert.equal(r.status, 200)
  const ids = r.json.items.map((s: any) => s.id)
  assert.ok(ids.includes(openS) && ids.includes(assignedMine) && ids.includes(capS))
  assert.ok(!ids.includes(assignedOther), 'a scheme assigned to someone else is invisible')
  const o = r.json.items.find((s: any) => s.id === openS)
  assert.equal(o.assignment_type, 'open'); assert.equal(o.capacity, 50); assert.equal(o.joined, 0); assert.equal(o.slots_remaining, 50)
  assert.equal(o.commission_pct, 5); assert.equal(o.commission_per_member, 1200); assert.equal(o.can_add, true)
  assert.equal(r.json.items.find((s: any) => s.id === assignedMine).assignment_type, 'assigned')
})

test('SC-02 an assigned scheme refuses an agent it is not assigned to, and creates nothing', async () => {
  const f = form(assignedOther)
  const r = await add(f)
  assert.equal(r.status, 403, JSON.stringify(r.json)); assert.equal(r.json.error.code, 'SCHEME_NOT_ASSIGNED')
  assert.equal((await rows(`SELECT 1 FROM customers WHERE phone = ?`, [f.phone])).length, 0)
  const ok = await add(form(assignedMine)); assert.equal(ok.status, 201, JSON.stringify(ok.json)); customers.push(ok.json.customer_id)
})

test('SC-03 the public scheme list never shows an assigned scheme', async () => {
  const res = await fetch(`${V1}/smartbuy/schemes/open`, { headers: { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key } })
  const ids = ((await res.json()) as any).items.map((s: any) => s.id)
  assert.ok(ids.includes(openS)); assert.ok(!ids.includes(assignedMine) && !ids.includes(assignedOther))
})

test('SC-04 slots remaining go down as customers are added; a full scheme is refused', async () => {
  for (let i = 0; i < 2; i++) { const r = await add(form(capS)); assert.equal(r.status, 201, JSON.stringify(r.json)); customers.push(r.json.customer_id) }
  const s = (await call('GET', '/agent/schemes')).json.items.find((x: any) => x.id === capS)
  assert.deepEqual([s.capacity, s.joined, s.slots_remaining, s.can_add, s.member_count], [2, 2, 0, false, 2])
  const full = await add(form(capS)); assert.equal(full.status, 409); assert.equal(full.json.error.code, 'SCHEME_FULL')
})

test('SC-05 adding a customer adds the scheme commission to the agent exactly once, and a retry does not add it again', async () => {
  const f = form(openS)
  const r = await add(f); assert.equal(r.status, 201, JSON.stringify(r.json)); customers.push(r.json.customer_id)
  assert.equal(r.json.commission_added, 1200)
  const led = await rows(`SELECT * FROM commission_ledger WHERE scheme_id = ? AND member_id = ?`, [openS, r.json.member_id])
  assert.equal(led.length, 1); assert.equal(Number(led[0].total_commission), 1200); assert.equal(led[0].registration_agent_id, agentId)
  assert.equal(led[0].status, 'pending_manager_approval'); assert.equal(led[0].notes, 'scheme_join')
  const again = await add(f); assert.equal(again.status, 200); assert.equal(again.json.created, false)
  assert.equal((await rows(`SELECT 1 FROM commission_ledger WHERE scheme_id = ?`, [openS])).length, 1, 'a replay adds no second commission')
  const c = await call('GET', '/agent/commission')
  assert.equal(c.status, 200)
  assert.ok(c.json.rows.some((x: any) => x.amount === 1200 && /scheme/i.test(x.source)), JSON.stringify(c.json.rows))
  assert.ok(c.json.total >= 1200)
})

test('SC-06 a scheme with no commission % adds no commission row', async () => {
  assert.equal((await rows(`SELECT 1 FROM commission_ledger WHERE scheme_id = ?`, [capS])).length, 0)
})

test('SC-07 a customer added with no scheme (older app) appears in the members list and can be placed into a scheme', async () => {
  const cid = randomUUID(), uid = randomUUID(), phone = `0774000${String(100 + mob++)}`
  await conn.query(`INSERT INTO customers (id, name, phone, address) VALUES (?,?,?,?)`, [cid, 'Test Orphan', phone, '9 Old Road, Kandy'])
  await conn.query(`INSERT INTO app_users (id, phone, member_no, name, password_hash, must_change_password, customer_id, roles, status) VALUES (?,?,?,?,?,1,?,?, 'active')`, [uid, phone, `NP-T${mob}`, 'Test Orphan', 'x', cid, JSON.stringify(['customer'])])
  const rid = randomUUID(); orphanRows.push(rid); customers.push(cid)
  await conn.query(`INSERT INTO agent_added_customers (id, client_event_id, agent_id, customer_id, app_user_id, login_created) VALUES (?,?,?,?,?,1)`, [rid, randomUUID(), agentId, cid, uid])
  const list = await call('GET', '/agent/members')
  const o = list.json.items.find((m: any) => m.customer_id === cid)
  assert.ok(o, 'the scheme-less customer is listed'); assert.equal(o.needs_scheme, true); assert.equal(o.member_id, ''); assert.equal(o.customer_name, 'Test Orphan')
  assert.equal(list.json.items[0].needs_scheme, true, 'they are listed first')
  const bad = await call('POST', '/agent/members/assign-scheme', { client_event_id: randomUUID(), customer_id: cid, scheme_id: assignedOther })
  assert.equal(bad.status, 403); assert.equal(bad.json.error.code, 'SCHEME_NOT_ASSIGNED')
  const ev = randomUUID()
  const ok = await call('POST', '/agent/members/assign-scheme', { client_event_id: ev, customer_id: cid, scheme_id: openS })
  assert.equal(ok.status, 201, JSON.stringify(ok.json)); assert.ok(ok.json.member_id); assert.equal(ok.json.commission_added, 1200)
  assert.equal(ok.json.login_created, false); assert.equal(ok.json.invite_sms, 'login_exists', 'the login was already texted when the customer was added')
  const after = await call('GET', '/agent/members')
  assert.ok(!after.json.items.some((m: any) => m.customer_id === cid && m.needs_scheme), 'no longer scheme-less')
  assert.ok(after.json.items.some((m: any) => m.member_id === ok.json.member_id && m.scheme_id === openS), 'now a normal member row')
  assert.equal((await rows(`SELECT 1 FROM commission_ledger WHERE member_id = ?`, [ok.json.member_id])).length, 1)
  const same = await call('POST', '/agent/members/assign-scheme', { client_event_id: ev, customer_id: cid, scheme_id: openS })
  assert.equal(same.json.created, false); assert.equal(same.json.member_id, ok.json.member_id)
  assert.equal((await rows(`SELECT 1 FROM commission_ledger WHERE member_id = ?`, [ok.json.member_id])).length, 1)
})

test('SC-08 only the agent who added a customer can place them', async () => {
  const none = await call('POST', '/agent/members/assign-scheme', { client_event_id: randomUUID(), customer_id: randomUUID(), scheme_id: openS })
  assert.equal(none.status, 404)
})

test('SC-09 manager view: open schemes plus assigned schemes that have an agent inside the scope', async () => {
  const company = { tp: { query: async (sql: string, v?: unknown[]) => ({ rows: (await conn.query(sql, v))[0] as any[] }) } } as any
  const mine = (await staffSchemes(company, [agentId], null)).map(s => s.id)
  assert.ok(mine.includes(openS) && mine.includes(assignedMine) && !mine.includes(assignedOther))
  const all = (await staffSchemes(company, null, null)).map(s => s.id)
  assert.ok(all.includes(assignedOther))
  const s = (await staffSchemes(company, [agentId], null)).find(x => x.id === assignedMine)!
  assert.deepEqual(s.assigned_agents.map(a => a.id), [agentId])
})
