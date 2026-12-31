import { randomUUID, createHash } from 'crypto'
import { encryptNic } from './app/nicCrypto'
import type { QueryClient } from './db'
import { applyKeywordSync } from './keywordSync'
import {prepareUserIdentity} from './loginIdentity'
import {validateSyncedBatch} from './batchValidation'
import {validatePurchaseInvoice} from './purchaseIdentity'
import {validatePurchaseDependencies} from './purchaseDependencies'
import { WALLET_TABLES, WalletRejected, applyWalletSync, closeReviewsForCancelledInvoice, readWalletState, saveWalletReview, walletStateForRecord, type WalletState } from './walletSync'
import { inTransactionRetrying } from './deadlockRetry'

export const ALLOWED_TABLES = new Set([
  'product_batch_identities',
  'product_barcodes',
  'product_search_keywords',
  'branches', 'warehouses', 'roles', 'users', 'categories', 'suppliers', 'supplier_payments',
  'products', 'stocks', 'stock_movements', 'stock_transfers', 'customers',
  'purchase_orders', 'purchase_items', 'purchase_returns', 'purchase_return_items',
  'invoices', 'invoice_items', 'payments', 'credit_ledger',
  'installments', 'installment_payments',
  'installment_plans', 'installment_schedule', 'installment_reminders',
  'deliveries', 'audit_logs', 'customer_orders', 'customer_order_items',
  'branch_transfers', 'branch_transfer_items', 'branch_transfer_mismatches',
  'branch_transfer_logs', 'branch_transfer_prints',
  'coupons', 'coupon_redemptions',
  // Phase 2 additions — previously had UI/local schema but were missing one
  // or more of: cloud table, whitelist entry, push enqueue, or pull wiring.
  'agents', 'expense_categories', 'expenses',
  'capital_transactions',
  'returns', 'return_items', 'cash_sessions',
  'loyalty_config', 'loyalty_transactions',
  'product_uom', 'product_batches', 'sale_batch_allocations', 'return_batch_allocations',
  'product_attributes', 'product_attribute_values', 'product_variants', 'product_variant_stocks',
  // Chit Fund
  'chit_schemes', 'chit_members', 'chit_draws', 'chit_contributions',
  // Smart Buy centralized Scheme Master — company-wide template catalog,
  // not scheme-scoped (no related-key entry needed, same as chit_schemes).
  'chit_scheme_templates',
  // Smart Buy Member Withdrawal / Exit Management.
  'withdrawal_requests',
  // Smart Buy Product Redemption Policy — wallet (customer-keyed, not
  // scheme-scoped) and transfer history (member-keyed, pulled directly
  // like agent_remittances rather than via the scheme-related-ids dance).
  'smartbuy_wallet', 'smartbuy_wallet_transactions', 'smartbuy_transfer_history',
  // Edit requests
  'edit_requests',
  // Stock counts + discounts — pushed from the app but were missing here,
  // so every sync for these permanently failed server-side.
  'stock_count_sessions', 'stock_count_items', 'discounts',
  // Smart Buy (Chit Fund) agent cash remittance/settlement tracking.
  'agent_remittances',
  // Smart Buy Branch Collaboration.
  'chit_scheme_branches',
  // Which agents an assigned (not open) scheme belongs to.
  'scheme_agent_assignments',
  // Smart Buy Enterprise Commission Engine.
  'commission_rules', 'commission_ledger', 'commission_payouts',
  // Multi-level commission approval workflow — audit trail, statement
  // downloads, and commission-rate version history.
  'commission_approval_logs', 'commission_statement_history', 'commission_rule_history',
  // Cycle payment reminder history — member-keyed, pulled directly like
  // agent_remittances/smartbuy_transfer_history.
  'chit_payment_reminders',
  // POS cart "Hold" — see held_carts table comment in electron/database.ts.
  'held_carts',
  // Staff/Agent positions lookup — see positions table comment in
  // electron/database.ts.
  'positions',
  // Agent Management location grouping — see regions/zones table comments
  // in electron/database.ts. Company-wide reference data, same shape as
  // positions/branches.
  'regions', 'zones',
  // Multi-device forced-lock signal (Issue 30) — see comment in
  // lib/auth.ts's ensureTenantCompatibility.
  'data_clear_events',
  // Mobile app (synced because POS admin screens read/write them).
  'app_password_reset_requests', 'app_banners', 'app_settings',
  'product_reviews',
])

