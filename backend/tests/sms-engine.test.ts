// The SMS engine against the seeded LOCAL test tenant: queue + retry + dedupe, blacklist / opt-out, template variables in three languages,
// units and cost in the log, delivery-code verify + expiry, the encrypted token, and the Text.lk adapter with fetch stubbed.
// Nothing leaves this machine. Run through `npm test` (scripts/test-run.cjs) which bundles it with scripts/run-ts.cjs.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { addSuppression, estimateTexts, getSettings, listLog, listTemplates, phoneHash, processDue, publicSettings, refreshBalance, saveSettings, saveTemplate, sendSms, type Q } from '../lib/sms/smsService'
import { issueDeliveryCode, verifyDeliveryCode } from '../lib/sms/deliveryCode'
import { smsAfterSync, smsOrderEvent } from '../lib/sms/hooks'
import { textlk, toIntl, type SmsProvider, type SendOutcome } from '../lib/sms/provider'
import { countSms } from '../lib/sms/units'
import { deliveryOtp } from '../lib/app/security'

process.env.SMS_DISABLE_DRAIN = '1' // the tests drive the worker themselves
const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const schema: string = seed.db_schema
const TOKEN = 'tk_live_0123456789SECRETabcd'
const PHONE = '0771234567', PHONE2 = '0712223344'

let conn: Connection
let q: Q
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const logOf = async (key: string) => (await rows(`SELECT * FROM sms_log WHERE dedupe_key = ?`, [key]))[0]

type Sent = { to: string; senderId: string; message: string; token: string }
let sent: Sent[] = []
let outcome: () => SendOutcome | Promise<SendOutcome> = () => ({ ok: true, providerMessageId: 'pm-1', cost: null, units: null, status: 'queued' })
const fake: SmsProvider = {
  id: 'textlk', label: 'fake', recipient: toIntl,
  async send(i) { sent.push({ to: i.to, senderId: i.senderId, message: i.message, token: i.token }); return outcome() },
  async balance() { return { ok: true, units: 50 } },
}
const work = () => processDue(q, { provider: fake })
const queue = (over: Record<string, unknown> = {}) => sendSms(q, { event: 'order_confirmed', phone: PHONE, vars: { order: 'ONL-1042' }, key: randomUUID(), ...over } as never)

before(async () => {
  assert.match(schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: schema, timezone: '+00:00' })
  await conn.query(`SET time_zone = '+00:00'`)
  q = { query: async (sql, v) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
})
beforeEach(async () => {
  for (const t of ['sms_log', 'sms_suppressions', 'sms_templates', 'delivery_verification', 'sms_settings']) await conn.query(`DELETE FROM ${t}`)
  sent = []
  outcome = () => ({ ok: true, providerMessageId: 'pm-1', cost: null, units: null, status: 'queued' })
  await saveSettings(q, { provider: 'textlk', enabled: true, sender_id: 'TKShop', token: TOKEN, unit_cost: 1.5, low_balance_units: 100 }, 'test')
  for (const e of ['order_confirmed', 'payment_due', 'delivery_code', 'order_out_for_delivery', 'bill_sent', 'wallet_credited', 'wallet_debited', 'sb_winner']) await saveTemplate(q, e, { enabled: true }, 'test')
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref() // the shared pools would keep the process alive
  for (const t of ['sms_log', 'sms_suppressions', 'sms_templates', 'delivery_verification', 'sms_settings']) await conn.query(`DELETE FROM ${t}`)
  await conn.end()
})

