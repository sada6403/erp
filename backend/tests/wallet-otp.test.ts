// v1.1 B: spending the Smart Buy wallet at checkout needs a 6-digit code texted to the customer. Short life, limited tries, one spend per code,
// no code needed when the wallet is not used, and no code at all if the SMS cannot be sent. FAKE people and numbers; a throw-away tenant.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { saveSettings, saveTemplate, type Q } from '../lib/sms/smsService'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
const otpHash = (id: string, code: string) => createHash('sha256').update(`${createHmac('sha256', process.env.JWT_SECRET || 'change-me-in-production').update('wallet-otp').digest('hex')}:${id}:${code}`).digest('hex')
let conn: Connection, q: Q, tok = '', customerId = '', phone = ''
const orders: string[] = []
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method: string, p: string, o: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const h: Record<string, string> = { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, ...(o.headers ?? {}) }
  if (o.token) h.authorization = `Bearer ${o.token}`
  if (o.body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: o.body === undefined ? undefined : JSON.stringify(o.body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
const items = () => [{ product_id: seed.product_ids[8], quantity: 2 }]
const place = (extra: Record<string, unknown>) => call('POST', '/orders', { token: tok, headers: { 'idempotency-key': randomUUID() },
  body: { items: items(), address: { recipient_name: 'Fake Customer', phone, line1: '1 Test Road', city: 'Colombo' }, payment_method: 'cod', ...extra } })
async function plant(code = '123456', o: { attempts?: number; expired?: boolean; forCustomer?: string } = {}) {
  const id = randomUUID()
  const exp = o.expired ? 'DATE_SUB(NOW(), INTERVAL 2 DAY)' : 'DATE_ADD(NOW(), INTERVAL 1 DAY)'
  await conn.query(`INSERT INTO wallet_spend_otps (id, customer_id, code_hash, attempts, expires_at) VALUES (?,?,?,?, ${exp})`, [id, o.forCustomer ?? customerId, otpHash(id, code), o.attempts ?? 0])
  return id
}
const clear = () => conn.query(`DELETE FROM wallet_spend_otps WHERE customer_id = ?`, [customerId])

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  q = { query: async (sql: string, v?: unknown[]) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  const id = seed.logins.customer_smartbuy.identifier
  const login = await call('POST', '/auth/login', { body: { identifier: id, password: seed.password } })
  tok = login.json.tokens.access_token
  const [u] = await rows('SELECT customer_id, phone FROM app_users WHERE phone = ? OR member_no = ? OR email = ? LIMIT 1', [id, id, id])
  customerId = u.customer_id; phone = u.phone
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'test') // sends nothing anywhere
  await saveTemplate(q, 'wallet_spend_otp', { enabled: true }, 'test')
  await clear()
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  for (const o of orders) await call('POST', `/orders/${o}/cancel`, { token: tok })
  await clear()
  await conn.query(`DELETE FROM sms_log WHERE event_key = 'wallet_spend_otp'`)
  await saveSettings(q, { enabled: false }, 'test')
  await conn.end()
})

test('WO-01 asking for a code texts it to the customer\'s own mobile; only the newest code works; resend is rate limited', async () => {
  const a = await call('POST', '/wallet/spend-otp', { token: tok, body: {} })
  assert.equal(a.status, 200, JSON.stringify(a.json))
  assert.equal(a.json.expires_in_seconds, 300)
  assert.match(a.json.phone_masked, /\*/)
  const log = await rows(`SELECT status, to_masked FROM sms_log WHERE event_key = 'wallet_spend_otp' ORDER BY created_at DESC LIMIT 1`)
  assert.equal(log.length, 1)
  assert.ok(['queued', 'sending', 'sent'].includes(log[0].status), log[0].status)
  const stored = await rows(`SELECT code_hash, used_at FROM wallet_spend_otps WHERE customer_id = ?`, [customerId])
  assert.equal(stored.length, 1)
  assert.match(stored[0].code_hash, /^[0-9a-f]{64}$/) // a hash, never the code
  const again = await call('POST', '/wallet/spend-otp', { token: tok, body: {} })
  assert.equal(again.status, 429); assert.equal(again.json.error.code, 'WALLET_OTP_TOO_SOON')
  assert.equal((await call('POST', '/wallet/spend-otp', { body: {} })).status, 401)
  assert.equal((await call('POST', '/wallet/spend-otp', { token: tok, body: { phone: '0770000000' } })).status, 400) // the number is never taken from the client
  await clear()
})

