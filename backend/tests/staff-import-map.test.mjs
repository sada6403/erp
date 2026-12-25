// P6c: the pure staff-sheet rules (position -> level, join date, name tidy, who reports to whom). Fake data only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { levelForPosition, kindOfLevel, parseJoinDate, cleanName, pickBoss } from '../lib/app/staffImportMap.ts'

test('SM-01 position -> level, as agreed: Manager = branch manager, Field Officer, Director, AGM (office); anything else is refused', () => {
  assert.equal(levelForPosition(' Manager'), 'branch_manager')
  assert.equal(levelForPosition('Field Officer'), 'field_officer')
  assert.equal(levelForPosition('DIRECTOR'), 'director')
  assert.equal(levelForPosition('AGM'), 'agm')
  assert.equal(levelForPosition('Cashier'), null)
  assert.equal(levelForPosition(''), null)
})
test('SM-02 Director and AGM are office staff (no commission); the rest are field', () => {
  assert.deepEqual(['director', 'agm', 'branch_manager', 'field_officer'].map(l => kindOfLevel(l)), ['office', 'office', 'field', 'field'])
})
test('SM-03 join date is day first and must be a real date', () => {
  assert.equal(parseJoinDate('01.12.2026'), '2026-12-01')
  assert.equal(parseJoinDate('2.11.2026'), '2026-11-02')
  assert.equal(parseJoinDate('2026-12-01'), '2026-12-01')
  assert.equal(parseJoinDate('31.02.2026'), null)
  assert.equal(parseJoinDate('nonsense'), null)
})
test('SM-04 names: spaces tidied, a comma after one initial becomes a dot', () => {
  assert.equal(cleanName('T,Antonythas'), 'T.Antonythas')
  assert.equal(cleanName('  M.  Fake   Person '), 'M. Fake Person')
})
test('SM-05 reports-to: the nearest level above that exists; branch manager only for THIS branch; nobody = null', () => {
  const where = { branchId: 'b1', regionId: null, zoneId: null }
  const bm1 = { staffId: 'bm1', level: 'branch_manager', scopeId: 'b1' }, bm2 = { staffId: 'bm2', level: 'branch_manager', scopeId: 'b2' }
  const agm = { staffId: 'agm', level: 'agm', scopeId: null }, dir = { staffId: 'dir', level: 'director', scopeId: null }
  assert.equal(pickBoss('field_officer', where, [bm2, bm1, agm, dir]), 'bm1')
  assert.equal(pickBoss('field_officer', where, [bm2, agm, dir]), 'agm') // no manager for b1: next level up
  assert.equal(pickBoss('branch_manager', where, [bm1, agm, dir]), 'agm') // a peer is never a boss
  assert.equal(pickBoss('agm', where, [dir]), 'dir')
  assert.equal(pickBoss('director', where, [agm]), null)
  assert.equal(pickBoss('branch_manager', where, []), null)
})
