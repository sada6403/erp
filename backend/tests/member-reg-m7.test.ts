// M7: an agent registers a Smart Buy customer and collects the scheme's FIRST-period contribution.
//   - the amount is the chosen scheme's contribution_amount (no separate fee); the payment tick is a SERVER gate (no tick = nothing created, nothing texted)
//   - on completion: customer + member + app login + registration row (collected by that agent, meeting notes), then TWO texts in order
//     (customer_invite with user id + temporary password, then membership_receipt = the contribution receipt); the first contribution is a chit_contributions
//     row (cycle 1, CONFIRMED at once, collected by that agent); a retry never repeats them
//   - the flow: Confirm only CHECKS and returns the First payment bill (nothing is created); completing the bill (payment_collected) is the registration, in one transaction
//   - the receipt carries the right content and never the password
//   - managers / admin see registrations, fees and notes only inside their own scope (no cross-branch leak)
// FAKE people, fake numbers, fake money only. The tenant is a throw-away test tenant; what is created here is removed afterwards.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { commitImport } from '../lib/app/staffImportLib'
import { hashPassword, verifyPassword } from '../lib/app/security'
import { ownReceipt, previewRegistration, registerMember } from '../lib/app/memberRegLib'
import { buildReport, resolveRange } from '../lib/app/staffReportLib'
import { processDue, saveSettings, saveTemplate, type Q } from '../lib/sms/smsService'
import { decryptSecret } from '../lib/sms/tokenVault'
import { decryptNic } from '../lib/app/nicCrypto'
import { toIntl, type SmsProvider } from '../lib/sms/provider'
import type { AppUserCtx } from '../lib/app/context'

process.env.SMS_DISABLE_DRAIN = '1'
const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
const PW = 'Test@1234'
let conn: Connection, q: Q, company: never
let scheme2 = '', schemeFree = '' // 24,000 over 12 months = 2,000 first month; a scheme with nothing to collect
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
const sent: Array<{ to: string; message: string }> = []
const fake: SmsProvider = { id: 'textlk', label: 'fake', recipient: toIntl, async send(i) { sent.push({ to: String(i.to), message: i.message }); return { ok: true, providerMessageId: 'pm', cost: null, units: null, status: 'queued' } }, async balance() { return { ok: true, units: 50 } } }

const person = (row: number, name: string, position: string, branch: string, mobile: string, nic: string) =>
  ({ row, no: row, join_date: '01.11.2026', name, region: branch ? 'Test Region' : '', branch, position, nic, mobile })
const PEOPLE = {
  dir: person(1, 'Test Director', 'Director', '', '0771230901', '196112345671'),
  bmA: person(2, 'Test Manager A', 'Manager', 'Colombo Main', '0771230902', '198112345671'),
  foA1: person(3, 'Test Officer A1', 'Field Officer', 'Colombo Main', '0771230903', '199112345671'),
  foA2: person(4, 'Test Officer A2', 'Field Officer', 'Colombo Main', '0771230904', '199212345671'),
  bmK: person(5, 'Test Manager K', 'Manager', 'Kandy', '0771230905', '198212345671'),
  foK: person(6, 'Test Officer K', 'Field Officer', 'Kandy', '0771230906', '199312345671'),
}
let ids: Record<keyof typeof PEOPLE, string> = {} as never
let A = '', K = '', scheme = ''
const made = { users: [] as string[], regs: [] as string[] }
const tokens: Record<string, string> = {}

const ctxOf = (agentId: string): AppUserCtx => ({ userId: agentId, roles: ['agent'], customerId: null, agentId, name: 'Agent', phone: null, email: null, emailVerifiedAt: null,
  phoneVerified: true, language: 'en', mustChangePassword: false, memberNo: null, agentCode: null, passwordHash: '' } as AppUserCtx)
