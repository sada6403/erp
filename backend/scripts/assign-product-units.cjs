// Bulk-assign product units (products.unit + sale_by) through a spreadsheet the owner reviews. TEST AND STAGING COMPANIES ONLY.
//
//   1. propose (read only):   node --env-file=.env scripts/assign-product-units.cjs --company <slug|id> --propose units.csv
//   2. review units.csv: edit new_unit / new_sale_by, put "yes" in approve for each row to change
//   3. check (writes nothing): ... --company <slug|id> --apply units.csv
//   4. apply:                  ... --company <slug|id> --apply units.csv --commit --undo undo.csv
//   Undo: apply undo.csv the same way.
//
// Self-contained on purpose (only mysql2), so it can be copied to a server and run from the backend folder.
// Quantities and prices are never converted: switching a product from pcs to kg keeps the same stock number and price.
const fs = require('fs')

// A company schema must look like a test copy. Running on a live company needs a deliberate code change.
const SAFE_SCHEMA = /_test_/

const UNITS = ['pcs', 'packet', 'kg', 'g', 'l', 'ml', 'box', 'bottle', 'can', 'bundle', 'meter']
const COUNTED = new Set(['pcs', 'packet', 'box', 'bottle', 'can', 'bundle'])
const MEASURED = new Set(['kg', 'g', 'l', 'ltr', 'ml', 'meter', 'm'])

// ── Suggested defaults ──────────────────────────────────────────────────
const SIZE_IN_NAME = /\d+(\.\d+)?\s?(kg|g|gm|ml|l|ltr)(?![a-z])/i
const PACK_WORDS = /\b(packet|pack|pkt|box|dozen)\b/i
const PACKAGED = /\b(soap|shampoo|biscuits?|puff|cracker|wafers|toffee|noodles|maggi|toothpaste|toothbrush|brush|matchbox|bag|bottle|nescafe|marmite|comfort|lysol|vim|rin|rinso|washing|sunlight|sunset|sunquick|essence|milk powder|milko|malt|chocos|samaposha|incense|paththi|sambrani|papadam|short eats|tin|soda|soya meat)\b/i
const LOOSE_OIL = /\boil\b|எண்ணெய்/i
const LOOSE_GOODS = /\b(rice|sugar|dhal|dal|lentils?|flour|attama|kurakkan|rava|semolina|aval|chickpeas|kadalai|gram|payaru|cowpea|kowppi|urad|ulundu|chilli|pepper|cardamom|cumin|fennel|fenugreek|mustard|coriander|turmeric|masala|powder|tea|saraku|sathuma|rasamusu|tamarind|lime|garlic|onion|netthali|almonds|badam|dates|raisins|plums|jaggery|salt)\b|அரிசி|சீனி|பருப்பு|மாவு|தூள்/i

/**
 * Conservative: a unit the shop already set is never changed without approval, and anything that may be sold
 * loose waits for the owner. Only blank units get a pre-approved whole-item default.
 */
function suggest(p) {
  const name = String(p.name || '')
  const unit = String(p.unit || '').trim()
  const lower = unit.toLowerCase()
  const saleBy = p.sale_by === 'weight' ? 'weight' : 'normal'
  const out = (newUnit, newSaleBy, approve, reason) => ({ unit: newUnit, sale_by: newSaleBy, approve, reason })
  if (saleBy === 'weight') return out(unit || 'kg', saleBy, '', 'already set: left as it is')
  if (MEASURED.has(lower)) {
    if (SIZE_IN_NAME.test(name)) return out('pcs', 'normal', '', `CHECK: pack size in the name but the unit is ${unit}: probably counted as pieces`)
    // Rs 10 or more for one gram or millilitre is almost certainly a per-kg or per-litre price
    const big = { g: 'kg', ml: 'l' }[lower]
    if (big && Number(p.selling_price) >= 10) return out(big, 'weight', '', `CHECK: the price looks like per ${big}, not per ${lower}: confirm price and stock are per ${big}`)
    return out(unit, 'weight', '', `CHECK: unit is ${unit} but sold as whole items: approve to sell loose (price and stock per 1 ${unit})`)
  }
  if (lower && lower !== 'pcs') return out(unit, saleBy, '', 'already set: left as it is')
  // From here the unit is blank, or "pcs", which may be only the default.
  const whole = (newUnit, reason) => !lower ? out(newUnit, 'normal', 'yes', reason)
    : newUnit === 'pcs' ? out(unit, 'normal', '', 'no change needed')
      : out(newUnit, 'normal', '', `optional: ${reason}`)
  if (Number(p.variants) > 0) return whole('pcs', 'has variants: counted')
  if (SIZE_IN_NAME.test(name)) return whole('pcs', 'pack size in the name: counted as pieces')
  if (PACK_WORDS.test(name)) return whole('packet', 'name says pack / box / dozen')
  if (PACKAGED.test(name)) return whole('pcs', 'packaged item: counted as pieces')
  if (LOOSE_OIL.test(name)) return out('l', 'weight', '', 'CHECK: loose only if the price is per 1 L and stock is counted in litres')
  if (LOOSE_GOODS.test(name)) return out('kg', 'weight', '', 'CHECK: loose only if the price is per 1 kg and stock is counted in kg')
  return whole('pcs', 'no sign it is sold loose: counted as pieces')
}

