// v1.2 "Add member": the agent adds a customer directly (no approval), address is mandatory, NIC photos are optional, NO money is taken; the login text goes
// out (WhatsApp fallback when it does not); the first payment is a separate later action that texts the receipt; the members list flags unpaid members.
// FAKE people, numbers and money; a throw-away test tenant; everything created here is removed afterwards.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { saveSettings, saveTemplate, type Q } from '../lib/sms/smsService'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
let conn: Connection, q: Q, tok = '', scheme = ''
const made: string[] = []
let mob = 0
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
const H = (extra: Record<string, string> = {}) => ({ 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, authorization: `Bearer ${tok}`, ...extra })
async function json(method: string, p: string, body?: unknown, token = tok) {
  const res = await fetch(`${V1}${p}`, { method, headers: { ...H(), authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
async function add(fields: Record<string, string>, photos = false) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.append(k, v)
  if (photos) { fd.append('nic_front', new Blob([PNG], { type: 'image/png' }), 'f.png'); fd.append('nic_back', new Blob([PNG], { type: 'image/png' }), 'b.png') }
  const res = await fetch(`${V1}/agent/registrations/add`, { method: 'POST', headers: H(), body: fd })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
const form = (over: Record<string, string> = {}) => ({ client_event_id: randomUUID(), scheme_id: scheme, full_name: 'Test Add Member', phone: `0773000${String(100 + mob++)}`, address: '12 Test Road, Colombo', ...over })

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  q = { query: async (sql: string, v?: unknown[]) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  const login = await json('POST', '/auth/login', { identifier: seed.logins.agent.identifier, password: seed.password }, 'x')
  tok = login.json.tokens.access_token
  scheme = randomUUID()
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, late_payment_days, status) VALUES (?,?,?,?,50,12,'monthly',2000,24000,'2026-01-01',5,'active')`,
    [scheme, `AM-${scheme.slice(0, 6)}`, 'AM 24k plan', seed.branches.main])
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'test')
  await saveTemplate(q, 'customer_invite', { enabled: true }, 'test')
  await saveTemplate(q, 'membership_receipt', { enabled: true }, 'test')
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const regs = await rows(`SELECT id, customer_id, member_id, app_user_id, nic_front_ref, nic_back_ref FROM smartbuy_registrations WHERE scheme_id = ?`, [scheme])
  const ids = (k: string) => regs.map(r => r[k]).filter(Boolean)
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  await del(`DELETE FROM app_collections WHERE contribution_id IN (?)`, ids('id'))
  await conn.query(`DELETE FROM chit_contributions WHERE scheme_id = ?`, [scheme])
  await del(`DELETE FROM chit_members WHERE id IN (?)`, ids('member_id'))
  await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, ids('app_user_id'))
  await del(`DELETE FROM app_users WHERE id IN (?)`, ids('app_user_id'))
  await del(`DELETE FROM customers WHERE id IN (?)`, ids('customer_id'))
  await conn.query(`DELETE FROM smartbuy_registrations WHERE scheme_id = ?`, [scheme])
  if (made.length) {
    const ac = await rows(`SELECT id, customer_id, app_user_id FROM agent_added_customers WHERE id IN (?)`, [made])
    await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, ac.map(r => r.app_user_id))
    await del(`DELETE FROM app_users WHERE id IN (?)`, ac.map(r => r.app_user_id))
    await del(`DELETE FROM customers WHERE id IN (?)`, ac.map(r => r.customer_id))
    await del(`DELETE FROM agent_added_customers WHERE id IN (?)`, ac.map(r => r.id))
  }
  await conn.query(`DELETE FROM chit_schemes WHERE id = ?`, [scheme])
  await conn.query(`DELETE FROM sms_log WHERE event_key IN ('customer_invite','membership_receipt')`)
  await saveSettings(q, { enabled: false }, 'test')
  await conn.end()
})

test('AM-01 address is mandatory; photos are optional; only the agent role can add', async () => {
  const noAddr = form(); delete (noAddr as Record<string, string>).address
  const a = await add(noAddr); assert.equal(a.status, 400, JSON.stringify(a.json))
  const short = await add(form({ address: 'x' })); assert.equal(short.status, 400)
  assert.equal((await rows(`SELECT 1 FROM smartbuy_registrations WHERE scheme_id = ?`, [scheme])).length, 0, 'a refused add creates nothing')
  const cust = await json('POST', '/auth/login', { identifier: seed.logins.customer_smartbuy.identifier, password: seed.password }, 'x')
  const res = await fetch(`${V1}/agent/registrations/add`, { method: 'POST', headers: { ...H(), authorization: `Bearer ${cust.json.tokens.access_token}` }, body: new FormData() })
  assert.equal(res.status, 403)
})

test('AM-02 add: member + login created at once, no money taken, login text queued, no receipt text, retry is a replay', async () => {
  const f = form()
  const r = await add(f)
  assert.equal(r.status, 201, JSON.stringify(r.json))
  assert.equal(r.json.payment_collected, false); assert.equal(r.json.login_created, true); assert.equal(r.json.invite_sms, 'queued')
  assert.equal(r.json.login_fallback ?? null, null, 'SMS went out: no fallback shown')
  assert.equal(r.json.receipt_sms, 'not_collected')
  const reg = (await rows(`SELECT * FROM smartbuy_registrations WHERE id = ?`, [r.json.id]))[0]
  assert.equal(reg.payment_collected, 0); assert.equal(reg.collected_at, null)
  assert.equal((await rows(`SELECT 1 FROM chit_contributions WHERE member_id = ?`, [r.json.member_id])).length, 0)
  assert.equal(Number((await rows(`SELECT contributions_paid p FROM chit_members WHERE id = ?`, [r.json.member_id]))[0].p), 0)
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'membership_receipt'`)).length, 0)
  const again = await add(f)
  assert.equal(again.status, 200); assert.equal(again.json.created, false); assert.equal(again.json.id, r.json.id)
})

