import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getSellingLayers } from './batchInventory'
import { catalogueSellingLayers } from './catalogueLayers'
let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`CREATE TABLE products(id TEXT PRIMARY KEY,selling_price REAL,tax_rate REAL,inventory_pricing_mode TEXT,pricing_markup_pct REAL,sale_as_latest_price INTEGER);
    INSERT INTO products VALUES('p',250,15,'batch',20,0);
    CREATE TABLE stocks(product_id TEXT,branch_id TEXT,warehouse_id TEXT,quantity REAL,damaged_qty REAL);
    INSERT INTO stocks VALUES('p','main',NULL,10,0);
    CREATE TABLE product_batches(id TEXT PRIMARY KEY,product_id TEXT,branch_id TEXT,batch_number TEXT,quantity REAL,cost_price REAL,selling_price REAL,mrp REAL,historical_cost_known INTEGER,purchase_item_id TEXT,purchase_date TEXT,created_at TEXT,updated_at TEXT,expiry_date TEXT,original_quantity REAL,status TEXT,notes TEXT);
    INSERT INTO product_batches(id,product_id,branch_id,quantity,cost_price,selling_price,mrp,historical_cost_known,purchase_date,created_at) VALUES('old','p','main',5,100,200,230,1,'2026-01-01','2026-01-01'),('new','p','main',5,200,250,345,1,'2026-02-01','2026-02-01');
    CREATE TABLE product_uom(product_id TEXT,uom_name TEXT,conversion_factor REAL,is_base INTEGER);`)
})
afterEach(() => db.close())
it.each(['batch','latest','weighted'])('matches authoritative %s pricing without per-product queries', mode => {
  db.prepare('UPDATE products SET inventory_pricing_mode=?').run(mode)
  const products = db.prepare('SELECT * FROM products').all() as any[]
  const spy = vi.spyOn(db, 'prepare')
  const actual = catalogueSellingLayers(db, products, 'main').get('p')
  expect(spy).toHaveBeenCalledTimes(2)
  spy.mockRestore()
  expect(actual).toEqual(getSellingLayers(db, 'p', 'main'))
})
it('matches FEFO, expiry filtering and unknown opening stock without read-side writes', () => {
  db.exec("UPDATE product_batches SET expiry_date='2020-01-01' WHERE id='old';UPDATE stocks SET quantity=12")
  const products = db.prepare('SELECT * FROM products').all() as any[]
  const actual = catalogueSellingLayers(db, products, 'main').get('p')
  expect(db.prepare('SELECT COUNT(*) n FROM product_batches').get()).toEqual({n:2})
  expect(actual).toEqual(getSellingLayers(db, 'p', 'main'))
})
it('does not invent known weighted costs for unlayered stock', () => {
  db.exec("UPDATE products SET inventory_pricing_mode='weighted';UPDATE stocks SET quantity=12")
  expect(() => catalogueSellingLayers(db, db.prepare('SELECT * FROM products').all() as any[], 'main')).toThrow('known historical costs')
})