// ── CSV ─────────────────────────────────────────────────────────────────
const COLUMNS = ['product_id', 'sku', 'name', 'category', 'selling_price', 'stock', 'current_unit', 'current_sale_by', 'new_unit', 'new_sale_by', 'approve', 'reason', 'base_uom']
const cell = v => {
  let s = v === null || v === undefined ? '' : String(v)
  if (/^[=+@\t\r]|^-(?!\d)/.test(s)) s = `'${s}` // never let a spreadsheet run a product name as a formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const toCsv = rows => '﻿' + [COLUMNS.join(','), ...rows.map(r => COLUMNS.map(c => cell(r[c])).join(','))].join('\r\n') + '\r\n'

function parseCsv(text) {
  const rows = []
  let row = [], field = '', quoted = false
  const s = text.replace(/^﻿/, '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++ } else if (ch === '"') quoted = false; else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++
      row.push(field); rows.push(row); row = []; field = ''
    } else field += ch
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  const head = rows.shift() || []
  for (const c of ['product_id', 'current_unit', 'current_sale_by', 'new_unit', 'new_sale_by', 'approve']) {
    if (!head.includes(c)) throw new Error(`CSV is missing the "${c}" column`)
  }
  return rows.filter(r => r.some(v => v !== '')).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])))
}

/** Approved rows, validated. Any bad row stops the whole run. A blank new_unit is only valid in an undo file. */
function approvedRows(rows) {
  const errors = [], seen = new Set(), out = []
  rows.forEach((r, i) => {
    if (!['yes', 'y'].includes(String(r.approve).trim().toLowerCase())) return
    const unit = String(r.new_unit).trim().toLowerCase()
    const saleBy = String(r.new_sale_by).trim().toLowerCase()
    const restoring = r.reason === 'undo'
    const where = `line ${i + 2} (${r.name || r.product_id})`
    if (seen.has(r.product_id)) errors.push(`${where}: listed twice`)
    seen.add(r.product_id)
    if (!restoring && !UNITS.includes(unit)) errors.push(`${where}: unit "${r.new_unit}" is not one of ${UNITS.join(', ')}`)
    if (!['normal', 'weight'].includes(saleBy)) errors.push(`${where}: new_sale_by must be normal or weight`)
    if (!restoring && saleBy === 'weight' && COUNTED.has(unit)) errors.push(`${where}: ${unit} cannot be sold loose`)
    out.push({ ...r, new_unit: restoring ? String(r.new_unit) : unit, new_sale_by: saleBy })
  })
  if (errors.length) throw new Error(`Nothing was changed.\n${errors.join('\n')}`)
  return out
}

// ── Database ────────────────────────────────────────────────────────────
async function openCompany(key) {
  const mysql = require('mysql2/promise')
  const db = await mysql.createConnection({ host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT || 3306), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD, database: process.env.MYSQL_DATABASE })
  const [rows] = await db.query('SELECT name, db_schema FROM companies WHERE slug = ? OR id = ?', [key, key])
  if (rows.length !== 1) throw new Error(`Expected one company for "${key}", found ${rows.length}`)
  const schema = rows[0].db_schema
  if (!SAFE_SCHEMA.test(schema) || !/^[A-Za-z0-9_]+$/.test(schema)) throw new Error(`Refusing: "${rows[0].name}" (${schema}) is not a test or staging copy.`)
  await db.query(`USE \`${schema}\``)
  await db.query("SET time_zone = '+00:00'") // the API stamps rows in UTC
  console.log(`Company: ${rows[0].name}  (${schema})`)
  return db
}