test('AM-03 photos are stored when sent; a bad image is refused and creates nothing', async () => {
  const ok = await add(form(), true)
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
  const reg = (await rows(`SELECT nic_front_ref, nic_back_ref FROM smartbuy_registrations WHERE id = ?`, [ok.json.id]))[0]
  assert.match(reg.nic_front_ref, /\.webp$/); assert.match(reg.nic_back_ref, /\.webp$/)
  const before = (await rows(`SELECT COUNT(*) n FROM smartbuy_registrations WHERE scheme_id = ?`, [scheme]))[0].n
  const fd = new FormData(); for (const [k, v] of Object.entries(form())) fd.append(k, v)
  fd.append('nic_front', new Blob([Buffer.from('not an image at all')], { type: 'image/png' }), 'f.png')
  const bad = await fetch(`${V1}/agent/registrations/add`, { method: 'POST', headers: H(), body: fd })
  assert.equal(bad.status, 400)
  assert.equal((await rows(`SELECT COUNT(*) n FROM smartbuy_registrations WHERE scheme_id = ?`, [scheme]))[0].n, before)
})

test('AM-04 gateway off: the one-time login is returned for WhatsApp, and nothing is texted', async () => {
  await saveSettings(q, { enabled: false }, 'test')
  const r = await add(form())
  assert.equal(r.status, 201); assert.notEqual(r.json.invite_sms, 'queued')
  assert.ok(r.json.login_fallback?.user_id && r.json.login_fallback?.temp_password)
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'test')
})

test('AM-05 members list: a member with no first payment is flagged unpaid and first_payment_pending', async () => {
  const r = await add(form({ full_name: 'Test Unpaid One' }))
  const list = await json('GET', '/agent/members?limit=100')
  const m = list.json.items.find((x: any) => x.member_id === r.json.member_id)
  assert.ok(m, 'listed'); assert.equal(m.first_payment_pending, true); assert.equal(m.unpaid_due, true)
})

