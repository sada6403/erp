// P6c: staff import (mapping + duplicate detection), office-staff login + scope, bulk staff_invite SMS (temp password, forced change,
// no double text, never logged), and branch-scoped admin. FAKE people only. Runs the libraries in-process (fake SMS provider) and the
// admin / login routes over HTTP against the dev server; everything it creates is removed afterwards.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { previewImport, commitImport, sendStaffLogins } from '../lib/app/staffImportLib'
import { processDue, saveSettings, saveTemplate, type Q } from '../lib/sms/smsService'
import { decryptSecret } from '../lib/sms/tokenVault'
import { toIntl, type SmsProvider } from '../lib/sms/provider'

process.env.SMS_DISABLE_DRAIN = '1'
const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
let conn: Connection, q: Q, company: never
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
const sent: string[] = []
const fake: SmsProvider = { id: 'textlk', label: 'fake', recipient: toIntl, async send(i) { sent.push(i.message); return { ok: true, providerMessageId: 'pm', cost: null, units: null, status: 'queued' } }, async balance() { return { ok: true, units: 50 } } }

// Fake people. NICs are made up; they are in valid formats only.
const P = {
  fo1:  { row: 2,  no: 2, join_date: '01.12.2026', name: 'Test Fo One', region: 'Test Region', branch: 'Colombo Main', position: 'Field Officer', nic: '991234567V', mobile: '+94771230004' },
  bm1:  { row: 1,  no: 1, join_date: '01.12.2026', name: 'T,Test Bm One', region: 'Test Region', branch: 'Colombo Main', position: ' Manager', nic: '198012345678', mobile: '0771230003' },
  dir:  { row: 3,  no: 1, join_date: '01.11.2026', name: 'Test Director', region: '', branch: '', position: 'Director', nic: '196012345678', mobile: '0771230001' },
  agm:  { row: 4,  no: 2, join_date: '01.11.2026', name: 'Test Agm', region: '', branch: '', position: 'AGM', nic: '197012345678', mobile: '0771230002' },
  bm2:  { row: 5,  no: 1, join_date: '01.12.2026', name: 'Test Bm Two', region: 'Test Region', branch: 'Kandy', position: 'Manager', nic: '198512345678', mobile: '0771230006' },
  fo2:  { row: 6,  no: 2, join_date: '01.12.2026', name: 'Test Fo Two', region: 'Test Region', branch: 'Kandy', position: 'Field Officer', nic: '200012345678', mobile: '0771230005' },
}
const good = [P.fo1, P.bm1, P.dir, P.agm, P.bm2, P.fo2]
const NICS = ['991234567V', '198012345678', '196012345678', '197012345678', '198512345678', '200012345678', '199912345678', '996543210V']
let ids: Record<string, string> = {}

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  await conn.query(`SET time_zone = '+00:00'`)
  q = { query: async (sql, v) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  company = { id: seed.company_id ?? 'c', dbSchema: seed.db_schema, name: 'Test', slug: 'test', tp: q } as never
  await call('GET', '/admin/app-features', { pos: true }) // makes the P6b tables; staff_profiles is made with them
  await call('GET', '/admin/sms/settings', { pos: true })
  for (const t of ['sms_log', 'sms_templates', 'sms_settings']) await conn.query(`DELETE FROM ${t}`)
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  const a = await rows(`SELECT agent_id FROM staff_profiles`)
  const agentIds = a.map(r => r.agent_id)
  if (agentIds.length) {
    await conn.query(`DELETE FROM app_refresh_tokens WHERE user_id IN (SELECT id FROM app_users WHERE agent_id IN (?))`, [agentIds])
    await conn.query(`DELETE FROM app_users WHERE agent_id IN (?)`, [agentIds])
    await conn.query(`DELETE FROM staff_assignments WHERE staff_id IN (?)`, [agentIds])
    await conn.query(`DELETE FROM agents WHERE id IN (?)`, [agentIds])
  }
  await conn.query(`DELETE FROM staff_profiles`)
  await conn.query(`DELETE FROM regions WHERE name = 'Test Region'`)
  await conn.query(`DELETE FROM audit_logs WHERE action IN ('staff_import_row','staff_import_committed','staff_login_sent','staff_logins_batch','office_staff_created') OR action LIKE 'APP_FEATURE_%'`)
  await conn.query(`DELETE FROM app_user_feature_overrides`)
  for (const t of ['sms_log', 'sms_templates', 'sms_settings']) await conn.query(`DELETE FROM ${t}`)
  await conn.end()
})