// ── token ───────────────────────────────────────────────────────────────────────────
test('SE-01 the API token is stored encrypted, shown only as a mask, and never appears in a reply or the log', async () => {
  const [raw] = await rows(`SELECT token_enc FROM sms_settings WHERE id = 'default'`)
  assert.ok(raw.token_enc && !String(raw.token_enc).includes('SECRET') && !String(raw.token_enc).includes(TOKEN))
  const pub = JSON.stringify(await publicSettings(q))
  assert.ok(!pub.includes(TOKEN) && !pub.includes('SECRET'), 'the settings reply has no token')
  assert.match(pub, /••••••••abcd/)
  assert.equal((await getSettings(q)).hasToken, true)
  // a failure that echoes the token back is scrubbed before it is stored
  outcome = () => ({ ok: false, error: `401 invalid token ${TOKEN}`, retryable: false })
  await queue({ key: 'tok' }); await work()
  const l = await logOf('order_confirmed:tok')
  assert.equal(l.status, 'failed'); assert.ok(!String(l.last_error).includes('SECRET'), l.last_error)
  assert.ok(!JSON.stringify(await rows(`SELECT * FROM sms_log`)).includes('SECRET'))
})
test('SE-02 SMS cannot be switched on without a token and a sender ID (test mode excepted); a bad sender is refused', async () => {
  await conn.query(`DELETE FROM sms_settings`)
  await assert.rejects(() => saveSettings(q, { provider: 'textlk', enabled: true }, 'a'), /token and the sender ID/)
  await assert.rejects(() => saveSettings(q, { token: 'x y z 123456' }, 'a'), /API token/)
  await assert.rejects(() => saveSettings(q, { sender_id: 'has space' }, 'a'), /Sender ID/)
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'a') // no token needed to try the flow
  assert.equal((await getSettings(q)).enabled, true)
  await assert.rejects(() => saveSettings(q, { provider: 'nope' }, 'a'), /Unknown SMS provider/)
})

// ── dedupe / no double send / retry ──────────────────────────────────────────────────
test('SE-03 the same event + key is queued once, even asked five times at the same moment', async () => {
  const res = await Promise.all(Array.from({ length: 5 }, () => sendSms(q, { event: 'order_confirmed', phone: PHONE, vars: { order: 'ONL-1' }, key: 'same' })))
  assert.equal(res.filter(r => r === 'queued').length, 1)
  assert.equal(res.filter(r => r === 'duplicate').length, 4)
  assert.equal((await rows(`SELECT COUNT(*) n FROM sms_log WHERE dedupe_key = 'order_confirmed:same'`))[0].n, 1)
})
test('SE-04 four workers at once send a queued message exactly once, and running again never re-sends it', async () => {
  await queue({ key: 'once' })
  await Promise.all([work(), work(), work(), work()])
  assert.equal(sent.length, 1)
  await work(); await work()
  assert.equal(sent.length, 1)
  assert.equal((await logOf('order_confirmed:once')).status, 'sent')
  assert.equal(await queue({ key: 'once' }), 'duplicate', 'asking again after it was sent is still a duplicate')
  await work(); assert.equal(sent.length, 1)
})
test('SE-05 a busy provider is retried with back-off (not sooner), and gives up after five tries', async () => {
  outcome = () => ({ ok: false, error: 'HTTP 503', retryable: true })
  await queue({ key: 'retry' })
  await work()
  let l = await logOf('order_confirmed:retry')
  assert.equal(l.status, 'queued'); assert.equal(l.attempts, 1)
  assert.equal((await rows(`SELECT next_attempt_at > NOW() AS later FROM sms_log WHERE id = ?`, [l.id]))[0].later, 1)
  await work(); assert.equal(sent.length, 1, 'not tried again before the back-off has passed')
  for (let i = 2; i <= 5; i++) { await conn.query(`UPDATE sms_log SET next_attempt_at = NOW() WHERE id = ?`, [l.id]); await work() }
  l = await logOf('order_confirmed:retry')
  assert.equal(sent.length, 5); assert.equal(l.status, 'failed'); assert.equal(l.attempts, 5)
  assert.equal(l.to_enc, null); assert.equal(l.body_enc, null, 'number and text are wiped once final')
})
test('SE-06 a refused message (bad number / no credit) is not retried; a retry that then works is sent once', async () => {
  outcome = () => ({ ok: false, error: 'Invalid recipient number', retryable: false })
  await queue({ key: 'bad' }); await work(); await work()
  assert.equal(sent.length, 1); assert.equal((await logOf('order_confirmed:bad')).status, 'failed')
  let n = 0
  outcome = () => (++n === 1 ? { ok: false, error: 'timeout', retryable: true } : { ok: true, providerMessageId: 'pm-9', cost: null, units: null, status: 'ok' })
  sent = []
  await queue({ key: 'flaky' }); await work()
  await conn.query(`UPDATE sms_log SET next_attempt_at = NOW() WHERE dedupe_key = 'order_confirmed:flaky'`); await work(); await work()
  assert.equal(sent.length, 2); assert.equal((await logOf('order_confirmed:flaky')).status, 'sent')
})
test('SE-07 a message stuck mid-send after a crash is NOT sent again (it may already have gone out)', async () => {
  await queue({ key: 'crash' })
  await conn.query(`UPDATE sms_log SET status = 'sending', updated_at = DATE_SUB(NOW(), INTERVAL 20 MINUTE) WHERE dedupe_key = 'order_confirmed:crash'`)
  await work()
  assert.equal(sent.length, 0)
  const l = await logOf('order_confirmed:crash'); assert.equal(l.status, 'failed'); assert.match(String(l.last_error), /not sent again/)
})
test('SE-08 a message that waited more than 24 hours is dropped, not sent late', async () => {
  await queue({ key: 'old' })
  await conn.query(`UPDATE sms_log SET created_at = DATE_SUB(NOW(), INTERVAL 25 HOUR) WHERE dedupe_key = 'order_confirmed:old'`)
  await work(); assert.equal(sent.length, 0)
  const l = await logOf('order_confirmed:old'); assert.equal(l.status, 'skipped'); assert.equal(l.skip_reason, 'expired')
})

