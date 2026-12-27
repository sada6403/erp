import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { reconcileIncomingProduct } from './productReconcile'
let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys=ON')
  db.exec(`CREATE TABLE products(id TEXT PRIMARY KEY,name TEXT,sku TEXT,is_active INTEGER);
    INSERT INTO products VALUES('local','Local','SKU',1),('canonical','Canonical','OTHER',1);
    CREATE TABLE stocks(id TEXT PRIMARY KEY,product_id TEXT REFERENCES products(id),branch_id TEXT,warehouse_id TEXT,quantity REAL,damaged_qty REAL);
    INSERT INTO stocks VALUES('a','local','main',NULL,5,0),('b','canonical','main',NULL,8,0);
    CREATE TABLE invoice_items(id TEXT PRIMARY KEY,product_id TEXT REFERENCES products(id));
    INSERT INTO invoice_items VALUES('sold','local');`)
})
afterEach(() => db.close())
it('quarantines a code collision without deleting stock or relabeling history', () => {
  expect(() => reconcileIncomingProduct(db, 'canonical', 'SKU')).toThrow('Product identity conflict')
  expect(db.prepare('SELECT SUM(quantity) q FROM stocks').get()).toEqual({ q: 13 })
  expect(db.prepare('SELECT product_id FROM invoice_items').get()).toEqual({ product_id: 'local' })
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
})
it('accepts a replay of the same product identity', () => {
  expect(() => reconcileIncomingProduct(db, 'local', 'SKU')).not.toThrow()
})
