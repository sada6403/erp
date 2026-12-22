import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as XLSX from 'xlsx'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  settings: {} as Record<string, unknown>,
  openPath: '', savePath: '',
}))
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'product-spreadsheet-'))
vi.mock('electron', () => ({
  app: { getPath: () => temp, isPackaged: false },
  ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => state.handlers.set(name, handler), on: () => {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [state.openPath] }),
    showSaveDialog: async () => ({ canceled: false, filePath: state.savePath }),
  },
  net: { request: () => { throw new Error('No network in spreadsheet QA') } },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: { isEncryptionAvailable: () => false },
}))
vi.mock('electron-store', () => ({ default: class {
  get(key: string, fallback?: unknown) { return state.settings[key] ?? fallback }
  set(key: string, value: unknown) { state.settings[key] = value }
  delete(key: string) { delete state.settings[key] }
} }))
vi.mock('../services/syncService', () => ({ getSyncService: () => ({ runSoon() {} }) }))

let db: import('better-sqlite3').Database
const branchId = 'b1111111-1111-4111-8111-111111111111'
async function call(channel: string, ...args: unknown[]) {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`Missing handler ${channel}`)
  return handler({}, ...args)
}
async function importRows(rows: Record<string, unknown>[], strategy = 'override') {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Products')
  state.openPath = path.join(temp, 'import.xlsx')
  XLSX.writeFile(book, state.openPath)
  return call('products:importExcel', { duplicateStrategy: strategy })
}
beforeAll(async () => {
  const { initDatabase, getDb } = await import('../database')
  await initDatabase()
  db = getDb()
  db.prepare('INSERT INTO branches (id, name, is_active) VALUES (?, ?, 1)').run('qa-template-nedunkerny', 'NEDUNKERNY')
  state.settings.app_settings = { business_type: 'furniture' }
  state.settings.auth_user = { id: 'u9999999-9999-4999-8999-999999999999', branch_id: branchId, permissions: { all: true } }
  const { registerProductHandlers } = await import('../ipc/products')
  registerProductHandlers({ handle: (name: string, handler: any) => state.handlers.set(name, handler) } as any)
})
afterAll(() => { db?.close() })