// ── log: masked number, units, provider id, cost ─────────────────────────────────────
test('SE-09 the delivery log has event, masked number, units, provider message id, status and cost, and no number or text', async () => {
  outcome = () => ({ ok: true, providerMessageId: 'tl-777', cost: null, units: null, status: 'ok' })
  await queue({ key: 'log' }); await work()
  const l = await logOf('order_confirmed:log')
  assert.equal(l.status, 'sent'); assert.equal(l.provider_message_id, 'tl-777'); assert.equal(l.to_masked, '077****567')
  const units = countSms(sent[0].message).units
  assert.equal(l.units, units); assert.equal(Number(l.cost), units * 1.5, 'cost = units x the configured unit price when the provider gives none')
  assert.equal(l.to_enc, null); assert.equal(l.body_enc, null)
  const dump = JSON.stringify(await listLog(q, {}))
  assert.ok(!dump.includes('0771234567') && !dump.includes('ONL-1042') && !dump.includes('77123'), 'the log view shows neither the number nor the text')
  // when the provider reports its own units and cost, those are what is stored
  outcome = () => ({ ok: true, providerMessageId: 'tl-778', cost: 7, units: 5, status: 'ok' })
  await queue({ key: 'log2' }); await work()
  const l2 = await logOf('order_confirmed:log2'); assert.equal(l2.units, 5); assert.equal(Number(l2.cost), 7)
})