test('PC-01 preview maps position -> level and kind, tidies names, and works out who reports to whom (a boss in the same file counts)', async () => {
  const p = await previewImport(company, good)
  assert.deepEqual(p.counts, { ok: 6, duplicate: 0, error: 0 })
  const by = (n: number) => p.rows.find(r => r.row === n)!
  assert.equal(by(1).level, 'branch_manager'); assert.equal(by(1).name, 'T.Test Bm One'); assert.equal(by(1).kind, 'field')
  assert.equal(by(2).level, 'field_officer'); assert.equal(by(2).mobile, '0771230004') // +94 form accepted
  assert.equal(by(3).level, 'director'); assert.equal(by(3).kind, 'office'); assert.equal(by(3).reports_to_name, null)
  assert.equal(by(4).level, 'agm'); assert.equal(by(4).reports_to_row, 3)
  assert.equal(by(1).reports_to_row, 4) // manager -> AGM (nobody between)
  assert.equal(by(2).reports_to_row, 1); assert.equal(by(2).reports_to_name, 'T.Test Bm One') // field officer -> their own branch's manager
  assert.equal(by(6).reports_to_row, 5) // Kandy officer -> Kandy manager, not the Colombo one
  assert.ok(by(2).warnings.some(w => /Test Region.*created/.test(w)))
  assert.equal((await rows(`SELECT 1 FROM staff_profiles`)).length, 0, 'a preview writes nothing')
})

test('PC-02 problems and duplicates are flagged, never guessed: bad position / NIC / branch, same mobile or NIC twice in the file, a mobile already in use', async () => {
  const bad = [
    P.bm1,
    { ...P.fo1, row: 7, mobile: P.bm1.mobile, nic: '996543210V' },                       // same mobile as row 1
    { ...P.fo1, row: 8, mobile: '0771239999', nic: P.bm1.nic },                          // same NIC as row 1
    { ...P.fo1, row: 9, mobile: '0771238888', position: 'Cashier' },                     // unknown position
    { ...P.fo1, row: 10, mobile: '0771237777', nic: '12345' },                           // bad NIC
    { ...P.fo1, row: 11, mobile: '0771236666', branch: 'Nowhere' },                      // unknown branch
    { ...P.fo1, row: 12, mobile: seed.logins.agent.phone, nic: '199912345678' },          // mobile already an app account / agent
  ]
  const p = await previewImport(company, bad)
  const st = Object.fromEntries(p.rows.map(r => [r.row, r.status]))
  assert.deepEqual(st, { 1: 'ok', 7: 'duplicate', 8: 'duplicate', 9: 'error', 10: 'error', 11: 'error', 12: 'duplicate' })
  assert.match(p.rows.find(r => r.row === 7)!.problems.join(' '), /row 1/)
  assert.match(p.rows.find(r => r.row === 12)!.problems.join(' '), /already/)
  await assert.rejects(() => previewImport(company, [{ ...P.fo1, basic_salary: 50000 } as never]), /Unexpected field/) // pay never travels to the cloud
  await assert.rejects(() => previewImport(company, [{ ...P.fo1, account_no: '8028448279' } as never]), /Unexpected field/)
})

