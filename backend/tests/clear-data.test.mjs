// Destroys the seeded test tenant's business data, so scripts/test-run.cjs runs it alone, after every other suite.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'

const seed = JSON.parse(readFileSync(process.env.SEED_FILE, 'utf8'))
const BASE = process.env.TEST_BASE_URL || seed.base_url
const conn = (database) => mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database })

test('Clear Data removes stock reservations, including orphaned ones', async () => {
  assert.match(seed.db_schema, /test/i, 'only ever run against a test tenant')
  assert.match(BASE, /localhost|127\.0\.0\.1/, 'only ever run against a local server')
  const saas = await conn(process.env.MYSQL_DATABASE)
  const db = await conn(seed.db_schema)
  try {
    await saas.query('UPDATE companies SET clear_data_password_hash = ?, clear_data_attempts = 0, clear_data_locked_until = NULL WHERE id = ?',
      [await bcrypt.hash('clear-test-password', 10), seed.company_id])
    // An orphan: its order does not exist.
    await db.query(`INSERT INTO stock_reservations (id, order_id, product_id, branch_id, quantity, status) VALUES (?, ?, ?, ?, 1, 'committed')`,
      [randomUUID(), randomUUID(), seed.product_ids[0], seed.branches.main])
    const [[had]] = await db.query('SELECT COUNT(*) AS n FROM stock_reservations')
    assert.ok(had.n > 0)
    const res = await fetch(`${BASE}/api/company/clear-data`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': seed.pos_api_key },
      body: JSON.stringify({ password: 'clear-test-password', cleared_by: 'test' }),
    })
    const json = await res.json()
    assert.equal(json.success, true, JSON.stringify(json))
    const [[left]] = await db.query('SELECT COUNT(*) AS n FROM stock_reservations')
    assert.equal(left.n, 0)
  } finally {
    await saas.end()
    await db.end()
  }
})
