// N: SMS gateway admin API + wiring, over HTTP. Uses the built-in "dryrun" provider, so NOTHING is ever sent to a real number.
// Adds SMS settings/templates/log rows to the seeded tenant and removes them afterwards, so `npm test` runs it apart.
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
const BASE = process.env.TEST_BASE_URL || seed.base_url
const V1 = `${BASE}/api/app/v1`
const SECRET_TOKEN = 'tk_live_SECRET_abcdef123456'
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`

async function call(method, p, { key = seed.app_key, token, body, pos = false } = {}) {
  const h = { 'x-forwarded-for': ip() }
  if (pos) h['x-api-key'] = seed.pos_api_key
  else if (key) h['x-app-key'] = key
  if (token) h.authorization = `Bearer ${token}`
  if (body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let json = null; try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, json, text }
}
const admin = (m, p, body) => call(m, `/admin/sms${p}`, { pos: true, key: null, body })

let db
const q = async (sql, p) => (await db.query(sql, p))[0]
const tables = ['sms_log', 'sms_templates', 'sms_suppressions', 'delivery_verification', 'sms_settings']

before(async () => {
  db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  await db.query("SET time_zone = '+00:00'") // the server's clock
  await call('GET', '/admin/sms/settings', { pos: true, key: null }) // makes the tables
  for (const t of tables) await q(`DELETE FROM ${t}`)
})
after(async () => {
  for (const t of tables) await q(`DELETE FROM ${t}`).catch(() => {})
  await db.end()
})

test('SA-01 admin routes need the POS key; the app key alone is refused', async () => {
  assert.equal((await call('GET', '/admin/sms/settings')).status >= 400, true)
  assert.equal((await call('GET', '/admin/sms/settings', { key: null })).status >= 400, true)
  assert.equal((await admin('GET', '/settings')).status, 200)
})

test('SA-02 settings: default off; the token is saved, never returned, only a mask; clear_token removes it', async () => {
  const s0 = (await admin('GET', '/settings')).json
  assert.equal(s0.enabled, false)
  assert.equal(s0.token_set, false)
  const bad = await admin('PUT', '/settings', { provider: 'textlk', enabled: true })
  assert.equal(bad.status, 400) // cannot enable without token + sender
  const put = await admin('PUT', '/settings', { provider: 'textlk', token: SECRET_TOKEN, sender_id: 'TKFRESH', unit_cost: 4.5, low_balance_units: 50 })
  assert.equal(put.status, 200)
  assert.equal(put.text.includes(SECRET_TOKEN), false)
  assert.equal(put.json.token_set, true)
  assert.match(put.json.token_masked, /3456$/)
  assert.equal((await admin('GET', '/settings')).text.includes(SECRET_TOKEN), false)
  const [row] = await q(`SELECT token_enc FROM sms_settings WHERE id = 'default'`)
  assert.equal(String(row.token_enc).includes(SECRET_TOKEN), false) // encrypted at rest
  assert.equal((await admin('PUT', '/settings', { sender_id: 'bad sender!!' })).status, 400)
  assert.equal((await admin('PUT', '/settings', { clear_token: true })).json.token_set, false)
  assert.equal((await admin('PUT', '/settings', { surprise: 1 })).status, 400)
})

test('SA-03 test send in test mode: spends nothing, reports units, is logged with a masked number', async () => {
  assert.equal((await admin('PUT', '/settings', { provider: 'dryrun', enabled: true, sender_id: 'TKFRESH' })).status, 200)
  const r = await admin('POST', '/test', { phone: '0771234567' })
  assert.equal(r.status, 200)
  assert.equal(r.json.result, 'sent')
  assert.ok(r.json.units >= 1)
  const log = (await admin('GET', '/log?event=test')).json.items
  assert.equal(log.length >= 1, true)
  assert.equal(JSON.stringify(log).includes('0771234567'), false)
  assert.match(JSON.stringify(log[0]), /\*|•|x/i)
  assert.equal((await admin('POST', '/test', { phone: '12' })).status, 400)
})

test('SA-04 templates: 31 events, default off; edit validates variables; estimate counts Tamil/Sinhala as 70/67', async () => {
  const t = (await admin('GET', '/templates')).json.items
  assert.equal(t.length, 31)
  assert.equal(t.every(x => x.enabled === false), true)
  const wel = t.find(x => x.key === 'account_welcome')
  assert.ok(wel.texts.en && wel.texts.ta && wel.texts.si && wel.category)
  assert.equal((await admin('PUT', '/templates/account_welcome', { texts: { en: 'Hi {nope}' } })).status, 400)
  assert.equal((await admin('PUT', '/templates/nothing_here', { enabled: true })).status >= 400, true)
  const ok = await admin('PUT', '/templates/account_welcome', { enabled: true, texts: { en: 'Welcome {name}', ta: '', si: '' } })
  assert.equal(ok.status, 200)
  const e1 = (await admin('POST', '/estimate', { texts: { en: 'a'.repeat(160) } })).json
  assert.deepEqual([e1.encoding, e1.units], ['gsm7', 1])
  const e2 = (await admin('POST', '/estimate', { texts: { en: 'a'.repeat(161) } })).json
  assert.equal(e2.units, 2)
  const e3 = (await admin('POST', '/estimate', { texts: { en: 'Order ready', ta: 'ஆர்டர் தயார்', si: 'ඇණවුම සූදානම්' } })).json
  assert.equal(e3.encoding, 'ucs2')
  assert.equal(e3.units, Math.ceil(e3.length / (e3.length <= 70 ? 70 : 67)))
  assert.ok(e3.preview.includes('Order ready') && e3.preview.includes('ஆர்டர்') && !e3.preview.includes('ඇණවුම'), 'default English + Tamil only')
  const s = (await admin('PUT', '/settings', { languages: ['en', 'ta', 'si'] })).json
  assert.deepEqual(s.languages, ['en', 'ta', 'si'])
  const e4 = (await admin('POST', '/estimate', { texts: { en: 'Order ready', ta: 'ஆர்டர் தயார்', si: 'ඇණවුම සූදානම්' } })).json
  assert.ok(e4.preview.includes('ඇණවුම') && e4.units >= e3.units)
  assert.equal((await admin('PUT', '/settings', { languages: [] })).status, 400)
  await admin('PUT', '/settings', { languages: ['en', 'ta'] })
})

test('SA-05 suppressions: blacklist and opt-out can be added, listed and removed; no full number comes back', async () => {
  const add = await admin('POST', '/suppressions', { phone: '0779990001', kind: 'blacklist', reason: 'asked' })
  assert.equal(add.status, 200)
  assert.equal(add.text.includes('0779990001'), false)
  assert.equal((await admin('POST', '/suppressions', { phone: '0779990002', kind: 'optout' })).json.items.length, 2)
  assert.equal((await admin('POST', '/suppressions', { phone: '0779990002', kind: 'weird' })).status, 400)
  const items = (await admin('GET', '/suppressions')).json.items
  for (const it of items) assert.equal((await admin('DELETE', `/suppressions/${it.id}`)).status, 200)
  assert.equal((await admin('GET', '/suppressions')).json.items.length, 0)
})

test('SA-06 broadcast: dry run prices it and skips blacklisted / opted-out; the same batch id never sends twice', async () => {
  await q(`DELETE FROM sms_log`)
  const users = await q(`SELECT DISTINCT phone FROM app_users WHERE status = 'active' AND deleted_at IS NULL AND phone IS NOT NULL`)
  assert.ok(users.length >= 2)
  const texts = { en: 'Shop closed Monday', ta: 'திங்கள் கடை மூடப்படும்', si: 'සोमවාර සාප්පුව වසා ඇත' }
  const dry = (await admin('POST', '/broadcast', { audience: 'app_users', texts })).json
  assert.equal(dry.sent, false)
  assert.equal(dry.recipients, users.length)
  assert.equal(dry.total_units, dry.units_each * dry.recipients)
  assert.equal((await admin('POST', '/broadcast', { audience: 'app_users', texts: { en: 'Hello {name}' } })).status, 400)
  await admin('POST', '/suppressions', { phone: users[0].phone, kind: 'blacklist' })
  await admin('POST', '/suppressions', { phone: users[1].phone, kind: 'optout' })
  const dry2 = (await admin('POST', '/broadcast', { audience: 'app_users', texts })).json
  assert.equal(dry2.recipients, users.length - 2)
  assert.equal(dry2.skipped_blacklisted, 1)
  assert.equal(dry2.skipped_opted_out, 1)
  const batch = `batch-${randomUUID()}`
  const go = (await admin('POST', '/broadcast', { audience: 'app_users', texts, dry_run: false, confirm: true, batch_id: batch })).json
  assert.equal(go.queued, dry2.recipients)
  const again = (await admin('POST', '/broadcast', { audience: 'app_users', texts, dry_run: false, confirm: true, batch_id: batch })).json
  assert.equal(again.queued, 0) // no double send
  assert.equal((await q(`SELECT COUNT(*) n FROM sms_log WHERE event_key = 'broadcast'`))[0].n, dry2.recipients)
  for (const it of (await admin('GET', '/suppressions')).json.items) await admin('DELETE', `/suppressions/${it.id}`)
})

test('SA-07 delivery code over HTTP: issue, wrong, right, locked after five wrong tries, expired', async () => {
  const orderId = seed.delivery_order_id
  await q("UPDATE customer_orders SET channel = 'app', status = 'in_transit', delivered_at = NULL WHERE id = ?", [orderId]) // an earlier suite may have delivered it; the app shows the code only while the order is open
  await admin('PUT', '/templates/delivery_code', { enabled: true })
  const issue = await admin('POST', '/delivery-code', { order_id: orderId, phone: '0771112222' })
  assert.equal(issue.status, 200)
  assert.equal(issue.text.includes('"code"'), false) // the code goes by SMS only, never in the reply
  const [dv] = await q(`SELECT * FROM delivery_verification WHERE order_id = ? ORDER BY created_at DESC LIMIT 1`, [orderId])
  assert.ok(dv)
  // the customer reads the code from their own order screen (the same value the SMS carries)
  const login = await call('POST', '/auth/login', { body: { identifier: seed.logins.customer_smartbuy.identifier, password: seed.password } })
  const code = (await call('GET', `/orders/${orderId}`, { token: login.json.tokens.access_token })).json.delivery_otp
  assert.match(code, /^\d{4}$/)
  const wrong = code === '0000' ? '9999' : '0000'
  let last
  for (let i = 0; i < 5; i++) last = (await admin('POST', '/delivery-code/verify', { order_id: orderId, code: wrong })).json.result
  assert.equal(last, 'locked') // the 5th wrong try locks it
  assert.equal((await admin('POST', '/delivery-code/verify', { order_id: orderId, code })).json.result, 'locked') // even the right code
  await admin('POST', '/delivery-code', { order_id: orderId, phone: '0771112222' }) // re-issue starts a fresh window
  assert.equal((await admin('POST', '/delivery-code/verify', { order_id: orderId, code })).json.result, 'ok')
  await admin('POST', '/delivery-code', { order_id: orderId, phone: '0771112222' })
  await q(`UPDATE delivery_verification SET expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE order_id = ? AND superseded_at IS NULL`, [orderId])
  assert.equal((await admin('POST', '/delivery-code/verify', { order_id: orderId, code })).json.result, 'expired')
})

test('SA-08 registering an app account texts the welcome once (switch on), and not at all when the event is off', async () => {
  await q(`DELETE FROM sms_log`)
  await admin('PUT', '/templates/account_welcome', { enabled: false })
  const phone1 = `077${String(Math.floor(1000000 + Math.random() * 8999999))}`
  const r1 = await call('POST', '/auth/register', { body: { name: 'Sms Tester', phone: phone1, password: 'Passw0rd!x1' } })
  assert.equal(r1.status < 300, true, r1.text)
  assert.equal((await q(`SELECT COUNT(*) n FROM sms_log WHERE event_key = 'account_welcome'`))[0].n, 0)
  await admin('PUT', '/templates/account_welcome', { enabled: true })
  const phone2 = `077${String(Math.floor(1000000 + Math.random() * 8999999))}`
  const r2 = await call('POST', '/auth/register', { body: { name: 'Sms Tester Two', phone: phone2, password: 'Passw0rd!x1' } })
  assert.equal(r2.status < 300, true, r2.text)
  const rows = await q(`SELECT status, units FROM sms_log WHERE event_key = 'account_welcome'`)
  assert.equal(rows.length, 1)
  assert.ok(rows[0].units >= 1)
  await q(`DELETE FROM app_users WHERE phone IN (?, ?)`, [phone1, phone2]).catch(() => {})
})

test('SA-09 the customer opt-out switch works and is reflected in the broadcast skip count', async () => {
  const login = await call('POST', '/auth/login', { body: { identifier: seed.logins.customer_smartbuy.identifier, password: seed.password } })
  const tok = login.json.tokens.access_token
  assert.equal((await call('GET', '/me/sms-optout', { token: tok })).json.opted_out, false)
  assert.equal((await call('PUT', '/me/sms-optout', { token: tok, body: { opted_out: true } })).json.opted_out, true)
  assert.equal((await call('GET', '/me/sms-optout', { token: tok })).json.opted_out, true)
  const dry = (await admin('POST', '/broadcast', { audience: 'app_users', texts: { en: 'Hello all' } })).json
  assert.ok(dry.skipped_opted_out >= 1)
  assert.equal((await call('PUT', '/me/sms-optout', { token: tok, body: { opted_out: 'yes' } })).status, 400)
  assert.equal((await call('PUT', '/me/sms-optout', { body: { opted_out: false } })).status, 401)
  assert.equal((await call('PUT', '/me/sms-optout', { token: tok, body: { opted_out: false } })).json.opted_out, false)
})
