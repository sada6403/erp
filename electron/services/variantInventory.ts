import { randomUUID } from 'crypto'
import type Database from 'better-sqlite3'

/** Must run in the caller's invoice transaction, alongside parent stock. */
export function deductVariantStock(db: Database.Database, productId: string, variantId: string, branchId: string, quantity: number, options: { enforce?: boolean } = {}) {
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Invalid variant quantity')
  const variant = db.prepare('SELECT id FROM product_variants WHERE id=? AND product_id=? AND is_active=1').get(variantId, productId)
  if (!variant) throw new Error('Product variant is unavailable')
  // enforce:false keeps counting without blocking the bill: shops that allow
  // negative stock, or whose variant counts were never maintained, must still bill.
  const result = db.prepare(`UPDATE product_variant_stocks SET quantity=quantity-?,updated_at=datetime('now')
    WHERE variant_id=? AND product_id=? AND branch_id=? AND (?=0 OR quantity-COALESCE(damaged_qty,0)>=?)`)
    .run(quantity, variantId, productId, branchId, options.enforce === false ? 0 : 1, quantity)
  if (result.changes !== 1 && options.enforce === false) {
    db.prepare("INSERT INTO product_variant_stocks (id,variant_id,product_id,branch_id,quantity,damaged_qty,updated_at) VALUES (?,?,?,?,?,0,datetime('now'))")
      .run(randomUUID(), variantId, productId, branchId, -quantity)
  } else if (result.changes !== 1) throw new Error('Insufficient variant stock')
  return db.prepare('SELECT * FROM product_variant_stocks WHERE variant_id=? AND branch_id=?').get(variantId, branchId) as Record<string, unknown>
}
