// The push sender against the seeded LOCAL test tenant. Expo is stubbed: nothing leaves this machine.
// Run through `npm test` (scripts/test-run.cjs), which bundles this file with scripts/run-ts.cjs.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { runPushWorker } from '../lib/app/notify'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE as string, 'utf8'))
const schema: string = seed.db_schema
const userA: string = seed.logins.customer_smartbuy.user_id
const userB: string = seed.logins.other_customer.user_id

type Call = { url: string; body: any; headers: Record<string, string>; signal: unknown }
let calls: Call[] = []
let expo: (c: Call) => Response
const realFetch = globalThis.fetch
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const tickets = (one: (to: string) => unknown) => (c: Call) => json({ data: (c.body as Array<{ to: string }>).map(m => one(m.to)) })
const accept = tickets(to => ({ status: 'ok', id: `id-${to}` }))
const refuse = (error: string) => ({ status: 'error', message: 'refused', details: { error } })

let db: Connection
const rows = async (sql: string, v: unknown[] = []) => (await db.query<RowDataPacket[]>(sql, v))[0]

async function job(o: { user?: string; ageHours?: number; attempts?: number } = {}): Promise<string> {
  const id = randomUUID()
  await db.query(
    `INSERT INTO notification_jobs (id, user_id, type, channel, title, body, data, attempts, created_at, next_attempt_at)
     VALUES (?, ?, 'order_status', 'orders', 'Order update', 'Your order is on the way', '{}', ?, DATE_SUB(NOW(), INTERVAL ? HOUR), DATE_SUB(NOW(), INTERVAL 1 MINUTE))`,
    [id, o.user ?? userA, o.attempts ?? 0, o.ageHours ?? 0])
  return id
}
async function ticketed(list: Array<[string, string]>): Promise<string> {
  const id = await job()
  await db.query(`UPDATE notification_jobs SET status='sent', sent_at=DATE_SUB(NOW(), INTERVAL 5 MINUTE), last_error=? WHERE id=?`, [`ticket:${JSON.stringify(list)}`, id])
  return id
}
async function phones(user: string, tokens: string[]) {
  for (const t of tokens) await db.query(`INSERT INTO app_devices (id, user_id, expo_push_token, last_seen_at) VALUES (?, ?, ?, NOW())`, [randomUUID(), user, t])
}
const tokensOf = async (user = userA) => (await rows(`SELECT expo_push_token t FROM app_devices WHERE user_id=? ORDER BY expo_push_token`, [user])).map(r => r.t)
const state = async (id: string) => (await rows(`SELECT status, attempts, last_error, next_attempt_at > NOW() AS later FROM notification_jobs WHERE id=?`, [id]))[0]

before(async () => {
  assert.match(schema, /test/i, 'only a test tenant')
  db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: schema, timezone: '+00:00' })
  await db.query(`SET time_zone = '+00:00'`)
  await db.query(`UPDATE app_users SET notification_settings = NULL WHERE id IN (?, ?)`, [userA, userB])
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const call = { url: String(url), body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string>, signal: init?.signal }
    assert.match(call.url, /^https:\/\/exp\.host\//)
    calls.push(call)
    return expo(call)
  }) as typeof fetch
})
beforeEach(async () => {
  process.env.APP_PUSH_ENABLED = '1'
  process.env.EXPO_ACCESS_TOKEN = 'test-access-token'
  calls = []
  expo = accept
  await db.query(`UPDATE notification_jobs SET status='skipped', last_error='before push test' WHERE status='pending' OR last_error LIKE 'ticket:%'`)
  await db.query(`DELETE FROM app_devices WHERE user_id IN (?, ?)`, [userA, userB])
})
after(async () => {
  globalThis.fetch = realFetch
  await db.end()
  const g = globalThis as unknown as { _posErpPool?: { end(): Promise<void> }; _posErpTenantPools?: Map<string, { end(): Promise<void> }> }
  for (const p of g._posErpTenantPools?.values() ?? []) await p.end()
  await g._posErpPool?.end()
})

test('dry-run (the default) calls nothing', async () => {
  delete process.env.APP_PUSH_ENABLED
  await phones(userA, ['tok-1'])
  const id = await job()
  const r = await runPushWorker(schema)
  assert.equal(r.dryRun, true)
  assert.equal(calls.length, 0)
  assert.equal((await state(id)).last_error, 'dry-run')
})

test('a job older than a day is closed unsent', async () => {
  await phones(userA, ['tok-1'])
  const old = await job({ ageHours: 25 }), fresh = await job({ ageHours: 23 })
  const r = await runPushWorker(schema)
  assert.equal(r.expired, 1)
  assert.equal(r.sent, 1)
  assert.deepEqual([(await state(old)).status, (await state(old)).last_error], ['skipped', 'expired'])
  assert.equal((await state(fresh)).status, 'sent')
  assert.equal(calls.flatMap(c => c.body).length, 1)
})

test('a second run while one is working does nothing', async () => {
  await phones(userA, ['tok-1'])
  const id = await job()
  const name = `push:${schema}`.slice(0, 64)
  await db.query(`SELECT GET_LOCK(?, 0)`, [name])
  try {
    const r = await runPushWorker(schema)
    assert.equal(r.busy, true)
    assert.equal(calls.length, 0)
    assert.equal((await state(id)).status, 'pending')
  } finally { await db.query(`SELECT RELEASE_LOCK(?)`, [name]) }
  assert.equal((await runPushWorker(schema)).sent, 1, 'runs again once the lock is free')
  const free = await rows(`SELECT IS_FREE_LOCK(?) AS free`, [name])
  assert.equal(Number(free[0].free), 1, 'the run released its lock')
})

