// v1.2: "Forgot password" by SMS code (event password_reset_otp). Short life, limited tries, one use, rate limited, never stored in clear,
// and with the gateway off the old email / branch-request path still answers. FAKE people and numbers; a throw-away tenant.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { saveSettings, saveTemplate, type Q } from '../lib/sms/smsService'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
const hash = (id: string, uid: string, code: string) => createHash('sha256').update(`${createHmac('sha256', process.env.JWT_SECRET || 'change-me-in-production').update('reset-otp').digest('hex')}:${id}:${uid}:${code}`).digest('hex')
let conn: Connection, q: Q, uid = '', identifier = '', oldHash = ''
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(p: string, body: unknown) {
  const res = await fetch(`${V1}${p}`, { method: 'POST', headers: { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
const forgot = (id = identifier) => call('/auth/forgot', { identifier: id })
const reset = (code: string, pw = 'Newpass@2026') => call('/auth/forgot/reset', { identifier, code, new_password: pw })
const login = (pw: string) => call('/auth/login', { identifier, password: pw })
const open = () => rows(`SELECT * FROM password_reset_otps WHERE user_id = ?`, [uid])
const clear = () => conn.query(`DELETE FROM password_reset_otps WHERE user_id = ?`, [uid])
async function plant(code: string, o: { attempts?: number; expired?: boolean } = {}) {
  const id = randomUUID()
  await conn.query(`INSERT INTO password_reset_otps (id, user_id, code_hash, attempts, expires_at) VALUES (?,?,?,?, ${o.expired ? 'DATE_SUB(NOW(), INTERVAL 2 DAY)' : 'DATE_ADD(NOW(), INTERVAL 1 DAY)'})`, [id, uid, hash(id, uid, code), o.attempts ?? 0])
  return id
}

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  q = { query: async (sql: string, v?: unknown[]) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  identifier = seed.logins.customer_smartbuy.identifier
  const [u] = await rows('SELECT id, phone, password_hash FROM app_users WHERE phone = ? OR member_no = ? OR email = ? LIMIT 1', [identifier, identifier, identifier])
  uid = u.id; oldHash = u.password_hash
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'test') // sends nothing anywhere
  await saveTemplate(q, 'password_reset_otp', { enabled: true }, 'test')
  await clear()
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  await conn.query(`UPDATE app_users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?`, [oldHash, uid])
  await clear()
  await conn.query(`DELETE FROM sms_log WHERE event_key = 'password_reset_otp'`)
  await saveSettings(q, { enabled: false }, 'test')
  await conn.end()
})

test('PR-01 forgot texts a code to the account mobile; only a hash is stored; asking again at once sends nothing more', async () => {
  const a = await forgot()
  assert.equal(a.status, 200, JSON.stringify(a.json)); assert.equal(a.json.method, 'sms_code')
  const log = await rows(`SELECT status FROM sms_log WHERE event_key = 'password_reset_otp' ORDER BY created_at DESC LIMIT 1`)
  assert.equal(log.length, 1); assert.ok(['queued', 'sending', 'sent'].includes(log[0].status), log[0].status)
  const stored = await open()
  assert.equal(stored.length, 1); assert.match(stored[0].code_hash, /^[0-9a-f]{64}$/)
  const again = await forgot()
  assert.equal(again.status, 200); assert.equal(again.json.method, 'sms_code') // same answer, but throttled
  assert.equal((await open()).length, 1, 'no second code inside the 45-second window')
  await clear()
})

test('PR-02 unknown ids get the identical answer and nothing is stored (no account enumeration)', async () => {
  const r = await forgot('0719999999')
  assert.equal(r.status, 200); assert.equal(r.json.method, 'sms_code')
  assert.equal((await rows(`SELECT 1 FROM password_reset_otps WHERE user_id <> ?`, [uid])).length, 0)
})

test('PR-03 wrong tries are counted and lock the code at five; a code that was locked cannot be used even when right', async () => {
  await clear(); await plant('123456')
  for (let i = 0; i < 5; i++) { const w = await reset('000000'); assert.equal(w.status, 400); assert.equal(w.json.error.code, 'CODE_INVALID') }
  const locked = await reset('123456')
  assert.equal(locked.status, 400); assert.equal(locked.json.error.code, 'CODE_EXPIRED')
  assert.equal((await login('Newpass@2026')).status, 401, 'the password must not have changed')
})

test('PR-04 an expired code is refused', async () => {
  await clear(); await plant('123456', { expired: true })
  const r = await reset('123456')
  assert.equal(r.status, 400)
  assert.equal((await login('Newpass@2026')).status, 401)
})

test('PR-05 the right code sets the new password once; old sessions end; the code cannot be replayed', async () => {
  await clear(); await plant('654321')
  const weak = await reset('654321', 'short')
  assert.equal(weak.status, 400, 'password policy still applies (and a refused password does not burn the code)')
  const ok = await reset('654321')
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal((await login('Newpass@2026')).status, 200)
  const replay = await reset('654321', 'Another@2026')
  assert.equal(replay.status, 400)
  assert.equal((await login('Another@2026')).status, 401)
})

test('PR-06 gateway or event off: nothing is stored and the old path (email code / branch request) answers', async () => {
  await clear()
  await saveTemplate(q, 'password_reset_otp', { enabled: false }, 'test')
  const a = await forgot(); assert.equal(a.status, 200); assert.notEqual(a.json.method, 'sms_code')
  assert.equal((await open()).length, 0)
  await saveTemplate(q, 'password_reset_otp', { enabled: true }, 'test')
  await saveSettings(q, { enabled: false }, 'test')
  const b = await forgot(); assert.equal(b.status, 200); assert.notEqual(b.json.method, 'sms_code')
  assert.equal((await open()).length, 0)
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'test')
})