describe('furniture full product spreadsheet', () => {
  it('downloads full product details and dynamic branch stock columns, with text barcodes', async () => {
    state.savePath = path.join(temp, 'template.xlsx')
    expect((await call('products:downloadTemplate')).success).toBe(true)
    const book = XLSX.readFile(state.savePath)
    const sheet = book.Sheets.Products
    const headers = XLSX.utils.sheet_to_json(sheet, { header: 1 })[0] as string[]
    expect(headers).toEqual(['Product Name', 'SKU', 'Category', 'Cost Price', 'Selling Price', 'Stock (Main Branch)', 'Stock (NEDUNKERNY)', 'Discount Percentage', 'Barcode', 'Supplier', 'Unit', 'Tax Rate', 'Min Stock Level', 'Description'])
    expect(sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf('Barcode') })].t).toBe('s')
    expect(book.SheetNames).toEqual(['Products', 'Instructions'])
  })

  it('saves complete product fields, creates supplier, and syncs values with branch stock', async () => {
    const result = await importRows([{
      'Product Name': 'QA Furniture Sofa', SKU: 'QA-SOFA', Category: 'Furniture',
      'Cost Price': 5000, 'Selling Price': 7500, 'Wholesale Price': 6500,
      'Stock (Main Branch)': 6, 'Discount Percentage': 5, Barcode: '0012345678901',
      Supplier: 'QA Furniture Supplier', Unit: 'pcs', 'Tax Rate': 8, 'Min Stock Level': 0,
      Description: 'Three-seat sofa', Brand: 'QA Brand', 'Short Name': 'SOFA', ISBN: '00123',
      'Rack No': 'R2', Weight: 12.5, 'Image URL': 'https://example.invalid/sofa.jpg',
      'Not For Sale': 'No', 'Enable EMI': 'Yes', 'Manage Stock': 'Yes', 'Fast Product': 'Yes',
      'Sale As Latest Price': 'No', 'Sale By': 'normal', 'Employee Commission': 2,
      'Commission Type': 'percent', 'Custom Field 1': 'Wood', 'Custom Field 2': 'Brown',
      'Custom Field 3': 'Large', 'Is Active': 'Yes', 'Stock Date': '16/09/2026',
    }])
    expect(result.success).toBe(true)
    expect(result.data.errors).toEqual([])
    const product = db.prepare('SELECT * FROM products WHERE sku=?').get('QA-SOFA') as Record<string, unknown>
    expect(product).toMatchObject({ name: 'QA Furniture Sofa', brand: 'QA Brand', wholesale_price: 6500, barcode: '0012345678901', min_stock_level: 0, alert_qty: 0, weight: 12.5, enable_emi: 1, fast_product: 1, employee_commission: 2, commission_type: 'percent', sort_name: 'SOFA', isbn: '00123', rack_no: 'R2', custom_field1: 'Wood', custom_field2: 'Brown', custom_field3: 'Large' })
    expect(db.prepare('SELECT name FROM suppliers WHERE id=?').get(product.supplier_id)).toEqual({ name: 'QA Furniture Supplier' })
    expect(db.prepare('SELECT quantity FROM stocks WHERE product_id=? AND branch_id=?').get(product.id, branchId)).toEqual({ quantity: 6 })
    const sync = db.prepare("SELECT payload FROM sync_queue WHERE table_name='products' AND record_id=?").get(product.id) as { payload: string }
    expect(JSON.parse(sync.payload)).toMatchObject({ brand: 'QA Brand', wholesale_price: 6500, enable_emi: 1 })
  })

  it('imports the downloaded workbook itself and ignores its instruction sheet', async () => {
    state.openPath = state.savePath
    const result = await call('products:importExcel', { duplicateStrategy: 'override' })
    expect(result.success).toBe(true)
    expect(result.data.errors).toEqual([])
    expect(result.data.imported).toBe(2)
    expect(db.prepare('SELECT selling_price FROM products WHERE sku=?').get('C001')).toEqual({ selling_price: 7500 })
    expect(db.prepare('SELECT selling_price FROM products WHERE sku=?').get('T001')).toEqual({ selling_price: 15000 })
  })

  it('continues accepting the original six-column sheet and holds unknown branches pending', async () => {
    const result = await importRows([{ Branch: 'QA NEW FURNITURE BRANCH', 'Stock Date': '16/09/2026', 'Item Code': 'QA-BED', Description: 'QA Furniture Bed', Qty: 9, 'Sale Price': 36900 }])
    expect(result.data.errors).toEqual([])
    const product = db.prepare('SELECT * FROM products WHERE sku=?').get('QA-BED') as Record<string, unknown>
    expect(product.selling_price).toBe(36900)
    expect(db.prepare('SELECT quantity, branch_name FROM pending_branch_stocks WHERE product_id=?').get(product.id)).toEqual({ quantity: 9, branch_name: 'QA NEW FURNITURE BRANCH' })
  })

  it('preserves optional existing fields on fill-empty and accepts explicit zeros on override', async () => {
    const row = { 'Product Name': 'QA Furniture Sofa', SKU: 'QA-SOFA', Brand: 'Updated Brand', 'Wholesale Price': 0, 'Enable EMI': 'No' }
    expect((await importRows([row], 'fill_empty')).data.errors).toEqual([])
    expect(db.prepare('SELECT brand, wholesale_price, enable_emi FROM products WHERE sku=?').get('QA-SOFA')).toEqual({ brand: 'QA Brand', wholesale_price: 6500, enable_emi: 1 })
    expect((await importRows([row], 'override')).data.errors).toEqual([])
    expect(db.prepare('SELECT brand, wholesale_price, enable_emi FROM products WHERE sku=?').get('QA-SOFA')).toEqual({ brand: 'Updated Brand', wholesale_price: 0, enable_emi: 0 })
  })

  it('does not use a stock date as quantity when stock cells are blank', async () => {
    const result = await importRows([{ 'Product Name': 'QA No Stock', SKU: 'QA-NOSTOCK', 'Stock (Main Branch)': '', 'Stock Date': '16/09/2026', Branch: '', Qty: '' }])
    expect(result.data.errors).toEqual([])
    const product = db.prepare('SELECT id FROM products WHERE sku=?').get('QA-NOSTOCK') as { id: string }
    expect(db.prepare('SELECT COUNT(*) AS count FROM stocks WHERE product_id=?').get(product.id)).toEqual({ count: 0 })
  })

  it('rejects invalid product options before creating the product', async () => {
    const result = await importRows([{ 'Product Name': 'QA Invalid', SKU: 'QA-INVALID', 'Enable EMI': 'maybe' }])
    expect(result.data.errors[0]).toMatch(/Enable EMI must be/)
    expect(db.prepare('SELECT id FROM products WHERE sku=?').get('QA-INVALID')).toBeUndefined()
  })
})

