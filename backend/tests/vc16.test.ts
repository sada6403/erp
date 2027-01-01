// vc16: everything an agent enters at registration reaches the database and the POS admin customer view (NIC number, address, notes, photos <= 1 MB; agents
// never read it back), and the manager's customer / visit detail views obey the scope rule. FAKE people; a throw-away test tenant; removed afterwards.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import sharp from 'sharp'
import { saveSettings, type Q } from '../lib/sms/smsService'
import { smsAfterSync } from '../lib/sms/hooks'
import { decryptNic, isEncryptedNic, migrateNicsToEncrypted } from '../lib/app/nicCrypto'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
let conn: Connection, q: Q, tok = '', scheme = ''
let mob = 0
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method: string, p: string, o: { body?: unknown; token?: string; pos?: boolean; raw?: boolean } = {}) {
  const h: Record<string, string> = { 'x-forwarded-for': ip() }
  if (o.pos) h['x-api-key'] = seed.pos_api_key; else h['x-app-key'] = seed.app_key
  h.authorization = `Bearer ${o.token ?? tok}`
  if (o.body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: o.body === undefined ? undefined : JSON.stringify(o.body) })
  if (o.raw) return { status: res.status, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()), json: null as any }
  return { status: res.status, json: (await res.json().catch(() => null)) as any, type: null, bytes: null }
}
async function add(fields: Record<string, string>, photos: Buffer[] = []) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.append(k, v)
  if (photos[0]) fd.append('nic_front', new Blob([new Uint8Array(photos[0])], { type: 'image/png' }), 'f.png')
  if (photos[1]) fd.append('nic_back', new Blob([new Uint8Array(photos[1])], { type: 'image/png' }), 'b.png')
  const res = await fetch(`${V1}/agent/registrations/add`, { method: 'POST', headers: { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, authorization: `Bearer ${tok}` }, body: fd })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
