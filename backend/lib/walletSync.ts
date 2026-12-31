// Ledger-authoritative Smart Buy wallet (ARCHITECTURE.md §10, option A).
// The cloud never takes a till's balance: it recomputes it from the ledger lines. A line, once accepted, is never edited
// or deleted. A spend the ledger cannot cover is refused (WALLET_REJECTED) and kept as a review item until an admin
// collects the money from the customer or writes it off. "Holds" reserve money for tills that must be online to spend.
import { randomUUID } from 'crypto'
import type { QueryClient } from './db'
import { inTransactionRetrying } from './deadlockRetry'

export const WALLET_TABLES = new Set(['smartbuy_wallet', 'smartbuy_wallet_transactions'])
export const HOLD_HOURS = 24
export const COLLECTION_METHODS = ['cash', 'card', 'bank_transfer'] as const
const RESEND = 'Sync target is missing; resend the complete record as INSERT'

export interface WalletState { id: string | null; customer_id: string; balance: number }
export type WalletRejection = 'insufficient' | 'refund_without_debit' | 'immutable' | 'settled'

interface ReviewInput {
  transaction_id: string; wallet_id: string; customer_id: string; invoice_id: string | null; redemption_id: string | null
  amount: number; ledger_balance: number; source: string | null; payload: string; device_id: string | null
}

export class WalletRejected extends Error {
  readonly code = 'WALLET_REJECTED'
  /** The cloud's wallet after the refused change was rolled back; the till corrects its copy from this. */
  wallet?: WalletState
  constructor(readonly kind: WalletRejection, detail: string, readonly customerId: string | null = null, readonly review?: ReviewInput) {
    super(`WALLET_REJECTED: ${detail}`)
    this.name = 'WalletRejected'
  }
}

export class WalletRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
    this.name = 'WalletRequestError'
  }
}

const cents = (value: unknown): number => Math.round(Number(value) * 100)
const money = (value: number): number => value / 100
const rupees = (value: number): string => `Rs. ${money(value).toFixed(2)}`
const text = (value: unknown): string | null => (value === null || value === undefined || value === '' ? null : String(value))

/**
 * Locks the customer's one wallet row for the rest of the transaction, creating it if needed.
 * Every wallet change takes this lock first, so two tills (or a till and the app) cannot spend the same money.
 */
async function lockWallet(client: QueryClient, customerId: string, preferredId?: string | null): Promise<string> {
  const select = async () => (await client.query<{ id: string }>(
    'SELECT id FROM smartbuy_wallet WHERE customer_id = ? FOR UPDATE', [customerId])).rows[0]?.id
  for (const id of [preferredId || randomUUID(), randomUUID()]) {
    // No-op when the customer already has a wallet (or the preferred id belongs to someone else: try a fresh one).
    await client.query(
      'INSERT INTO smartbuy_wallet (id, customer_id, balance) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE id = id', [id, customerId])
    const found = await select()
    if (found) return found
  }
  throw new Error('Wallet could not be created')
}

/** Sum of the accepted ledger lines. Locking read: it must see lines committed while we waited for the wallet lock. */
async function ledgerCents(client: QueryClient, customerId: string): Promise<number> {
  const { rows } = await client.query<{ transaction_type: string; amount: string }>(
    'SELECT transaction_type, amount FROM smartbuy_wallet_transactions WHERE customer_id = ? FOR UPDATE', [customerId])
  return rows.reduce((sum, row) => sum + (row.transaction_type === 'credit' ? cents(row.amount) : row.transaction_type === 'debit' ? -cents(row.amount) : 0), 0)
}