async function propose(db, file) {
  await db.query('SET SESSION TRANSACTION READ ONLY')
  const [products] = await db.query(`SELECT p.id, p.sku, p.name, c.name AS category, p.selling_price, p.unit, p.sale_by,
      (SELECT COALESCE(SUM(s.quantity), 0) FROM stocks s WHERE s.product_id = p.id) AS stock,
      (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS variants
    FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.is_active = 1 ORDER BY c.name, p.name`)
  const rows = products.map(p => {
    const s = suggest(p)
    return { product_id: p.id, sku: p.sku, name: p.name, category: p.category, selling_price: p.selling_price, stock: p.stock, current_unit: p.unit, current_sale_by: p.sale_by, new_unit: s.unit, new_sale_by: s.sale_by, approve: s.approve, reason: s.reason }
  })
  rows.sort((a, b) => Number(b.reason.startsWith('CHECK')) - Number(a.reason.startsWith('CHECK'))) // decisions first
  fs.writeFileSync(file, toCsv(rows), { flag: 'wx' }) // never overwrite a reviewed file
  const count = f => rows.filter(f).length
  console.log(`${rows.length} active products -> ${file}`)
  console.log(`  pre-approved whole items: ${count(r => r.approve === 'yes')} (pieces ${count(r => r.approve === 'yes' && r.new_unit === 'pcs')}, packets ${count(r => r.approve === 'yes' && r.new_unit === 'packet')})`)
  console.log(`  waiting for your decision (loose?): ${count(r => r.reason.startsWith('CHECK'))}`)
  console.log(`  already set, left alone: ${count(r => r.reason.startsWith('already') || r.reason === 'no change needed')}`)
  console.log(`  optional relabel (not approved): ${count(r => r.reason.startsWith('optional'))}`)
}

async function apply(db, file, commit, undoFile) {
  const wanted = approvedRows(parseCsv(fs.readFileSync(file, 'utf8')))
  if (commit && !undoFile) throw new Error('--commit needs --undo <file> to record the previous values')
  if (commit && fs.existsSync(undoFile)) throw new Error(`${undoFile} already exists`)
  if (!commit) await db.query('SET SESSION TRANSACTION READ ONLY')
  const undo = [], skipped = []
  await db.query('START TRANSACTION')
  try {
    for (const r of wanted) {
      const [[p]] = await db.query(`SELECT id, name, unit, sale_by FROM products WHERE id = ?${commit ? ' FOR UPDATE' : ''}`, [r.product_id])
      if (!p) { skipped.push(`${r.name || r.product_id}: no such product`); continue }
      const unit = p.unit ?? ''
      if (unit !== r.current_unit || p.sale_by !== r.current_sale_by) { skipped.push(`${p.name}: changed since the file was made (now ${unit || 'blank'} / ${p.sale_by})`); continue }
      // The POS reads a product's unit from its base product_uom row first, so that row has to follow.
      const [[base]] = await db.query('SELECT uom_name FROM product_uom WHERE product_id = ? AND is_base = 1 LIMIT 1', [p.id])
      const newBase = r.base_uom || r.new_unit
      const productSame = unit === r.new_unit && p.sale_by === r.new_sale_by
      const baseSame = !base || !newBase || base.uom_name === newBase
      if (productSame && baseSame) continue
      undo.push({ product_id: p.id, name: p.name, current_unit: r.new_unit, current_sale_by: r.new_sale_by, new_unit: unit, new_sale_by: p.sale_by, approve: 'yes', reason: 'undo', base_uom: base ? base.uom_name : '' })
      console.log(`  ${p.name}: ${unit || 'blank'}/${p.sale_by} -> ${r.new_unit || 'blank'}/${r.new_sale_by}`)
      if (!commit) continue
      await db.query('UPDATE products SET unit = ?, sale_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [r.new_unit || null, r.new_sale_by, p.id])
      if (!baseSame) await db.query('UPDATE product_uom SET uom_name = ?, updated_at = UTC_TIMESTAMP() WHERE product_id = ? AND is_base = 1', [newBase, p.id])
    }
    // Written before COMMIT: if the record of old values cannot be saved, nothing changes.
    if (commit && undo.length) fs.writeFileSync(undoFile, toCsv(undo), { flag: 'wx' })
    await db.query(commit ? 'COMMIT' : 'ROLLBACK')
  } catch (e) { await db.query('ROLLBACK'); throw e }
  for (const s of skipped) console.log(`  SKIPPED ${s}`)
  console.log(`${commit ? 'Changed' : 'Would change'} ${undo.length} of ${wanted.length} approved rows; skipped ${skipped.length}.${commit ? (undo.length ? ` Undo file: ${undoFile}` : '') : ' Nothing written (add --commit --undo <file>).'}`)
}

async function main(argv) {
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  const company = arg('--company'), proposeFile = arg('--propose'), applyFile = arg('--apply')
  if (!company || !!proposeFile === !!applyFile) throw new Error('usage: --company <slug|id> (--propose <out.csv> | --apply <reviewed.csv> [--commit --undo <undo.csv>])')
  const db = await openCompany(company)
  try { await (proposeFile ? propose(db, proposeFile) : apply(db, applyFile, argv.includes('--commit'), arg('--undo'))) } finally { await db.end() }
}

module.exports = { suggest, parseCsv, toCsv, approvedRows, SAFE_SCHEMA }
if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1) })