async function appUser(agentId: string, phone: string) {
  const id = randomUUID(); made.users.push(id)
  await conn.query(`INSERT INTO app_users (id, phone, name, password_hash, must_change_password, agent_id, roles, status, created_by_source) VALUES (?,?,?,?,0,?,?, 'active', 'test')`,
    [id, phone, 'Test', await hashPassword(PW), agentId, JSON.stringify(['agent'])])
  const login = await call('POST', '/auth/login', { body: { identifier: phone, password: PW } })
  assert.equal(login.status, 200, JSON.stringify(login.json))
  return login.json.tokens.access_token as string
}
const counts = async () => ({
  customers: (await rows(`SELECT COUNT(*) n FROM customers`))[0].n as number, members: (await rows(`SELECT COUNT(*) n FROM chit_members`))[0].n as number,
  users: (await rows(`SELECT COUNT(*) n FROM app_users`))[0].n as number, regs: (await rows(`SELECT COUNT(*) n FROM smartbuy_registrations`))[0].n as number,
  sms: (await rows(`SELECT COUNT(*) n FROM sms_log WHERE event_key IN ('customer_invite','membership_receipt')`))[0].n as number,
})
let mob = 0
const body = (over: Record<string, unknown> = {}) => ({ client_event_id: randomUUID(), scheme_id: scheme, full_name: 'Test Customer', phone: `0772000${String(100 + mob++)}`, notes: 'Met at the market; wants the monthly plan.', payment_collected: true, fee_amount: 1000, ...over })

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  await conn.query(`SET time_zone = '+00:00'`)
  q = { query: async (sql, v) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  company = { id: seed.company_id ?? 'c', dbSchema: seed.db_schema, name: 'Test Shop', slug: 'test', tp: Object.assign(q, { connect: async () => {
    const c = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
    await c.query(`SET time_zone = '+00:00'`)
    return { query: async (sql: string, v?: unknown[]) => ({ rows: (await c.query(sql, v))[0] as unknown[] }), release: () => { void c.end() } }
  } }) } as never
  await call('GET', '/admin/app-features', { pos: true }) // makes sure the cloud tables exist
  await call('GET', '/agent/registrations', { token: 'x' }) // first touch of the schema (401 is fine)
  A = (await rows(`SELECT id FROM branches WHERE name = 'Colombo Main'`))[0].id
  K = (await rows(`SELECT id FROM branches WHERE name = 'Kandy'`))[0].id
  const c = await commitImport(company, 'Test Admin', Object.values(PEOPLE))
  assert.equal(c.created, 6)
  for (const r of c.results) ids[Object.keys(PEOPLE)[r.row - 1] as keyof typeof PEOPLE] = r.agent_id as string
  scheme = randomUUID()
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, late_payment_days, status) VALUES (?,?,?,?,50,5,'monthly',1000,5000,'2026-01-01',5,'active')`,
    [scheme, `M7-${scheme.slice(0, 6)}`, 'M7 Scheme', A])
  scheme2 = randomUUID(); schemeFree = randomUUID()
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, late_payment_days, status) VALUES (?,?,?,?,50,12,'monthly',2000,24000,'2026-01-01',5,'active')`, [scheme2, `M7-${scheme2.slice(0, 6)}`, 'M7 24k plan', A])
  await conn.query(`INSERT INTO chit_schemes (id, scheme_number, name, branch_id, member_count, cycle_count, frequency, contribution_amount, chit_value, start_date, late_payment_days, status) VALUES (?,?,?,?,50,5,'weekly',0,0,'2026-01-01',5,'active')`, [schemeFree, `M7-${schemeFree.slice(0, 6)}`, 'M7 Free plan', A])
  await saveSettings(q, { provider: 'textlk', enabled: true, sender_id: 'TKShop', token: 'tk_live_0123456789abcd', unit_cost: 1.5, low_balance_units: 10 }, 'test')
  await saveTemplate(q, 'customer_invite', { enabled: true }, 'test')
  await saveTemplate(q, 'membership_receipt', { enabled: true }, 'test')
  tokens.dir = await appUser(ids.dir, '0771230901')
  tokens.bmA = await appUser(ids.bmA, '0771230902')
  tokens.foA1 = await appUser(ids.foA1, '0771230903')
  tokens.foA2 = await appUser(ids.foA2, '0771230904')
  tokens.foK = await appUser(ids.foK, '0771230906')
})

after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const regs = await rows(`SELECT id, customer_id, member_id, app_user_id FROM smartbuy_registrations`)
  const agentIds = (await rows(`SELECT agent_id FROM staff_profiles`)).map(r => r.agent_id as string)
  const del = async (sql: string, v: unknown[]) => { if (v.length) await conn.query(sql, [v]) }
  await del(`DELETE FROM chit_members WHERE id IN (?)`, regs.map(r => r.member_id))
  await del(`DELETE FROM app_refresh_tokens WHERE user_id IN (?)`, [...made.users, ...regs.map(r => r.app_user_id)])
  await del(`DELETE FROM app_users WHERE id IN (?)`, [...made.users, ...regs.map(r => r.app_user_id)])
  await del(`DELETE FROM customers WHERE id IN (?)`, regs.map(r => r.customer_id))
  await conn.query(`DELETE FROM smartbuy_registrations`)
  await conn.query(`DELETE FROM app_collections WHERE contribution_id IN (SELECT id FROM chit_contributions WHERE scheme_id IN (?,?,?))`, [scheme, scheme2, schemeFree])
  await conn.query(`DELETE FROM chit_contributions WHERE scheme_id IN (?,?,?)`, [scheme, scheme2, schemeFree])
  await conn.query(`DELETE FROM chit_members WHERE scheme_id IN (?,?,?)`, [scheme, scheme2, schemeFree])
  await conn.query(`DELETE FROM chit_schemes WHERE id IN (?,?,?)`, [scheme, scheme2, schemeFree])
  await conn.query(`DELETE FROM sms_log WHERE event_key IN ('customer_invite','membership_receipt')`)
  await conn.query(`DELETE FROM app_settings WHERE setting_key = 'smartbuy_membership_fee'`)
  await conn.query(`DELETE FROM audit_logs WHERE action IN ('smartbuy_member_registered','staff_import_row','staff_import_committed')`)
  await del(`DELETE FROM staff_assignments WHERE staff_id IN (?)`, agentIds)
  await del(`DELETE FROM agents WHERE id IN (?)`, agentIds)
  await conn.query(`DELETE FROM staff_profiles`)
  await conn.query(`DELETE FROM regions WHERE name = 'Test Region'`)
  await conn.end()
})