describe('furniture import mapping preview', () => {
  async function open(rows: Record<string, unknown>[]) {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ Branch: 'Summary', Units: 999 }]), 'Branch Summary')
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Consolidated Stock')
    state.openPath = path.join(temp, 'preview.xlsx')
    XLSX.writeFile(book, state.openPath)
    const response = await call('products:importPreview:open')
    expect(response.success).toBe(true)
    expect(response.data.selectedSheet).toBe('Consolidated Stock')
    return response.data
  }
  const request = (file: any, extra: Record<string, unknown> = {}) => ({ sessionId: file.sessionId, sheetName: file.selectedSheet, headerRow: file.headerRow, mapping: file.mapping, duplicateStrategy: 'override', ...extra })

  it('previews explicit custom mappings without writes and imports exactly once after confirmation', async () => {
    const before = db.prepare('SELECT COUNT(*) AS count FROM products').get()
    const file = await open([{ Outlet: 'Main Branch', Model: 'PREVIEW-01', Title: 'Preview Armchair', Buy: 120, MRP: 250, Available: 3, Recorded: '16/09/2026' }])
    expect(db.prepare('SELECT COUNT(*) AS count FROM products').get()).toEqual(before)
    const mapping = { ...file.mapping, Branch: 0, SKU: 1, 'Product Name': 2, 'Cost Price': 3, 'Selling Price': 4, Qty: 5, 'Stock Date': 6 }
    const preview = await call('products:importPreview:review', request(file, { mapping }))
    expect(preview.data.errors).toEqual([])
    expect(preview.data.branches).toEqual([expect.objectContaining({ name: 'Main Branch', fileQty: 3, importQty: 3, exists: true })])
    expect(db.prepare('SELECT COUNT(*) AS count FROM products').get()).toEqual(before)
    const saved = await call('products:importExcel', { reviewId: preview.data.reviewId })
    expect(saved.success).toBe(true)
    expect(saved.data.errors).toEqual([])
    const product = db.prepare('SELECT id, cost_price, selling_price FROM products WHERE sku=?').get('PREVIEW-01') as any
    expect(product).toMatchObject({ cost_price: 120, selling_price: 250 })
    expect(db.prepare('SELECT quantity FROM stocks WHERE product_id=? AND branch_id=?').get(product.id, branchId)).toEqual({ quantity: 3 })
    expect((await call('products:importExcel', { reviewId: preview.data.reviewId })).success).toBe(false)
  })

  it('blocks duplicate branch/product rows and missing or invalid data before writes', async () => {
    const before = db.prepare('SELECT COUNT(*) AS count FROM products').get()
    const file = await open([
      { Branch: 'Main Branch', SKU: 'PREVIEW-DUP', 'Product Name': 'Preview Duplicate', Qty: 2, 'Selling Price': 50 },
      { Branch: 'Main Branch', SKU: 'PREVIEW-DUP', 'Product Name': 'Preview Duplicate', Qty: 3, 'Selling Price': 50 },
      { Branch: 'Main Branch', SKU: '', 'Product Name': 'Missing Code', Qty: -2, 'Selling Price': 'invalid' },
    ])
    const preview = await call('products:importPreview:review', request(file))
    expect(preview.data.reviewId).toBeUndefined()
    expect(preview.data.errors.map((issue: any) => issue.message).join(' ')).toMatch(/Repeated PREVIEW-DUP/)
    expect(preview.data.errors.some((issue: any) => issue.field === 'SKU')).toBe(true)
    expect(preview.data.errors.some((issue: any) => issue.field === 'Selling Price')).toBe(true)
    expect(db.prepare('SELECT COUNT(*) AS count FROM products').get()).toEqual(before)
  })

  it('shows wide branch totals and keeps unknown branches pending after confirmation', async () => {
    const file = await open([{ SKU: 'PREVIEW-WIDE', 'Product Name': 'Preview Wide Table', 'Selling Price': 300, 'Cost Price': 200, 'Stock (Main Branch)': 2, 'Stock (NEDUNKERNY)': 4, 'Stock (PREVIEW UNKNOWN)': 7 }])
    const preview = await call('products:importPreview:review', request(file))
    expect(preview.data.errors).toEqual([])
    expect(preview.data.branches.reduce((sum: number, branch: any) => sum + branch.fileQty, 0)).toBe(13)
    expect(preview.data.branches.find((branch: any) => branch.name === 'PREVIEW UNKNOWN')).toMatchObject({ exists: false, importQty: 7 })
    expect((await call('products:importExcel', { reviewId: preview.data.reviewId })).data.errors).toEqual([])
    const product = db.prepare('SELECT id FROM products WHERE sku=?').get('PREVIEW-WIDE') as any
    expect(db.prepare('SELECT quantity FROM pending_branch_stocks WHERE product_id=?').get(product.id)).toEqual({ quantity: 7 })
    expect(db.prepare('SELECT SUM(quantity) AS quantity FROM stocks WHERE product_id=?').get(product.id)).toEqual({ quantity: 6 })
  })

  it('requires a chosen branch for generic quantities and reports stock preserved by fill-empty', async () => {
    const file = await open([{ SKU: 'PREVIEW-01', 'Product Name': 'Preview Armchair', Qty: 9 }])
    const invalid = await call('products:importPreview:review', request(file))
    expect(invalid.data.errors.some((issue: any) => issue.field === 'Branch')).toBe(true)
    const preview = await call('products:importPreview:review', request(file, { defaultBranchId: branchId, duplicateStrategy: 'fill_empty' }))
    expect(preview.data.errors).toEqual([])
    expect(preview.data.branches[0]).toMatchObject({ fileQty: 9, importQty: 0, preservedRows: 1 })
  })

  it('does not leak an ignored purchase price into the sale price or merge matching names with other SKUs', async () => {
    const file = await open([{ SKU: 'PREVIEW-OTHER-MODEL', 'Product Name': 'Preview Armchair', 'Cost Price': 99 }])
    const preview = await call('products:importPreview:review', request(file))
    expect(preview.data.errors).toEqual([])
    expect(preview.data.warnings.some((issue: any) => issue.field === 'Selling Price')).toBe(true)
    expect((await call('products:importExcel', { reviewId: preview.data.reviewId })).data.errors).toEqual([])
    expect(db.prepare('SELECT selling_price FROM products WHERE sku=?').get('PREVIEW-OTHER-MODEL')).toEqual({ selling_price: 0 })
    expect(db.prepare('SELECT COUNT(*) AS count FROM products WHERE name=?').get('Preview Armchair')).toEqual({ count: 2 })
  })

  it('rejects stale previews before any import and permits a fresh review', async () => {
    const file = await open([{ SKU: 'PREVIEW-STALE', 'Product Name': 'Preview Stale', 'Selling Price': 200 }])
    const preview = await call('products:importPreview:review', request(file))
    db.prepare('UPDATE products SET cost_price=cost_price+1 WHERE sku=?').run('PREVIEW-01')
    const result = await call('products:importExcel', { reviewId: preview.data.reviewId })
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/changed after this preview/)
    expect(db.prepare('SELECT id FROM products WHERE sku=?').get('PREVIEW-STALE')).toBeUndefined()
    const fresh = await call('products:importPreview:review', request(file))
    expect(fresh.data.reviewId).toBeTruthy()
    expect(fresh.data.reviewId).not.toBe(preview.data.reviewId)
  })

  it('keeps confirmed mapping snapshots independent of later source-file edits and honors zeros on override', async () => {
    const file = await open([{ SKU: 'PREVIEW-01', 'Product Name': 'Preview Armchair', 'Selling Price': 0, 'Cost Price': 0, 'Min Stock Level': 0 }])
    const preview = await call('products:importPreview:review', request(file))
    fs.writeFileSync(state.openPath, 'source changed after review')
    const result = await call('products:importExcel', { reviewId: preview.data.reviewId })
    expect(result.data.errors).toEqual([])
    expect(db.prepare('SELECT cost_price, selling_price, min_stock_level FROM products WHERE sku=?').get('PREVIEW-01')).toEqual({ cost_price: 0, selling_price: 0, min_stock_level: 0 })
  })

  it('invalidates canceled sessions and restricts preview to furniture companies', async () => {
    const file = await open([{ SKU: 'PREVIEW-CANCELED', 'Product Name': 'Preview Canceled' }])
    await call('products:importPreview:cancel', file.sessionId)
    expect((await call('products:importPreview:review', request(file))).success).toBe(false)
    state.settings.app_settings = { business_type: 'retail' }
    try { expect((await call('products:importPreview:open')).success).toBe(false) }
    finally { state.settings.app_settings = { business_type: 'furniture' } }
  })
})