// ── three languages in one message ───────────────────────────────────────────────────
test('SE-10 by default one SMS holds English then Tamil (no Sinhala), with the variables filled, and its total units are stored', async () => {
  await queue({ key: 'tri', vars: { order: 'ONL-2001' } }); await work()
  assert.equal(sent.length, 1)
  const lines = sent[0].message.split('\n')
  assert.equal(lines.length, 2)
  assert.equal(lines[0], 'Order ONL-2001 is confirmed.')
  assert.match(lines[1], /^ஆர்டர் ONL-2001 /)
  assert.ok(!/[\u0D80-\u0DFF]/.test(sent[0].message), 'no Sinhala characters by default')
  const l = await logOf('order_confirmed:tri')
  assert.equal(l.encoding, 'ucs2'); assert.equal(l.units, countSms(sent[0].message).units)
  assert.ok(l.units >= 1)
  assert.equal(sent[0].senderId, 'TKShop'); assert.equal(sent[0].to, '94771234567'); assert.equal(sent[0].token, TOKEN)
})
test('SE-10b the languages in each SMS are a setting: Sinhala can be switched back on, the unit count follows, and at least one must stay', async () => {
  assert.deepEqual((await getSettings(q)).languages, ['en', 'ta'], 'default is English + Tamil')
  await queue({ key: 'two', vars: { order: 'ONL-3' } }); await work()
  const twoUnits = countSms(sent[0].message).units
  await saveSettings(q, { languages: ['en', 'ta', 'si'] }, 'a')
  assert.deepEqual((await getSettings(q)).languages, ['en', 'ta', 'si'])
  sent = []
  await queue({ key: 'three', vars: { order: 'ONL-3' } }); await work()
  assert.equal(sent[0].message.split('\n').length, 3); assert.match(sent[0].message, /ඇණවුම ONL-3/)
  assert.ok(countSms(sent[0].message).units > twoUnits, 'Sinhala adds units')
  assert.equal((await logOf('order_confirmed:three')).units, countSms(sent[0].message).units)
  await saveSettings(q, { languages: ['en'] }, 'a')
  sent = []; await queue({ key: 'one', vars: { order: 'ONL-3' } }); await work()
  assert.equal(sent[0].message, 'Order ONL-3 is confirmed.')
  const est = estimateTexts({ en: 'Order ready', ta: 'ஆர்டர் தயார்', si: 'ඇණවුම සූදානම්' }, 2, {}, ['en', 'ta'])
  assert.ok(!est.text.includes('ඇණවුම') && est.text.includes('ஆர்டர்'))
  await assert.rejects(() => saveSettings(q, { languages: [] }, 'a'), /at least one SMS language/)
  await assert.rejects(() => saveSettings(q, { languages: ['xx'] }, 'a'), /at least one SMS language/)
  // a template written only in a language that is switched off still sends something
  await saveSettings(q, { languages: ['en', 'ta'] }, 'a')
  await saveTemplate(q, 'bill_sent', { texts: { en: '', ta: '', si: 'බිල {bill}' } }, 'a')
  sent = []; await sendSms(q, { event: 'bill_sent', phone: PHONE, vars: { bill: 'INV-1' }, key: 'siOnly' }); await work()
  assert.equal(sent[0].message, 'බිල INV-1')
})
test('SE-11 an edited template is used; unknown variables and over-long lines are refused; a missing value goes out blank, not as {name}', async () => {
  await saveTemplate(q, 'order_confirmed', { texts: { en: 'Hi, {order} ok', ta: 'ஆர்டர் {order}', si: '' } }, 'a')
  await queue({ key: 'ed', vars: { order: 'ONL-5' } }); await work()
  assert.equal(sent[0].message, 'Hi, ONL-5 ok\nஆர்டர் ONL-5')
  await assert.rejects(() => saveTemplate(q, 'order_confirmed', { texts: { en: 'Order {ordr}' } }, 'a'), /does not provide/)
  await assert.rejects(() => saveTemplate(q, 'order_confirmed', { texts: { en: 'x'.repeat(301) } }, 'a'), /too long/)
  await assert.rejects(() => saveTemplate(q, 'order_confirmed', { texts: { en: '', ta: '', si: '' } }, 'a'), /at least one language/)
  sent = []
  await sendSms(q, { event: 'bill_sent', phone: PHONE, vars: { bill: 'INV-7' }, key: 'blank' }); await work()
  assert.ok(!sent[0].message.includes('{'), sent[0].message)
  const t = (await listTemplates(q)).find(x => x.key === 'order_confirmed')!
  assert.equal(t.customised, true); assert.equal(t.estimate.encoding, 'ucs2')
})
test('SE-12 switched off means nothing is queued: gateway off, event off, bad number', async () => {
  await saveTemplate(q, 'order_confirmed', { enabled: false }, 'a')
  assert.equal(await queue({ key: 'e1' }), 'event_off')
  await saveTemplate(q, 'order_confirmed', { enabled: true }, 'a')
  assert.equal(await queue({ phone: '12345', key: 'e2' }), 'invalid_phone')
  await saveSettings(q, { enabled: false }, 'a')
  assert.equal(await queue({ key: 'e3' }), 'gateway_off')
  assert.equal((await rows(`SELECT COUNT(*) n FROM sms_log`))[0].n, 0)
  // queued while on, then switched off before it was sent: it waits, and nothing goes out while the gateway is off
  await saveSettings(q, { enabled: true }, 'a'); await queue({ key: 'e4' }); await saveSettings(q, { enabled: false }, 'a')
  await work(); assert.equal(sent.length, 0)
  await saveSettings(q, { enabled: true }, 'a'); await work(); assert.equal(sent.length, 1)
})