test('MR-01 the amount is the chosen scheme\'s first-period contribution (24,000 over 12 months = 2,000), not a fixed fee; a wrong or stale amount is refused', async () => {
  const before = await counts()
  // the form must show the scheme's own amount: 1000 is wrong for the 2,000 plan
  await assert.rejects(registerMember(company, ctxOf(ids.foA1), body({ scheme_id: scheme2, fee_amount: 1000 })), (e: any) => e.status === 409 && e.code === 'FEE_CHANGED' && /2,000/.test(e.message))
  await assert.rejects(registerMember(company, ctxOf(ids.foA1), body({ scheme_id: scheme2, fee_amount: undefined })), (e: any) => e.status === 409 && e.code === 'FEE_CHANGED')
  await assert.rejects(registerMember(company, ctxOf(ids.foA1), body({ scheme_id: randomUUID() })), (e: any) => e.status === 404)
  assert.deepEqual(await counts(), before, 'nothing was created')
  // the correct amount registers, and the receipt/contribution carry 2,000 (not 1000)
  const ok = await registerMember(company, ctxOf(ids.foA1), body({ scheme_id: scheme2, fee_amount: 2000, full_name: 'Fake Customer Plan' }))
  assert.equal(ok.receipt!.fee_amount, 2000); assert.equal(ok.receipt!.cycle_no, 1); assert.equal(ok.receipt!.frequency, 'monthly')
  const c = (await rows(`SELECT * FROM chit_contributions WHERE id = ?`, [ok.id]))[0]
  assert.equal(Number(c.amount), 2000); assert.equal(c.scheme_id, scheme2)
  // the scheme amount changed while the form was open: refused, nothing more is created
  await conn.query(`UPDATE chit_schemes SET contribution_amount = 2500 WHERE id = ?`, [scheme2])
  const mid = await counts()
  await assert.rejects(registerMember(company, ctxOf(ids.foA1), body({ scheme_id: scheme2, fee_amount: 2000 })), (e: any) => e.status === 409 && e.code === 'FEE_CHANGED')
  assert.deepEqual(await counts(), mid)
  await conn.query(`UPDATE chit_schemes SET contribution_amount = 2000 WHERE id = ?`, [scheme2])
})

test('MR-02 the payment tick gate: without payment_collected: true nothing is created and nothing is texted', async () => {
  const before = await counts()
  for (const over of [{ payment_collected: false }, { payment_collected: undefined }]) {
    await assert.rejects(registerMember(company, ctxOf(ids.foA1), body(over)), (e: any) => e.status === 400 && e.code === 'PAYMENT_NOT_COLLECTED')
  }
  await assert.rejects(registerMember(company, ctxOf(ids.foA1), body({ payment_collected: 'true' })), (e: any) => e.status === 400 && e.code === 'VALIDATION')
  assert.deepEqual(await counts(), before, 'no customer, member, login, registration or text')
  // the same over HTTP
  const r = await call('POST', '/agent/registrations', { token: tokens.foA1, body: body({ payment_collected: false }) })
  assert.equal(r.status, 400); assert.equal(r.json.error.code, 'PAYMENT_NOT_COLLECTED')
  assert.deepEqual(await counts(), before)
})