describe('product SKU save regressions',()=>{
 it('uses a warm keyword index without reading the full catalog again and refreshes prices',async()=>{
  const created=await call('products:create',{name:'Fast checkout probe',sku:'FAST-PROBE',selling_price:42})
  expect(created.success).toBe(true)
  state.settings.app_settings={business_type:'furniture',keywords_enabled:true}
  const prepare=vi.spyOn(db,'prepare')
  try {
   const first=await call('products:search','Fast checkout probe');expect(first.success).toBe(true)
   const coldCatalogReads=prepare.mock.calls.filter(([sql])=>String(sql).includes('FROM products p')&&!String(sql).includes('p.name LIKE ?')&&!String(sql).includes('p.id IN (')).length
   expect(coldCatalogReads).toBeGreaterThan(0)
   prepare.mockClear()
   const warm=await call('products:search','Fast checkout');expect(warm.success).toBe(true)
   expect(warm.data.find((p:any)=>p.id===created.data.id).selling_price).toBe(42)
   expect(prepare.mock.calls.filter(([sql])=>String(sql).includes('FROM products p')&&!String(sql).includes('p.name LIKE ?')&&!String(sql).includes('p.id IN ('))).toHaveLength(0)
   db.prepare('UPDATE products SET selling_price=43 WHERE id=?').run(created.data.id)
   const updated=await call('products:search','Fast checkout');expect(updated.data.find((p:any)=>p.id===created.data.id).selling_price).toBe(43)
  } finally {prepare.mockRestore();state.settings.app_settings={business_type:'furniture'}}
 })
 it('persists distinct generated SKUs when two forms submit blank SKU/barcode',async()=>{
  const first=await call('products:create',{name:'Blank SKU first',sku:'',barcode:'',selling_price:10})
  const second=await call('products:create',{name:'Blank SKU second',sku:'',barcode:'',selling_price:20})
  expect(first.success).toBe(true);expect(second.success).toBe(true)
  const rows=db.prepare('SELECT id,sku FROM products WHERE id IN (?,?)').all(first.data.id,second.data.id) as {id:string;sku:string}[]
  expect(rows).toHaveLength(2);expect(new Set(rows.map(row=>row.sku)).size).toBe(2)
  for(const row of rows){expect(row.sku).toMatch(/^NO-SKU-/);const queued=db.prepare("SELECT payload FROM sync_queue WHERE table_name='products' AND record_id=? ORDER BY created_at DESC LIMIT 1").get(row.id) as {payload:string};expect(JSON.parse(queued.payload).sku).toBe(row.sku)}
 })
 it('trims barcode-derived SKUs and reports an existing product instead of raw UNIQUE errors',async()=>{
  const first=await call('products:create',{name:'SKU owner',sku:'',barcode:'  SKU-OWNER-TEST  ',selling_price:10})
  expect(first.success).toBe(true);expect(db.prepare('SELECT sku,barcode FROM products WHERE id=?').get(first.data.id)).toEqual({sku:'SKU-OWNER-TEST',barcode:'SKU-OWNER-TEST'})
  const result=await call('products:create',{name:'Duplicate',sku:' sku-owner-test ',selling_price:20})
  expect(result.success).toBe(false);expect(result.error).toContain('SKU owner');expect(result.error).not.toContain('UNIQUE constraint failed')
 })
 it('keeps a SKU unchanged on partial edits and rejects changing it to another product code',async()=>{
  const first=await call('products:create',{name:'Partial edit owner',sku:'PARTIAL-SKU-TEST',selling_price:10})
  const other=await call('products:create',{name:'Other SKU owner',sku:'OTHER-SKU-TEST',selling_price:20})
  expect((await call('products:update',first.data.id,{selling_price:15})).success).toBe(true)
  expect(db.prepare('SELECT sku,selling_price FROM products WHERE id=?').get(first.data.id)).toEqual({sku:'PARTIAL-SKU-TEST',selling_price:15})
  const rejected=await call('products:update',first.data.id,{sku:'OTHER-SKU-TEST',selling_price:99})
  expect(rejected.success).toBe(false);expect(rejected.error).toContain('already used');expect(db.prepare('SELECT selling_price FROM products WHERE id=?').get(first.data.id)).toEqual({selling_price:15});expect(other.success).toBe(true)
 })
})

