import type Database from 'better-sqlite3'
import { queueInventoryRecord } from './inventoryOutbox'

/** Caller owns the business transaction; delivery remains outside it. */
export function queueSaleChanges(db: Database.Database, changes: {table:string;row:Record<string,unknown>;op:'INSERT'|'UPDATE'|'DELETE'}[], stockProducts: Iterable<string>, branchId: string) {
  for (const change of changes) queueInventoryRecord(db, change.table, change.row, change.op)
  for (const productId of new Set(stockProducts)) {
    const rows = db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=?').all(productId,branchId) as Record<string,unknown>[]
    for (const row of rows) queueInventoryRecord(db, 'stocks', row, 'UPDATE')
  }
}