const RELATED_KEYS: Record<string, Set<string>> = {
  users:                  new Set(['email','login_id']),
  invoice_items:          new Set(['invoice_id']),
  payments:               new Set(['invoice_id']),
  installment_payments:   new Set(['installment_id']),
  installment_schedule:   new Set(['installment_id']),
  installment_reminders:  new Set(['installment_id']),
  customer_order_items:   new Set(['order_id']),
  return_items:           new Set(['return_id']),
  purchase_returns:      new Set(['purchase_id']),
  purchase_return_items: new Set(['purchase_return_id']),
  sale_batch_allocations: new Set(['invoice_id']),
  return_batch_allocations: new Set(['return_id']),
  chit_members:           new Set(['scheme_id']),
  chit_draws:             new Set(['scheme_id']),
  chit_contributions:     new Set(['scheme_id']),
  chit_scheme_branches:   new Set(['scheme_id']),
  scheme_agent_assignments: new Set(['scheme_id']),
  withdrawal_requests:    new Set(['scheme_id']),
  // Variant sync fix (mobile app): variants hang off products, values off attributes.
  product_variants:       new Set(['product_id']),
  product_variant_stocks: new Set(['product_id']),
  product_attribute_values: new Set(['attribute_id']),
}

// Several tenant tables pre-date complete MySQL foreign-key definitions.
// Desktop SQLite does enforce these relationships, so accepting an orphan in
// the cloud makes every other device reject that row during pull. Keep the
// application-level checks aligned with the desktop relationships that are
// needed to create a Smart Buy scheme and its immediate catalog parents. The
// error deliberately follows MySQL's FOREIGN KEY (`column`) shape because the
// v2.7.14 desktop uses that column name to upload the exact missing parent and
// retry the child.
const REQUIRED_SYNC_PARENTS: Record<string, ReadonlyArray<readonly [field: string, table: string]>> = {
  purchase_returns:[['purchase_id','purchase_orders'],['branch_id','branches'],['supplier_id','suppliers']],
  product_barcodes:[['product_id','products']],
  purchase_return_items:[['purchase_return_id','purchase_returns'],['purchase_item_id','purchase_items'],['batch_id','product_batches'],['product_id','products']],
  products: [
    ['category_id', 'categories'],
    ['supplier_id', 'suppliers'],
  ],
  customers: [
    ['branch_id', 'branches'],
  ],
  agents: [
    ['branch_id', 'branches'],
    ['created_by', 'users'],
  ],
  chit_scheme_templates: [
    ['created_by', 'users'],
  ],
  scheme_agent_assignments: [
    ['scheme_id', 'chit_schemes'],
    ['agent_id', 'agents'],
  ],
  chit_schemes: [
    ['template_id', 'chit_scheme_templates'],
    ['product_id', 'products'],
    ['agent_id', 'agents'],
    ['branch_id', 'branches'],
    ['created_by', 'users'],
  ],
}

export function assertTable(table: unknown): asserts table is string {
  if (typeof table !== 'string' || !ALLOWED_TABLES.has(table)) {
    throw new Error('Unsupported sync table')
  }
}

export function assertRelatedKey(table: string, key: unknown): asserts key is string {
  // Every sync table is keyed by id. The desktop uses this narrowly-scoped
  // lookup to repair a missing FK parent whose normal timestamp cursor has
  // already moved past that parent row. Keeping all other keys allowlisted
  // prevents the endpoint becoming an arbitrary column-query API.
  if (key === 'id' && ALLOWED_TABLES.has(table)) return
  if (typeof key !== 'string' || !RELATED_KEYS[table]?.has(key)) {
    throw new Error('Unsupported related-data key')
  }
}

// MySQL uses backticks for identifier quoting
export function quoteIdentifier(value: string): string {
  return `\`${value.replace(/`/g, '``')}\``
}

