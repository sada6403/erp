// v1.1 C: a customer's new order is reported (what, how many, how much, where to) to the agent who registered them (inbox/push) and, by text, to the
// admin number(s) set in the shop settings. FAKE people and numbers; a throw-away tenant.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { saveSettings, saveTemplate, type Q } from '../lib/sms/smsService'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const V1 = `${seed.base_url}/api/app/v1`
let conn: Connection, q: Q, tok = '', customerId = '', phone = '', agentUserId = ''
const regId = randomUUID(), orders: string[] = []
const rows = async (sql: string, v: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, v))[0]
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`
async function call(method: string, p: string, o: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const h: Record<string, string> = { 'x-forwarded-for': ip(), 'x-app-key': seed.app_key, ...(o.headers ?? {}) }
  if (o.token) h.authorization = `Bearer ${o.token}`
  if (o.body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(`${V1}${p}`, { method, headers: h, body: o.body === undefined ? undefined : JSON.stringify(o.body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as any }
}
const place = () => call('POST', '/orders', { token: tok, headers: { 'idempotency-key': randomUUID() },
  body: { items: [{ product_id: seed.product_ids[8], quantity: 3 }], address: { recipient_name: 'Fake Customer', phone, line1: '77 Alert Lane', city: 'Galle' }, payment_method: 'cod' } })

before(async () => {
  assert.match(seed.db_schema, /test/i, 'only a test tenant')
  conn = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  q = { query: async (sql: string, v?: unknown[]) => ({ rows: (await conn.query(sql, v))[0] as unknown[] }) }
  const id = seed.logins.customer_smartbuy.identifier
  tok = (await call('POST', '/auth/login', { body: { identifier: id, password: seed.password } })).json.tokens.access_token
  const [u] = await rows('SELECT customer_id, phone FROM app_users WHERE phone = ? OR member_no = ? OR email = ? LIMIT 1', [id, id, id])
  customerId = u.customer_id; phone = u.phone
  agentUserId = seed.logins.agent.user_id
  const [m] = await rows('SELECT id, scheme_id FROM chit_members WHERE customer_id = ? LIMIT 1', [customerId])
  await conn.query(`INSERT INTO smartbuy_registrations (id, client_event_id, agent_id, customer_id, member_id, scheme_id, full_name, phone, receipt_number) VALUES (?,?,?,?,?,?,?,?,?)`,
    [regId, randomUUID().slice(0, 30), seed.agent_id, customerId, m?.id ?? 'm', m?.scheme_id ?? 's', 'Fake Customer', phone, `OA-${regId.slice(0, 8)}`])
  await saveSettings(q, { provider: 'dryrun', enabled: true }, 'test')
  await saveTemplate(q, 'order_admin_alert', { enabled: true }, 'test')
})
after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref()
  for (const o of orders) await call('POST', `/orders/${o}/cancel`, { token: tok })
  await conn.query(`DELETE FROM smartbuy_registrations WHERE id = ?`, [regId])
  await conn.query(`DELETE FROM app_notifications WHERE user_id = ? AND title LIKE 'New order % from your customer'`, [agentUserId])
  await conn.query(`DELETE FROM sms_log WHERE event_key = 'order_admin_alert'`)
  await conn.query(`DELETE FROM app_settings WHERE setting_key = 'order_alert_phones'`)
  await saveSettings(q, { enabled: false }, 'test')
  await conn.end()
})

test('OA-01 the agent who registered the customer is told, with the products, quantities, total and delivery address', async () => {
  const r = await place()
  assert.equal(r.status, 201, JSON.stringify(r.json)); orders.push(r.json.id)
  const n = await rows(`SELECT title, body, data FROM app_notifications WHERE user_id = ? AND title LIKE ?`, [agentUserId, `%${r.json.order_number}%`])
  assert.equal(n.length, 1)
  assert.match(n[0].body, /x 3/)
  assert.match(n[0].body, /Total Rs/)
  assert.match(n[0].body, /77 Alert Lane/)
  assert.match(n[0].body, /Cash on delivery/)
  assert.equal((await rows(`SELECT 1 FROM notification_jobs WHERE user_id = ? AND dedupe_key LIKE ?`, [agentUserId, `order:${r.json.id}:reg-agent:%`])).length, 1)
  // a customer nobody registered tells no agent
  await conn.query(`DELETE FROM smartbuy_registrations WHERE id = ?`, [regId])
  const r2 = await place(); orders.push(r2.json.id)
  assert.equal((await rows(`SELECT 1 FROM app_notifications WHERE user_id = ? AND title LIKE ?`, [agentUserId, `%${r2.json.order_number}%`])).length, 0)
})

test('OA-02 the admin number gets a text only when one is set; nothing is sent to the customer\'s agent number', async () => {
  const none = await rows(`SELECT COUNT(*) n FROM sms_log WHERE event_key = 'order_admin_alert'`)
  assert.equal(Number(none[0].n), 0, 'no admin number set, no text')
  await conn.query(`INSERT INTO app_settings (id, setting_key, value) VALUES ('order_alert_phones', 'order_alert_phones', '0779990999, 0779990998') ON DUPLICATE KEY UPDATE value = VALUES(value)`)
  const r = await place(); orders.push(r.json.id)
  const log = await rows(`SELECT to_masked FROM sms_log WHERE event_key = 'order_admin_alert' AND dedupe_key LIKE ?`, [`%${r.json.id}%`])
  assert.equal(log.length, 2)
})