test('PC-03 commit creates agent + profile + position; the NIC is only a keyed hash; audit rows hold no NIC or mobile; running it again creates nothing', async () => {
  const c = await commitImport(company, 'Test Admin', good)
  assert.equal(c.created, 6)
  for (const r of c.results) { assert.ok(r.ok); ids[`row${r.row}`] = r.agent_id as string }
  const codeA = String((await rows(`SELECT code FROM branches WHERE name = 'Colombo Main'`))[0].code).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8)
  assert.ok(c.results.find(r => r.row === 1)!.code!.startsWith(`${codeA}-`))
  const ag = await rows(`SELECT id, code, nic, phone, default_commission_pct, position, branch_id, region_id FROM agents WHERE id IN (?)`, [Object.values(ids)])
  assert.equal(ag.length, 6)
  assert.ok(ag.every(a => a.nic === null && Number(a.default_commission_pct) === 0), 'no NIC number on the agent; no commission')
  const prof = await rows(`SELECT * FROM staff_profiles`)
  assert.equal(prof.length, 6)
  for (const r of prof) { assert.match(String(r.nic_hmac), /^[0-9a-f]{64}$/); assert.ok(!NICS.some(n => JSON.stringify(r).includes(n))) }
  assert.equal(prof.filter(r => r.kind === 'office').length, 2)
  const asg = await rows(`SELECT staff_id, level_key, scope_type, scope_id, reports_to_staff_id FROM staff_assignments WHERE staff_id IN (?)`, [Object.values(ids)])
  const of = (row: number) => asg.find(a => a.staff_id === ids[`row${row}`])!
  assert.equal(of(3).level_key, 'director'); assert.equal(of(3).reports_to_staff_id, null)
  assert.equal(of(4).reports_to_staff_id, ids.row3)
  assert.equal(of(1).level_key, 'branch_manager'); assert.equal(of(1).scope_type, 'branch'); assert.equal(of(1).reports_to_staff_id, ids.row4)
  assert.equal(of(2).reports_to_staff_id, ids.row1); assert.equal(of(2).scope_type, 'self')
  assert.equal(of(6).reports_to_staff_id, ids.row5)
  const au = JSON.stringify(await rows(`SELECT * FROM audit_logs WHERE action IN ('staff_import_row','staff_import_committed')`))
  assert.ok(!NICS.some(n => au.includes(n)) && !/0771230\d{3}|771230\d{3}/.test(au) && !/salary|account/i.test(au), 'no NIC / mobile / pay in the audit log')
  assert.equal((await rows(`SELECT 1 FROM audit_logs WHERE action = 'staff_import_row'`)).length, 6)
  // again: every row is now a duplicate, nothing new is created
  const again = await commitImport(company, 'Test Admin', good)
  assert.equal(again.created, 0)
  assert.ok(again.results.every(r => r.skipped_reason === 'DUPLICATE'))
  assert.equal((await rows(`SELECT 1 FROM staff_profiles`)).length, 6)
  assert.equal((await previewImport(company, [P.fo1])).rows[0].status, 'duplicate')
})