let regA1 = '', pwA1 = '', noA1 = ''
test('MR-03 a ticked registration creates the member, the login and the row (collected by that agent, notes kept) and queues TWO texts in order', async () => {
  const b = body({ full_name: 'Fake Customer One', address: '1 Test Road', nic_number: '199912345671', notes: 'Prefers weekend visits. Has a small shop.' })
  const res = await registerMember(company, ctxOf(ids.foA1), b)
  assert.equal(res.created, true); regA1 = res.id; noA1 = String(res.member_no)
  assert.match(noA1, /^NP-\d+$/); assert.equal(res.login_created, true)
  assert.equal(res.invite_sms, 'queued'); assert.equal(res.receipt_sms, 'queued')
  const reg = (await rows(`SELECT * FROM smartbuy_registrations WHERE id = ?`, [regA1]))[0]
  assert.equal(reg.agent_id, ids.foA1); assert.equal(reg.collected_by_agent_id, ids.foA1); assert.equal(Number(reg.payment_collected), 1)
  assert.equal(Number(reg.fee_amount), 1000); assert.equal(Number(reg.cycle_no), 1); assert.equal(reg.contribution_id, regA1); assert.equal(reg.branch_id, A); assert.equal(reg.notes, 'Prefers weekend visits. Has a small shop.')
  assert.match(String(reg.receipt_number), /^MF-\d{5}$/); assert.ok(reg.collected_at)
  // vc16: the NIC is kept as typed (uppercased) for the POS admin, and the hash is still stored for duplicate checks
  assert.ok(reg.nic_hmac && decryptNic(reg.nic_number) === '199912345671' && !String(reg.nic_number).includes('1999123'), 'the NIC number is stored ENCRYPTED for the POS admin and hashed for duplicate checks')
  // the first contribution: cycle 1, cash, collected by THIS agent, APPROVED at once (no branch verification), in the agent's collection list
  const con = (await rows(`SELECT * FROM chit_contributions WHERE id = ?`, [regA1]))[0]
  assert.equal(con.member_id, res.member_id); assert.equal(con.scheme_id, scheme); assert.equal(Number(con.cycle_no), 1); assert.equal(Number(con.amount), 1000)
  assert.equal(con.method, 'cash'); assert.equal(con.status, 'approved'); assert.ok(con.verified_at); assert.equal(con.collected_by_agent_id, ids.foA1); assert.equal(con.receipt_number, reg.receipt_number)
  assert.equal((await rows(`SELECT 1 FROM app_collections WHERE contribution_id = ? AND agent_id = ?`, [regA1, ids.foA1])).length, 1)
  const mem = (await rows(`SELECT * FROM chit_members WHERE id = ?`, [res.member_id]))[0]
  assert.equal(Number(mem.contributions_paid), 1000, 'the confirmed first contribution counts toward the member')
  assert.equal(mem.agent_id, ids.foA1); assert.equal(mem.scheme_id, scheme); assert.equal(mem.status, 'active'); assert.equal(mem.enrolled_branch_id, A)
  const user = (await rows(`SELECT * FROM app_users WHERE id = ?`, [reg.app_user_id]))[0]
  assert.equal(user.customer_id, res.customer_id); assert.deepEqual(JSON.parse(user.roles), ['customer', 'smartbuy'])
  assert.equal(Number(user.must_change_password), 1); assert.ok(user.temp_password_expires_at); assert.equal(user.member_no, noA1)
  assert.equal((await rows(`SELECT name, phone FROM customers WHERE id = ?`, [res.customer_id]))[0].name, 'Fake Customer One')

  // the two texts, read before the worker wipes them; the worker sends the login first, then the receipt
  const log = await rows(`SELECT event_key, body_enc FROM sms_log WHERE dedupe_key LIKE ?`, [`%reg:${regA1}`])
  assert.deepEqual(log.map(l => l.event_key).sort(), ['customer_invite', 'membership_receipt'])
  const invite = String(decryptSecret(log.find(l => l.event_key === 'customer_invite')!.body_enc))
  assert.ok(invite.includes(`User ID: ${noA1}`)); pwA1 = /password: (\S+)/.exec(invite)![1]; assert.ok(pwA1.length >= 8)
  sent.length = 0
  await processDue(q, { provider: fake })
  const mine = sent.filter(s => s.message.includes(noA1) || s.message.includes(String(reg.receipt_number)))
  assert.equal(mine.length, 2)
  assert.ok(mine[0].message.includes(`User ID: ${noA1}`), 'the login text goes first')
  assert.ok(mine[1].message.includes('first contribution Rs 1,000.00') && mine[1].message.includes(String(reg.receipt_number)) && mine[1].message.includes('M7 Scheme'), 'then the contribution receipt text')
  assert.ok(!mine[1].message.includes(pwA1), 'the receipt text never carries the password')
  // the password is nowhere at rest: not in the log after sending, not in the audit log, not in the row
  const everything = JSON.stringify([await rows(`SELECT * FROM sms_log`), await rows(`SELECT * FROM audit_logs WHERE action = 'smartbuy_member_registered'`), user])
  // the NIC is kept on the registration row for the POS admin (vc16) but never in a text or an audit entry
  assert.ok(!everything.includes(pwA1)); assert.ok(!everything.includes('199912345671'))
  assert.equal((await rows(`SELECT 1 FROM audit_logs WHERE action = 'smartbuy_member_registered'`)).length >= 1, true)
  // the customer signs in with the user id + temporary password and must choose a new one
  const login = await call('POST', '/auth/login', { body: { identifier: noA1, password: pwA1 } })
  assert.equal(login.status, 200, JSON.stringify(login.json)); assert.equal(login.json.user.must_change_password, true)
})