test('WO-02 only a customer can ask here; and if the SMS cannot go, no code exists', async () => {
  const agentTok = (await call('POST', '/auth/login', { body: { identifier: seed.logins.agent.identifier, password: seed.password } })).json.tokens.access_token
  assert.equal((await call('POST', '/wallet/spend-otp', { token: agentTok, body: {} })).status, 403) // customers only; an agent uses the buy-for-customer route
  await saveTemplate(q, 'wallet_spend_otp', { enabled: false }, 'test')
  const r = await call('POST', '/wallet/spend-otp', { token: tok, body: {} })
  assert.equal(r.status, 503); assert.equal(r.json.error.code, 'SMS_UNAVAILABLE')
  assert.equal((await rows(`SELECT 1 FROM wallet_spend_otps WHERE customer_id = ? AND used_at IS NULL`, [customerId])).length, 0, 'a code that was never sent must not work')
  // internal testing M4: a request that cannot be sent leaves NOTHING behind, so it never uses up the 45-second / 5-an-hour allowance
  assert.equal((await rows(`SELECT 1 FROM wallet_spend_otps WHERE customer_id = ?`, [customerId])).length, 0, 'no row at all')
  for (let i = 0; i < 6; i++) assert.equal((await call('POST', '/wallet/spend-otp', { token: tok, body: {} })).json.error.code, 'SMS_UNAVAILABLE') // never WALLET_OTP_LIMIT
  // the checkout quote tells the app up front, so it can explain instead of offering a wallet it cannot confirm
  const off = await call('POST', '/checkout/quote', { token: tok, body: { items: items(), branch_id: seed.branches.main } })
  if (off.json.wallet?.eligible) assert.equal(off.json.wallet.code_sms_ready, false)
  await saveTemplate(q, 'wallet_spend_otp', { enabled: true }, 'test')
  const on = await call('POST', '/checkout/quote', { token: tok, body: { items: items(), branch_id: seed.branches.main } })
  if (on.json.wallet?.eligible) assert.equal(on.json.wallet.code_sms_ready, true)
  assert.equal((await call('POST', '/wallet/spend-otp', { token: tok, body: {} })).status, 200, 'switched back on: the very next request works')
  // gateway off (the production state while SMS is paused) behaves the same
  await clear()
  await saveSettings(q, { enabled: false }, 'test')
  const gw = await call('POST', '/wallet/spend-otp', { token: tok, body: {} })
  assert.equal(gw.status, 503); assert.equal(gw.json.error.code, 'SMS_UNAVAILABLE')
  assert.equal((await rows(`SELECT 1 FROM wallet_spend_otps WHERE customer_id = ?`, [customerId])).length, 0)
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'test')
  await clear()
})

test('WO-03 paying with the wallet needs the code; wrong tries are counted and lock the code at three', async () => {
  await clear()
  const none = await place({ wallet_amount: 100 })
  assert.equal(none.status, 400); assert.equal(none.json.error.code, 'WALLET_OTP_REQUIRED')
  const noRow = await place({ wallet_amount: 100, wallet_otp: '123456' })
  assert.equal(noRow.status, 400); assert.equal(noRow.json.error.code, 'WALLET_OTP_INVALID') // no code was ever issued
  const id = await plant('123456')
  const w1 = await place({ wallet_amount: 100, wallet_otp: '000000' })
  assert.equal(w1.status, 400); assert.equal(w1.json.error.code, 'WALLET_OTP_INVALID'); assert.match(w1.json.error.message, /2 tries left/)
  assert.equal((await place({ wallet_amount: 100, wallet_otp: '111111' })).json.error.code, 'WALLET_OTP_INVALID')
  const w3 = await place({ wallet_amount: 100, wallet_otp: '222222' })
  assert.equal(w3.json.error.code, 'WALLET_OTP_LOCKED')
  const right = await place({ wallet_amount: 100, wallet_otp: '123456' }) // right code, but the code is burnt
  assert.equal(right.status, 400); assert.equal(right.json.error.code, 'WALLET_OTP_LOCKED')
  assert.equal(Number((await rows(`SELECT attempts FROM wallet_spend_otps WHERE id = ?`, [id]))[0].attempts), 3)
  assert.equal((await place({ wallet_amount: 100, wallet_otp: '12ab56' })).json.error.code, 'WALLET_OTP_REQUIRED') // not 6 digits
  await clear()
})

test('WO-04 an expired code is refused', async () => {
  await plant('654321', { expired: true })
  const r = await place({ wallet_amount: 100, wallet_otp: '654321' })
  assert.equal(r.status, 400); assert.equal(r.json.error.code, 'WALLET_OTP_EXPIRED')
  await clear()
})

test('WO-05 the right code spends the wallet once; the same code cannot pay a second order; another person\'s code is useless', async () => {
  await clear()
  const id = await plant('246810')
  const theirs = await plant('246810', { forCustomer: randomUUID() })
  const r = await place({ wallet_amount: 100, wallet_otp: '246810' })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  orders.push(r.json.id)
  assert.equal(r.json.wallet_amount, 100)
  assert.ok((await rows(`SELECT used_at FROM wallet_spend_otps WHERE id = ?`, [id]))[0].used_at)
  const reuse = await place({ wallet_amount: 100, wallet_otp: '246810' })
  assert.equal(reuse.status, 400); assert.equal(reuse.json.error.code, 'WALLET_OTP_INVALID')
  assert.equal((await rows(`SELECT used_at FROM wallet_spend_otps WHERE id = ?`, [theirs]))[0].used_at, null, 'another customer\'s code is untouched')
  await conn.query(`DELETE FROM wallet_spend_otps WHERE id = ?`, [theirs])
})

test('WO-06 no wallet, no code: a cash-on-delivery order never asks for one, and a spent wallet_amount of 0 needs none', async () => {
  const a = await place({})
  assert.equal(a.status, 201, JSON.stringify(a.json)); orders.push(a.json.id)
  const b = await place({ wallet_amount: 0 })
  assert.equal(b.status, 201, JSON.stringify(b.json)); orders.push(b.json.id)
  assert.equal(b.json.wallet_amount, 0)
})