// ── blacklist / opt-out ──────────────────────────────────────────────────────────────
test('SE-13 a blacklisted number gets nothing, not even a transactional SMS; it is logged as skipped; added later it still stops the queued one', async () => {
  await addSuppression(q, '+94 77 123 4567', 'blacklist', 'asked us to stop', 'a')
  assert.equal(await queue({ key: 'bl' }), 'suppressed')
  assert.equal(await queue({ event: 'delivery_code', vars: { order: 'O', code: '1234' }, key: 'bl2' }), 'suppressed')
  await work(); assert.equal(sent.length, 0)
  const l = await logOf('order_confirmed:bl'); assert.equal(l.status, 'skipped'); assert.equal(l.skip_reason, 'blacklisted')
  assert.equal(await queue({ phone: PHONE2, key: 'bl3' }), 'queued')
  await addSuppression(q, PHONE2, 'blacklist', null, 'a'); await work()
  assert.equal(sent.length, 0); assert.equal((await logOf('order_confirmed:bl3')).skip_reason, 'blacklisted')
})
test('SE-14 opt-out stops reminders, winner news and announcements, but never delivery code, bill, order status or receipts', async () => {
  await addSuppression(q, PHONE, 'optout', 'customer choice', null)
  assert.equal(await sendSms(q, { event: 'payment_due', phone: PHONE, vars: { amount: '100', due: '2026-12-31' }, key: 'r1' }), 'suppressed')
  assert.equal(await sendSms(q, { event: 'sb_winner', phone: PHONE, vars: { name: 'A', scheme: 'S' }, key: 'r2' }), 'suppressed')
  assert.equal(await sendSms(q, { event: 'broadcast', phone: PHONE, key: 'r3', texts: { en: 'Sale!' } }), 'suppressed')
  assert.equal((await logOf('payment_due:r1')).skip_reason, 'opted_out')
  for (const [event, vars] of [['order_confirmed', { order: 'O' }], ['delivery_code', { order: 'O', code: '4821' }], ['bill_sent', { bill: 'B', amount: '5' }], ['wallet_debited', { amount: '5', balance: '1' }]] as const)
    assert.equal(await sendSms(q, { event, phone: PHONE, vars, key: `t-${event}` }), 'queued', event)
  await work(); assert.equal(sent.length, 4)
  // a queued reminder is also stopped if the customer opts out before it is sent
  await conn.query(`DELETE FROM sms_suppressions`); sent = []
  await sendSms(q, { event: 'payment_due', phone: PHONE2, vars: { amount: '1', due: 'x' }, key: 'r4' })
  await addSuppression(q, PHONE2, 'optout', null, null); await work()
  assert.equal(sent.length, 0); assert.equal((await logOf('payment_due:r4')).skip_reason, 'opted_out')
})
test('SE-15 an admin test send ignores the switches and opt-out, but not the blacklist', async () => {
  await saveSettings(q, { enabled: false }, 'a'); await addSuppression(q, PHONE, 'optout', null, null)
  assert.equal(await sendSms(q, { event: 'test', phone: PHONE, key: 't1', texts: { en: 'Test' }, force: true }), 'queued')
  await saveSettings(q, { enabled: true }, 'a'); await work(); assert.equal(sent.length, 1)
  await addSuppression(q, PHONE, 'blacklist', null, null)
  assert.equal(await sendSms(q, { event: 'test', phone: PHONE, key: 't2', texts: { en: 'Test' }, force: true }), 'suppressed')
})

// ── delivery verification / hand-over code ───────────────────────────────────────────
const wrongFor = (code: string) => (code === '0000' ? '1111' : '0000')