async function getColumns(client: QueryClient, table: string): Promise<Set<string>> {
  const result = await client.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  )
  return new Set(result.rows.map(row => row.COLUMN_NAME))
}

function normalizeValue(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    return value.slice(0, 19).replace('T', ' ')
  }
  return value
}

export async function validateRequiredSyncParents(
  client: QueryClient,
  table: string,
  recordId: string,
  record: Record<string, unknown>,
  operation: string
): Promise<void> {
  const references = REQUIRED_SYNC_PARENTS[table]
  if (!references || operation === 'DELETE') return

  let current: Record<string, unknown> = {}
  if (operation === 'UPDATE') {
    // Only columns this tenant's table really has: the cloud customers table has no branch_id, and selecting it failed every UPDATE of a customer.
    const have = await getColumns(client, table)
    const present = references.map(([field]) => field).filter(field => have.has(field))
    if (present.length) {
      const existing = await client.query<Record<string, unknown>>(
        `SELECT ${present.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(table)} WHERE id = ? LIMIT 1`,
        [String(record.id || recordId)]
      )
      current = existing.rows[0] || {}
    }
  }

  const candidate = { ...current, ...record }
  for (const [field, parentTable] of references) {
    const parentId = candidate[field]
    if (parentId === null || parentId === undefined || parentId === '') continue
    const parent = await client.query<{ id: string }>(
      `SELECT id FROM ${quoteIdentifier(parentTable)} WHERE id = ? LIMIT 1`,
      [String(parentId)]
    )
    if (!parent.rows[0]) {
      throw new Error(
        `Cannot add or update a child row: FOREIGN KEY (\`${field}\`) ` +
        `REFERENCES \`${parentTable}\` (\`id\`) is missing`
      )
    }
  }
}

async function resolveRoleId(client: QueryClient, record: Record<string, unknown>, userId: string): Promise<void> {
  if (!record.role_id) return

  const roleId = String(record.role_id)
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM roles WHERE id = ? LIMIT 1`,
    [roleId]
  )
  if (existing.rows[0]) return

  // Issue 32a: this used to silently GUESS a replacement role by matching
  // "admin"/"manager" substrings in the email/name, defaulting to Cashier
  // otherwise — kept "in parity" with an identical pull-side guess in
  // electron/services/syncService.ts. That's the exact mechanism that
  // silently downgraded a real Company Admin to Cashier during the Issue 31
  // incident (their name/email had no such substring). Never guess a role.
  // Preserve whatever role this user already has in this tenant's cloud
  // database (if any); only leave it unresolved if there's truly nothing to
  // preserve, and always log loudly instead of silently changing access.
  const existingCloud = await client.query<{ role_id: string | null }>(
    `SELECT role_id FROM users WHERE id = ? LIMIT 1`,
    [userId]
  )
  if (existingCloud.rows[0]?.role_id) {
    console.warn(
      `[sync] Pushed user ${record.email || userId} references role_id ${roleId}, which does not exist ` +
      `in this tenant's cloud database (role-ID drift — see Issue 32a). Keeping this user's existing ` +
      `cloud role_id (${existingCloud.rows[0].role_id}) instead of guessing.`
    )
    record.role_id = existingCloud.rows[0].role_id
  } else {
    console.warn(
      `[sync] Pushed user ${record.email || userId} references role_id ${roleId}, which does not exist ` +
      `in this tenant's cloud database, and no existing cloud role was found to preserve. Leaving ` +
      `role_id unresolved — needs admin review.`
    )
    delete record.role_id
  }
}