const form = (over: Record<string, string> = {}) => ({ client_event_id: randomUUID(), scheme_id: scheme, full_name: 'Vc Sixteen', phone: `0774000${String(100 + mob++)}`, address: '7 Test Lane, Kandy', ...over })
const cleanup = { agents: [] as string[], visits: [] as string[], members: [] as string[], customers: [] as string[] }

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  q = { query: async (sql: string, v?: unknown[]) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  const login = await call('POST', '/auth/login', { body: { identifier: seed.logins.agent.identifier, password: seed.password }, token: 'x' })
  tok = login.json.tokens.access_token
  scheme = randomUUID()
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, late_payment_days, status) VALUES (?,?,?,?,50,12,'monthly',2000,24000,'2026-01-01',5,'active')`,
    [scheme, `V16-${scheme.slice(0, 6)}`, 'V16 plan', seed.branches.main])
  await saveSettings(q, { provider: 'dryrun', enabled: false }, 'test')
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const regs = await rows(`SELECT id, customer_id, member_id, app_user_id FROM smartbuy_registrations WHERE scheme_id = ?`, [scheme])
  const ids = (k: string) => regs.map(r => r[k]).filter(Boolean)
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  await del(`DELETE FROM field_visits WHERE id IN (?)`, cleanup.visits)
  await del(`DELETE FROM chit_members WHERE id IN (?)`, [...cleanup.members, ...ids('member_id')])
  await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, ids('app_user_id'))
  await del(`DELETE FROM app_users WHERE id IN (?)`, ids('app_user_id'))
  await del(`DELETE FROM customers WHERE id IN (?)`, [...cleanup.customers, ...ids('customer_id')])
  await conn.query(`DELETE FROM smartbuy_registrations WHERE scheme_id = ?`, [scheme])
  await del(`DELETE FROM agents WHERE id IN (?)`, cleanup.agents)
  await conn.query(`DELETE FROM chit_schemes WHERE id = ?`, [scheme])
  await conn.end()
})

test('V16-01 every entered field is stored (NIC number, address, notes, both photos) and the POS admin customer view returns them; the app cannot', async () => {
  const f = form({ nic_number: '921234567v', notes: 'Met at the shop, prefers evening calls' })
  const r = await add(f, [PNG, PNG])
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const reg = (await rows(`SELECT * FROM smartbuy_registrations WHERE id = ?`, [r.json.id]))[0]
  assert.ok(isEncryptedNic(reg.nic_number) && !String(reg.nic_number).includes('921234567'), 'the NIC is encrypted at rest'); assert.equal(decryptNic(reg.nic_number), '921234567V'); assert.equal(reg.address, '7 Test Lane, Kandy'); assert.equal(reg.notes, 'Met at the shop, prefers evening calls')
  assert.ok(reg.nic_front_ref && reg.nic_back_ref, 'both photos stored')
  const cu = (await rows(`SELECT name, phone, address, nic FROM customers WHERE id = ?`, [r.json.customer_id]))[0]
  assert.ok(isEncryptedNic(cu.nic) && !String(cu.nic).includes('921234567')); assert.equal(decryptNic(cu.nic), '921234567V'); assert.equal(cu.address, '7 Test Lane, Kandy'); assert.equal(cu.name, 'Vc Sixteen')

  const adm = await call('GET', `/admin/customers/${r.json.customer_id}/registrations`, { pos: true })
  assert.equal(adm.status, 200, JSON.stringify(adm.json))
  assert.equal(adm.json.nic_on_file, '921234567V')
  const it = adm.json.items[0]
  assert.equal(it.nic_number, '921234567V'); assert.equal(it.address, '7 Test Lane, Kandy'); assert.equal(it.notes, 'Met at the shop, prefers evening calls')
  assert.equal(it.has_nic_front, true); assert.equal(it.has_nic_back, true); assert.equal(it.agent_code, 'AG001')
  assert.ok(it.member_no, 'the customer login id is shown')
  for (const side of ['front', 'back']) {
    const p = await call('GET', `/admin/registrations/${it.id}/photo?side=${side}`, { pos: true, raw: true })
    assert.equal(p.status, 200); assert.equal(p.type, 'image/webp'); assert.ok(p.bytes!.length > 0 && p.bytes!.length <= 1024 * 1024)
  }
  // the app (agent token, app key) cannot read it: the admin routes want the POS company key
  assert.equal((await call('GET', `/admin/customers/${r.json.customer_id}/registrations`)).status, 401)
  assert.equal((await call('GET', `/admin/registrations/${it.id}/photo?side=front`, { raw: true })).status, 401)
  // and the agent's own members list never carries the NIC
  const mine = await call('GET', '/agent/members')
  assert.ok(!JSON.stringify(mine.json).includes('921234567'), 'agents never get the NIC back')
})

test('V16-02 a large NIC photo is stored at 1 MB or less', async () => {
  const noise = await sharp(Buffer.from(Array.from({ length: 1600 * 1600 * 3 }, () => Math.floor(Math.random() * 256))), { raw: { width: 1600, height: 1600, channels: 3 } }).jpeg({ quality: 92 }).toBuffer()
  assert.ok(noise.length > 1024 * 1024 && noise.length < 5.5 * 1024 * 1024, `the test image really is big: ${noise.length}`)
  const r = await add(form(), [noise])
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const reg = (await rows(`SELECT id FROM smartbuy_registrations WHERE id = ?`, [r.json.id]))[0]
  const p = await call('GET', `/admin/registrations/${reg.id}/photo?side=front`, { pos: true, raw: true })
  assert.equal(p.status, 200); assert.ok(p.bytes!.length <= 1024 * 1024, `stored ${p.bytes!.length} bytes`)
})

test('V16-03 manager customer detail: own scope only (404 outside), no NIC', async () => {
  const r = await add(form({ nic_number: '881234567V' }), [PNG])
  const mine = await call('GET', `/staff/customers/${r.json.customer_id}`)
  assert.equal(mine.status, 200, JSON.stringify(mine.json))
  assert.equal(mine.json.name, 'Vc Sixteen'); assert.equal(mine.json.memberships.length, 1); assert.equal(mine.json.memberships[0].first_payment_pending, true)
  assert.match(String(mine.json.phone_masked), /\*/); assert.ok(!JSON.stringify(mine.json).includes('881234567'), 'no NIC for a manager')
  // a customer whose only membership belongs to ANOTHER agent is outside this agent's scope: 404
  const other = randomUUID(), cust = randomUUID(), mem = randomUUID(); cleanup.agents.push(other); cleanup.customers.push(cust); cleanup.members.push(mem)
  await conn.query(`INSERT INTO agents (id, code, name, phone, status) VALUES (?,?,?,?, 'active')`, [other, `OT${other.slice(0, 4)}`, 'Other Agent', '0779990077'])
  await conn.query(`INSERT INTO customers (id, name, phone, is_active) VALUES (?,?,?,1)`, [cust, 'Not Mine', '0774999001'])
  await conn.query(`INSERT INTO chit_members (id, scheme_id, customer_id, agent_id, join_order, status) VALUES (?,?,?,?,90,'active')`, [mem, scheme, cust, other])
  assert.equal((await call('GET', `/staff/customers/${cust}`)).status, 404)
  assert.equal((await call('GET', `/staff/customers/${randomUUID()}`)).status, 404)
  assert.equal((await call('GET', `/staff/customers/${r.json.customer_id}`, { token: 'bad' })).status, 401)
})

test('V16-04 manager visit detail (the reminder / follow-up): own team only', async () => {
  const mineId = randomUUID(), theirId = randomUUID(); cleanup.visits.push(mineId, theirId)
  const other = (cleanup.agents[0] ?? randomUUID())
  if (!cleanup.agents.includes(other)) { cleanup.agents.push(other); await conn.query(`INSERT INTO agents (id, code, name, phone, status) VALUES (?,?,?,?, 'active')`, [other, `OT${other.slice(0, 4)}`, 'Other Agent', '0779990078']) }
  await conn.query(`INSERT INTO field_visits (id, staff_id, prospect_name, visited_at, outcome, follow_up_at, notes, client_event_id) VALUES (?,?,?,NOW(),'come_back',DATE_ADD(NOW(), INTERVAL 2 DAY),'call back',?)`, [mineId, seed.agent_id, 'Prospect A', randomUUID()])
  await conn.query(`INSERT INTO field_visits (id, staff_id, prospect_name, visited_at, outcome, client_event_id) VALUES (?,?,?,NOW(),'purchased',?)`, [theirId, other, 'Prospect B', randomUUID()])
  const ok = await call('GET', `/staff/visits/${mineId}`)
  assert.equal(ok.status, 200, JSON.stringify(ok.json)); assert.equal(ok.json.prospect_name, 'Prospect A'); assert.ok(ok.json.follow_up_at); assert.equal(ok.json.staff_code, 'AG001')
  assert.equal((await call('GET', `/staff/visits/${theirId}`)).status, 404)
  assert.equal((await call('GET', `/staff/visits/${randomUUID()}`)).status, 404)
})

test('V16-05 NIC encrypted at rest: old plain rows are migrated, the till sync never gets it back and cannot wipe it, and it is in no text, audit or log row', async () => {
  const r = await add(form({ nic_number: '931234567V' }), [])
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const cid = r.json.customer_id
  // 1. legacy plain-text rows (written before the key) are encrypted by the migration, and running it twice changes nothing
  await conn.query(`UPDATE customers SET nic = '931234567V' WHERE id = ?`, [cid])
  await conn.query(`UPDATE smartbuy_registrations SET nic_number = '931234567V' WHERE id = ?`, [r.json.id])
  assert.ok((await migrateNicsToEncrypted(q)) >= 2)
  assert.equal(await migrateNicsToEncrypted(q), 0)
  const cu = (await rows(`SELECT nic FROM customers WHERE id = ?`, [cid]))[0]
  const rg = (await rows(`SELECT nic_number FROM smartbuy_registrations WHERE id = ?`, [r.json.id]))[0]
  assert.ok(isEncryptedNic(cu.nic) && isEncryptedNic(rg.nic_number)); assert.equal(decryptNic(cu.nic), '931234567V')
  const adm = await call('GET', `/admin/customers/${cid}/registrations`, { pos: true })
  assert.equal(adm.json.nic_on_file, '931234567V'); assert.equal(adm.json.items[0].nic_number, '931234567V')
  // 2. the till pushes a customer with a plain NIC: stored encrypted; with no NIC: the stored one stays
  const push = (record: Record<string, unknown>, operation = 'INSERT') => fetch(`${seed.base_url}/api/sync/push`, { method: 'POST', headers: { 'x-api-key': seed.pos_api_key, 'content-type': 'application/json' }, body: JSON.stringify({ table: 'customers', operation, recordId: cid, record, eventId: `evt-${randomUUID()}` }) })
  const p1 = await push({ id: cid, name: 'Vc Sixteen', nic: '941234567V' })
  assert.equal(p1.status, 200, await p1.text())
  let now = (await rows(`SELECT nic FROM customers WHERE id = ?`, [cid]))[0]
  assert.ok(isEncryptedNic(now.nic)); assert.equal(decryptNic(now.nic), '941234567V')
  assert.equal((await push({ id: cid, name: 'Vc Sixteen', nic: '' })).status, 200)
  now = (await rows(`SELECT nic FROM customers WHERE id = ?`, [cid]))[0]
  assert.equal(decryptNic(now.nic), '941234567V', 'an empty NIC from a till does not wipe it')
  // 3. the pull never carries the NIC to a till
  const pull = await fetch(`${seed.base_url}/api/sync/changes?table=customers&since=2000-01-01T00:00:00.000Z`, { headers: { 'x-api-key': seed.pos_api_key } })
  const body = await pull.json() as { data: Record<string, unknown>[] }
  assert.ok(body.data.some(x => x.id === cid) && body.data.every(x => !('nic' in x)), 'no nic in the pull')
  // 4. nowhere else: texts, audit entries, notifications
  const dump = JSON.stringify([await rows(`SELECT * FROM sms_log`), await rows(`SELECT * FROM audit_logs`), await rows(`SELECT * FROM app_notifications`)])
  for (const n of ['931234567', '941234567', '921234567']) assert.ok(!dump.includes(n), `NIC ${n} is in no log row`)
})

test('V16-06 a till can UPDATE a customer (the cloud customers table has no branch_id; the parent check must not select it)', async () => {
  const r = await add(form(), [])
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const cid = r.json.customer_id
  const res = await fetch(`${seed.base_url}/api/sync/push`, { method: 'POST', headers: { 'x-api-key': seed.pos_api_key, 'content-type': 'application/json' },
    body: JSON.stringify({ table: 'customers', operation: 'UPDATE', recordId: cid, record: { id: cid, name: 'Vc Edited At Till', branch_id: null }, eventId: `evt-${randomUUID()}` }) })
  assert.equal(res.status, 200, await res.text())
  assert.equal((await rows(`SELECT name FROM customers WHERE id = ?`, [cid]))[0].name, 'Vc Edited At Till')
})

test('V16-07 the winner gets a "You won" in-app notification the moment the draw is recorded, once per draw', async () => {
  const r = await add(form(), [])
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const drawId = randomUUID()
  await conn.query(`INSERT INTO chit_draws (id, scheme_id, cycle_no, winner_member_id, settled_count, created_at) VALUES (?,?,?,?,1, NOW())`, [drawId, scheme, 1, r.json.member_id])
  await smsAfterSync(q, 'chit_draws', drawId); await smsAfterSync(q, 'chit_draws', drawId)
  const n = await rows(`SELECT j.title, j.body FROM notification_jobs j JOIN app_users u ON u.id = j.user_id JOIN chit_members m ON m.customer_id = u.customer_id WHERE m.id = ? AND j.type = 'draw_result'`, [r.json.member_id])
  assert.equal(n.length, 1, 'exactly one, even after a re-sync'); assert.match(String(n[0].title), /You won/)
  await conn.query(`DELETE FROM chit_draws WHERE id = ?`, [drawId])
})