it('AUD-010 rejects a duplicate primary barcode even with distinct SKUs',async()=>{
 const first=await call('products:create',{name:'Barcode one',sku:'BARCODE-ONE',barcode:'9876543210012',selling_price:10})
 expect(first.success).toBe(true)
 const second=await call('products:create',{name:'Barcode two',sku:'BARCODE-TWO',barcode:'9876543210012',selling_price:10})
 expect(second.success).toBe(false)
})

it('AUD-026 uses per-commit WAL synchronization on the terminal database',()=>{
 expect(db.pragma('journal_mode',{simple:true})).toBe('wal')
 expect(db.pragma('synchronous',{simple:true})).toBe(2)
})

it('AUD-013 rolls product creation back when its durable queue cannot be written',async()=>{
 db.exec("CREATE TRIGGER reject_product_queue BEFORE INSERT ON sync_queue WHEN NEW.table_name='products' BEGIN SELECT RAISE(ABORT,'product outbox failed'); END")
 try {
  const result=await call('products:create',{name:'Atomic outbox probe',sku:'ATOMIC-OUTBOX-PROBE',selling_price:10})
  expect(result.success).toBe(false)
  expect(db.prepare("SELECT COUNT(*) n FROM products WHERE sku='ATOMIC-OUTBOX-PROBE'").get()).toEqual({n:0})
 } finally { db.exec('DROP TRIGGER reject_product_queue') }
})