test('MR-04 a retry (same client_event_id, also two at once) returns the same registration and sends no second text', async () => {
  const b = body({ full_name: 'Fake Customer Two' })
  const [x, y] = await Promise.all([registerMember(company, ctxOf(ids.foA1), b).catch((e: any) => e), registerMember(company, ctxOf(ids.foA1), b).catch((e: any) => e)])
  const ok = [x, y].filter(r => r && !(r instanceof Error) && !('status' in r && (r as any).status))
  assert.ok(ok.length >= 1)
  const again = await registerMember(company, ctxOf(ids.foA1), b)
  assert.equal(again.created, false)
  assert.equal((await rows(`SELECT 1 FROM smartbuy_registrations WHERE client_event_id = ?`, [b.client_event_id])).length, 1)
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE dedupe_key LIKE ?`, [`%reg:${again.id}`])).length, 2, 'still exactly two texts')
  assert.equal((await rows(`SELECT 1 FROM chit_members WHERE customer_id = ?`, [again.customer_id])).length, 1)
  assert.equal((await rows(`SELECT 1 FROM chit_contributions WHERE member_id = ?`, [again.member_id])).length, 1, 'one first contribution, however many taps')
  assert.equal(Number((await rows(`SELECT contributions_paid FROM chit_members WHERE id = ?`, [again.member_id]))[0].contributions_paid), 1000, 'the member total is counted once, not once per tap')
})

test('MR-05 duplicates: the same person twice in a scheme and the same NIC twice are refused; an existing app account keeps its password', async () => {
  const b = body({ full_name: 'Fake Customer Three', phone: '0772000555', nic_number: '199912345672' })
  await registerMember(company, ctxOf(ids.foA1), b)
  const before = await counts()
  await assert.rejects(registerMember(company, ctxOf(ids.foA2), body({ phone: '0772000555' })), (e: any) => e.status === 409 && e.code === 'ALREADY_MEMBER')
  await assert.rejects(registerMember(company, ctxOf(ids.foA2), body({ nic_number: '199912345672' })), (e: any) => e.status === 409 && e.code === 'ALREADY_MEMBER')
  await assert.rejects(registerMember(company, ctxOf(ids.foA2), body({ nic_number: '123' })), (e: any) => e.status === 400)
  assert.deepEqual(await counts(), before)
  // a mobile that already has an app account: it gains the Smart Buy role, its password is NOT reset, no login text is sent
  const uid = randomUUID(); made.users.push(uid)
  await conn.query(`INSERT INTO app_users (id, phone, name, password_hash, must_change_password, roles, status, created_by_source) VALUES (?,?,?,?,0,?, 'active', 'test')`, [uid, '0772000556', 'Has Account', await hashPassword('Keep@1234'), JSON.stringify(['customer'])])
  // 1) without the agent's explicit confirmation nothing happens, and the refusal does not say whose account it is
  const beforeEx = await counts()
  const refused: any = await registerMember(company, ctxOf(ids.foA2), body({ phone: '0772000556', full_name: 'Someone Else' })).then(() => null, (e: any) => e)
  assert.ok(refused && refused.status === 409 && refused.code === 'ACCOUNT_EXISTS', 'unconfirmed -> 409 ACCOUNT_EXISTS')
  for (const leak of ['Has Account', '0772000556', 'customer']) assert.ok(!JSON.stringify({ m: refused.message, c: refused.code }).includes(leak), `refusal must not reveal ${leak}`)
  assert.deepEqual(await counts(), beforeEx, 'no customer, member, registration or sms was created')
  assert.deepEqual(JSON.parse((await rows(`SELECT roles FROM app_users WHERE id = ?`, [uid]))[0].roles), ['customer'], 'roles unchanged')
  await assert.rejects(registerMember(company, ctxOf(ids.foA2), body({ phone: '0772000556', confirm_existing_account: 'yes' as any })), (e: any) => e.status === 400)
  await assert.rejects(registerMember(company, ctxOf(ids.foA2), body({ phone: '0772000556', confirm_existing_account: false })), (e: any) => e.status === 409 && e.code === 'ACCOUNT_EXISTS')
  const http = await call('POST', '/agent/registrations', { token: tokens.foA2, body: body({ phone: '0772000556', full_name: 'Someone Else' }) })
  assert.equal(http.status, 409); assert.equal(http.json.error.code, 'ACCOUNT_EXISTS')
  assert.ok(!JSON.stringify(http.json).includes('Has Account'), 'HTTP refusal does not name the account')
  assert.deepEqual(await counts(), beforeEx)
  // 2) the agent confirms: only then the role is added
  const r = await registerMember(company, ctxOf(ids.foA2), body({ phone: '0772000556', full_name: 'Has Account', confirm_existing_account: true }))
  assert.equal(r.login_created, false); assert.equal(r.invite_sms, 'login_exists'); assert.equal(r.receipt_sms, 'queued')
  const u = (await rows(`SELECT roles, password_hash FROM app_users WHERE id = ?`, [uid]))[0]
  assert.deepEqual(JSON.parse(u.roles).sort(), ['customer', 'smartbuy'])
  assert.equal((await call('POST', '/auth/login', { body: { identifier: '0772000556', password: 'Keep@1234' } })).status, 200)
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'customer_invite' AND dedupe_key LIKE ?`, [`%reg:${r.id}`])).length, 0)
})

test('MR-06 receipt content: company, branch, receipt no, customer, user id, scheme, fee, collecting agent; no password; only the agent who made it can fetch it', async () => {
  const dto = await ownReceipt(company, ctxOf(ids.foA1), regA1)
  assert.equal(dto.company_name, 'Test Shop'); assert.equal(dto.branch_name, 'Colombo Main'); assert.equal(dto.customer_name, 'Fake Customer One')
  assert.equal(dto.member_no, noA1); assert.equal(dto.scheme_name, 'M7 Scheme'); assert.equal(dto.fee_amount, 1000); assert.equal(dto.cycle_no, 1); assert.equal(dto.frequency, 'monthly')
  assert.equal(dto.agent_name, 'Test Officer A1'); assert.equal(dto.collected_by, 'Test Officer A1'); assert.match(dto.receipt_number, /^MF-\d{5}$/); assert.ok(dto.issued_at)
  assert.ok(!JSON.stringify(dto).includes(pwA1))
  const http = await call('GET', `/agent/registrations/${regA1}/receipt`, { token: tokens.foA1 })
  assert.equal(http.status, 200); assert.ok(http.json.company_name); assert.deepEqual({ ...http.json, company_name: dto.company_name }, JSON.parse(JSON.stringify(dto)))
  assert.equal((await call('GET', `/agent/registrations/${regA1}/receipt`, { token: tokens.foA2 })).status, 404, "another agent's registration is not there")
  assert.equal((await call('GET', `/agent/registrations/${regA1}/receipt`)).status, 401)
  const mine = await call('GET', '/agent/registrations', { token: tokens.foA1 })
  assert.equal(mine.status, 200); assert.ok(mine.json.items.every((x: any) => x.full_name.startsWith('Fake Customer') || x.full_name === 'Test Customer'))
  assert.equal((await call('GET', '/agent/registrations', { token: tokens.foA2 })).json.items.some((x: any) => x.id === regA1), false)
})