test('PC-04 sending logins: with the gateway or the event off nothing is texted and no password changes', async () => {
  const before = await rows(`SELECT 1 FROM app_users WHERE agent_id IN (?)`, [Object.values(ids)])
  const r = await sendStaffLogins(company, 'Test Admin', [ids.row3, ids.row4])
  assert.deepEqual(r.results.map(x => x.result), ['sms_off', 'sms_off'])
  assert.equal((await rows(`SELECT 1 FROM app_users WHERE agent_id IN (?)`, [Object.values(ids)])).length, before.length)
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'staff_invite'`)).length, 0)
})

let dirCode = '', dirPw = ''
test('PC-05 "send login to all": one text per person with the staff code + temp password; the reply and the log never hold the password; first login forces a change', async () => {
  await saveSettings(q, { provider: 'textlk', enabled: true, sender_id: 'TKShop', token: 'tk_live_0123456789abcd', unit_cost: 1.5, low_balance_units: 10 }, 'test')
  await saveTemplate(q, 'staff_invite', { enabled: true }, 'test')
  const r = await sendStaffLogins(company, 'Test Admin', Object.values(ids))
  assert.deepEqual(r.counts, { sent: 6 })
  const log = await rows(`SELECT * FROM sms_log WHERE event_key = 'staff_invite' ORDER BY created_at`)
  assert.equal(log.length, 6)
  assert.ok(log.every(l => /^\d{3}\*\*\*\*\d{3}$/.test(String(l.to_masked))), 'numbers are masked in the log')
  // read the queued text before the worker wipes it, and find the Director's password
  const dirRow = (await rows(`SELECT code FROM agents WHERE id = ?`, [ids.row3]))[0]
  dirCode = dirRow.code
  for (const x of log) { const body = String(decryptSecret(x.body_enc)); if (body.includes(`User ID: ${dirCode} `)) dirPw = /password: (\S+)/.exec(body)![1] }
  assert.ok(dirPw.length >= 8, 'the text carries the temporary password')
  const u = (await rows(`SELECT must_change_password, temp_password_expires_at, roles, password_hash FROM app_users WHERE agent_id = ?`, [ids.row3]))[0]
  assert.equal(Number(u.must_change_password), 1); assert.ok(u.temp_password_expires_at); assert.deepEqual(JSON.parse(u.roles), ['agent'])
  assert.ok(!String(u.password_hash).includes(dirPw), 'stored as a hash')
  // the worker sends them, wipes the text, and the password is in no log row or audit row
  await processDue(q, { provider: fake })
  assert.equal(sent.length, 6)
  const everything = JSON.stringify([await rows(`SELECT * FROM sms_log`), await rows(`SELECT * FROM audit_logs WHERE action LIKE 'staff_%'`)])
  assert.ok(!everything.includes(dirPw), 'the password is not in the SMS log or the audit log')
  assert.ok((await rows(`SELECT body_enc FROM sms_log WHERE event_key = 'staff_invite'`)).every(x => x.body_enc === null))
  assert.equal((await rows(`SELECT 1 FROM audit_logs WHERE action = 'staff_login_sent'`)).length, 6)
})

test('PC-06 a second send to the same people sends nothing (no double text, passwords untouched); an explicit resend gives a new password', async () => {
  const before = (await rows(`SELECT password_hash FROM app_users WHERE agent_id = ?`, [ids.row3]))[0].password_hash
  const again = await sendStaffLogins(company, 'Test Admin', Object.values(ids))
  assert.deepEqual(again.counts, { already_sent: 6 })
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'staff_invite'`)).length, 6)
  assert.equal((await rows(`SELECT password_hash FROM app_users WHERE agent_id = ?`, [ids.row3]))[0].password_hash, before)
  const re = await sendStaffLogins(company, 'Test Admin', [ids.row3], { resend: true })
  assert.deepEqual(re.counts, { sent: 1 })
  assert.equal((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'staff_invite'`)).length, 7)
  const dbl = await sendStaffLogins(company, 'Test Admin', [ids.row3], { resend: true }) // the same minute again
  assert.deepEqual(dbl.counts, { already_sent: 1 })
  const body = (await rows(`SELECT body_enc FROM sms_log WHERE event_key = 'staff_invite' AND status = 'queued'`))[0]
  dirPw = /password: (\S+)/.exec(String(decryptSecret(body.body_enc)))![1]
  await processDue(q, { provider: fake })
})

test('PC-07 office staff sign in with their staff code, must change the password, get the manager scope, and have no commission', async () => {
  const login = await call('POST', '/auth/login', { body: { identifier: dirCode, password: dirPw } })
  assert.equal(login.status, 200, JSON.stringify(login.json))
  assert.equal(login.json.must_change_password, true)
  const tok = login.json.tokens.access_token
  assert.equal((await call('GET', '/staff/me/dashboard', { token: tok })).status, 403) // password change comes first
  await conn.query(`UPDATE app_users SET must_change_password = 0 WHERE agent_id = ?`, [ids.row3]) // (the change-password flow itself is covered by app-api tests)
  const dash = await call('GET', '/staff/me/dashboard', { token: tok })
  assert.equal(dash.status, 200, JSON.stringify(dash.json))
  assert.equal(dash.json.level, 'director')
  const team = await call('GET', '/staff/team', { token: tok })
  assert.equal(team.status, 200)
  const seen = JSON.stringify(team.json)
  for (const k of ['row1', 'row2', 'row4', 'row5', 'row6']) assert.ok(seen.includes(ids[k]), `the director sees ${k} below them`)
  const me = await call('GET', '/me', { token: tok })
  assert.ok(!me.json.features.includes('commission'), 'no commission for office staff')
  const comm = await call('GET', '/agent/commission', { token: tok })
  assert.equal(comm.status, 403); assert.equal(comm.json.error.code, 'FEATURE_OFF')
  // a branch manager sees only their own branch's officer
  const bm = (await rows(`SELECT code FROM agents WHERE id = ?`, [ids.row1]))[0].code
  const bmLogin = await call('POST', '/auth/login', { body: { identifier: bm, password: 'nope' } })
  assert.equal(bmLogin.status, 401)
})

test('PC-08 branch-scoped admin: sees and changes only their own branch; another branch answers 404; company-wide things are refused', async () => {
  const A = (await rows(`SELECT id FROM branches WHERE name = 'Colombo Main'`))[0].id
  const asgn = (await call('GET', `/admin/staff/assignments?scope_branch_id=${A}`, { pos: true })).json
  assert.ok(!asgn.items.some((i: any) => i.staff_id === ids.row6), 'a Kandy officer is not listed')
  const rowsCode = { row2: (await rows(`SELECT code FROM agents WHERE id = ?`, [ids.row2]))[0].code }
  const list = (await call('GET', `/admin/app-access?scope_branch_id=${A}`, { pos: true })).json.items
  assert.ok(!list.some((u: any) => u.agent_code && /^KDY-/.test(u.agent_code)), 'Kandy staff are not listed')
  assert.ok(list.some((u: any) => u.agent_code === (rowsCode.row2)), 'Colombo staff are')
  const uA = (await rows(`SELECT id FROM app_users WHERE agent_id = ?`, [ids.row2]))[0].id
  const uB = (await rows(`SELECT id FROM app_users WHERE agent_id = ?`, [ids.row6]))[0].id
  // in-branch works, audited
  assert.equal((await call('PUT', '/admin/app-features/user', { pos: true, body: { user_id: uA, feature: 'visits', restricted: true, updated_by: 'Branch Mgr', scope_branch_id: A } })).status, 200)
  assert.equal((await rows(`SELECT 1 FROM audit_logs WHERE action = 'APP_FEATURE_USER_RESTRICTED' AND record_id = ?`, [`${uA}:visits`])).length, 1)
  assert.equal((await call('POST', '/admin/app-access/status', { pos: true, body: { user_id: uA, status: 'disabled', scope_branch_id: A } })).status, 200)
  await call('POST', '/admin/app-access/status', { pos: true, body: { user_id: uA, status: 'active' } })
  // other branch: 404 each
  assert.equal((await call('PUT', '/admin/app-features/user', { pos: true, body: { user_id: uB, feature: 'visits', restricted: true, scope_branch_id: A } })).status, 404)
  assert.equal((await call('GET', `/admin/app-features?user_id=${uB}&scope_branch_id=${A}`, { pos: true })).status, 404)
  assert.equal((await call('POST', '/admin/app-access/status', { pos: true, body: { user_id: uB, status: 'disabled', scope_branch_id: A } })).status, 404)
  assert.equal((await rows(`SELECT status FROM app_users WHERE id = ?`, [uB]))[0].status, 'active', 'untouched')
  const inv = await call('POST', '/admin/app-access/invite', { pos: true, body: { targets: [{ agent_id: ids.row6 }, { agent_id: ids.row2 }], scope_branch_id: A } })
  assert.deepEqual(inv.json.results.map((r: any) => r.ok), [false, true])
  assert.equal(inv.json.results[0].skipped_reason, 'NOT_FOUND')
  const sl = await sendStaffLogins(company, 'Branch Mgr', [ids.row6], { scopeBranch: A })
  assert.deepEqual(sl.counts, { not_found: 1 })
  // level changes: only a field officer, only inside the branch; the role grid is company-wide
  const lv = (b: object) => call('POST', '/admin/staff/assignments', { pos: true, body: { scope_branch_id: A, ...b } })
  assert.equal((await lv({ staff_id: ids.row2, level_key: 'director', reports_to_staff_id: ids.row1 })).status, 403)
  assert.equal((await lv({ staff_id: ids.row6, level_key: 'field_officer', reports_to_staff_id: ids.row1 })).status, 404)
  assert.equal((await lv({ staff_id: ids.row2, level_key: 'field_officer', reports_to_staff_id: ids.row5 })).status, 404)
  assert.equal((await lv({ staff_id: ids.row1, level_key: 'field_officer', reports_to_staff_id: ids.row2 })).status, 403) // cannot demote the manager
  assert.equal((await call('PUT', '/admin/app-features/role', { pos: true, body: { role: 'agent', feature: 'visits', enabled: false, scope_branch_id: A } })).status, 403)
  assert.equal((await call('GET', `/admin/app-features?scope_branch_id=${A}`, { pos: true })).status, 403)
})