test('SE-16 delivery code: issued and texted, only a hash kept, verified (twice is harmless), nothing for an order that never had one', async () => {
  const order = randomUUID()
  assert.equal(await verifyDeliveryCode(q, order, '1234'), 'no_code')
  const r = await issueDeliveryCode(q, order, { phone: PHONE, orderNumber: 'ONL-3000', key: `order:${order}:out` })
  assert.equal(r.sms, 'queued')
  await work()
  assert.equal(sent.length, 1)
  const code = deliveryOtp(order)
  assert.ok(sent[0].message.split('\n')[0].includes(code), 'the English line carries the code')
  assert.match(sent[0].message, /ONL-3000/)
  const [row] = await rows(`SELECT code_hash FROM delivery_verification WHERE order_id = ?`, [order])
  assert.ok(!/^\d{4}$/.test(row.code_hash), 'only a hash is stored')
  assert.equal(await verifyDeliveryCode(q, order, wrongFor(code)), 'wrong')
  assert.equal(await verifyDeliveryCode(q, order, 'abcd'), 'wrong')
  assert.equal(await verifyDeliveryCode(q, order, code), 'ok')
  assert.equal(await verifyDeliveryCode(q, order, code), 'ok')
  assert.ok((await rows(`SELECT verified_at FROM delivery_verification WHERE order_id = ?`, [order]))[0].verified_at)
  // asking for the same automatic send again does not text twice
  assert.equal((await issueDeliveryCode(q, order, { phone: PHONE, orderNumber: 'ONL-3000', key: `order:${order}:out` })).sms, 'duplicate')
})
test('SE-17 delivery code: five wrong tries lock it (even for the right code); it expires; a re-issued code starts a fresh window', async () => {
  const order = randomUUID(), code = deliveryOtp(order)
  await issueDeliveryCode(q, order)
  for (let i = 1; i <= 4; i++) assert.equal(await verifyDeliveryCode(q, order, wrongFor(code)), 'wrong', `try ${i}`)
  assert.equal(await verifyDeliveryCode(q, order, wrongFor(code)), 'locked')
  assert.equal(await verifyDeliveryCode(q, order, code), 'locked', 'locked means locked, even for the right code')
  await issueDeliveryCode(q, order) // the shop re-sends: a new window
  assert.equal(await verifyDeliveryCode(q, order, code), 'ok')

  const o2 = randomUUID(), c2 = deliveryOtp(o2)
  await issueDeliveryCode(q, o2)
  await conn.query(`UPDATE delivery_verification SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE order_id = ?`, [o2])
  assert.equal(await verifyDeliveryCode(q, o2, c2), 'expired')
  assert.equal(await verifyDeliveryCode(q, o2, wrongFor(c2)), 'expired')
  await issueDeliveryCode(q, o2)
  assert.equal(await verifyDeliveryCode(q, o2, c2), 'ok')
  // the 48-hour window really is set
  const [w] = await rows(`SELECT TIMESTAMPDIFF(HOUR, created_at, expires_at) h FROM delivery_verification WHERE order_id = ? AND superseded_at IS NULL`, [o2])
  assert.equal(w.h, 48)
})