export async function applySyncOperation(
  client: QueryClient,
  input: { table: string; operation: string; recordId: string; record: Record<string, unknown>; eventId?: string; deviceId?: string | null }
): Promise<{ wallet?: WalletState }> {
  let lock: string | undefined
  try {
    if(input.table==='product_search_keywords') {
      lock='keyword:'+createHash('sha256').update(String(input.record.keyword_normalized)).digest('hex').slice(0,55)
      const {rows}=await client.query<{acquired:number}>('SELECT GET_LOCK(?, 10) AS acquired',[lock])
      if(Number(rows[0]?.acquired)!==1)throw new Error('Keyword busy; retry shortly')
    }
    if (input.table === 'stocks' && input.operation !== 'DELETE') {
      const { product_id, branch_id, warehouse_id } = input.record
      if (!product_id || !branch_id) throw new Error('Stock identity is required')
      lock = 'stock:' + createHash('sha256').update(JSON.stringify([product_id, branch_id, warehouse_id ?? null])).digest('hex').slice(0, 56)
      const { rows } = await client.query<{ acquired: number }>('SELECT GET_LOCK(?, 10) AS acquired', [lock])
      if (Number(rows[0]?.acquired) !== 1) throw new Error('Stock is busy; retry shortly')
    }
    if(input.table==='purchase_orders'&&input.operation!=='DELETE'){
      const existing=input.record.supplier_id?undefined:(await client.query<{supplier_id:string}>('SELECT supplier_id FROM purchase_orders WHERE id=?',[input.recordId])).rows[0]
      const supplier=input.record.supplier_id||existing?.supplier_id
      if(supplier){
        lock='purchase:'+createHash('sha256').update(String(supplier)).digest('hex').slice(0,55)
        const {rows}=await client.query<{acquired:number}>('SELECT GET_LOCK(?, 10) AS acquired',[lock])
        if(Number(rows[0]?.acquired)!==1)throw new Error('Supplier purchase is busy; retry shortly')
      }
    }
    // A deadlock between two uploads rolls this one back and runs it again; nothing of the first try was kept.
    const outcome = await inTransactionRetrying(client, async (): Promise<{ replayed: true } | { wallet?: WalletState }> => {
      if (input.eventId) {
        const { rows } = await client.query<{ table_name: string; record_id: string }>(
          'SELECT table_name,record_id FROM sync_push_receipts WHERE event_id=? FOR UPDATE',
          [input.eventId]
        )
        if (rows.length) {
          if (rows[0].table_name !== input.table || rows[0].record_id !== input.recordId) {
            throw new Error('Sync event identity mismatch')
          }
          return { replayed: true }
        }
      }
      const wallet = await applyOperation(client, input)
      if (input.table === 'invoices' && input.operation !== 'DELETE' && input.record.status === 'cancelled') {
        await closeReviewsForCancelledInvoice(client, input.recordId)
      }
      if(input.table==='products' && (input.record.is_active===0||input.record.is_active===false)) {
        try { await client.query('UPDATE product_search_keywords SET is_active=0,version=version+1,updated_at=CURRENT_TIMESTAMP(3) WHERE product_id=? AND is_active=1',[input.recordId]) }
        catch(error) { if((error as {code?:string}).code!=='ER_NO_SUCH_TABLE')throw error }
      }
      if (input.eventId) {
        await client.query(
          'INSERT INTO sync_push_receipts(event_id,table_name,record_id) VALUES (?,?,?)',
          [input.eventId, input.table, input.recordId]
        )
      }
      return wallet ? { wallet } : {}
    })
    if ('replayed' in outcome) {
      return WALLET_TABLES.has(input.table) ? { wallet: await walletStateForRecord(client, input.table, input.recordId, input.record) } : {}
    }
    return outcome
  } catch (error) {
    if (error instanceof WalletRejected) {
      // If the review item cannot be saved, that error is thrown instead, so the till keeps retrying.
      if (error.review) await saveWalletReview(client, error.review)
      if (error.customerId) error.wallet = await readWalletState(client, error.customerId)
    }
    throw error
  } finally {
    if (lock) await client.query('SELECT RELEASE_LOCK(?)', [lock])
  }
}