it('AUD-011 does not restore stock from a stale variant metadata form',async()=>{
 const created=await call('products:create',{name:'Variant stale edit',sku:'VARIANT-STALE',selling_price:10,variants:[{variant_name:'Small',sku:'VARIANT-STALE-S',selling_price:10,stock:10}]})
 expect(created.success).toBe(true)
 const variant=db.prepare('SELECT * FROM product_variants WHERE product_id=?').get(created.data.id) as any
 db.prepare('UPDATE product_variant_stocks SET quantity=8 WHERE variant_id=?').run(variant.id)
 const updated=await call('products:update',created.data.id,{variants:[{...variant,variant_name:'Renamed',stock:10}]})
 expect(updated.success).toBe(true)
 expect(db.prepare('SELECT quantity FROM product_variant_stocks WHERE variant_id=?').get(variant.id)).toEqual({quantity:8})
})

it('keeps inactive product SKUs reserved with a clear warning',async()=>{
 const first=await call('products:create',{name:'Inactive SKU owner',sku:'INACTIVE-SKU-TEST',selling_price:10});expect(first.success).toBe(true)
 db.prepare('UPDATE products SET is_active=0 WHERE id=?').run(first.data.id)
 const result=await call('products:create',{name:'Attempted reuse',sku:'inactive-sku-test',selling_price:20})
 expect(result.success).toBe(false);expect(result.error).toContain('inactive product');expect(db.prepare('SELECT COUNT(*) n FROM products WHERE LOWER(sku)=?').get('inactive-sku-test')).toEqual({n:1})
})