test('MR-07 dashboards: onboarded count and fees per agent, scope-enforced (office all, manager own team, officer self, POS branch scope), notes shown, no Kandy leak', async () => {
  await registerMember(company, ctxOf(ids.foA2), body({ full_name: 'Fake Customer A2', notes: 'A2 note' }))
  await registerMember(company, ctxOf(ids.foK), body({ full_name: 'Fake Customer K', notes: 'KANDY-ONLY-NOTE' }))
  const range = resolveRange({ range: 'today' })
  // the report numbers
  const rep = await buildReport(company, { kind: 'all' }, range, 'staff')
  const row = (id: string) => rep.staff.find(s => s.staff_id === id)!
  const a1 = (await rows(`SELECT COUNT(*) n, SUM(fee_amount) v FROM smartbuy_registrations WHERE agent_id = ?`, [ids.foA1]))[0]
  assert.equal(row(ids.foA1).sb_registered, Number(a1.n)); assert.equal(row(ids.foA1).sb_fees, Number(a1.v)); assert.ok(row(ids.foA1).sb_registered >= 3)
  assert.equal(row(ids.foA2).sb_registered >= 2, true); assert.equal(row(ids.foK).sb_registered, 1); assert.equal(row(ids.foK).sb_fees, 1000)
  assert.equal(rep.totals.sb_registered, rep.staff.reduce((s, r) => s + r.sb_registered, 0)); assert.equal(rep.totals.sb_fees, rep.staff.reduce((s, r) => s + r.sb_fees, 0))
  assert.equal(row(ids.foA1).achieved, Number(a1.v), 'the first contribution is confirmed at registration, so it counts as money collected (contributions actually collected, sales-force rule 6); the registration itself stays a separate count')
  // the lists
  const names = (r: any) => r.json.items.map((x: any) => x.customer_name)
  const dir = await call('GET', '/staff/registrations?range=today', { token: tokens.dir })
  assert.equal(dir.status, 200); assert.ok(names(dir).includes('Fake Customer K') && names(dir).includes('Fake Customer A2'), 'office staff see everyone')
  assert.ok(dir.json.items.find((x: any) => x.customer_name === 'Fake Customer K').notes === 'KANDY-ONLY-NOTE')
  const mgr = await call('GET', '/staff/registrations?range=today', { token: tokens.bmA })
  assert.equal(mgr.status, 200); assert.ok(names(mgr).includes('Fake Customer A2') && names(mgr).includes('Fake Customer One'))
  assert.ok(!JSON.stringify(mgr.json).includes('Fake Customer K') && !JSON.stringify(mgr.json).includes('KANDY-ONLY-NOTE'), 'a Colombo manager never sees Kandy')
  const fo = await call('GET', '/staff/registrations?range=today', { token: tokens.foA2 })
  assert.equal(fo.status, 200); assert.deepEqual([...new Set(fo.json.items.map((x: any) => x.agent_id))], [ids.foA2], 'a field officer sees only their own')
  assert.ok(mgr.json.items.every((x: any) => /^\d{3}\*+\d{3}$|\*/.test(String(x.phone_masked))), 'numbers are masked')
  // forged parameters change nothing
  const forged = await call('GET', `/staff/registrations?range=today&scope_branch_id=${K}&agent_id=${ids.foK}&staff_id=${ids.foK}`, { token: tokens.foA2 })
  assert.ok(!JSON.stringify(forged.json).includes('Fake Customer K'))
  // POS (company key): all, or one branch for a branch admin
  const posAll = await call('GET', '/admin/staff/registrations?range=today', { pos: true })
  assert.equal(posAll.status, 200); assert.ok(names(posAll).includes('Fake Customer K') && names(posAll).includes('Fake Customer One'))
  const posA = await call('GET', `/admin/staff/registrations?range=today&scope_branch_id=${A}`, { pos: true })
  assert.ok(names(posA).includes('Fake Customer One') && !names(posA).includes('Fake Customer K'))
  const posK = await call('GET', `/admin/staff/registrations?range=today&scope_branch_id=${K}`, { pos: true })
  assert.deepEqual(names(posK), ['Fake Customer K'])
  const repA = await call('GET', `/admin/staff/report?range=today&scope_branch_id=${A}`, { pos: true })
  assert.ok(!repA.json.staff.some((s: any) => s.staff_id === ids.foK)); assert.equal(repA.json.totals.sb_registered, repA.json.staff.reduce((s: number, r: any) => s + r.sb_registered, 0))
  // a past range excludes them
  const old = await call('GET', '/admin/staff/registrations?range=custom&from=2020-01-01&to=2020-01-31', { pos: true })
  assert.deepEqual(old.json.items, [])
  // keys: no token / wrong app key / POS key on an app route / bad POS key
  assert.equal((await call('GET', '/staff/registrations')).status, 401)
  assert.equal((await call('GET', '/staff/registrations', { token: tokens.dir, appKey: 'wrong' })).status, 401)
  assert.equal((await call('GET', '/staff/registrations', { pos: true })).status, 401)
  assert.equal((await call('GET', '/admin/staff/registrations', { appKey: 'x' })).status, 401)
})

