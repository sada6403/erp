// scripts/assign-product-units.cjs against the seeded LOCAL test tenant. Changes product units, so scripts/test-run.cjs runs it
// after the API suites.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import mysql from 'mysql2/promise'

const { suggest, parseCsv, toCsv, approvedRows, SAFE_SCHEMA } = createRequire(import.meta.url)('../scripts/assign-product-units.cjs')
const seed = JSON.parse(readFileSync(process.env.SEED_FILE, 'utf8'))

test('suggestions: only whole items are pre-approved; anything possibly loose waits for the owner', () => {
  const s = (name, extra = {}) => { const r = suggest({ name, unit: null, sale_by: 'normal', ...extra }); return [r.unit, r.sale_by, r.approve] }
  assert.deepEqual(s('Anchor Milk Powder 400g'), ['pcs', 'normal', 'yes'])
  assert.deepEqual(s('Coconut Oil 700 ml'), ['pcs', 'normal', 'yes'])
  assert.deepEqual(s('Matchbox Dozen'), ['packet', 'normal', 'yes'])
  assert.deepEqual(s('Salt / Salt Packet (உப்பு)'), ['packet', 'normal', 'yes'])
  assert.deepEqual(s('Lux Soap (லக்ஸ் சோப்)'), ['pcs', 'normal', 'yes'])
  assert.deepEqual(s('Sunlight Washing Powder'), ['pcs', 'normal', 'yes'])
  assert.deepEqual(s('Sunquick'), ['pcs', 'normal', 'yes'])
  assert.deepEqual(s('Keeri Samba Rice (கீரி சம்பா)'), ['kg', 'weight', ''])
  assert.deepEqual(s('சிவப்பு சீனி'), ['kg', 'weight', ''])
  assert.deepEqual(s('Coconut Oil'), ['l', 'weight', ''])
  assert.deepEqual(s('Attakari Rice', { unit: 'kg', sale_by: 'weight' }), ['kg', 'weight', ''])
  assert.deepEqual(s('Rice Cooker', { variants: 2 }), ['pcs', 'normal', 'yes'])
})

test('suggestions on a catalog with units already set: nothing pre-approved; measured-but-whole items are flagged', () => {
  const r = (name, unit, extra = {}) => suggest({ name, unit, sale_by: 'normal', ...extra })
  const s = (...a) => { const x = r(...a); return [x.unit, x.sale_by, x.approve, x.reason.split(':')[0]] }
  assert.deepEqual(s('ATTAKARI', 'kg', { selling_price: 240 }), ['kg', 'weight', '', 'CHECK'])
  assert.deepEqual(s('Vanilla Essence', 'ml'), ['ml', 'weight', '', 'CHECK'])
  assert.deepEqual(s('PULI', 'g', { selling_price: '800.000000' }), ['kg', 'weight', '', 'CHECK'])
  assert.deepEqual(s('Rice Flour 1kg', 'kg'), ['pcs', 'normal', '', 'CHECK'])
  assert.deepEqual(s('Sun Flower Oil', 'pcs'), ['l', 'weight', '', 'CHECK'])
  assert.deepEqual(s('Manjal Thool powder', 'pcs'), ['kg', 'weight', '', 'CHECK'])
  assert.deepEqual(s('LUX SOAP', 'pcs'), ['pcs', 'normal', '', 'no change needed'])
  assert.deepEqual(s('Match Box', 'pcs'), ['packet', 'normal', '', 'optional'])
  assert.deepEqual(s('ANCHOR 400G', 'box'), ['box', 'normal', '', 'already set'])
})

test('CSV: round trip with commas, quotes and Tamil; bad approved rows stop the run; formulas are neutralised', () => {
  const row = { product_id: 'p1', name: 'Rice, "red" அரிசி', current_unit: '', current_sale_by: 'normal', new_unit: 'kg', new_sale_by: 'weight', approve: 'YES' }
  const [back] = parseCsv(toCsv([row]))
  assert.equal(back.name, row.name)
  assert.equal(approvedRows([back]).length, 1)
  assert.equal(approvedRows([{ ...back, approve: '' , new_unit: 'junk' }]).length, 0, 'unapproved rows are ignored')
  assert.throws(() => approvedRows([{ ...back, new_unit: 'litres' }]), /Nothing was changed/)
  assert.throws(() => approvedRows([{ ...back, new_unit: 'packet', new_sale_by: 'weight' }]), /cannot be sold loose/)
  assert.throws(() => approvedRows([{ ...back, new_unit: '' }]), /Nothing was changed/)
  assert.throws(() => approvedRows([back, back]), /listed twice/)
  assert.equal(parseCsv(toCsv([{ ...row, name: '=1+1' }]))[0].name, "'=1+1")
})

