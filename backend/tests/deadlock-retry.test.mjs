// A transaction that MySQL picks as a deadlock victim is rolled back and run again; every other error is thrown at once.
// Pure logic with a fake connection: needs no server or database.
import test from 'node:test'
import assert from 'node:assert/strict'
import { inTransactionRetrying, isDeadlock, DEADLOCK_ATTEMPTS } from '../lib/deadlockRetry.ts'

const deadlock = () => Object.assign(new Error('Deadlock found when trying to get lock; try restarting transaction'), { errno: 1213, code: 'ER_LOCK_DEADLOCK' })
const fakeClient = () => {
  const log = []
  return { log, query: async (sql) => { log.push(sql); return { rows: [] } }, release() {} }
}
const noWait = async () => {}

test('DL-01 isDeadlock recognises the MySQL deadlock error and nothing else', () => {
  assert.equal(isDeadlock(deadlock()), true)
  assert.equal(isDeadlock({ errno: 1213 }), true)
  assert.equal(isDeadlock({ code: 'ER_LOCK_DEADLOCK' }), true)
  assert.equal(isDeadlock(Object.assign(new Error('x'), { errno: 1062, code: 'ER_DUP_ENTRY' })), false)
  assert.equal(isDeadlock(new Error('Deadlock found')), false)
  assert.equal(isDeadlock(null), false)
})

test('DL-02 a deadlock rolls the attempt back and runs the work again', async () => {
  const client = fakeClient()
  let runs = 0
  const result = await inTransactionRetrying(client, async () => {
    runs++
    await client.query(`work ${runs}`)
    if (runs < 3) throw deadlock()
    return 'done'
  }, { wait: noWait })
  assert.equal(result, 'done')
  assert.equal(runs, 3)
  assert.deepEqual(client.log, [
    'START TRANSACTION', 'work 1', 'ROLLBACK',
    'START TRANSACTION', 'work 2', 'ROLLBACK',
    'START TRANSACTION', 'work 3', 'COMMIT',
  ])
})

test('DL-03 it gives up after the attempt limit and throws the deadlock', async () => {
  const client = fakeClient()
  let runs = 0
  await assert.rejects(inTransactionRetrying(client, async () => { runs++; throw deadlock() }, { wait: noWait }), isDeadlock)
  assert.equal(runs, DEADLOCK_ATTEMPTS)
  assert.equal(client.log.filter(q => q === 'COMMIT').length, 0)
  assert.equal(client.log.filter(q => q === 'ROLLBACK').length, DEADLOCK_ATTEMPTS)
})

test('DL-04 any other error is rolled back and thrown without a second try', async () => {
  const client = fakeClient()
  let runs = 0
  await assert.rejects(inTransactionRetrying(client, async () => { runs++; throw new Error('Insufficient wallet balance') }, { wait: noWait }), /Insufficient/)
  assert.equal(runs, 1)
  assert.deepEqual(client.log, ['START TRANSACTION', 'ROLLBACK'])
})

test('DL-05 a first-time success commits once and does not wait', async () => {
  const client = fakeClient()
  let waited = 0
  const result = await inTransactionRetrying(client, async () => 42, { wait: async () => { waited++ } })
  assert.equal(result, 42)
  assert.equal(waited, 0)
  assert.deepEqual(client.log, ['START TRANSACTION', 'COMMIT'])
})
