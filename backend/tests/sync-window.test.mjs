// A row stamped in the same second as a PC's download must still reach that PC. Covers the three download endpoints the
// POS uses, on every synced table. Puts a stub row in every table, so `npm test` runs it apart from the other suites.
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import mysql from 'mysql2/promise'

const here = path.dirname(fileURLToPath(import.meta.url))
const seedFile = process.env.SEED_FILE || path.join(here, '..', '.seed-output.json')
if (!existsSync(seedFile)) throw new Error('Run `npm test` (fresh tenant) or `npm run seed:app` first.')
const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
const BASE = process.env.TEST_BASE_URL || seed.base_url
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`

// Every table a till can download, read from the server's own allow-list.
const source = readFileSync(path.join(here, '..', 'lib', 'sync.ts'), 'utf8')
const TABLES = [...source.match(/export const ALLOWED_TABLES = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1])

async function api(method, p, body) {
  const res = await fetch(`${BASE}/api/sync${p}`, {
    method, headers: { 'x-forwarded-for': ip(), 'content-type': 'application/json', 'x-api-key': seed.pos_api_key },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await res.json().catch(() => null)
  assert.equal(res.status, 200, `${method} ${p} -> ${res.status} ${JSON.stringify(json)}`)
  return json
}
async function batch(since) {
  const out = {}
  for (let i = 0; i < TABLES.length; i += 100) {
    const requests = TABLES.slice(i, i + 100).map((table) => ({ table, since: since[table] ?? since.all }))
    Object.assign(out, (await api('POST', '/changes/batch', { requests })).tables)
  }
  return out
}
const changes = async (table, since) => (await api('GET', `/changes?${new URLSearchParams({ table, since })}`)).data
const deletions = async (since) => (await api('GET', `/deletions?${new URLSearchParams({ since })}`)).data
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** MySQL DATETIME text (UTC) for an ISO time, cut to the whole second, as the database stamps rows. */
const second = (iso) => new Date(iso).toISOString().slice(0, 19).replace('T', ' ')

const connect = async () => {
  const c = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema, timezone: '+00:00' })
  await c.query(`SET time_zone = '+00:00'`)
  return c
}
/** Values a table's check constraints insist on. */
const STUB = { product_search_keywords: { scope_type: 'global' } }

let c
const made = [] // [table, id]
/** A stub row; without `updatedAt` the database stamps it, as it does for real writes. */
const insert = async (table, id, updatedAt, conn = c) => {
  made.push([table, id])
  const row = { id, ...STUB[table], ...(updatedAt ? { updated_at: updatedAt } : {}) }
  const keys = Object.keys(row)
  await conn.query(`INSERT INTO \`${table}\` (${[...keys, ...(updatedAt ? [] : ['updated_at'])].join(', ')})
    VALUES (${[...keys.map(() => '?'), ...(updatedAt ? [] : ['CURRENT_TIMESTAMP'])].join(', ')})`, keys.map((k) => row[k]))
}
const tombstones = []
const tombstone = async (deletedAt) => {
  const id = randomUUID()
  tombstones.push(id)
  await c.query(`INSERT INTO sync_deletions (id, table_name, record_id, deleted_at) VALUES (?, 'customers', ?, ?)`, [id, randomUUID(), deletedAt])
  return id
}

before(async () => {
  assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST), 'local database only')
  assert.ok(TABLES.length > 40, 'the allow-list was read')
  await batch({ all: new Date().toISOString() }) // first POS request: the server completes the tenant schema
  c = await connect()
  await c.query(`SET SESSION sql_mode = ''`) // stub rows: only id and updated_at matter here
  await c.query('SET FOREIGN_KEY_CHECKS = 0')
})
after(async () => {
  if (!c) return
  for (const [table, id] of made) await c.query(`DELETE FROM \`${table}\` WHERE id = ?`, [id])
  if (tombstones.length) await c.query('DELETE FROM sync_deletions WHERE id IN (?)', [tombstones])
  await c.end()
})

test('SW-01 every synced table: a row stamped in the same second as the download arrives with the next one', async () => {
  const first = await batch({ all: new Date().toISOString() })
  const broken = TABLES.filter((t) => first[t]?.error || !first[t]?.checkpoint)
  assert.deepEqual(broken, [], 'every table answers with a checkpoint')
  const ids = {}
  for (const table of TABLES) {
    ids[table] = randomUUID()
    // written just after the download, inside the checkpoint's second
    await insert(table, ids[table], second(first[table].checkpoint))
  }
  const next = await batch(Object.fromEntries(TABLES.map((t) => [t, first[t].checkpoint])))
  const missed = TABLES.filter((t) => !next[t].data?.some((row) => String(row.id) === ids[t]))
  assert.deepEqual(missed, [], `${missed.length} of ${TABLES.length} tables missed the row`)
})

test('SW-02 the single-table download does the same, and old rows are not sent again', async () => {
  const checkpoint = (await batch({ all: new Date().toISOString() })).customers.checkpoint
  const same = randomUUID()
  const old = randomUUID()
  await insert('customers', same, second(checkpoint))
  await insert('customers', old, second(Date.parse(checkpoint) - 60_000))
  const ids = (await changes('customers', checkpoint)).map((r) => r.id)
  assert.ok(ids.includes(same), 'same-second row delivered')
  assert.ok(!ids.includes(old), 'a row from a minute earlier is not re-sent')
})

test('SW-03 a row whose save finishes just after the download still arrives', async () => {
  const writer = await connect()
  const id = randomUUID()
  try {
    await writer.query(`SET SESSION sql_mode = ''`)
    await writer.query('SET FOREIGN_KEY_CHECKS = 0')
    await writer.query('START TRANSACTION')
    await insert('customers', id, null, writer) // stamped now, not yet visible
    await sleep(2200)
    const during = (await batch({ all: new Date(Date.now() - 60_000).toISOString() })).customers
    assert.ok(!during.data.some((r) => r.id === id), 'not visible while unsaved')
    await writer.query('COMMIT')
    assert.ok((await changes('customers', during.checkpoint)).some((r) => r.id === id), 'delivered once saved')
  } finally {
    await writer.end()
  }
})

test('SW-04 deletions: one written in the same second as a download is not lost, and none is sent twice', async () => {
  let cursor = new Date(Date.now() - 60_000).toISOString()
  const seen = []
  /** What the POS does: apply the list, then move the cursor to the newest deletion received. */
  const pull = async () => {
    const rows = (await deletions(cursor)).filter((r) => tombstones.includes(r.id))
    for (const row of rows) { seen.push(row.id); if (row.deleted_at > cursor) cursor = row.deleted_at }
    return rows.map((r) => r.id)
  }
  const now = second(Date.now())
  const before_ = await tombstone(now)
  await pull()
  const justAfter = await tombstone(now) // same second, after the download
  await sleep(6500)
  await pull()
  assert.deepEqual([...seen].sort(), [before_, justAfter].sort(), 'each deletion delivered exactly once')
  assert.deepEqual(await pull(), [], 'nothing is repeated afterwards')
})

test('SW-05 deletions stamped ahead of the clock (written before the UTC switch) are still delivered', async () => {
  const ahead = await tombstone(second(Date.now() + 330 * 60_000))
  assert.ok((await deletions(new Date(Date.now() - 60_000).toISOString())).some((r) => r.id === ahead))
})