async function applyOperation(
  client: QueryClient,
  input: {
    table: string
    operation: string
    recordId: string
    record: Record<string, unknown>
    deviceId?: string | null
  }
): Promise<WalletState | void> {
  assertTable(input.table)
  if(input.operation!=='DELETE')await validatePurchaseDependencies(client,input.record)
  if(input.table==='product_search_keywords') { await applyKeywordSync(client,input);return }
  const columns = await getColumns(client, input.table)
  let operation = input.operation
  const record = Object.fromEntries(
    Object.entries(input.record)
      .filter(([key]) => columns.has(key) && key !== 'sync_warehouse_key')
      .map(([key, value]) => [key, normalizeValue(value)])
  )
  // vc16: a customer's NIC is stored encrypted. A till that pushes it in plain text gets it encrypted here, and a till that pushes
  // no NIC (it never pulled it) must not wipe the one an agent registered.
  if (input.table === 'customers' && 'nic' in record) {
    const enc = encryptNic(record.nic == null ? '' : String(record.nic))
    if (enc) record.nic = enc
    else delete record.nic
  }
  // Wallet balances come from the ledger, never from the pushing till (see lib/walletSync.ts).
  if (WALLET_TABLES.has(input.table)) return applyWalletSync(client, { ...input, record })
  if(input.table==='purchase_orders'&&input.operation!=='DELETE'&&columns.has('supplier_invoice_number'))await validatePurchaseInvoice(client,record,String(record.id||input.recordId))

  if(input.table==='product_batches'&&columns.has('batch_identity_id')&&input.operation!=='DELETE')await validateSyncedBatch(client,record,String(record.id||input.recordId))
  // Older desktop builds render numeric fields through a text-backed input,
  // so the HTML max=100 attribute does not stop an out-of-range product tax
  // from reaching the durable outbox. For an UPDATE, preserve the last valid
  // cloud value; the row's new updated_at then pulls that value back to the
  // device and self-heals its local copy. New products have no value to
  // preserve, so fall back to the safe schema default of zero.
  if (input.table === 'products' && Object.prototype.hasOwnProperty.call(record, 'tax_rate')) {
    const taxRate = Number(record.tax_rate)
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      if (operation === 'INSERT') record.tax_rate = 0
      else delete record.tax_rate
    }
  }

  if (input.table === 'edit_requests') {
    if (operation === 'INSERT' && (record.reason === undefined || record.reason === null || record.reason === '')) {
      record.reason = (input.record.reason as string) || (input.record.notes as string) || (input.record.review_notes as string) || 'Correction request'
    }
    if (operation === 'INSERT' && (record.requested_changes === undefined || record.requested_changes === null || record.requested_changes === '')) {
      record.requested_changes = '{}'
    }
  }

  if (input.table === 'users' && operation === 'UPDATE') {
    // Every local user-CRUD write pushes operation='UPDATE' regardless of
    // whether the row exists in the cloud yet (electron/services/syncQueue.ts'
    // enqueueUserRow always labels it 'UPDATE'), and the locally-seeded
    // default admin is never pushed at all on install. A plain `UPDATE ...
    // WHERE id = ?` against a row that isn't there yet silently affects 0
    // rows and reports success — the record then never exists in the cloud,
    // so newly created users never appear on other branches and edits to a
    // still-local-only account (e.g. that seeded default admin) never
    // propagate either. Same existence-check-then-INSERT-fallback pattern as
    // the 'stocks' case below; falling through to the INSERT branch's
    // `ON DUPLICATE KEY UPDATE` makes this self-healing and idempotent no
    // matter how many times the same event replays.
    const targetId = String(record.id || input.recordId)
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = ? LIMIT 1`,
      [targetId]
    )
    if (!existing.rows[0]) operation = 'INSERT'
  }

  if (input.table === 'users') {
    if(columns.has('login_id'))await prepareUserIdentity(client,record,String(record.id||input.recordId))
    // Never blank stored credentials: a partial UPDATE (e.g. a PIN or name change)
    // must not overwrite password_hash/pin_hash with an empty value.
    if (!record.password_hash) {
      if (operation === 'INSERT' && columns.has('password_hash')) record.password_hash = ''
      else delete record.password_hash
    }
    if (!record.pin_hash) delete record.pin_hash
    await resolveRoleId(client, record, String(record.id || input.recordId))
  }

  if (input.table === 'stocks' && operation !== 'DELETE') {
    // MySQL NULL-safe equals: <=>
    const existing = await client.query<{ id: string; quantity: number; damaged_qty: number; updated_at: string }>(
      `SELECT id, quantity, damaged_qty, updated_at FROM stocks
        WHERE product_id = ? AND branch_id = ? AND warehouse_id <=> ?
        FOR UPDATE`,
      [record.product_id, record.branch_id, record.warehouse_id ?? null]
    )
    if (existing.rows.length > 1) throw new Error('Stock conflict: duplicate cloud balances require reconciliation')
    const current = existing.rows[0]
    if (current && operation !== 'DELETE') {
      const incomingQuantity = Number(record.quantity)
      const incomingDamaged = Number(record.damaged_qty ?? 0)
      const currentQuantity = Number(current.quantity)
      const currentDamaged = Number(current.damaged_qty ?? 0)
      if (![incomingQuantity, incomingDamaged, currentQuantity, currentDamaged].every(Number.isFinite)) {
        throw new Error('Stock conflict: invalid quantity supplied')
      }
      const same = incomingQuantity === currentQuantity && incomingDamaged === currentDamaged
      const base = input.record._base_stock as { quantity?: number; damaged_qty?: number } | undefined
      if (!same) {
        const baseQuantity = Number(base?.quantity)
        const baseDamaged = Number(base?.damaged_qty ?? 0)
        if (!base || !Number.isFinite(baseQuantity) || !Number.isFinite(baseDamaged)) {
          // Builds released before stock baselines existed can still have sale
          // rows in their durable outbox. Their movement audit rows are pushed
          // immediately before the resulting stock row, so movements newer than
          // the locked stock balance are the exact unapplied delta. This lets an
          // upgraded device drain those legacy sales without replacing newer
          // stock changes made by another device.
          if (record.warehouse_id != null || incomingDamaged !== currentDamaged) {
            throw new Error('Stock conflict: this older device did not provide a merge baseline')
          }
          const movements = await client.query<{
            movement_type: string; quantity: number; from_branch_id: string | null; to_branch_id: string | null
          }>(
            `SELECT movement_type, quantity, from_branch_id, to_branch_id
               FROM stock_movements
              WHERE product_id = ? AND created_at > ?
                AND (from_branch_id = ? OR to_branch_id = ?)
              ORDER BY created_at, id
              FOR UPDATE`,
            [record.product_id, current.updated_at, record.branch_id, record.branch_id]
          )
          if (!movements.rows.length || movements.rows.some(row => !['SALE', 'RECEIVE', 'TRANSFER'].includes(row.movement_type))) {
            throw new Error('Stock conflict: this older device did not provide a merge baseline')
          }
          let delta = 0
          for (const movement of movements.rows) {
            const quantity = Number(movement.quantity)
            if (!Number.isFinite(quantity) || quantity < 0) throw new Error('Stock conflict: invalid movement quantity')
            if (movement.movement_type === 'SALE' && movement.from_branch_id === record.branch_id) delta -= quantity
            if (movement.movement_type === 'RECEIVE' && movement.to_branch_id === record.branch_id) delta += quantity
            if (movement.movement_type === 'TRANSFER') {
              // TRANSFER is the dispatch/source deduction. Destination stock
              // is credited by a separate RECEIVE movement at confirmation.
              if (movement.from_branch_id === record.branch_id) delta -= quantity
            }
          }
          const repairedQuantity = Number((currentQuantity + delta).toFixed(6))
          if (!delta || repairedQuantity < 0) {
            throw new Error('Stock conflict: legacy movement repair requires manual review')
          }
          record.quantity = repairedQuantity
          record.damaged_qty = currentDamaged
        } else if (baseQuantity !== currentQuantity || baseDamaged !== currentDamaged) {
          // The device changed stock from its last cloud baseline while another
          // device changed the same business key. Preserve both operations by
          // applying only this event's delta to the locked current balance.
          // The surrounding event receipt transaction makes retries idempotent.
          const mergedQuantity = Number((currentQuantity + incomingQuantity - baseQuantity).toFixed(6))
          const mergedDamaged = Number((currentDamaged + incomingDamaged - baseDamaged).toFixed(6))
          if (mergedQuantity < 0 || mergedDamaged < 0) {
            throw new Error('Stock conflict: merged balance would be negative; manual review required')
          }
          record.quantity = mergedQuantity
          record.damaged_qty = mergedDamaged
        }
      }
    }
    record.id = current?.id || record.id || randomUUID()
    if (!existing.rows[0] && operation === 'UPDATE') operation = 'INSERT'
  }

  await validateRequiredSyncParents(
    client,
    input.table,
    input.recordId,
    record,
    operation
  )

  // A client-created timestamp cannot describe when an offline change arrived.
  // The SQL below assigns updated_at from the database clock on every write.
  if (columns.has('updated_at')) record.updated_at = null

  if (operation === 'DELETE') {
    // Record a tombstone BEFORE deleting so every other device's next pull
    // (GET /api/sync/deletions) learns this row is gone — the changes-based
    // pull alone can never see a delete, since a deleted row simply isn't in
    // `WHERE updated_at > since` results anymore.
    await client.query(
      `INSERT INTO sync_deletions (id, table_name, record_id) VALUES (UUID(), ?, ?)`,
      [input.table, input.recordId]
    )
    if (input.table === 'products') {
      await client.query(`DELETE FROM discounts WHERE product_id = ?`, [input.recordId]).catch(() => {})
      await client.query(`DELETE FROM product_batches WHERE product_id = ?`, [input.recordId]).catch(() => {})
      await client.query(`DELETE FROM product_uom WHERE product_id = ?`, [input.recordId]).catch(() => {})
      await client.query(`DELETE FROM stock_movements WHERE product_id = ?`, [input.recordId]).catch(() => {})
      await client.query(`DELETE FROM stocks WHERE product_id = ?`, [input.recordId]).catch(() => {})
    }
    await client.query(
      `DELETE FROM ${quoteIdentifier(input.table)} WHERE id = ?`,
      [input.recordId]
    )
    return
  }

  if (!record.id && operation === 'INSERT') record.id = input.recordId
  const keys = Object.keys(record)
  if (keys.length === 0) throw new Error('No valid columns were supplied')

  if (operation === 'INSERT') {
    const values = keys.filter(key => key !== 'updated_at').map(key => record[key])
    // On upsert of an existing user, an empty credential must not replace a real one.
    const updateKeys = keys.filter(key =>
      key !== 'id' && key !== 'created_at'
      && !(input.table === 'users' && (key === 'password_hash' || key === 'pin_hash') && !record[key])
    )

    // MySQL: ON DUPLICATE KEY UPDATE col = VALUES(col)
    const updateSql = updateKeys.length
      ? updateKeys.map(key => `${quoteIdentifier(key)} = VALUES(${quoteIdentifier(key)})`).join(', ')
      : `id = VALUES(id)`

    await client.query(
      `INSERT INTO ${quoteIdentifier(input.table)}
         (${keys.map(quoteIdentifier).join(', ')})
       VALUES (${keys.map(key => key === 'updated_at' ? 'CURRENT_TIMESTAMP' : '?').join(', ')})
       ON DUPLICATE KEY UPDATE ${updateSql}`,
      values
    )
    return
  }

  if (operation === 'UPDATE') {
    const targetId = String(record.id || input.recordId)
    const existing = await client.query<{ id: string }>(`SELECT id FROM ${quoteIdentifier(input.table)} WHERE id = ? LIMIT 1`, [targetId])
    if (!existing.rows.length) throw new Error('Sync target is missing; resend the complete record as INSERT')
    const updateKeys = keys.filter(key => key !== 'id' && key !== 'created_at')
    if (updateKeys.length === 0) return
    const values = updateKeys.filter(key => key !== 'updated_at').map(key => record[key])
    await client.query(
      `UPDATE ${quoteIdentifier(input.table)}
          SET ${updateKeys.map(key => `${quoteIdentifier(key)} = ${key === 'updated_at' ? 'CURRENT_TIMESTAMP' : '?'}`).join(', ')}
        WHERE id = ?`,
      [...values, targetId]
    )
    return
  }

  throw new Error('Unsupported sync operation')
}