test('MR-08 nothing to collect, no gate: a scheme whose first contribution is 0 needs no tick and sends no receipt text; the login text still goes', async () => {
  const r = await registerMember(company, ctxOf(ids.foA1), body({ scheme_id: schemeFree, payment_collected: false, fee_amount: 0, full_name: 'Fake Customer Free' }))
  assert.equal(r.created, true); assert.equal(r.receipt_sms, 'no_fee'); assert.equal(r.invite_sms, 'queued')
  const reg = (await rows(`SELECT fee_amount, payment_collected, collected_by_agent_id, contribution_id FROM smartbuy_registrations WHERE id = ?`, [r.id]))[0]
  assert.equal(Number(reg.fee_amount), 0); assert.equal(Number(reg.payment_collected), 0); assert.equal(reg.collected_by_agent_id, null); assert.equal(reg.contribution_id, null)
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'membership_receipt' AND dedupe_key LIKE ?`, [`%reg:${r.id}`])).length, 0)
  assert.equal((await rows(`SELECT 1 FROM chit_contributions WHERE member_id = ?`, [r.member_id])).length, 0)
  // the receipt still names the registering agent although nobody collected cash (it was blank before)
  assert.ok(r.receipt!.agent_name); assert.ok(r.receipt!.agent_code); assert.equal(r.receipt!.fee_amount, 0)
})
// ---- the First payment bill flow: Confirm checks (creates nothing), completing the bill registers ----
const allRows = async () => ({ ...(await counts()),
  contributions: (await rows(`SELECT COUNT(*) n FROM chit_contributions`))[0].n as number, collections: (await rows(`SELECT COUNT(*) n FROM app_collections`))[0].n as number,
  receipts: (await rows(`SELECT COUNT(*) n FROM smartbuy_registrations WHERE receipt_number IS NOT NULL`))[0].n as number })

test('MR-09 Confirm opens the First payment bill and creates NOTHING; the bill shows the scheme, cycle 1 and the scheme amount', async () => {
  const before = await allRows()
  const b = body({ scheme_id: scheme2, fee_amount: 2000, full_name: 'Fake Bill Customer' })
  const { payment_collected: _omit, ...check } = b as any
  const pv = await previewRegistration(company, ctxOf(ids.foA1), check)
  assert.equal(pv.preview, true); assert.equal(pv.cycle_no, 1); assert.equal(pv.amount, 2000); assert.equal(pv.scheme_id, scheme2); assert.ok(pv.scheme_name)
  assert.equal(pv.customer_name, 'Fake Bill Customer'); assert.ok(pv.agent_code); assert.equal(pv.already_completed, false)
  assert.deepEqual(await allRows(), before, 'no customer, member, login, registration, contribution, receipt number or text')
  // the same over HTTP, agents only, no payment flag needed
  const http = await call('POST', '/agent/registrations/check', { token: tokens.foA1, body: check })
  assert.equal(http.status, 200, JSON.stringify(http.json)); assert.equal(http.json.amount, 2000); assert.equal(http.json.cycle_no, 1)
  await assert.rejects(previewRegistration(company, { ...ctxOf(ids.foA1), agentId: null } as AppUserCtx, check), (e: any) => e.status === 403) // not an agent
  assert.equal((await call('POST', '/agent/registrations/check', { body: check })).status, 401)
  assert.deepEqual(await allRows(), before)
  // the bill is checked like the registration: stale amount, unknown scheme, unknown fields and a wrong NIC are refused, still nothing created
  await assert.rejects(previewRegistration(company, ctxOf(ids.foA1), { ...check, fee_amount: 1000 }), (e: any) => e.status === 409 && e.code === 'FEE_CHANGED')
  await assert.rejects(previewRegistration(company, ctxOf(ids.foA1), { ...check, scheme_id: randomUUID() }), (e: any) => e.status === 404)
  await assert.rejects(previewRegistration(company, ctxOf(ids.foA1), { ...check, nic_number: '123' }), (e: any) => e.status === 400)
  await assert.rejects(previewRegistration(company, ctxOf(ids.foA1), { ...check, role: 'admin' }), (e: any) => e.status === 400)
  assert.deepEqual(await allRows(), before)
})

test('MR-10 nothing exists until the bill is completed; completing it creates everything once: member, login, cycle 1 APPROVED, two texts; a retry repeats nothing', async () => {
  const b = body({ scheme_id: scheme2, fee_amount: 2000, full_name: 'Fake Bill Two', phone: `0773${String(Date.now()).slice(-6)}` }) as any
  const { payment_collected: _o, ...check } = b
  const before = await allRows()
  // the agent opens the bill, then abandons it (even several times): no abandoned member
  await previewRegistration(company, ctxOf(ids.foA1), check); await previewRegistration(company, ctxOf(ids.foA1), check)
  assert.deepEqual(await allRows(), before, 'an abandoned bill leaves nothing behind')
  // completing the bill without the payment confirmation is refused by the server, still nothing
  await assert.rejects(registerMember(company, ctxOf(ids.foA1), { ...check }), (e: any) => e.status === 400 && e.code === 'PAYMENT_NOT_COLLECTED')
  assert.deepEqual(await allRows(), before)
  // complete the bill: one transaction
  const done = await registerMember(company, ctxOf(ids.foA1), { ...check, payment_collected: true })
  const after = await allRows()
  assert.equal(done.created, true); assert.equal(after.customers, before.customers + 1); assert.equal(after.members, before.members + 1); assert.equal(after.users, before.users + 1)
  assert.equal(after.regs, before.regs + 1); assert.equal(after.contributions, before.contributions + 1); assert.equal(after.collections, before.collections + 1); assert.equal(after.sms, before.sms + 2)
  const c = (await rows(`SELECT * FROM chit_contributions WHERE id = ?`, [done.id]))[0]
  assert.equal(c.status, 'approved'); assert.equal(Number(c.cycle_no), 1); assert.equal(Number(c.amount), 2000)
  assert.equal(Number((await rows(`SELECT contributions_paid FROM chit_members WHERE id = ?`, [done.member_id]))[0].contributions_paid), 2000)
  const sms = await rows(`SELECT event_key FROM sms_log WHERE dedupe_key LIKE ?`, [`%reg:${done.id}`]) // the log keeps no send sequence (uuid ids); the code awaits the login text before the receipt text
  assert.deepEqual(sms.map(r => r.event_key).sort(), ['customer_invite', 'membership_receipt'], 'the login text and the bill / receipt text, once each')
  // the bill is printable / shareable: the receipt is the one the app prints on the Bluetooth thermal printer and shares as a PDF
  assert.equal(done.receipt!.fee_amount, 2000); assert.equal(done.receipt!.cycle_no, 1); assert.match(done.receipt!.receipt_number, /^MF-\d{5}$/)
  // retry of the same completion (dropped connection / double tap): same registration, no second row or text
  const again = await registerMember(company, ctxOf(ids.foA1), { ...check, payment_collected: true })
  assert.equal(again.created, false); assert.equal(again.id, done.id)
  assert.deepEqual(await allRows(), after, 'a retry creates and sends nothing more')
  // opening the bill again for a finished attempt says so
  assert.equal((await previewRegistration(company, ctxOf(ids.foA1), check)).already_completed, true)
})

test('MR-11 the existing-number confirmation happens at Confirm, before the bill; the check never touches the account', async () => {
  const PH11 = `0774${String(Date.now()).slice(-6)}`
  const uid = randomUUID(); made.users.push(uid)
  await conn.query(`INSERT INTO app_users (id, phone, name, password_hash, must_change_password, roles, status, created_by_source) VALUES (?,?,?,?,0,?, 'active', 'test')`, [uid, PH11, 'Has Account', await hashPassword('Keep@1234'), JSON.stringify(['customer'])])
  const b = body({ scheme_id: scheme2, fee_amount: 2000, phone: PH11 }) as any
  const { payment_collected: _o, ...check } = b
  const before = await allRows()
  const refused: any = await previewRegistration(company, ctxOf(ids.foA1), check).then(() => null, (e: any) => e)
  assert.ok(refused && refused.status === 409 && refused.code === 'ACCOUNT_EXISTS')
  for (const leak of ['Has Account', PH11]) assert.ok(!JSON.stringify({ m: refused.message }).includes(leak))
  const ok = await previewRegistration(company, ctxOf(ids.foA1), { ...check, confirm_existing_account: true })
  assert.equal(ok.preview, true)
  assert.deepEqual(await allRows(), before, 'confirming only opens the bill')
  assert.deepEqual(JSON.parse((await rows(`SELECT roles FROM app_users WHERE id = ?`, [uid]))[0].roles), ['customer'], 'roles unchanged until the bill is completed')
  const done = await registerMember(company, ctxOf(ids.foA1), { ...check, confirm_existing_account: true, payment_collected: true })
  assert.equal(done.login_created, false); assert.deepEqual(JSON.parse((await rows(`SELECT roles FROM app_users WHERE id = ?`, [uid]))[0].roles).sort(), ['customer', 'smartbuy'])
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'customer_invite' AND dedupe_key LIKE ?`, [`%reg:${done.id}`])).length, 0, 'no login text for an existing account')
})