test('refuses anything that is not a test or staging copy', () => {
  assert.equal(SAFE_SCHEMA.test('pos_erp_tk_fresh_choice_mvosvd1q'), false)
  assert.equal(SAFE_SCHEMA.test('pos_erp_app_test_company_tkcopy'), true)
})

test('propose reads only; apply needs --commit; the POS base unit follows; changed rows are skipped; undo restores', async () => {
  assert.match(seed.db_schema, SAFE_SCHEMA)
  const dir = mkdtempSync(path.join(tmpdir(), 'units-'))
  const file = n => path.join(dir, n)
  const run = (...args) => spawnSync(process.execPath, ['--env-file=.env', 'scripts/assign-product-units.cjs', '--company', seed.company_id, ...args], { encoding: 'utf8' })
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: +process.env.MYSQL_PORT, user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: seed.db_schema })
  const [tea, spice, seeds] = [seed.product_ids[3], seed.product_ids[4], seed.product_ids[8]]
  const state = async () => {
    const [rows] = await db.query('SELECT id, unit, sale_by FROM products ORDER BY id')
    const [uom] = await db.query('SELECT product_id, uom_name FROM product_uom ORDER BY product_id')
    return JSON.stringify([rows, uom])
  }
  try {
    await db.query('UPDATE products SET unit = NULL WHERE id = ?', [spice])
    await db.query('INSERT INTO product_uom (id, product_id, uom_name, conversion_factor, is_base) VALUES (?, ?, ?, 1, 1)', [randomUUID(), tea, 'pcs'])
    const before = await state()

    const p = run('--propose', file('review.csv'))
    assert.equal(p.status, 0, p.stderr)
    assert.equal(await state(), before, 'propose writes nothing')
    const rows = parseCsv(readFileSync(file('review.csv'), 'utf8'))
    const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM products WHERE is_active = 1')
    assert.equal(rows.length, n)
    assert.notEqual(run('--propose', file('review.csv')).status, 0, 'never overwrites a reviewed file')

    // the owner's review: three rows approved, nothing else
    const edit = { [tea]: ['packet', 'normal'], [spice]: ['packet', 'normal'], [seeds]: ['kg', 'weight'] }
    for (const r of rows) {
      const e = edit[r.product_id]
      Object.assign(r, e ? { new_unit: e[0], new_sale_by: e[1], approve: 'yes' } : { approve: '' })
    }
    writeFileSync(file('reviewed.csv'), toCsv(rows))
    await db.query("UPDATE products SET unit = 'box' WHERE id = ?", [seeds]) // changed after the file was made
    const edited = await state()

    const dry = run('--apply', file('reviewed.csv'))
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /Would change 2 of 3/)
    assert.equal(await state(), edited, 'dry run writes nothing')
    assert.notEqual(run('--apply', file('reviewed.csv'), '--commit').status, 0, '--commit needs --undo')

    const done = run('--apply', file('reviewed.csv'), '--commit', '--undo', file('undo.csv'))
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /SKIPPED .*changed since/)
    const get = async id => (await db.query('SELECT unit, sale_by FROM products WHERE id = ?', [id]))[0][0]
    assert.deepEqual({ ...(await get(tea)) }, { unit: 'packet', sale_by: 'normal' })
    assert.deepEqual({ ...(await get(spice)) }, { unit: 'packet', sale_by: 'normal' })
    assert.deepEqual({ ...(await get(seeds)) }, { unit: 'box', sale_by: 'normal' })
    const [[base]] = await db.query('SELECT uom_name FROM product_uom WHERE product_id = ?', [tea])
    assert.equal(base.uom_name, 'packet')

    const undo = run('--apply', file('undo.csv'), '--commit', '--undo', file('redo.csv'))
    assert.equal(undo.status, 0, undo.stderr)
    assert.equal(await state(), edited, 'undo puts every value back, including blank units and the POS base unit')
  } finally {
    await db.end()
    rmSync(dir, { recursive: true, force: true })
  }
})
