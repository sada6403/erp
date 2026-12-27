import type Database from 'better-sqlite3'

/** A matching code is not proof that two products represent the same stock.
 * Throw into SyncService's existing durable pull-quarantine boundary. Resolving
 * identity requires an explicit reviewed mapping, never automatic history edits.
 */
export function reconcileIncomingProduct(db: Database.Database, incomingProductId: string, incomingSku: unknown): void {
  const sku = String(incomingSku || '').trim()
  if (!incomingProductId || !sku) return
  const conflict = db.prepare('SELECT id FROM products WHERE UPPER(TRIM(sku))=UPPER(TRIM(?)) AND id<>? LIMIT 1')
    .get(sku, incomingProductId) as { id: string } | undefined
  if (conflict) throw new Error('Product identity conflict: SKU belongs to local product ' + conflict.id + '; review the quarantined cloud product ' + incomingProductId + ' before merging')
}
