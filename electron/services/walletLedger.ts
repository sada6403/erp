// The till's side of the ledger-authoritative Smart Buy wallet (see backend/lib/walletSync.ts).
// Local balance = the cloud's balance + this till's lines the cloud has not accepted yet.
import { randomUUID } from 'crypto'
import type { getDb } from '../database'
import { enqueuSync } from './syncQueue'

type Db = ReturnType<typeof getDb>

export interface CloudWalletState { id: string | null; customer_id: string; balance: number }

const LINES = 'smartbuy_wallet_transactions'
const UNSENT = `('pending','processing','failed')`
const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100

/** Lines recorded on this till that are still waiting to reach the cloud. */
export function unsentWalletLines(db: Db, customerId: string): { count: number; net: number } {
  const row = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(CASE t.transaction_type WHEN 'credit' THEN t.amount ELSE -t.amount END), 0) AS net
      FROM ${LINES} t
     WHERE t.customer_id=? AND t.rejected_at IS NULL
       AND EXISTS (SELECT 1 FROM sync_queue q WHERE q.table_name='${LINES}' AND q.record_id=t.id AND q.status IN ${UNSENT})
  `).get(customerId) as { count: number; net: number }
  return { count: row.count, net: money(row.net) }
}

/** Two tills created a wallet for the same customer: keep the cloud's id and move this till's history onto it. */
export function adoptWalletId(db: Db, customerId: string, cloudId: string): void {
  const local = db.prepare('SELECT id FROM smartbuy_wallet WHERE customer_id=?').get(customerId) as { id: string } | undefined
  if (!local || local.id === cloudId) return
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON') // the wallet and the lines pointing at it change id together
    db.prepare('UPDATE smartbuy_wallet SET id=? WHERE id=?').run(cloudId, local.id)
    db.prepare(`UPDATE ${LINES} SET wallet_id=? WHERE wallet_id=?`).run(cloudId, local.id)
    db.prepare(`UPDATE sync_queue SET status='synced', synced_at=datetime('now'), last_error='Merged into the cloud wallet'
      WHERE table_name='smartbuy_wallet' AND record_id=? AND status IN ${UNSENT}`).run(local.id)
  })()
}

/** Takes the balance the cloud just reported and adds what this till still has to send. */
export function applyCloudWallet(db: Db, state: CloudWalletState): void {
  if (!state?.customer_id || !Number.isFinite(Number(state.balance))) return
  if (state.id) adoptWalletId(db, state.customer_id, state.id)
  const balance = money(Number(state.balance) + unsentWalletLines(db, state.customer_id).net)
  db.prepare(`UPDATE smartbuy_wallet SET balance=?, updated_at=datetime('now') WHERE customer_id=? AND ABS(balance - ?) > 0.001`)
    .run(balance, state.customer_id, balance)
}

/**
 * A refused line may only be waiting for something this till has not sent yet (a debit for an earlier credit,
 * a refund for its sale's debit). Such a line is retried instead of being marked refused.
 */
export function hasEarlierUnsentLine(db: Db, queueId: string, lineId: string): boolean {
  return Boolean(db.prepare(`
    SELECT 1 FROM sync_queue q
      JOIN ${LINES} t ON t.id = q.record_id
     WHERE q.table_name='${LINES}' AND q.status IN ${UNSENT}
       AND q.rowid < (SELECT rowid FROM sync_queue WHERE id=?)
       AND t.customer_id = (SELECT customer_id FROM ${LINES} WHERE id=?)
     LIMIT 1`).get(queueId, lineId))
}

/** Nothing more will happen to these refused lines (settled by an admin, or their sale was cancelled). */
export function closeRejectedLines(db: Db, lineIds: string[], note: string): void {
  const close = db.prepare(`UPDATE sync_queue SET status='synced', synced_at=datetime('now'), last_error=?
    WHERE table_name='${LINES}' AND record_id=? AND status='rejected'`)
  for (const id of lineIds) close.run(note, id)
}

/**
 * Releases up to 2.11.3 never uploaded the debit written when a redemption is reversed, so the cloud still counts
 * that money. Queues every such line that was never queued; safe to run again.
 */
export async function requeueUnsentReversalLines(db: Db): Promise<number> {
  const rows = db.prepare(`
    SELECT t.* FROM ${LINES} t
     WHERE t.source='redemption_reversed' AND t.rejected_at IS NULL AND t.synced_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM sync_queue q WHERE q.table_name='${LINES}' AND q.record_id=t.id)
     ORDER BY t.created_at, t.rowid`).all() as Array<Record<string, unknown>>
  for (const row of rows) await enqueuSync(LINES, String(row.id), 'INSERT', row)
  return rows.length
}

export const newWalletTransactionId = () => randomUUID()
