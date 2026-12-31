// Invite-only launch: app_settings.invite_only decides whether public sign-up is open. '' = not set (the app build default applies),
// '1' = invite-only (register is refused, /status says so), '0' = public sign-up open. Restores the setting afterwards, so `npm test` runs it apart.
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import mysql from 'mysql2/promise'

const seedFile = process.env.SEED_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.seed-output.json')
if (!existsSync(seedFile)) throw new Error('Run `npm test` (fresh tenant) or `npm run seed:app` first.')
const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
const V1 = `${process.env.TEST_BASE_URL || seed.base_url}/api/app/v1`
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method, p, body) {
  const res = await fetch(`${V1}${p}`, { method, headers: { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, json: await res.json().catch(() => null) }
}

let db
const q = async (sql, p) => (await db.query(sql, p))[0]
const setFlag = (v) => v === null
  ? q(`DELETE FROM app_settings WHERE setting_key = 'invite_only'`)
  : q(`INSERT INTO app_settings (id, setting_key, value) VALUES ('invite_only', 'invite_only', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)`, [v])
const phone = () => `077${String(Date.now()).slice(-7)}`
const signup = () => call('POST', '/auth/register', { name: 'Invite Test', phone: phone(), password: 'Test@12345' })

before(async () => { db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema }) })
after(async () => { await setFlag(null); await q(`DELETE FROM app_users WHERE name = 'Invite Test'`); await db.end() })

test('IO-1 not set: /status says null (the app build default applies) and sign-up works as before', async () => {
  await setFlag(null)
  const st = await call('GET', '/status')
  assert.equal(st.status, 200); assert.equal(st.json.invite_only, null)
  const r = await signup()
  assert.equal(r.status, 201, JSON.stringify(r.json))
})

test('IO-2 invite_only = 1: /status says true and register is refused with 403 INVITE_ONLY (creates nothing)', async () => {
  await setFlag('1')
  assert.equal((await call('GET', '/status')).json.invite_only, true)
  const before = (await q(`SELECT COUNT(*) n FROM app_users`))[0].n
  const r = await signup()
  assert.equal(r.status, 403); assert.equal(r.json.error.code, 'INVITE_ONLY')
  assert.equal((await q(`SELECT COUNT(*) n FROM app_users`))[0].n, before)
})

test('IO-3 invite-only never blocks sign-in of an existing (agent/admin-registered) customer', async () => {
  await setFlag('1')
  const r = await call('POST', '/auth/login', { identifier: seed.logins.customer_smartbuy.identifier, password: seed.password })
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

test('IO-4 invite_only = 0 re-opens public sign-up without a rebuild; /status says false', async () => {
  await setFlag('0')
  assert.equal((await call('GET', '/status')).json.invite_only, false)
  assert.equal((await signup()).status, 201)
})