test('MR-12 the login text is the default; only when it was NOT queued does the agent get the one-time credentials for the WhatsApp fallback (never on a replay)', async () => {
  const queued = await registerMember(company, ctxOf(ids.foA1), body({ scheme_id: schemeFree, payment_collected: false, fee_amount: 0, full_name: 'Fake Customer Sms On' }))
  assert.equal(queued.invite_sms, 'queued'); assert.ok(!queued.login_fallback, 'SMS queued: no password in the reply')
  await saveSettings(q, { enabled: false }, 'test')
  try {
    const offBody = body({ scheme_id: schemeFree, payment_collected: false, fee_amount: 0, full_name: 'Fake Customer Sms Off' })
    const off = await registerMember(company, ctxOf(ids.foA1), offBody)
    assert.equal(off.login_created, true); assert.equal(off.invite_sms, 'gateway_off')
    assert.ok(off.login_fallback); assert.equal(off.login_fallback!.user_id, off.member_no); assert.ok(off.login_fallback!.temp_password.length >= 8)
    // the credentials really work and force a change at first login
    const u = (await rows(`SELECT must_change_password, password_hash FROM app_users WHERE member_no = ?`, [off.member_no]))[0]
    assert.equal(Number(u.must_change_password), 1)
    assert.ok(await verifyPassword(off.login_fallback!.temp_password, String(u.password_hash)))
    // never written to the audit trail or the sms log
    for (const t of ['audit_logs', 'sms_log']) {
      const dump = JSON.stringify(await rows(`SELECT * FROM ${t}`))
      assert.ok(!dump.includes(off.login_fallback!.temp_password), `${t} must not contain the password`)
    }
    // a replay of the same registration never returns it again
    const again = await registerMember(company, ctxOf(ids.foA1), offBody)
    assert.equal(again.invite_sms, 'replay'); assert.ok(!again.login_fallback, 'a replay never returns the password')
  } finally {
    await saveSettings(q, { enabled: true }, 'test')
  }
})
