import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deductVariantStock } from './variantInventory'

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`CREATE TABLE product_variants(id TEXT PRIMARY KEY,product_id TEXT,is_active INTEGER); INSERT INTO product_variants VALUES('v','p',1);
    CREATE TABLE product_variant_stocks(id TEXT PRIMARY KEY,variant_id TEXT,product_id TEXT,branch_id TEXT,quantity REAL,damaged_qty REAL,updated_at TEXT);`)
})
afterEach(() => db.close())
describe('variant stock deduction', () => {
  it('still bills a variant whose branch count was never created', () => {
    expect(deductVariantStock(db, 'p', 'v', 'main', 2, { enforce: false })).toMatchObject({ quantity: -2 })
  })
  it('still bills a variant whose count is too low when not enforced', () => {
    db.exec("INSERT INTO product_variant_stocks VALUES('vs','v','p','main',1,0,NULL)")
    expect(deductVariantStock(db, 'p', 'v', 'main', 3, { enforce: false })).toMatchObject({ id: 'vs', quantity: -2 })
  })
  it('blocks an insufficient or missing count when enforced', () => {
    expect(() => deductVariantStock(db, 'p', 'v', 'main', 1)).toThrow('Insufficient variant stock')
  })
})