test('AM-06 first payment: wrong amount refused; right amount posts cycle 1, texts the receipt, clears the flags; second call is the same bill', async () => {
  const r = await add(form({ full_name: 'Test First Pay' }))
  const bad = await json('POST', `/agent/members/${r.json.member_id}/first-payment`, { client_event_id: randomUUID(), fee_amount: 1999 })
  assert.equal(bad.status, 409); assert.equal(bad.json.error.code, 'FEE_CHANGED')
  const ev = randomUUID()
  const p = await json('POST', `/agent/members/${r.json.member_id}/first-payment`, { client_event_id: ev, fee_amount: 2000 })
  assert.equal(p.status, 201, JSON.stringify(p.json)); assert.equal(p.json.receipt_sms, 'queued'); assert.equal(p.json.receipt.fee_amount, 2000)
  const c = await rows(`SELECT status, amount, method FROM chit_contributions WHERE member_id = ?`, [r.json.member_id])
  assert.equal(c.length, 1); assert.equal(c[0].status, 'approved'); assert.equal(Number(c[0].amount), 2000)
  assert.equal(Number((await rows(`SELECT contributions_paid p FROM chit_members WHERE id = ?`, [r.json.member_id]))[0].p), 2000)
  const again = await json('POST', `/agent/members/${r.json.member_id}/first-payment`, { client_event_id: randomUUID(), fee_amount: 2000 })
  assert.equal(again.status, 200); assert.equal(again.json.created, false); assert.equal(again.json.receipt.receipt_number, p.json.receipt.receipt_number)
  assert.equal((await rows(`SELECT 1 FROM chit_contributions WHERE member_id = ?`, [r.json.member_id])).length, 1, 'one payment only')
  const list = await json('GET', '/agent/members?limit=100')
  const m = list.json.items.find((x: any) => x.member_id === r.json.member_id)
  assert.equal(m.first_payment_pending, false)
  const other = await json('POST', `/agent/members/${randomUUID()}/first-payment`, { client_event_id: randomUUID(), fee_amount: 2000 })
  assert.equal(other.status, 404)
})

test('AM-07 no open Smart Buy scheme: the customer and login are still created (address required, photos optional), a retry is a replay', async () => {
  const f = { client_event_id: randomUUID(), full_name: 'Test No Scheme', phone: `0773000${String(100 + mob++)}`, address: '7 Hill Street, Kandy' }
  const noAddr = await add({ ...f, address: '' })
  assert.equal(noAddr.status, 400)
  const r = await add(f, true)
  assert.equal(r.status, 201, JSON.stringify(r.json))
  assert.equal(r.json.member_id, ''); assert.equal(r.json.receipt, null); assert.equal(r.json.payment_collected, false)
  assert.equal(r.json.login_created, true); assert.equal(r.json.invite_sms, 'queued'); assert.equal(r.json.customer_name, 'Test No Scheme')
  const cu = (await rows(`SELECT name, address FROM customers WHERE id = ?`, [r.json.customer_id]))[0]
  assert.deepEqual([cu.name, cu.address], ['Test No Scheme', '7 Hill Street, Kandy'])
  const rec = (await rows(`SELECT nic_front_ref, nic_back_ref, app_user_id FROM agent_added_customers WHERE id = ?`, [r.json.id]))[0]
  assert.ok(rec.nic_front_ref && rec.nic_back_ref && rec.app_user_id, 'photos kept')
  const again = await add(f)
  assert.equal(again.status, 200); assert.equal(again.json.created, false); assert.equal(again.json.id, r.json.id)
  const dup = await add({ ...f, client_event_id: randomUUID() })
  assert.equal(dup.status, 409); assert.equal(dup.json.error.code, 'ACCOUNT_EXISTS')
  made.push(r.json.id)
})