it('does not collide with another SKU when toggling a product that shares its barcode',async()=>{
 const owner=await call('products:create',{name:'Barcode SKU owner',sku:'SHARED-BARCODE-CODE',selling_price:10});expect(owner.success).toBe(true)
 const other=await call('products:create',{name:'Different product SKU',sku:'DIFFERENT-PRODUCT-CODE',barcode:'SHARED-BARCODE-CODE',selling_price:20});expect(other.success).toBe(true)
 expect((await call('products:update',other.data.id,{is_active:0})).success).toBe(true)
 expect(db.prepare('SELECT sku,is_active FROM products WHERE id=?').get(other.data.id)).toEqual({sku:'DIFFERENT-PRODUCT-CODE',is_active:0})
})

describe('bounded POS lookup contracts', () => {
 it('resolves an additional barcode without loading the product master', async () => {
  const product = await call('products:create', { name: 'Extra barcode probe', sku: 'EXTRA-BARCODE-PROBE', selling_price: 10 })
  expect(product.success).toBe(true)
  db.prepare('INSERT INTO product_barcodes(id,product_id,barcode) VALUES(?,?,?)').run('extra-code-probe',product.data.id,'EXTRA-CODE-123')
  const result = await call('products:searchSku','EXTRA-CODE-123',{branch_id:branchId})
  expect(result.success).toBe(true)
  expect(result.data).toMatchObject({id:product.data.id,matched_barcode:'EXTRA-CODE-123',selling_price:10})
 })
 it('preserves the selected variant price and excludes its damaged quantity', async () => {
  const product = await call('products:create', { name: 'Variant scan probe', sku: 'VARIANT-SCAN-PROBE', selling_price: 10,
    variants:[{variant_name:'Small',sku:'VARIANT-SCAN-SMALL',barcode:'9911223344556',selling_price:12,stock:5}] })
  expect(product.success).toBe(true)
  const variant=db.prepare('SELECT id FROM product_variants WHERE product_id=?').get(product.data.id) as {id:string}
  db.prepare('UPDATE product_variant_stocks SET damaged_qty=2 WHERE variant_id=? AND branch_id=?').run(variant.id,branchId)
  const result = await call('products:searchSku','9911223344556',{branch_id:branchId})
  expect(result.success).toBe(true)
  expect(result.data).toMatchObject({id:product.data.id,variant_id:variant.id,selling_price:12,stock:3})
 })
 it('bounds pack-unit lookup and omits catalogue-wide metadata for the POS grid', async () => {
  const first = await call('products:create', { name: 'Unit page first', sku: 'UNIT-PAGE-FIRST', selling_price: 10 })
  const second = await call('products:create', { name: 'Unit page second', sku: 'UNIT-PAGE-SECOND', selling_price: 10 })
  expect(first.success).toBe(true); expect(second.success).toBe(true)
  const insert = db.prepare('INSERT INTO product_uom(id,product_id,uom_name,conversion_factor,is_base) VALUES(?,?,?,?,0)')
  insert.run('page-pack-first',first.data.id,'box',12)
  insert.run('page-pack-second',second.data.id,'packet',6)
  expect((await call('products:uom:listAll',[first.data.id])).data).toEqual([{product_id:first.data.id,uom_name:'box',conversion_factor:12}])
  expect((await call('products:uom:listAll',[])).data).toEqual([])
  expect((await call('products:uom:listAll',Array(101).fill(first.data.id))).success).toBe(false)
  const prepare = vi.spyOn(db,'prepare')
  try {
   const page = await call('products:list',{is_active:true,branch_id:branchId,limit:5,offset:0,metadata:false})
   expect(page.success).toBe(true)
   expect(page.data.length).toBeLessThanOrEqual(5)
   expect(page.total).toBeUndefined(); expect(page.brands).toBeUndefined()
   expect(prepare.mock.calls.some(([sql])=>String(sql).includes('SELECT COUNT(*) total') || String(sql).includes('SELECT DISTINCT brand'))).toBe(false)
  } finally {prepare.mockRestore()}
 })
 it('uses the explicitly selected branch rather than an administrator stock aggregate', async () => {
  const product = await call('products:create', { name: 'Branch lookup probe', sku: 'BRANCH-LOOKUP-PROBE', selling_price: 10 })
  expect(product.success).toBe(true)
  db.prepare('INSERT INTO stocks(id,product_id,branch_id,quantity,damaged_qty) VALUES (?,?,?,?,?)').run('lookup-main',product.data.id,branchId,10,3)
  db.prepare('INSERT INTO stocks(id,product_id,branch_id,quantity,damaged_qty) VALUES (?,?,?,?,?)').run('lookup-other',product.data.id,'qa-template-nedunkerny',40,5)
  const exact = await call('products:searchSku', 'BRANCH-LOOKUP-PROBE', { branch_id: branchId })
  expect(exact.success).toBe(true)
  expect(exact.data.stock).toBe(7)
  const search = await call('products:search', 'Branch lookup probe', { branch_id: branchId })
  expect(search.data.find((row:any) => row.id === product.data.id).stock).toBe(7)
 })
 it('does not return an inactive product from an exact barcode lookup', async () => {
  const product = await call('products:create', { name: 'Inactive scan probe', sku: 'INACTIVE-SCAN-PROBE', barcode: '9988776655443', selling_price: 10 })
  expect(product.success).toBe(true)
  db.prepare('UPDATE products SET is_active=0 WHERE id=?').run(product.data.id)
  expect((await call('products:searchSku', '9988776655443', { branch_id: branchId })).data).toBeNull()
 })
 it('rejects cross-branch lookup by an unauthorized cashier', async () => {
  const previous = state.settings.auth_user
  state.settings.auth_user = { id: 'lookup-cashier', branch_id: branchId, role: { permissions: { pos: true } } }
  try {
   expect((await call('products:searchSku', 'BRANCH-LOOKUP-PROBE', { branch_id: 'qa-template-nedunkerny' })).success).toBe(false)
   expect((await call('products:search', 'Branch lookup', { branch_id: 'qa-template-nedunkerny' })).success).toBe(false)
  } finally { state.settings.auth_user = previous }
 })
})
