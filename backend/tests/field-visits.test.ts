// v1.2 field visits: the officer saves a visit with an address and the phone's location, the manager sees every visit of the people below them (and nobody else's),
// and the POS admin list filters by date, branch and agent. FAKE people; a throw-away test tenant; everything created here is removed afterwards.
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
const made = { agents: [] as string[], users: [] as string[], extra: [] as string[] }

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
const visit = (k: keyof typeof people, b: Record<string, unknown>) => call('POST', '/visits', { token: people[k].token, body: { client_event_id: randomUUID(), outcome: 'not_at_home', ...b } })
const team = (k: keyof typeof people, qs = 'range=today') => call('GET', `/staff/visits?${qs}`, { token: people[k].token })
const admin = (qs: string) => call('GET', `/admin/field-visits?${qs}`, { pos: true })

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  await conn.query(`SET time_zone = '+00:00'`)
  await call('GET', '/visits/today', { token: 'x' })
  await person('mgr', 'branch_manager', null, '0775000001')
  await person('fo1', 'field_officer', people.mgr, '0775000002')
  await person('fo2', 'field_officer', people.mgr, '0775000003')
  await person('mgr2', 'branch_manager', null, '0775000004')
  await person('fo3', 'field_officer', people.mgr2, '0775000005')
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  await del(`DELETE FROM staff_assignments WHERE staff_id IN (?)`, made.extra)
  await del(`DELETE FROM staff_profiles WHERE agent_id IN (?)`, made.extra)
  await del(`DELETE FROM agents WHERE id IN (?)`, made.extra)
  await del(`DELETE FROM field_visits WHERE staff_id IN (?)`, made.agents)
  await del(`DELETE FROM app_notifications WHERE user_id IN (?)`, made.users)
  await del(`DELETE FROM notification_jobs WHERE user_id IN (?)`, made.users)
  await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, made.users)
  await del(`DELETE FROM app_users WHERE id IN (?)`, made.users)
  await del(`DELETE FROM staff_assignments WHERE staff_id IN (?)`, made.agents)
  await del(`DELETE FROM agents WHERE id IN (?)`, made.agents)
  await conn.end()
})

test('FV-01 a visit keeps its address and the phone location (with accuracy); no location is still saved, flagged', async () => {
  const a = await visit('fo1', { prospect_name: 'Prospect A', address: '12 Temple Road, Kandy', lat: 7.2906, lng: 80.6337, accuracy_m: 12.5 })
  assert.equal(a.status, 201, JSON.stringify(a.json))
  assert.deepEqual([a.json.visit.address, a.json.visit.lat, a.json.visit.lng, a.json.visit.accuracy_m, a.json.visit.gps_missing], ['12 Temple Road, Kandy', 7.2906, 80.6337, 12.5, false])
  const b = await visit('fo1', { prospect_name: 'Prospect B', address: 'No location here' })
  assert.equal(b.status, 201)
  assert.deepEqual([b.json.visit.gps_missing, b.json.visit.lat, b.json.visit.accuracy_m], [true, null, null])
  const bad = await visit('fo1', { prospect_name: 'X', address: 'a'.repeat(501) })
  assert.equal(bad.status, 400)
  await visit('fo2', { prospect_name: 'Prospect C', address: 'Galle Road', lat: 6.0535, lng: 80.221, accuracy_m: 8 })
  await visit('fo3', { prospect_name: 'Other branch prospect', address: 'Elsewhere', lat: 6.9, lng: 79.8, accuracy_m: 5 })
})

test('FV-02 the manager sees all visits of the people below them, not another manager\'s team', async () => {
  const r = await team('mgr')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const names = r.json.items.map((i: any) => i.prospect_name).sort()
  assert.deepEqual(names, ['Prospect A', 'Prospect B', 'Prospect C'])
  const a = r.json.items.find((i: any) => i.prospect_name === 'Prospect A')
  assert.deepEqual([a.staff_name, a.address, a.accuracy_m], ['Test fo1', '12 Temple Road, Kandy', 12.5])
  assert.equal(r.json.total, 3)
  const one = await team('mgr', `range=today&staff_id=${people.fo2.agent}`)
  assert.deepEqual(one.json.items.map((i: any) => i.prospect_name), ['Prospect C'])
  const outside = await team('mgr', `range=today&staff_id=${people.fo3.agent}`)
  assert.equal(outside.json.items.length, 0, 'someone outside my team returns nothing')
  assert.equal((await call('GET', '/staff/visits?range=today')).status, 401)
})

test('FV-03 an officer without a team sees only their own visits', async () => {
  const r = await team('fo1')
  assert.ok(r.status === 200 || r.status === 403, String(r.status))
  if (r.status === 200) assert.deepEqual(r.json.items.map((i: any) => i.prospect_name).sort(), ['Prospect A', 'Prospect B'])
})

test('FV-04 POS admin list filters by date, branch and agent', async () => {
  const all = await admin('range=today')
  assert.equal(all.status, 200, JSON.stringify(all.json))
  const mine = (j: any) => j.items.filter((i: any) => made.agents.includes(i.staff_id))
  assert.equal(mine(all.json).length, 4)
  assert.equal(mine((await admin(`range=today&agent_id=${people.fo1.agent}`)).json).length, 2)
  assert.equal(mine((await admin(`range=today&branch_id=${seed.branches.main}`)).json).length, 4)
  assert.equal(mine((await admin(`range=today&branch_id=${randomUUID()}`)).json).length, 0)
  assert.equal(mine((await admin(`range=today&scope_branch_id=${seed.branches.main}`)).json).length, 4)
  assert.equal(mine((await admin('from=2020-01-01&to=2020-01-02')).json).length, 0)
  assert.equal((await call('GET', '/admin/field-visits?range=today')).status, 401)
})

test('MA-01 the manager sees deliveries, members added and handovers of each person below them; not of another team', async () => {
  const r = await call('GET', `/staff/${people.fo1.agent}/detail`, { token: people.mgr.token })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  for (const k of ['sales', 'collections', 'visits', 'deliveries', 'members_added', 'handovers']) assert.ok(Array.isArray(r.json[k]), k)
  assert.ok(r.json.visits.some((v: any) => v.address === '12 Temple Road, Kandy'))
  assert.equal((await call('GET', `/staff/${people.fo3.agent}/detail`, { token: people.mgr.token })).status, 404)
})

test('MA-02 POS App Access can add a branch manager (needs a branch), who then shows up as a manager', async () => {
  const branch = (await rows(`SELECT name FROM branches WHERE id = ?`, [seed.branches.main]))[0].name
  const body = { name: 'Test Branch Manager', mobile: '0775009001', nic: '198012345678', position: 'Branch Manager', branch }
  const missing = await call('POST', '/admin/staff/office', { pos: true, body: { ...body, branch: undefined } })
  assert.equal(missing.status, 400, JSON.stringify(missing.json))
  const bad = await call('POST', '/admin/staff/office', { pos: true, body: { ...body, position: 'Cashier' } })
  assert.equal(bad.status, 400)
  const ok = await call('POST', '/admin/staff/office', { pos: true, body })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  made.extra.push(ok.json.agent_id)
  assert.equal(ok.json.level, 'branch_manager')
  const a = (await rows(`SELECT level_key, scope_type, scope_id FROM staff_assignments WHERE staff_id = ?`, [ok.json.agent_id]))[0]
  assert.deepEqual([a.level_key, a.scope_type, a.scope_id], ['branch_manager', 'branch', seed.branches.main])
  const dup = await call('POST', '/admin/staff/office', { pos: true, body })
  assert.equal(dup.status, 409)
})