async function writeBalance(client: QueryClient, walletId: string, customerId: string): Promise<WalletState> {
  const balance = money(await ledgerCents(client, customerId))
  await client.query('UPDATE smartbuy_wallet SET balance = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [balance, walletId])
  return { id: walletId, customer_id: customerId, balance }
}

export async function readWalletState(client: QueryClient, customerId: string): Promise<WalletState> {
  const wallet = (await client.query<{ id: string }>('SELECT id FROM smartbuy_wallet WHERE customer_id = ?', [customerId])).rows[0]
  const { rows } = await client.query<{ balance: string }>(
    `SELECT COALESCE(SUM(CASE transaction_type WHEN 'credit' THEN amount WHEN 'debit' THEN -amount ELSE 0 END), 0) AS balance
       FROM smartbuy_wallet_transactions WHERE customer_id = ?`, [customerId])
  return { id: wallet?.id ?? null, customer_id: customerId, balance: Number(rows[0]?.balance ?? 0) }
}

/** The wallet a pushed row belongs to, for replies to a push the cloud had already applied. */
export async function walletStateForRecord(client: QueryClient, table: string, recordId: string, record: Record<string, unknown>): Promise<WalletState | undefined> {
  let customerId = text(record.customer_id)
  if (!customerId) {
    const source = table === 'smartbuy_wallet' ? 'smartbuy_wallet' : 'smartbuy_wallet_transactions'
    customerId = (await client.query<{ customer_id: string }>(`SELECT customer_id FROM ${source} WHERE id = ?`, [recordId])).rows[0]?.customer_id ?? null
  }
  return customerId ? readWalletState(client, customerId) : undefined
}

export interface WalletPush { table: string; operation: string; recordId: string; record: Record<string, unknown>; deviceId?: string | null }

/** Applies a till's push of a wallet row or ledger line. Runs inside the sync push transaction. */
export async function applyWalletSync(client: QueryClient, push: WalletPush): Promise<WalletState> {
  const id = String(push.record.id || push.recordId)
  if (push.operation === 'DELETE') {
    throw new WalletRejected('immutable', 'wallets and wallet history cannot be deleted', text(push.record.customer_id))
  }
  if (push.operation !== 'INSERT' && push.operation !== 'UPDATE') throw new Error('Unsupported sync operation')
  return push.table === 'smartbuy_wallet' ? applyWalletRow(client, id, push.record) : applyWalletLine(client, id, push)
}

/**
 * A wallet row. The pushed balance is ignored. A second wallet id for a customer who already has one (two tills created
 * it offline) is accepted without creating a duplicate; the reply tells the till which id to keep.
 */
async function applyWalletRow(client: QueryClient, id: string, record: Record<string, unknown>): Promise<WalletState> {
  const existing = (await client.query<{ customer_id: string }>('SELECT customer_id FROM smartbuy_wallet WHERE id = ?', [id])).rows[0]
  const customerId = text(record.customer_id) ?? existing?.customer_id ?? null
  if (!customerId) throw new Error(RESEND)
  if (existing && existing.customer_id !== customerId) {
    throw new WalletRejected('immutable', 'a wallet cannot be moved to another customer', existing.customer_id)
  }
  return writeBalance(client, await lockWallet(client, customerId, id), customerId)
}

async function applyWalletLine(client: QueryClient, id: string, push: WalletPush): Promise<WalletState> {
  const record = push.record
  const customerId = text(record.customer_id)
    ?? (await client.query<{ customer_id: string }>('SELECT customer_id FROM smartbuy_wallet_transactions WHERE id = ?', [id])).rows[0]?.customer_id
    ?? null
  if (!customerId) throw new Error(RESEND)
  const walletId = await lockWallet(client, customerId, text(record.wallet_id))

  const existing = (await client.query<{ customer_id: string; transaction_type: string; amount: string }>(
    'SELECT customer_id, transaction_type, amount FROM smartbuy_wallet_transactions WHERE id = ? FOR UPDATE', [id])).rows[0]
  if (existing) {
    const changed = existing.customer_id !== customerId
      || (record.transaction_type !== undefined && record.transaction_type !== existing.transaction_type)
      || (record.amount !== undefined && cents(record.amount) !== cents(existing.amount))
    if (changed) throw new WalletRejected('immutable', 'accepted wallet history cannot be changed', existing.customer_id)
    return writeBalance(client, walletId, customerId)
  }

  const type = record.transaction_type
  if (type === undefined || record.amount === undefined) throw new Error(RESEND)
  const amount = cents(record.amount)
  if ((type !== 'credit' && type !== 'debit') || !Number.isFinite(amount) || amount <= 0 || Math.abs(Number(record.amount) * 100 - amount) > 1e-6) {
    throw new Error('Invalid wallet transaction')
  }

  const review = (await client.query<{ status: string }>(
    'SELECT status FROM smartbuy_wallet_reviews WHERE transaction_id = ? FOR UPDATE', [id])).rows[0]
  if (review?.status === 'collected' || review?.status === 'sale_cancelled') {
    throw new WalletRejected('settled', `this wallet payment was already closed (${review.status.replace('_', ' ')})`, customerId)
  }

  const ledger = await ledgerCents(client, customerId)
  const invoiceId = text(record.invoice_id)
  if (type === 'credit' && record.source === 'invoice_reversal') {
    // A refund may only return money the cloud actually accepted for that sale and has not already returned.
    const { rows } = invoiceId ? await client.query<{ transaction_type: string; amount: string; source: string | null }>(
      'SELECT transaction_type, amount, source FROM smartbuy_wallet_transactions WHERE invoice_id = ? AND customer_id = ? FOR UPDATE',
      [invoiceId, customerId]) : { rows: [] }
    const refundable = rows.reduce((sum, row) => sum + (row.transaction_type === 'debit' ? cents(row.amount)
      : row.source === 'invoice_reversal' || row.source === 'wallet_write_off' ? -cents(row.amount) : 0), 0)
    if (amount > refundable) {
      throw new WalletRejected('refund_without_debit', `refund of ${rupees(amount)} has no accepted wallet payment to return`, customerId)
    }
  }
  if (type === 'debit') {
    const held = await heldCents(client, customerId, id)
    if (amount > ledger - held) {
      const available = Math.max(0, ledger - held)
      throw new WalletRejected('insufficient', `the wallet has ${rupees(available)} available, not enough for ${rupees(amount)}`, customerId, {
        transaction_id: id, wallet_id: walletId, customer_id: customerId, invoice_id: invoiceId, redemption_id: text(record.redemption_id),
        amount: money(amount), ledger_balance: money(ledger), source: text(record.source), payload: JSON.stringify(record), device_id: push.deviceId ?? null,
      })
    }
  }

  const row: Record<string, unknown> = {
    ...record, id, wallet_id: walletId, customer_id: customerId, balance_after: money(ledger + (type === 'credit' ? amount : -amount)),
  }
  delete row.updated_at // set by the database clock, so every till pulls the line
  const keys = Object.keys(row)
  await client.query(
    `INSERT INTO smartbuy_wallet_transactions (${keys.map(key => `\`${key.replace(/`/g, '``')}\``).join(', ')})
     VALUES (${keys.map(() => '?').join(', ')})`, keys.map(key => row[key]))
  await client.query('DELETE FROM smartbuy_wallet_holds WHERE transaction_id = ?', [id])
  // Another till may have pulled the sale's payment before this line and dropped its link: touching it sends it again.
  await client.query('UPDATE payments SET updated_at = CURRENT_TIMESTAMP WHERE wallet_transaction_id = ?', [id])
  await client.query(
    `UPDATE smartbuy_wallet_reviews SET status = 'applied', resolved_at = CURRENT_TIMESTAMP WHERE transaction_id = ? AND status = 'open'`, [id])
  return writeBalance(client, walletId, customerId)
}

/** Kept outside the rolled-back push so an admin can see and settle the refused spend. */
export async function saveWalletReview(client: QueryClient, review: ReviewInput): Promise<void> {
  const invoice = review.invoice_id
    ? (await client.query<{ status: string }>('SELECT status FROM invoices WHERE id = ?', [review.invoice_id])).rows[0]
    : undefined
  await client.query(
    `INSERT INTO smartbuy_wallet_reviews
       (id, transaction_id, wallet_id, customer_id, invoice_id, redemption_id, amount, ledger_balance, source, payload, device_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE ledger_balance = IF(status = 'open', VALUES(ledger_balance), ledger_balance)`,
    [randomUUID(), review.transaction_id, review.wallet_id, review.customer_id, review.invoice_id, review.redemption_id,
      review.amount, review.ledger_balance, review.source, review.payload, review.device_id,
      invoice?.status === 'cancelled' ? 'sale_cancelled' : 'open'])
}

/** A cancelled sale owes nothing: close its open reviews. */
export async function closeReviewsForCancelledInvoice(client: QueryClient, invoiceId: string): Promise<void> {
  await client.query(
    `UPDATE smartbuy_wallet_reviews SET status = 'sale_cancelled', resolved_at = CURRENT_TIMESTAMP WHERE invoice_id = ? AND status = 'open'`,
    [invoiceId])
}

// A deadlock with another wallet change runs the work again (see deadlockRetry.ts); nothing of the first try is kept.
const inTransaction = <T>(client: QueryClient, work: () => Promise<T>): Promise<T> => inTransactionRetrying(client, work)

/**
 * Credits a customer's wallet exactly once, from the cloud (a winner award approved in the POS). Ledger-authoritative like every other
 * wallet change: the wallet row is locked first, the line is written with a caller-chosen id (a second call with the same id changes
 * nothing and answers `already: true`), and the balance is then recomputed from the lines. Runs in its own transaction.
 */
export async function creditWalletOnce(
  client: QueryClient,
  input: { lineId: string; customerId: string; amount: number; source: string; redemptionId?: string | null; notes?: string | null; createdBy?: string | null },
): Promise<{ already: boolean; wallet: WalletState }> {
  const amount = cents(input.amount)
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(Number(input.amount) * 100 - amount) > 1e-6) throw new WalletRequestError(400, 'VALIDATION', 'Amount must be more than zero, with at most 2 decimals')
  return inTransaction(client, async () => {
    const walletId = await lockWallet(client, input.customerId)
    const existing = (await client.query<{ customer_id: string; amount: string }>(
      'SELECT customer_id, amount FROM smartbuy_wallet_transactions WHERE id = ? FOR UPDATE', [input.lineId])).rows[0]
    if (existing) {
      if (existing.customer_id !== input.customerId || cents(existing.amount) !== amount) throw new WalletRejected('immutable', 'accepted wallet history cannot be changed', existing.customer_id)
      return { already: true, wallet: await writeBalance(client, walletId, input.customerId) }
    }
    const ledger = await ledgerCents(client, input.customerId)
    await client.query(
      `INSERT INTO smartbuy_wallet_transactions (id, wallet_id, customer_id, transaction_type, amount, balance_after, source, redemption_id, notes, created_by)
       VALUES (?, ?, ?, 'credit', ?, ?, ?, ?, ?, ?)`,
      [input.lineId, walletId, input.customerId, money(amount), money(ledger + amount), input.source, input.redemptionId ?? null, input.notes ?? null, input.createdBy ?? null])
    return { already: false, wallet: await writeBalance(client, walletId, input.customerId) }
  })
}

// ── Holds ──────────────────────────────────────────────────────────────────────

async function heldCents(client: QueryClient, customerId: string, exceptTransactionId: string): Promise<number> {
  const { rows } = await client.query<{ amount: string }>(
    `SELECT amount FROM smartbuy_wallet_holds
      WHERE customer_id = ? AND transaction_id <> ? AND expires_at > CURRENT_TIMESTAMP FOR UPDATE`,
    [customerId, exceptTransactionId])
  return rows.reduce((sum, row) => sum + cents(row.amount), 0)
}

/** Money in the wallet that no hold has reserved, in cents. `lock` takes the wallet and hold rows (use inside a transaction). */
export async function availableWalletCents(client: QueryClient, customerId: string, lock: boolean): Promise<{ ledger: number; held: number; available: number }> {
  const wallet = (await client.query<{ id: string }>(
    `SELECT id FROM smartbuy_wallet WHERE customer_id = ?${lock ? ' FOR UPDATE' : ''}`, [customerId])).rows[0]
  if (!wallet) return { ledger: 0, held: 0, available: 0 }
  const ledger = lock ? await ledgerCents(client, customerId)
    : cents((await readWalletState(client, customerId)).balance)
  const held = (await client.query<{ amount: string }>(
    `SELECT amount FROM smartbuy_wallet_holds WHERE customer_id = ? AND expires_at > CURRENT_TIMESTAMP${lock ? ' FOR UPDATE' : ''}`,
    [customerId])).rows.reduce((sum, row) => sum + cents(row.amount), 0)
  return { ledger, held, available: Math.max(0, ledger - held) }
}

/**
 * The reservation itself, for a caller that already holds a transaction. The ledger line later uses the same id, which
 * frees the hold. `hours` is how long the money stays reserved (a till's sale needs a day, an app order waits for the shop).
 */
export async function holdWalletAmountInTxn(
  client: QueryClient, input: { transactionId: string; customerId: string; amount: number; deviceId?: string | null; hours?: number }
): Promise<{ available: number }> {
  const amount = cents(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new WalletRequestError(400, 'VALIDATION', 'Amount must be more than zero')
  const hours = Math.max(1, Math.min(24 * 30, Math.floor(input.hours ?? HOLD_HOURS)))
  const wallet = (await client.query<{ id: string }>(
    'SELECT id FROM smartbuy_wallet WHERE customer_id = ? FOR UPDATE', [input.customerId])).rows[0]
  const ledger = wallet ? await ledgerCents(client, input.customerId) : 0
  const available = Math.max(0, ledger - (wallet ? await heldCents(client, input.customerId, input.transactionId) : 0))
  if (amount > available) {
    throw new WalletRequestError(409, 'WALLET_INSUFFICIENT', `The wallet has ${rupees(available)} available in the cloud`)
  }
  const used = (await client.query<{ id: string }>('SELECT id FROM smartbuy_wallet_transactions WHERE id = ?', [input.transactionId])).rows[0]
  if (used) throw new WalletRequestError(409, 'WALLET_ALREADY_SPENT', 'This wallet payment was already recorded')
  await client.query(
    `INSERT INTO smartbuy_wallet_holds (transaction_id, customer_id, amount, device_id, expires_at)
     VALUES (?, ?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP, INTERVAL ${hours} HOUR))
     ON DUPLICATE KEY UPDATE amount = IF(customer_id = VALUES(customer_id), VALUES(amount), amount),
       expires_at = IF(customer_id = VALUES(customer_id), VALUES(expires_at), expires_at)`,
    [input.transactionId, input.customerId, money(amount), input.deviceId ?? null])
  return { available: money(available - amount) }
}

/** Reserves wallet money before a till that must be online completes the sale. The ledger line later uses the same id. */
export async function holdWalletAmount(
  client: QueryClient, input: { transactionId: string; customerId: string; amount: number; deviceId?: string | null; hours?: number }
): Promise<{ available: number }> {
  if (!(cents(input.amount) > 0)) throw new WalletRequestError(400, 'VALIDATION', 'Amount must be more than zero')
  return inTransaction(client, () => holdWalletAmountInTxn(client, input))
}

export async function releaseWalletHold(client: QueryClient, transactionId: string): Promise<void> {
  await client.query('DELETE FROM smartbuy_wallet_holds WHERE transaction_id = ?', [transactionId])
}

// ── Reviews ────────────────────────────────────────────────────────────────────

const REVIEW_SELECT = `
  SELECT r.id, r.transaction_id, r.customer_id, r.invoice_id, r.redemption_id, r.amount, r.ledger_balance, r.source, r.status, r.reason,
         r.resolved_by, r.resolved_at, r.collection_method, r.collection_reference, r.created_at,
         c.name AS customer_name, c.phone AS customer_phone, i.invoice_number
    FROM smartbuy_wallet_reviews r
    LEFT JOIN customers c ON c.id = r.customer_id
    LEFT JOIN invoices i ON i.id = r.invoice_id`

const reviewDto = (row: Record<string, unknown>) => ({
  ...row, amount: Number(row.amount), ledger_balance: Number(row.ledger_balance),
  created_at: iso(row.created_at), resolved_at: iso(row.resolved_at),
})
const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : text(value))

export async function listWalletReviews(client: QueryClient, status: 'open' | 'all'): Promise<Record<string, unknown>[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `${REVIEW_SELECT} ${status === 'open' ? `WHERE r.status = 'open'` : ''} ORDER BY r.status = 'open' DESC, r.created_at DESC LIMIT 200`)
  return rows.map(reviewDto)
}

export interface ReviewDecision {
  action: 'collected' | 'written_off'
  reason: string
  method?: (typeof COLLECTION_METHODS)[number] | null
  reference?: string | null
  resolvedBy?: string | null
}

/**
 * Settles a refused wallet payment.
 * written_off: the shop bears it. A credit and the original debit are recorded together (net zero), so the sale is backed.
 * collected: the customer paid another way. The sale's wallet payment line becomes that payment; the debit is refused for good.
 */
export async function resolveWalletReview(client: QueryClient, reviewId: string, decision: ReviewDecision): Promise<Record<string, unknown>> {
  return inTransaction(client, async () => {
    const owner = (await client.query<{ customer_id: string }>('SELECT customer_id FROM smartbuy_wallet_reviews WHERE id = ?', [reviewId])).rows[0]
    if (!owner) throw new WalletRequestError(404, 'NOT_FOUND', 'Review item not found')
    const walletId = await lockWallet(client, owner.customer_id)
    const review = (await client.query<{
      transaction_id: string; invoice_id: string | null; amount: string; status: string; payload: string
    }>('SELECT transaction_id, invoice_id, amount, status, payload FROM smartbuy_wallet_reviews WHERE id = ? FOR UPDATE', [reviewId])).rows[0]
    const current = async () => reviewDto((await client.query<Record<string, unknown>>(`${REVIEW_SELECT} WHERE r.id = ?`, [reviewId])).rows[0])
    if (review.status === decision.action) return current() // the same decision sent again
    if (review.status !== 'open') {
      throw new WalletRequestError(409, 'ALREADY_RESOLVED', `This item is already closed (${review.status.replace('_', ' ')})`)
    }
    const invoice = review.invoice_id
      ? (await client.query<{ status: string }>('SELECT status FROM invoices WHERE id = ? FOR UPDATE', [review.invoice_id])).rows[0]
      : undefined
    if (invoice?.status === 'cancelled') {
      await closeReviewsForCancelledInvoice(client, review.invoice_id as string)
      return current()
    }

    let writeOffId: string | null = null
    if (decision.action === 'written_off') {
      const original = JSON.parse(review.payload) as Record<string, unknown>
      const columns = new Set((await client.query<{ COLUMN_NAME: string }>(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'smartbuy_wallet_transactions'`
      )).rows.map(row => row.COLUMN_NAME))
      const balance = money(await ledgerCents(client, owner.customer_id))
      writeOffId = randomUUID()
      await client.query(
        `INSERT INTO smartbuy_wallet_transactions
           (id, wallet_id, customer_id, transaction_type, amount, balance_after, source, invoice_id, notes, created_by)
         VALUES (?, ?, ?, 'credit', ?, ?, 'wallet_write_off', ?, ?, ?)`,
        [writeOffId, walletId, owner.customer_id, review.amount, balance, review.invoice_id,
          `Written off: ${decision.reason}`, decision.resolvedBy ?? null])
      const debit: Record<string, unknown> = {
        ...original, id: review.transaction_id, wallet_id: walletId, customer_id: owner.customer_id,
        transaction_type: 'debit', amount: review.amount, balance_after: balance,
      }
      delete debit.updated_at
      const keys = Object.keys(debit).filter(key => columns.has(key))
      await client.query(
        `INSERT INTO smartbuy_wallet_transactions (${keys.map(key => `\`${key}\``).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
        keys.map(key => debit[key]))
      // Tills dropped the payment's link to the refused line; touching it makes them pull the link again.
      await client.query('UPDATE payments SET updated_at = CURRENT_TIMESTAMP WHERE wallet_transaction_id = ?', [review.transaction_id])
    } else if (!decision.method) {
      throw new WalletRequestError(400, 'VALIDATION', 'Choose how the money was collected')
    } else if (review.invoice_id) {
      // A refused manual deduction or reversal has no sale: the review itself is then the record of the collection.
      const payment = (await client.query<{ id: string }>(
        `SELECT id FROM payments WHERE method = 'smartbuy_wallet' AND wallet_transaction_id = ? FOR UPDATE`, [review.transaction_id])).rows[0]
      if (!payment) {
        throw new WalletRequestError(409, 'SALE_NOT_SYNCED', 'This sale has not finished syncing from the till. Sync that till, then try again.')
      }
      await client.query(
        `UPDATE payments SET method = ?, reference = ?, received_by = COALESCE(?, received_by), paid_at = CURRENT_TIMESTAMP,
           wallet_transaction_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [decision.method, decision.reference || 'Collected for refused wallet payment', decision.resolvedBy ?? null, payment.id])
    }

    await client.query(
      `UPDATE smartbuy_wallet_reviews SET status = ?, reason = ?, resolved_by = ?, resolved_at = CURRENT_TIMESTAMP,
         collection_method = ?, collection_reference = ?, write_off_transaction_id = ? WHERE id = ?`,
      [decision.action, decision.reason, decision.resolvedBy ?? null,
        decision.action === 'collected' ? decision.method : null, decision.action === 'collected' ? decision.reference || null : null,
        writeOffId, reviewId])
    await client.query('DELETE FROM smartbuy_wallet_holds WHERE transaction_id = ?', [review.transaction_id])
    await writeBalance(client, walletId, owner.customer_id)
    return current()
  })
}