test('two runs at the same time send a job once', async () => {
  await phones(userA, ['tok-1'])
  await job()
  await Promise.all([runPushWorker(schema), runPushWorker(schema)])
  assert.equal(calls.flatMap(c => c.body).length, 1)
})

test('a slow Expo times out and the job is tried again later', async () => {
  await phones(userA, ['tok-1'])
  const id = await job()
  expo = () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }) }
  assert.equal((await runPushWorker(schema)).failed, 1)
  assert.ok(calls[0].signal instanceof AbortSignal, 'the request has a time limit')
  const s = await state(id)
  assert.deepEqual([s.status, s.attempts, s.last_error, Number(s.later)], ['pending', 1, 'expo request failed: timed out', 1])
})

test('an HTTP error names the status and Expo code', async () => {
  await phones(userA, ['tok-1'])
  const first = await job()
  expo = () => new Response('<html>bad gateway</html>', { status: 502 })
  await runPushWorker(schema)
  assert.equal((await state(first)).last_error, 'expo request failed: HTTP 502')
  expo = () => json({ errors: [{ code: 'UNAUTHORIZED' }] }, 401)
  const second = await job()
  await runPushWorker(schema)
  assert.equal((await state(second)).last_error, 'expo request failed: HTTP 401 UNAUTHORIZED')
})

test('one phone accepting is enough: no resend to it, dead phones removed', async () => {
  await phones(userA, ['tok-ok', 'tok-busy', 'tok-dead'])
  const id = await job()
  expo = tickets(to => to === 'tok-ok' ? { status: 'ok', id: 'ticket-1' } : refuse(to === 'tok-dead' ? 'DeviceNotRegistered' : 'MessageRateExceeded'))
  await runPushWorker(schema)
  await runPushWorker(schema)
  assert.equal(calls.length, 1)
  const s = await state(id)
  assert.deepEqual([s.status, s.last_error], ['sent', 'ticket:[["ticket-1","tok-ok"]]'])
  assert.deepEqual(await tokensOf(), ['tok-busy', 'tok-ok'])
})

test('every phone refused: retried with the reason, failed after the last attempt', async () => {
  await phones(userA, ['tok-1'])
  const first = await job(), last = await job({ attempts: 4 })
  expo = tickets(() => refuse('MessageTooBig'))
  await runPushWorker(schema)
  assert.deepEqual([(await state(first)).status, (await state(first)).last_error], ['pending', 'MessageTooBig: refused'])
  assert.deepEqual([(await state(last)).status, (await state(last)).attempts], ['failed', 5])
})

test('only dead phones: skipped and forgotten', async () => {
  await phones(userA, ['tok-1', 'tok-2'])
  const id = await job()
  expo = tickets(() => refuse('DeviceNotRegistered'))
  await runPushWorker(schema)
  assert.deepEqual([(await state(id)).status, (await state(id)).last_error], ['skipped', 'token removed'])
  assert.deepEqual(await tokensOf(), [])
})

test('requests hold at most 100 messages and never split a job', async () => {
  await phones(userA, Array.from({ length: 60 }, (_, i) => `a-${i}`))
  await phones(userB, Array.from({ length: 60 }, (_, i) => `b-${i}`))
  await job(); await job({ user: userB })
  assert.equal((await runPushWorker(schema)).sent, 2)
  assert.deepEqual(calls.map(c => c.body.length), [60, 60])
})

test('receipts keep the error code, remove dead phones and wait for missing ones', async () => {
  await phones(userA, ['tok-1', 'tok-2', 'tok-3'])
  const bad = await ticketed([['r1', 'tok-1'], ['r2', 'tok-2']])
  const good = await ticketed([['r3', 'tok-3']])
  const waiting = await ticketed([['r4', 'tok-1'], ['r5', 'tok-3']])
  expo = () => json({ data: { r1: refuse('InvalidCredentials'), r2: refuse('DeviceNotRegistered'), r3: { status: 'ok' }, r4: { status: 'ok' } } })
  await runPushWorker(schema)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /getReceipts$/)
  assert.equal(calls[0].headers.authorization, 'Bearer test-access-token')
  assert.deepEqual([...calls[0].body.ids].sort(), ['r1', 'r2', 'r3', 'r4', 'r5'])
  assert.deepEqual([(await state(bad)).status, (await state(bad)).last_error], ['failed', 'receipt:error:InvalidCredentials,DeviceNotRegistered'])
  assert.deepEqual([(await state(good)).status, (await state(good)).last_error], ['sent', 'receipt:ok'])
  assert.match((await state(waiting)).last_error, /^ticket:/)
  assert.deepEqual(await tokensOf(), ['tok-1', 'tok-3'])
})

test('a failed receipt check leaves the job for the next run', async () => {
  const id = await ticketed([['r1', 'tok-1']])
  expo = () => new Response('down', { status: 503 })
  await runPushWorker(schema)
  assert.deepEqual([(await state(id)).status, (await state(id)).last_error], ['sent', 'ticket:[["r1","tok-1"]]'])
})
