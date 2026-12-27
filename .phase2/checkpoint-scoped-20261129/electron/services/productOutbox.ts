import type Database from 'better-sqlite3'
import { queueInventoryRecord } from './inventoryOutbox'

export function queueProductChanges(db: Database.Database, id: string, branchId: string, operation: 'INSERT'|'UPDATE', includeStock: boolean, editRequestId?: string) {
  const product=db.prepare('SELECT * FROM products WHERE id=?').get(id) as Record<string,unknown>
  queueInventoryRecord(db,'products',product,operation)
  for(const row of db.prepare('SELECT * FROM product_variants WHERE product_id=?').all(id) as Record<string,unknown>[]) queueInventoryRecord(db,'product_variants',row,'INSERT')
  if(includeStock){
    for(const row of db.prepare('SELECT * FROM product_variant_stocks WHERE product_id=? AND branch_id=?').all(id,branchId) as Record<string,unknown>[]) queueInventoryRecord(db,'product_variant_stocks',row,'INSERT')
    for(const row of db.prepare('SELECT * FROM stocks WHERE product_id=? AND branch_id=?').all(id,branchId) as Record<string,unknown>[]) queueInventoryRecord(db,'stocks',row,'UPDATE')
  }
  if(editRequestId)queueInventoryRecord(db,'edit_requests',db.prepare('SELECT * FROM edit_requests WHERE id=?').get(editRequestId) as Record<string,unknown>,'UPDATE')
}