// ── Text.lk adapter (fetch stubbed) ──────────────────────────────────────────────────
test('SE-18 the Text.lk adapter sends the documented request, reads both success shapes, and tells a refusal from a busy server', async () => {
  const real = globalThis.fetch
  const calls: Array<{ url: string; init: RequestInit }> = []
  let reply: () => Response | Promise<Response> = () => new Response('{}')
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => { calls.push({ url: String(url), init: init as RequestInit }); return reply() }) as typeof fetch
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  try {
    reply = () => json({ status: 'success', message: 'ok', data: { uid: 'u-1', cost: '4', sms_count: 4, status: 'Delivered' } })
    const ok = await textlk.send({ to: '94771234567', senderId: 'TKShop', message: 'hello\nவணக்கம்', token: TOKEN })
    assert.deepEqual(ok, { ok: true, providerMessageId: 'u-1', cost: 4, units: 4, status: 'Delivered' })
    assert.equal(calls[0].url, 'https://app.text.lk/api/v3/sms/send'); assert.equal(calls[0].init.method, 'POST')
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`)
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { recipient: '94771234567', sender_id: 'TKShop', type: 'plain', message: 'hello\nவணக்கம்' })

    reply = () => json({ status: true, message: 'SMS queued successfully', data: { sms_id: 'q-9', recipient: '94771234567' } })
    assert.deepEqual(await textlk.send({ to: '94771234567', senderId: 'S', message: 'x', token: TOKEN }), { ok: true, providerMessageId: 'q-9', cost: null, units: null, status: 'accepted' })

    reply = () => json({ status: false, message: `Invalid recipient number (token ${TOKEN})` }, 422)
    const bad = await textlk.send({ to: '1', senderId: 'S', message: 'x', token: TOKEN })
    assert.equal(bad.ok, false); if (!bad.ok) { assert.equal(bad.retryable, false); assert.ok(!bad.error.includes('SECRET')) }
    reply = () => json({ status: 'error', message: 'Unauthenticated' }, 401)
    const un = await textlk.send({ to: '1', senderId: 'S', message: 'x', token: TOKEN }); assert.equal(un.ok === false && un.retryable, false)
    reply = () => json({ message: 'busy' }, 503)
    const busy = await textlk.send({ to: '1', senderId: 'S', message: 'x', token: TOKEN }); assert.equal(busy.ok === false && busy.retryable, true)
    reply = () => json({ message: 'slow down' }, 429)
    assert.equal((await textlk.send({ to: '1', senderId: 'S', message: 'x', token: TOKEN }) as { retryable: boolean }).retryable, true)
    reply = () => { throw new Error(`socket hang up for Bearer ${TOKEN}`) }
    const net = await textlk.send({ to: '1', senderId: 'S', message: 'x', token: TOKEN })
    assert.equal(net.ok === false && net.retryable, true); assert.ok(net.ok === false && !net.error.includes('SECRET'))
    assert.equal(toIntl('0771234567'), '94771234567')

    // balance: the endpoint is not in Text.lk's public docs, so every shape is read leniently and "unknown" is a normal answer
    reply = () => json({ status: 'success', data: { remaining_unit: '1520' } })
    assert.deepEqual(await textlk.balance(TOKEN), { ok: true, units: 1520 })
    reply = () => json({}, 404)
    const none = await textlk.balance(TOKEN); assert.equal(none.ok, false); if (!none.ok) assert.equal(none.supported, false)
    reply = () => json({ message: 'no' }, 401)
    const refused = await textlk.balance(TOKEN); assert.equal(refused.ok, false)
  } finally { globalThis.fetch = real }
})
test('SE-19 balance is stored, a low balance is flagged, and the settings page carries the warning', async () => {
  assert.equal((await publicSettings(q)).low_balance, false, 'nothing known yet: no warning')
  const r = await refreshBalance(q, { provider: fake })
  assert.deepEqual(r, { ok: true, units: 50, cached: false })
  const p = await publicSettings(q)
  assert.equal(p.balance, 50); assert.equal(p.low_balance, true) // 50 < warning at 100
  await saveSettings(q, { low_balance_units: 10 }, 'a')
  assert.equal((await publicSettings(q)).low_balance, false)
  // after a send the balance is refreshed (at most every 30 minutes)
  await conn.query(`UPDATE sms_settings SET last_balance = 999, last_balance_at = DATE_SUB(NOW(), INTERVAL 31 MINUTE)`)
  await queue({ key: 'bal' }); await work()
  assert.equal((await getSettings(q)).lastBalance, 50)
})

// ── hooks ────────────────────────────────────────────────────────────────────────────
test('SE-20 an order moving to confirmed texts the customer once, however often the shop re-syncs it; out-for-delivery also sends the code', async () => {
  const [{ id: branch }] = await rows(`SELECT id FROM branches LIMIT 1`)
  const customer = randomUUID(), order = randomUUID()
  await conn.query(`INSERT INTO customers (id, name, phone, is_active) VALUES (?, 'Hook Cust', ?, 1)`, [customer, PHONE])
  await conn.query(`INSERT INTO customer_orders (id, order_number, branch_id, customer_id, customer_name, customer_phone, customer_address, status, payment_status, total_amount, channel)
                    VALUES (?, 'ONL-9001', ?, ?, 'Hook Cust', ?, 'x', 'confirmed', 'unpaid', 1250, 'app')`, [order, branch, customer, PHONE])
  try {
    await smsOrderEvent(q, order, 'order_confirmed'); await smsOrderEvent(q, order, 'order_confirmed'); await smsOrderEvent(q, order, 'order_confirmed')
    await work(); assert.equal(sent.length, 1); assert.match(sent[0].message, /ONL-9001/)
    sent = []
    await smsOrderEvent(q, order, 'order_out_for_delivery'); await smsOrderEvent(q, order, 'order_out_for_delivery'); await work()
    assert.equal(sent.length, 2, 'the out-for-delivery message and the hand-over code, once each')
    assert.ok(sent.some(m => m.message.includes(deliveryOtp(order))))
    assert.equal(await verifyDeliveryCode(q, order, deliveryOtp(order)), 'ok')
  } finally {
    await conn.query(`DELETE FROM customer_orders WHERE id = ?`, [order]); await conn.query(`DELETE FROM customers WHERE id = ?`, [customer])
  }
})
test('SE-21 POS rows texted only when NEW: a fresh bill, receipt and wallet line send; an old row (resync / restored data) sends nothing', async () => {
  const [{ id: branch }] = await rows(`SELECT id FROM branches LIMIT 1`)
  const [{ id: user }] = await rows(`SELECT id FROM users LIMIT 1`)
  const customer = randomUUID(), fresh = randomUUID(), old = randomUUID(), pay = randomUUID(), wal = randomUUID(), walOld = randomUUID()
  await conn.query(`INSERT INTO customers (id, name, phone, is_active) VALUES (?, 'POS Cust', ?, 1)`, [customer, PHONE])
  const inv = (id: string, n: string, ago: number) => conn.query(
    `INSERT INTO invoices (id, invoice_number, branch_id, customer_id, cashier_id, status, subtotal, total_amount, paid_amount, due_amount, created_at) VALUES (?,?,?,?,?, 'paid', 500, 500, 500, 0, DATE_SUB(NOW(), INTERVAL ? MINUTE))`,
    [id, n, branch, customer, user, ago])
  try {
    await inv(fresh, 'INV-F1', 1); await inv(old, 'INV-OLD', 24 * 60)
    await conn.query(`INSERT INTO payments (id, invoice_id, method, amount, reference, paid_at) VALUES (?,?,'cash',500,'r', NOW())`, [pay, fresh])
    const [{ id: wallet }] = [{ id: randomUUID() }]
    await conn.query(`INSERT INTO smartbuy_wallet (id, customer_id, balance) VALUES (?,?,0)`, [wallet, customer])
    await conn.query(`INSERT INTO smartbuy_wallet_transactions (id, wallet_id, customer_id, transaction_type, amount, balance_after, source, created_at) VALUES (?,?,?,'credit',300,300,'seed', NOW())`, [wal, wallet, customer])
    await conn.query(`INSERT INTO smartbuy_wallet_transactions (id, wallet_id, customer_id, transaction_type, amount, balance_after, source, created_at) VALUES (?,?,?,'credit',300,300,'seed', DATE_SUB(NOW(), INTERVAL 2 DAY))`, [walOld, wallet, customer])
    for (const [t, id] of [['invoices', fresh], ['invoices', old], ['payments', pay], ['smartbuy_wallet_transactions', wal], ['smartbuy_wallet_transactions', walOld], ['invoices', fresh], ['customers', customer]] as const) await smsAfterSync(q, t, id)
    await work()
    const events = (await rows(`SELECT event_key FROM sms_log ORDER BY event_key`)).map(r => r.event_key)
    assert.deepEqual(events, ['bill_sent', 'wallet_credited'], 'the receipt event is off by default; old rows and unrelated tables send nothing; the repeated invoice sync did not text twice')
    assert.ok(sent.some(m => m.message.includes('INV-F1')) && !sent.some(m => m.message.includes('INV-OLD')))
    await saveTemplate(q, 'payment_received', { enabled: true }, 'a'); await smsAfterSync(q, 'payments', pay); await work()
    assert.ok((await rows(`SELECT 1 FROM sms_log WHERE event_key = 'payment_received'`)).length === 1)
  } finally {
    await conn.query(`DELETE FROM payments WHERE id = ?`, [pay]); await conn.query(`DELETE FROM invoices WHERE id IN (?, ?)`, [fresh, old])
    await conn.query(`DELETE FROM smartbuy_wallet_transactions WHERE customer_id = ?`, [customer]); await conn.query(`DELETE FROM smartbuy_wallet WHERE customer_id = ?`, [customer]); await conn.query(`DELETE FROM customers WHERE id = ?`, [customer])
  }
})
test('SE-22 the phone hash and masks never reveal the number, and the queued row keeps it only encrypted', async () => {
  await queue({ key: 'priv' })
  const [r] = await rows(`SELECT * FROM sms_log WHERE dedupe_key = 'order_confirmed:priv'`)
  assert.equal(r.to_hash, phoneHash(PHONE)); assert.match(r.to_hash, /^[0-9a-f]{64}$/)
  const dump = JSON.stringify(r)
  assert.ok(!dump.includes(PHONE) && !dump.includes('ONL-1042'), 'neither the number nor the text sits in clear in the queue')
  const [d] = await rows(`SELECT dedupe_key FROM sms_log WHERE dedupe_key LIKE 'account_welcome:%'`)
  assert.equal(d, undefined)
})
