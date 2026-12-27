# Phase 1 — Issue Register

Audit date: 28 November 2026 (Asia/Colombo). Repository version: 2.11.6. Audit only; recommendations below have not been implemented.

Evidence labels distinguish executed isolated reproductions, source-confirmed behavior, and conditional operational/deployment risks. None asserts an observed production loss. Paths and line numbers refer to the audited snapshot. P0–P4 are implementation priorities; severity describes potential impact. A passing existing test suite does not invalidate a missing-case reproduction.

## AUD-001 — Equal concurrent stock deltas are silently lost

| Field | Assessment |
|---|---|
| Module | Cloud stock synchronization |
| Severity | Critical |
| Status | Confirmed — source plus isolated write-contract reproduction |
| Priority | P0 |
| Complexity | L — stock protocol and recovery semantics |

**Source evidence**

- [backend/lib/sync.ts:408](backend/lib/sync.ts) — `applyOperation` (function/handler context).

```typescript
      }
      const same = incomingQuantity === currentQuantity && incomingDamaged === currentDamaged
      const base = input.record._base_stock as { quantity?: number; damaged_qty?: number } | undefined
      if (!same) {
```

- [backend/lib/sync.ts:410](backend/lib/sync.ts) — `applyOperation` (function/handler context).

```typescript
      const base = input.record._base_stock as { quantity?: number; damaged_qty?: number } | undefined
      if (!same) {
        const baseQuantity = Number(base?.quantity)
        const baseDamaged = Number(base?.damaged_qty ?? 0)
```

**Current behavior:** With baseline 10, two terminals each sell 2. After terminal A leaves cloud stock 8, terminal B submits 8 with baseline 10; the equality shortcut skips its delta and writes 8 again.

**Expected behavior:** The second distinct event must apply its -2 delta exactly once, producing 6; only a replay of the same event may be ignored.

**Root cause:** Balance equality is used as a proxy for event equality before baseline-delta logic. Event receipts and advisory locks do not repair this arithmetic decision.

**Reproduction / verification:** D01 executed the real applySyncOperation with a mocked QueryClient: base=10, cloud=8, incoming=8, new event ID. Captured SQL write quantity=8, expected=6. No MySQL connection was used.

**Business impact:** Stock is overstated after ordinary concurrent sales; reorder and availability decisions can be wrong.

**Performance impact:** Not a latency defect; it survives serialized cloud writes.

**Data integrity impact:** Distinct stock movements can exist while the materialized stock balance omits one movement.

**Recommended solution:** Compute deltas from the acknowledged baseline for every distinct event, including equal resulting balances. Retain event-ID idempotency and negative-balance conflict handling.

**Regression risks:** Initial seeding, legacy baseline-free uploads, no-op updates and duplicate acknowledgements need distinct semantics.

**Required tests:** Two/five equal sales, equal receipts, mixed damage deltas, replay, out-of-order events and rollback after receipt insertion; run against disposable MySQL as well as the SQL-contract mock.

## AUD-002 — Sale-return validation permits invented, duplicate and overvalued refunds

| Field | Assessment |
|---|---|
| Module | Sales returns / stock / cash |
| Severity | Critical |
| Status | Confirmed — actual handler on disposable SQLite |
| Priority | P0 |
| Complexity | L — return contract, ledgers and regression coverage |

**Source evidence**

- [electron/ipc/returns.ts:129](electron/ipc/returns.ts) — `returns:create` (function/handler context).

```typescript
      let unitPrice = Number(item.unit_price) || 0
      if (item.invoice_item_id) {
        const invoiceItem = db.prepare('SELECT product_id, quantity, unit_price FROM invoice_items WHERE id=? AND invoice_id=?')
          .get(item.invoice_item_id, data.invoice_id) as { product_id: string; quantity: number; unit_price: number } | undefined
```

- [electron/ipc/returns.ts:143](electron/ipc/returns.ts) — `returns:create` (function/handler context).

```typescript
      }
      total_refund += qty * unitPrice
      resolvedItems.push({ product_id: item.product_id, invoice_item_id: item.invoice_item_id ?? null, quantity: qty, unit_price: unitPrice })
    }
```

- [electron/ipc/returns.ts:144](electron/ipc/returns.ts) — `returns:create` (function/handler context).

```typescript
      total_refund += qty * unitPrice
      resolvedItems.push({ product_id: item.product_id, invoice_item_id: item.invoice_item_id ?? null, quantity: qty, unit_price: unitPrice })
    }
    total_refund = Math.round(total_refund * 100) / 100
```

**Current behavior:** invoice_item_id is optional. Without it, submitted product/quantity/price are accepted. Linked lines are checked individually before any insertion, with no duplicate-line accumulator. Refund uses original unit_price rather than the discounted net line, and the submitted product_id is not replaced with the invoice product.

**Expected behavior:** Every return must identify an eligible sold line, bind product/variant/customer to that sale, cap the summed request quantity, and refund the refundable net amount with the correct tax/discount allocation.

**Root cause:** Optional linkage and per-row prevalidation leave untrusted fields authoritative; no cumulative request-level validation or net-refund calculation exists.

**Reproduction / verification:** D06 invoked the actual returns:create handler with real SQLite and FK-enabled fixture tables, mocked session/sync/audit I/O. A request without line ID succeeded with refund 99,900 and 100 units restocked. A second request repeated a one-unit line twice and succeeded with refund 200 although that invoice line had quantity 1 and discounted net value 90.

**Business impact:** An authorized POS return caller can create unsupported refunds and fictitious inventory.

**Performance impact:** No principal latency impact.

**Data integrity impact:** Cash return totals, aggregate stock and batch allocations can contradict the original sale. Production exploitation or loss was not inspected.

**Recommended solution:** Require line identity, verify invoice status/type/lock and branch, derive all identities/prices server-side, combine duplicate lines before limits, and validate/write atomically. Add idempotency and exact refund allocation.

**Regression risks:** Partial returns, tax-inclusive lines, whole-bill discounts, variants, credit/wallet refunds and cancelled returns must preserve original accounting.

**Required tests:** Missing/wrong line, mismatched product, duplicate lines, expired/locked/cancelled/quotation invoice, concurrent/retried requests, discounted/taxed partial refunds and complete rollback.

## AUD-003 — Branch transfers move aggregate quantity but lose batch cost and expiry lineage

| Field | Assessment |
|---|---|
| Module | Branch transfers / batches |
| Severity | High |
| Status | Confirmed — source and isolated SQL/service reproduction |
| Priority | P0 |
| Complexity | XL — cross-branch lifecycle and additive migrations |

**Source evidence**

- [electron/ipc/stocks.ts:859](electron/ipc/stocks.ts) — `stocks:updateTransfer` (function/handler context).

```typescript
          const changed = db.prepare(`
            UPDATE stocks SET quantity=quantity-?, updated_at=datetime('now')
            WHERE product_id=? AND branch_id=? AND quantity - COALESCE(damaged_qty,0) >= ?`)
            .run(qty, transfer.product_id, transfer.from_branch_id, qty)
```

- [electron/ipc/stocks.ts:900](electron/ipc/stocks.ts) — `stocks:updateTransfer` (function/handler context).

```typescript
          if (receivedDelta > 0 || damagedDelta > 0) {
            const dest = db.prepare('SELECT id FROM stocks WHERE product_id=? AND branch_id=?')
              .get(transfer.product_id, transfer.to_branch_id) as { id: string } | undefined
            if (dest) {
```

- [electron/services/batchInventory.ts:68](electron/services/batchInventory.ts) — `ensureLegacyOpeningLayer` (function/handler context).

```typescript
    .run(openingId, productId, branchId, `OPENING-${productId.slice(0, 8)}`, gap, 0, gap,
      'Opening stock migrated without historical purchase cost or purchase date')
  if((db.prepare('PRAGMA table_info(product_batches)').all() as {name:string}[]).some(column=>column.name==='batch_identity_id')){
    const input={product_id:productId,batch_number:`OPENING-${productId.slice(0,8)}`};const existing=inspectBatch(db,input,openingId).existing
```

**Current behavior:** Dispatch/receipt update stocks and movement logs without allocating/transferring product_batches. Destination pricing can create an unknown-cost OPENING layer for the received quantity.

**Expected behavior:** Transfer the exact source cost/expiry/manufacture/MRP layers to linked in-transit and destination layers, including partial/damaged receipt and cancellation.

**Root cause:** The aggregate transfer workflow was not connected to the supermarket batch ledger.

**Reproduction / verification:** D05 reproduced the handler stock SQL on a 10-unit known-cost batch: transfer 5 left source stock=5 but source batches=10. ensureLegacyOpeningLayer at destination produced quantity 5, cost 0, historical_cost_known=0 and expiry=null, even when the source batch was expired.

**Business impact:** Branch valuation/profit becomes unreliable; expired stock can lose its expiry identity after transfer.

**Performance impact:** Later reads add repair work; correctness is the primary concern.

**Data integrity impact:** Source and destination stock totals no longer reconcile with cost layers.

**Recommended solution:** Add immutable transfer-allocation links and transactional source/destination layer updates using the existing transfer states and outbox.

**Regression risks:** In-transit stock, rejections, retries, missing/damaged units, old aggregate-only transfers and sale returns need explicit reconciliation.

**Required tests:** Multi-batch FIFO/FEFO dispatch, expired stock, partial receiving, damage, repeated acknowledgement, cancellation after destination consumption and cross-branch cost conservation.

## AUD-004 — Stock corrections and physical counts do not reconcile batch quantities

| Field | Assessment |
|---|---|
| Module | Inventory adjustments / stock counts |
| Severity | High |
| Status | Confirmed — source-level invariant violation |
| Priority | P0 |
| Complexity | L — ledger integration and reconciliation policy |

**Source evidence**

- [electron/ipc/stocks.ts:302](electron/ipc/stocks.ts) — `stocks:adjustCorrection` (function/handler context).

```typescript

        const delta = Number(quantity) - previousQty
        if (delta !== 0) {
          movement = insertStockMovement(db, {
```

- [electron/ipc/stocks.ts:1439](electron/ipc/stocks.ts) — `stockCounts:finalize` (function/handler context).

```typescript
          if (existing) {
            db.prepare("UPDATE stocks SET quantity=?, updated_at=datetime('now') WHERE id=?")
              .run(countedQty, existing.id)
          } else {
```

**Current behavior:** Manual corrections and final counts change stocks plus movement logs but do not write batch adjustments, allocations or known-cost loss records.

**Expected behavior:** Every adjustment must reconcile aggregate, available, damaged and batch quantities and carry an auditable cost/expiry decision.

**Root cause:** Two stock representations are updated through separate workflows; negative gaps are not repaired by ensureLegacyOpeningLayer.

**Reproduction / verification:** On a disposable known 10-unit batch, apply the count SQL to set aggregate stock to 4: the batch still contains 10. Read inventoryPricingContext and compare SUM(batch.quantity) with stocks.quantity-damaged_qty. This is a source/SQL invariant check, not a production count.

**Business impact:** Shrinkage valuation, available batch pricing and gross profit can become misleading.

**Performance impact:** Reconciliation becomes more expensive as inconsistencies accumulate.

**Data integrity impact:** Known batch quantity can exceed aggregate stock; positive corrections become unknown-cost opening layers instead of priced adjustments.

**Recommended solution:** Route counts/corrections through a batch-aware adjustment service; require explicit batch/cost attribution or a separately labelled unknown adjustment.

**Regression risks:** Warehouse splits, damaged stock, concurrent sales during counts and historical adjustment records must not be silently rewritten.

**Required tests:** Positive/negative count deltas, damage, per-warehouse balances, stale count finalization, cost conservation and retry rollback.

## AUD-005 — Five independent offline tills have no common stock reservation authority

| Field | Assessment |
|---|---|
| Module | Multi-terminal / offline architecture |
| Severity | High |
| Status | Suspected operational risk — confirmed architectural limitation, not a production incident |
| Priority | P1 |
| Complexity | XL — product policy and distributed protocol |

**Source evidence**

- [electron/ipc/invoices.ts:550](electron/ipc/invoices.ts) — `createInvoice` (function/handler context).

```typescript
                UPDATE stocks SET quantity = quantity - ?, updated_at = datetime('now')
                WHERE product_id = ? AND branch_id = ? AND quantity - COALESCE(damaged_qty,0) >= ?
              `).run(item.quantity, item.product_id, branchId, item.quantity)
              if (!changed.changes) {
```

- [electron/branchHub/server.ts:57](electron/branchHub/server.ts) — `createBranchHub` (function/handler context).

```typescript
      if (req.method === 'GET' && url.pathname === '/v1/changes') { respond(res, 200, store.changes(Number(url.searchParams.get('after') || 0))); return }
      if (req.method !== 'POST' || !['/v1/holds', '/v1/holds/consume', '/v1/events'].includes(url.pathname)) throw new HubError('Endpoint not found', 404)
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HubError('JSON body required', 415)
      const chunks: Buffer[] = []
```

- [electron/branchHub/postgres.ts:39](electron/branchHub/postgres.ts) — `BranchPostgres.flush` (function/handler context).

```typescript
            PRIMARY KEY(branch_id,event_id));
          CREATE TABLE IF NOT EXISTS branch_pos_invoices (
            branch_id TEXT NOT NULL, invoice_id TEXT NOT NULL, invoice_number TEXT NOT NULL,
            terminal_id TEXT NOT NULL, revision BIGINT NOT NULL, snapshot JSONB NOT NULL,
```

**Current behavior:** A sale validates only its own terminal SQLite snapshot. The hub implements holds/events/invoice replication; its PostgreSQL projection is not a stock reservation/commit service.

**Expected behavior:** Online LAN sales share an authoritative stock budget; during isolation, an explicit bounded allocation or documented oversell policy governs each till.

**Root cause:** Asynchronous replication is being used alongside independent local stock authorization. Receipt/event uniqueness is not inventory concurrency control.

**Reproduction / verification:** Give five disposable terminal databases a last-synced balance of 10, disconnect them and submit 6 units at each. Each local guard sees 10 and may commit. Existing five-terminal tests prove bill identity/replication, not a shared stock budget.

**Business impact:** The branch can accept more paid sales than physical inventory, especially during internet/LAN failure.

**Performance impact:** A stock authority must remain low latency and tolerate hub/VPS outages without replacing continuous synchronization.

**Data integrity impact:** Cloud rejection of a negative merged balance cannot undo an already completed customer sale.

**Recommended solution:** Define branch ownership and per-terminal offline stock leases/budgets, or an explicit oversell exception workflow. Keep SQLite local writes and continuous sync; do not add mandatory day-end sync.

**Regression risks:** Hub failure, split-brain recovery, cash already collected, app reservations and stale terminal identity need operator-visible recovery.

**Required tests:** Five tills selling the last units, hub partition/restart, exhausted offline budgets, duplicate reservations, expiry/damage and reconnect convergence.

## AUD-006 — Mutable batch and supplier balance snapshots do not have stock-style merge semantics

| Field | Assessment |
|---|---|
| Module | Cloud batch / supplier synchronization |
| Severity | High |
| Status | Suspected concurrency risk — confirmed generic overwrite policy |
| Priority | P0 |
| Complexity | XL — ledger ownership and sync compatibility |

**Source evidence**

- [backend/lib/sync.ts:516](backend/lib/sync.ts) — `applyOperation` (function/handler context).

```typescript
    // On upsert of an existing user, an empty credential must not replace a real one.
    const updateKeys = keys.filter(key =>
      key !== 'id' && key !== 'created_at'
      && !(input.table === 'users' && (key === 'password_hash' || key === 'pin_hash') && !record[key])
```

- [backend/lib/sync.ts:545](backend/lib/sync.ts) — `applyOperation` (function/handler context).

```typescript
      `UPDATE ${quoteIdentifier(input.table)}
          SET ${updateKeys.map(key => `${quoteIdentifier(key)} = ${key === 'updated_at' ? 'CURRENT_TIMESTAMP' : '?'}`).join(', ')}
        WHERE id = ?`,
      [...values, targetId]
```

- [electron/services/purchaseAccounting.ts:25](electron/services/purchaseAccounting.ts) — `applyPurchaseBalance` (function/handler context).

```typescript
 db.prepare('UPDATE suppliers SET credit_balance=? WHERE id=?').run(purchaseMoney(credit-applied),po.supplier_id)
 db.prepare("UPDATE suppliers SET due_balance=ROUND(MAX(0,COALESCE(due_balance,0)+?),2),updated_at=datetime('now') WHERE id=?").run(delta,po.supplier_id)
 if(persistOutbox)queueInventoryRecord(db,'suppliers',db.prepare('SELECT * FROM suppliers WHERE id=?').get(po.supplier_id) as Record<string,unknown>,'UPDATE')
}
```

**Current behavior:** Only stocks receives special baseline/delta merging. product_batches quantities and suppliers due/credit balances use generic upsert/update replacement, even though several terminals can mutate these balances.

**Expected behavior:** Immutable receipts/sales/returns/payments determine balances, or versioned delta operations apply once under ownership rules.

**Root cause:** Financial/inventory counters are synchronized as ordinary mutable master fields.

**Reproduction / verification:** Reasoned write-contract counterexamples: two offline terminals reduce the same batch 10 to 7; two snapshots can leave batch 7 rather than 4. Supplier base due 1,000 plus receipt 100 and payment 200 can end at either 1,100 or 800 rather than 900. Live MySQL concurrency was not exercised.

**Business impact:** Batch valuation and supplier payments can disagree with accepted transaction records.

**Performance impact:** Generic upsert is cheap but moves the cost to later reconciliation.

**Data integrity impact:** Event receipts prevent replay of one event; they do not combine different balance snapshots.

**Recommended solution:** Assign mutation ownership and derive these materialized balances from immutable ledger events with idempotent application and version checks.

**Regression risks:** Existing balances, opening credits, partial receipts and legacy snapshot-only events require a reviewed reconciliation baseline.

**Required tests:** Concurrent purchases/payments/sales/returns from two and five tills; reordered delivery, duplicated events and immutable-ledger-to-balance reconciliation on real disposable MySQL.

## AUD-007 — SKU collision reconciliation deletes one stock balance without proving equivalence

| Field | Assessment |
|---|---|
| Module | Product identity / sync reconciliation |
| Severity | High |
| Status | Confirmed — real service on disposable SQLite |
| Priority | P0 |
| Complexity | L — identity policy plus dependency repair |

**Source evidence**

- [electron/services/productReconcile.ts:86](electron/services/productReconcile.ts) — `reconcileIncomingProduct` (function/handler context).

```typescript
          `).get(incomingProductId, ls.branch_id, ls.warehouse_id) as { id: string } | undefined
          if (targetStock) {
            db.prepare(`DELETE FROM stocks WHERE id = ?`).run(ls.id)
          } else {
```

- [electron/services/productReconcile.ts:87](electron/services/productReconcile.ts) — `reconcileIncomingProduct` (function/handler context).

```typescript
          if (targetStock) {
            db.prepare(`DELETE FROM stocks WHERE id = ?`).run(ls.id)
          } else {
            db.prepare(`UPDATE stocks SET product_id = ? WHERE id = ?`).run(incomingProductId, ls.id)
```

- [electron/services/productReconcile.ts:37](electron/services/productReconcile.ts) — `reconcileIncomingProduct` (function/handler context).

```typescript

  db.pragma('foreign_keys = OFF')
  try {
    db.transaction(() => {
```

**Current behavior:** A matching normalized SKU is taken as authority to repoint history, remove the local product and delete its stock row whenever a canonical stock row already exists. Several newer dependent tables are absent from the fixed relink list.

**Expected behavior:** A code collision must be quarantined or reconciled only after business identity and balance equivalence are established; every dependent record must remain referentially valid.

**Root cause:** Identity reconciliation treats duplicate stock rows as interchangeable and catches relink errors while foreign keys are disabled.

**Reproduction / verification:** D09 called the actual service with two products and same-branch balances 5 and 8. Incoming canonical SKU collided with the local product: total stock fell from 13 to 8 and the local product was deleted.

**Business impact:** Offline product creation/renaming conflicts can remove saleable stock and relabel historical business records.

**Performance impact:** Large relink transactions block the main process and can rewrite many pending payloads.

**Data integrity impact:** Blind deletion and incomplete relinking risk stock loss and orphaned returns/allocations/barcodes.

**Recommended solution:** Replace blind merge with an explicit collision state, complete dependency discovery and audited reconciliation. Never infer additive versus duplicate balances solely from SKU.

**Regression risks:** Existing queued events and already reconciled IDs must keep stable mappings; do not automatically sum potentially duplicate physical stock.

**Required tests:** Canonical already exists, conflicting balances, identical balances, all FK tables, pending immutable events, failed relink rollback and foreign_key_check.

## AUD-008 — Normal checkout drops variant identity and backend variant deduction lacks an availability guard

| Field | Assessment |
|---|---|
| Module | POS cart → payment → invoices |
| Severity | High |
| Status | Confirmed — source contract mismatch |
| Priority | P0 |
| Complexity | M — renderer contract and transactional validation |

**Source evidence**

- [src/components/pos/PaymentModal.tsx:319](src/components/pos/PaymentModal.tsx) — `confirmPayment items mapping` (function/handler context).

```typescript
    customer_address:  (cart.customer as Record<string,string> | null)?.address || '',
    items: cart.items.map(i => ({
      product_name:    i.product.name,
      sku:             i.product.sku,
```

- [electron/ipc/invoices.ts:273](electron/ipc/invoices.ts) — `createInvoice` (function/handler context).

```typescript
        if (usesSupermarketStock(store.get('app_settings') as Record<string, unknown>) && !item.variant_id) expectedSellingPrice = quoteBatchPrice(db, productId, branchId, qty, real.selling_price)
        if (item.variant_id) {
          const vRow = db.prepare('SELECT selling_price FROM product_variants WHERE id=? AND product_id=?')
            .get(String(item.variant_id), productId) as { selling_price: number } | undefined
```

- [electron/ipc/invoices.ts:561](electron/ipc/invoices.ts) — `createInvoice` (function/handler context).

```typescript
              if (vStock) {
                db.prepare('UPDATE product_variant_stocks SET quantity = quantity - ?, updated_at = datetime(\x27now\x27) WHERE variant_id = ? AND branch_id = ?')
                  .run(item.quantity, item.variant_id, branchId)
              } else {
```

**Current behavior:** Cart rows contain variant_id, but PaymentModal sends only product_id and money/quantity fields. The backend variant deduction runs only when variant_id arrives; when it does, its UPDATE has no quantity/damaged guard and the missing-row path inserts a negative balance.

**Expected behavior:** Variant identity and title survive the full checkout contract, belong to the selected product, and have guarded branch-specific available stock.

**Root cause:** Frontend serialization and backend variant stock validation are inconsistent.

**Reproduction / verification:** Select a variant with a different price/stock from its parent, inspect the PaymentModal create payload and complete checkout in a fixture. Separately send variant_id directly with enough parent stock but insufficient variant stock. These paths were inspected; the existing normal checkout tests do not assert this inventory invariant.

**Business impact:** Wrong option can remain in stock, sales can fail price validation, or a variant balance can become negative.

**Performance impact:** No principal latency effect.

**Data integrity impact:** Parent and per-variant inventory and invoice identity diverge.

**Recommended solution:** Use one typed invoice-line contract carrying variant identity; validate product ownership, active state, price and branch stock, and update parent/variant balances atomically.

**Regression risks:** Simple products, quotations, app-order invoices, returns, same product with multiple variants and offline sync need compatibility.

**Required tests:** Variant payload assertion, parent/variant price mismatch, missing/depleted/damaged variant rows, simultaneous variant sales and rollback.

## AUD-009 — Adding a variant to a paid bill references a nonexistent stock column

| Field | Assessment |
|---|---|
| Module | Same-bill extra-item checkout |
| Severity | High |
| Status | Confirmed — actual service and migrated-schema fixture |
| Priority | P2 |
| Complexity | M — shared variant handling |

**Source evidence**

- [electron/services/appendInvoiceItems.ts:48](electron/services/appendInvoiceItems.ts) — `appendInvoiceItems` (function/handler context).

```typescript
        expected = Number(variant.selling_price) || expected
        const changed = db.prepare("UPDATE product_variants SET stock=stock-?,updated_at=datetime('now') WHERE id=? AND stock>=?").run(qty, variant.id, qty)
        if (!changed.changes) throw new Error('Insufficient variant stock')
        sync.push({ table: 'product_variants', id: String(variant.id), row: db.prepare('SELECT * FROM product_variants WHERE id=?').get(variant.id) as Row, op: 'UPDATE' })
```

- [electron/database.ts:751](electron/database.ts) — `runMigrations product_variants` (function/handler context).

```typescript

    CREATE TABLE IF NOT EXISTS product_variants (
      id              TEXT PRIMARY KEY,
      product_id      TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
```

- [electron/database.ts:771](electron/database.ts) — `runMigrations product_variant_stocks` (function/handler context).

```typescript

    CREATE TABLE IF NOT EXISTS product_variant_stocks (
      id           TEXT PRIMARY KEY,
      variant_id   TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
```

**Current behavior:** The extra-item path reads/writes product_variants.stock, while the schema stores variant quantities in product_variant_stocks.quantity.

**Expected behavior:** Use the existing per-branch variant stock ledger and its damaged/available balance.

**Root cause:** The newly added path uses a different variant inventory model from the rest of the application.

**Reproduction / verification:** D03 executed appendInvoiceItems with an active variant using the actual product_variants table definition: SQLite raised "no such column: stock"; the transaction rolled back and invoice line count stayed 1.

**Business impact:** Cashier cannot append variant products to an existing paid bill.

**Performance impact:** Failed attempts waste cashier time but do not establish a throughput problem.

**Data integrity impact:** The reproduced transaction rolled back; no corruption was observed in this failure.

**Recommended solution:** Use the same guarded variant stock service/contract as normal checkout and enqueue its actual stock row.

**Regression risks:** Do not subtract parent or variant quantities twice; keep optimistic bill version checks and original payments.

**Required tests:** Append variants in several branches, insufficient variant stock, damaged units, print failure after save and duplicate retry.

## AUD-010 — Primary and variant barcode namespaces are not consistently unique

| Field | Assessment |
|---|---|
| Module | Products / scanner lookup |
| Severity | High |
| Status | Confirmed — source and real SQLite reproduction |
| Priority | P0 |
| Complexity | L — cross-writer identity contract and data review |

**Source evidence**

- [electron/services/productSku.ts:10](electron/services/productSku.ts) — `resolveProductSku` (function/handler context).

```typescript
 let candidate=entered||scanned||`NO-SKU-${id.slice(0,8).toUpperCase()}`
 const conflict=(value:string)=>db.prepare('SELECT id,name,is_active FROM products WHERE LOWER(TRIM(sku))=LOWER(?) AND id<>? LIMIT 1').get(value,id) as {id:string;name:string;is_active:number}|undefined
 let owner=conflict(candidate)
 if(owner&&generated){candidate=`NO-SKU-${id.toUpperCase()}`;owner=conflict(candidate)}
```

- [electron/ipc/products.ts:725](electron/ipc/products.ts) — `products:create` (function/handler context).

```typescript
          sku,
          barcode: rawBarcode || null,
          name: (rest.name as string) || 'Unnamed Product',
          description: (rest.description as string) || '',
```

- [database/schema.sql:133](database/schema.sql) — `products schema` (function/handler context).

```typescript
CREATE INDEX IF NOT EXISTS idx_products_sku      ON products(sku);
CREATE INDEX IF NOT EXISTS idx_products_barcode  ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_name     ON products(name);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
```

**Current behavior:** Create/update validate SKU ownership, but primary barcode is a non-unique field and these paths do not call barcodeOwner. Additional-barcode registration has a separate ownership check; variant barcode/SKU indexes are also non-unique.

**Expected behavior:** A scanner code identifies one active product/variant across primary, additional and variant code sources, under an explicit inactive-code reservation policy.

**Root cause:** Uniqueness is enforced independently and incompletely in different writers and tables.

**Reproduction / verification:** D02 inserted two products with distinct legitimate SKUs through the current SKU validator and the actual base schema, both with barcode 1234567890123. Both were accepted. Exact catalog lookup stores one product per code, so a collision is ambiguous.

**Business impact:** Scanning may bill the wrong product/price or stock item.

**Performance impact:** Duplicate resolution adds no reliable ordering guarantee; faster lookup cannot repair ambiguous identity.

**Data integrity impact:** Sales can be attributed to the wrong product.

**Recommended solution:** Introduce a shared code-ownership validator/registry used by all writes, imports and sync; reconcile existing collisions before additive unique enforcement.

**Regression risks:** SKU equal to a barcode, variant/base codes, inactive masters and extra aliases need a defined shared policy.

**Required tests:** Cross-table collisions, case/whitespace normalization, simultaneous offline creation, imports and deactivation/reactivation.

## AUD-011 — Saving variant metadata can overwrite live stock with a stale form value

| Field | Assessment |
|---|---|
| Module | Product editing / variants |
| Severity | High |
| Status | Confirmed — source-level write path |
| Priority | P0 |
| Complexity | L — form contract and stock lifecycle separation |

**Source evidence**

- [src/pages/admin/ProductsPage.tsx:1434](src/pages/admin/ProductsPage.tsx) — `ProductForm variant loading` (function/handler context).

```typescript
            selling_price: Number(v.selling_price || 0),
            stock: Number(v.stock || 0),
            attributes: typeof v.attributes === 'object' ? v.attributes : (typeof v.attributes_json === 'string' ? JSON.parse(v.attributes_json || '{}') : (v.attributes_json || {})),
            image_url: v.image_url,
```

- [electron/ipc/products.ts:902](electron/ipc/products.ts) — `products:update` (function/handler context).

```typescript

            if (v.stock !== undefined || v.initial_stock !== undefined) {
              const existingVarStock = db.prepare('SELECT id FROM product_variant_stocks WHERE variant_id = ? AND branch_id = ? LIMIT 1')
                .get(varId, targetBranch) as { id: string } | undefined
```

- [electron/ipc/products.ts:906](electron/ipc/products.ts) — `products:update` (function/handler context).

```typescript
              if (existingVarStock) {
                db.prepare(`UPDATE product_variant_stocks SET quantity = ?, updated_at = datetime('now') WHERE id = ?`)
                  .run(varStock, existingVarStock.id)
              } else {
```

**Current behavior:** The edit form carries variant stock loaded earlier. Saving variants assigns that value to branch stock, then recomputes parent aggregate quantity. It does not require a stock adjustment reason/version and the target branch is the caller branch.

**Expected behavior:** Editing name/price/attributes cannot change calculated stock. Stock changes use a dedicated guarded adjustment linked to branch, batch and audit.

**Root cause:** Metadata and stock quantity share one mutable product-update payload without optimistic stock checks.

**Reproduction / verification:** Open a variant form with stock 10; sell 2 before saving a name change; save the form carrying stock 10. Inspect the stock assignment and aggregate update. Also test editing a branch-filtered product while signed into a different branch.

**Business impact:** Ordinary product maintenance can restore already sold goods or change a different branch balance.

**Performance impact:** Refreshing forms more often reduces but does not remove the race.

**Data integrity impact:** Variant, parent, movement and batch quantities can diverge.

**Recommended solution:** Remove stock fields from metadata saves; require a dedicated stock mutation with observed revision, reason and batch reconciliation.

**Regression risks:** Initial variant stock creation must remain distinct from later metadata edits.

**Required tests:** Concurrent sale while edit open, same/different branch, removed variants, metadata-only save and parent/variant/batch reconciliation.

## AUD-012 — Profit projections use tax-inclusive/unreturned sales against net returned COGS

| Field | Assessment |
|---|---|
| Module | Transaction / product / profit reporting |
| Severity | High |
| Status | Confirmed — source formulas and reasoned financial counterexamples |
| Priority | P0 |
| Complexity | L — reporting semantics and reconciliation tests |

**Source evidence**

- [electron/ipc/reports.ts:343](electron/ipc/reports.ts) — `reports:transactions summary` (function/handler context).

```typescript
          COALESCE(SUM(i.tax_amount), 0) as tax,
          COALESCE(SUM(i.total_amount), 0) as sales_total,
          COALESCE(SUM(i.paid_amount), 0) as paid_total,
          COALESCE(SUM(i.due_amount), 0) as balance_total,
```

- [electron/ipc/reports.ts:357](electron/ipc/reports.ts) — `reports:transactions COGS` (function/handler context).

```typescript
          SELECT invoice_item_id,
            SUM((quantity-returned_quantity) * unit_cost) cogs,
            SUM(CASE WHEN cost_known=0 THEN quantity-returned_quantity ELSE 0 END) unknown_cost_qty
          FROM sale_batch_allocations GROUP BY invoice_item_id
```

- [electron/ipc/reports.ts:432](electron/ipc/reports.ts) — `reports:transactions` (function/handler context).

```typescript
        const expenseTotal = expenseByPeriod.get(row.period) || 0
        const grossProfit = salesTotal - cogs
        return {
          period: row.period,
```

- [electron/ipc/returns.ts:153](electron/ipc/returns.ts) — `returns:create` (function/handler context).

```typescript
      db.prepare(`
        INSERT INTO returns (id, invoice_id, customer_id, reason, total_refund, refund_method, notes, created_by, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed')
      `).run(id, data.invoice_id, data.customer_id ?? null, data.reason, total_refund, data.refund_method, data.notes ?? null, caller.id || null)
```

**Current behavior:** Profit subtracts COGS/expenses from invoice total_amount, including tax. Partial returns reduce allocation COGS but do not reduce the original invoice sale total in this report path. Missing allocations are also coalesced to zero; unknown-cost quantity only counts allocation rows marked unknown.

**Expected behavior:** Net revenue excludes collected tax and accepted sale returns. Net COGS tracks those returns. Missing/unknown historical cost must prevent an unqualified actual-profit claim.

**Root cause:** Transaction totals and a partially netted inventory-cost projection are combined without a full revenue/return reconciliation.

**Reproduction / verification:** Formula counterexamples, not production measurements: sale 100 + tax 15 with cost 70 reports 45 instead of net margin 30. A two-unit sale at 100/cost 70 with one returned leaves revenue 200 versus COGS 70, suggesting 130 rather than 30 before expenses.

**Business impact:** Management can overestimate margin, distributions and available profit.

**Performance impact:** Several CTEs aggregate all allocation history before report filtering; see performance report.

**Data integrity impact:** Ledger may be intact while financial projections are wrong.

**Recommended solution:** Build net revenue/tax/refund and COGS projections from consistent immutable events; expose unknown-cost completeness separately.

**Regression risks:** Quotes, cancelled/credit/installment bills, partial returns, global discounts and tax-inclusive app orders need separate report semantics.

**Required tests:** Taxed/discounted sale, partial/full/cancelled return, unknown/missing allocations, date boundary and all report/export agreement.

## AUD-013 — Several committed mutations have a crash window before cloud outbox persistence

| Field | Assessment |
|---|---|
| Module | Sales / products / cloud outbox |
| Severity | High |
| Status | Confirmed — source ordering; crash/power-failure injection not performed |
| Priority | P0 |
| Complexity | L — multiple writer paths and recovery |

**Source evidence**

- [electron/ipc/products.ts:794](electron/ipc/products.ts) — `products:create` (function/handler context).

```typescript

      await enqueuSync('products', id, 'INSERT', db.prepare('SELECT * FROM products WHERE id=?').get(id) as Record<string,unknown>)
      if (Array.isArray(variants) && variants.length > 0) await enqueueProductVariantRows(id)
      // the aggregate stock row of a variant product is written locally above; without this push other devices and the cloud never get it
```

- [electron/ipc/invoices.ts:698](electron/ipc/invoices.ts) — `createInvoice` (function/handler context).

```typescript
        : 0
      await enqueuSync('invoices', id, 'INSERT', {
        id, invoice_number: invoiceNumber, branch_id: branchId,
        customer_id: payload.customer_id || null,
```

- [electron/ipc/invoices.ts:193](electron/ipc/invoices.ts) — `invoices:appendItems` (function/handler context).

```typescript
    const appended = appendInvoiceItems(db, getAuthUser(), (store.get('app_settings') as Record<string, unknown>) || {}, id, payload)
    for (const entry of appended.sync) await enqueuSync(entry.table, entry.id, entry.op, entry.row)
    for (const productId of appended.stockProducts) await syncStockRow(db, productId, appended.result.branch_id)
    return { success: true, data: appended.result }
```

- [electron/services/inventoryOutbox.ts:4](electron/services/inventoryOutbox.ts) — `queueInventoryRecord` (function/handler context).

```typescript

/** Synchronous by design: an outbox failure must roll back the inventory write. */
export function queueInventoryRecord(db:Database.Database,table:string,row:Record<string,unknown>,operation:'INSERT'|'UPDATE'|'DELETE'='INSERT'){
  if(!row.id)throw new Error('Inventory sync record requires an id')
```

**Current behavior:** Products and several sale/append/return mutations commit SQLite first, then await enqueuSync calls. A crash or queue failure in between leaves local changes without the complete cloud intent. Purchase inventory has a synchronous transactional outbox, showing that the safer pattern already exists.

**Expected behavior:** Local business mutation and every required replication intent commit or roll back together.

**Root cause:** Mixed outbox strategies remain. Branch billing triggers protect owned invoice snapshots when configured, but not every aggregate/batch/product/cloud event.

**Reproduction / verification:** Insert a failpoint immediately after the local transaction returns and before the first/remaining enqueue, using a disposable app-data fixture. Restart and compare business rows to pending cloud events. This failure injection was not run in production.

**Business impact:** Another branch/VPS can miss completed sales or product changes; a queue error may also invite a cashier retry after an already committed write.

**Performance impact:** Repeated post-commit enqueue calls add work; atomicity is the principal concern.

**Data integrity impact:** Local and central truth can permanently diverge until explicit recovery.

**Recommended solution:** Extend the existing synchronous inventory outbox to all business writes or install equivalent transaction-local triggers. Keep network delivery outside the transaction.

**Regression risks:** Avoid double events when existing triggers and queues overlap; preserve immutable processing events.

**Required tests:** Crash after every mutation/outbox boundary, queue insert failure, restart, replay and no duplicate paid sale.

## AUD-014 — Supplier-payment retry can record a second payment

| Field | Assessment |
|---|---|
| Module | Supplier payments |
| Severity | High |
| Status | Confirmed — missing idempotency in write contract; retry risk |
| Priority | P0 |
| Complexity | M — IPC/API key plus schema constraint |

**Source evidence**

- [electron/ipc/admin.ts:528](electron/ipc/admin.ts) — `admin:suppliers:payDue` (function/handler context).

```typescript

    const id = crypto.randomUUID()
    const managerId = crypto.randomUUID()
    const temporaryPassword = createTemporaryPassword()
```

- [electron/ipc/admin.ts:1562](electron/ipc/admin.ts) — `admin:suppliers:payDue` (function/handler context).

```typescript
    if (!Number.isFinite(amount) || amount <= 0) return { success: false, error: 'Payment amount must be greater than zero' }
    if (amount > balanceBefore) return { success: false, error: `Payment cannot exceed the due balance of Rs.${balanceBefore.toLocaleString()}` }

    const allowedMethods = new Set(['cash', 'card', 'bank_transfer', 'cheque', 'other'])
```

- [src/pages/admin/SuppliersPage.tsx:219](src/pages/admin/SuppliersPage.tsx) — `SupplierPaymentModal.save` (function/handler context).

```typescript
    try {
      const res = await window.api.admin.suppliers.payDue(supplier.id, { ...form, amount })
      if (!res.success) return toast.error(res.error || 'Failed to record supplier payment')
      toast.success(`Payment recorded. Remaining due: Rs.${Number(res.data?.balance_after || 0).toLocaleString()}`)
```

**Current behavior:** Each invocation generates a new payment ID. The amount/balance compare prevents a stale simultaneous overwrite, but a later retry with a sufficient remaining balance is a fresh valid payment.

**Expected behavior:** One operator payment attempt has a stable client request ID and one durable outcome across lost responses/retries.

**Root cause:** UI saving state is the only duplicate-submission control; no business idempotency key exists.

**Reproduction / verification:** With due 1,000, record 200, lose the response, then repeat the same request. A fresh read sees due 800 and permits another 200; the compare-and-set does not recognize a replay.

**Business impact:** Supplier liability may be reduced twice for one real cash/bank payment.

**Performance impact:** Retry creates extra accounting and synchronization work.

**Data integrity impact:** Payment history and due balance no longer match the actual transfer of money.

**Recommended solution:** Persist a unique payment request identity and its immutable result in the payment transaction; return that result on replay.

**Regression risks:** Legitimate two separate payments with the same amount/date/reference must remain possible using distinct request IDs.

**Required tests:** Lost response, double-click, concurrent retry, reference reuse and rollback before/after supplier allocation.

## AUD-015 — Editing purchase paid_amount bypasses supplier payment history

| Field | Assessment |
|---|---|
| Module | Purchase invoice accounting |
| Severity | Medium |
| Status | Confirmed — source-level ledger gap |
| Priority | P2 |
| Complexity | L — accounting model compatibility |

**Source evidence**

- [electron/ipc/purchases.ts:1035](electron/ipc/purchases.ts) — `purchases:updateInvoice` (function/handler context).

```typescript
        db.prepare(`UPDATE purchase_orders SET supplier_invoice_number=?, purchase_date=?, invoice_date=?,
          paid_amount=?, updated_at=datetime('now') WHERE id=?`)
          .run(invoiceNumber, payload.purchase_date || null, payload.invoice_date || null, paid, id)
        applyPurchaseBalance(db,id,true,true)
```

- [electron/ipc/purchases.ts:900](electron/ipc/purchases.ts) — `purchases:updateInvoice` (function/handler context).

```typescript
          db.prepare(`UPDATE purchase_orders SET ${fields}, updated_at=datetime('now') WHERE id=@id`).run({ id, ...patch })
          if(status==='CANCELLED'&&usesSupermarketStock(store.get('app_settings') as Record<string,unknown>))applyPurchaseBalance(db,id,true,true)
          queueInventoryRecord(db,'purchase_orders',db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id) as Record<string,unknown>,'UPDATE')
        })()
```

- [electron/ipc/admin.ts:1539](electron/ipc/admin.ts) — `admin:suppliers:payments` (function/handler context).

```typescript
      SELECT sp.*, u.name AS paid_by_name, b.name AS branch_name
      FROM supplier_payments sp
      LEFT JOIN users u ON u.id = sp.paid_by
      LEFT JOIN branches b ON b.id = sp.branch_id
```

**Current behavior:** The invoice editor directly sets paid_amount and recalculates due/credit, but does not create a supplier_payments record or an immutable allocation adjustment.

**Expected behavior:** Every payment affecting liability is represented in an auditable payment/allocation ledger, or explicitly labelled as an opening/historical adjustment.

**Root cause:** Header editing and supplier payment recording are separate accounting paths.

**Reproduction / verification:** Create an unpaid purchase, enter a nonzero paid amount through updateInvoice, then inspect supplier_payments/history versus the reduced due. Source tracing establishes that no payment row is inserted by this path.

**Business impact:** Supplier statements, cash/bank reconciliation and payment history can omit amounts already marked paid.

**Performance impact:** No principal latency issue.

**Data integrity impact:** The header balance may be arithmetically correct while the supporting cash/payment journal is incomplete.

**Recommended solution:** Record a linked payment/adjustment with method, date, reference and reason; disallow silent editing of already allocated paid totals.

**Regression risks:** Imported historical purchases, prepayments and supplier credits require a distinct non-cash opening path.

**Required tests:** Invoice prepayment, edit paid amount up/down after supplier allocation, credit consumed later, and ledger-to-header reconciliation.

## AUD-016 — Supplier creation drops fields collected by the form

| Field | Assessment |
|---|---|
| Module | Supplier master UI → IPC → SQLite |
| Severity | Medium |
| Status | Confirmed — source payload/insert mismatch |
| Priority | P2 |
| Complexity | S — validated column mapping |

**Source evidence**

- [src/pages/admin/SuppliersPage.tsx:341](src/pages/admin/SuppliersPage.tsx) — `SupplierForm.save` (function/handler context).

```typescript
    setSaving(true)
    const payload = {
      ...form,
      name: form.name.trim() || `${form.first_name} ${form.last_name}`.trim(),
```

- [electron/ipc/admin.ts:1630](electron/ipc/admin.ts) — `admin:suppliers:create` (function/handler context).

```typescript
    const id = crypto.randomUUID()
    getDb().prepare(`INSERT INTO suppliers (id,name,contact,phone,email,address,tax_number)
      VALUES (@id,@name,@contact,@phone,@email,@address,@tax_number)`)
      .run({ id, name, contact:p.contact||null, phone:p.phone||null,
```

- [electron/database.ts:168](electron/database.ts) — `runMigrations supplier fields` (function/handler context).

```typescript
    ['suppliers', 'middle_name',   "TEXT"],
    ['suppliers', 'business_name', "TEXT"],
    ['suppliers', 'mobile_number', "TEXT"],
    ['suppliers', 'alt_mobile',    "TEXT"],
```

**Current behavior:** The form sends business name, first/last name, mobile aliases, alternate phone, landline, terms and address subdivisions. Create inserts only seven basic fields. Some dropped values can reach a sync payload without existing in the saved local row.

**Expected behavior:** Fields the UI accepts persist consistently locally and centrally, and reload with the same values.

**Root cause:** The extended supplier form/schema outgrew the old INSERT column list.

**Reproduction / verification:** Create a supplier with business_name, pay_terms, landline and city; reload locally before any cloud pull and compare each field. The explicit INSERT omits them.

**Business impact:** Procurement staff must re-enter contacts/terms and may send an order using incomplete details.

**Performance impact:** Extra edits and refresh/sync work; not a measured database bottleneck.

**Data integrity impact:** Local/cloud representations can differ until a later update.

**Recommended solution:** Use an explicit validated supplier DTO shared by create/update and enqueue the persisted row.

**Regression risks:** Preserve phone/mobile compatibility and optional blank fields; do not overwrite fields absent from an update.

**Required tests:** Full-field create/reload/update, offline create, cloud replay, duplicate names and optional contact validation.

## AUD-017 — Generic supplier update can overwrite due and credit balances without ledger entries

| Field | Assessment |
|---|---|
| Module | Supplier master / financial integrity |
| Severity | High |
| Status | Confirmed — source-level business validation gap |
| Priority | P0 |
| Complexity | M — field policy and opening-balance path |

**Source evidence**

- [electron/ipc/admin.ts:51](electron/ipc/admin.ts) — `safeUpdateFields` (function/handler context).

```typescript
  )
  const omit = new Set(['id', 'created_at', 'updated_at', 'synced_at', ...omitExtra])
  const values = Object.fromEntries(
    Object.entries(payload || {}).filter(([k]) => columns.has(k) && !omit.has(k))
```

- [electron/ipc/admin.ts:1640](electron/ipc/admin.ts) — `admin:suppliers:update` (function/handler context).

```typescript
    if (!canManageProcurement(db, authUser())) return { success: false, error: 'Supplier management is available only at the main branch' }
    const { fields, values } = safeUpdateFields(db, 'suppliers', p)
    if (fields) db.prepare(`UPDATE suppliers SET ${fields}, updated_at=datetime('now') WHERE id=@id`).run({ ...values, id })
    await enqueuSync('suppliers', id, 'UPDATE', { id, ...values })
```

**Current behavior:** The supplier update handler accepts every real supplier column except identity/timestamps. due_balance and credit_balance are therefore writable by a procurement-authorized caller without creating a payment, return, opening adjustment or financial audit event.

**Expected behavior:** Calculated balances are read-only master fields; changes go through explicit ledger-backed accounting operations.

**Root cause:** A SQL-injection-safe column whitelist is being used as a business-field authorization policy.

**Reproduction / verification:** In a disposable authenticated procurement fixture, call suppliers.update with due_balance or credit_balance and compare ledger records before/after. Inspection shows those columns are not omitted or separately validated.

**Business impact:** A direct IPC caller can erase or invent supplier debt without a corresponding transaction.

**Performance impact:** Cheap write; reconciliation becomes costly later.

**Data integrity impact:** Purchase outstanding totals, supplier due/credit and payment history can disagree.

**Recommended solution:** Allowlist editable contact/terms fields and make balance changes explicit audited operations with transaction/approval controls.

**Regression risks:** Supplier opening balances and legacy imports need a controlled adjustment path instead of generic updates.

**Required tests:** Reject calculated financial fields, allow ordinary profile edits, validate opening adjustments and reconcile totals after every accounting operation.

## AUD-018 — Invoice-number edits bypass normalized supplier-duplicate checks

| Field | Assessment |
|---|---|
| Module | Purchase invoice identity |
| Severity | Medium |
| Status | Confirmed — source constraint/validator mismatch |
| Priority | P2 |
| Complexity | M — shared validation plus additive index review |

**Source evidence**

- [electron/database.ts:631](electron/database.ts) — `runMigrations uq_purchase_supplier_invoice` (function/handler context).

```typescript
    CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_supplier_invoice
      ON purchase_orders(supplier_id, supplier_invoice_number)
      WHERE supplier_invoice_number IS NOT NULL AND trim(supplier_invoice_number) <> '';
    CREATE INDEX IF NOT EXISTS idx_purchase_orders_purchase_date ON purchase_orders(purchase_date);
```

- [electron/ipc/purchases.ts:1025](electron/ipc/purchases.ts) — `purchases:updateInvoice` (function/handler context).

```typescript
    if (!po) throw new Error('Purchase order not found')
    const invoiceNumber = String(payload.supplier_invoice_number || '').trim() || null
    const rawPaid=Number(payload.paid_amount||0)
    if(!Number.isFinite(rawPaid)||rawPaid<0)throw new Error('Paid amount must be a valid non-negative amount')
```

- [backend/lib/purchaseIdentity.ts:8](backend/lib/purchaseIdentity.ts) — `validatePurchaseInvoice` (function/handler context).

```typescript
 if(!supplier||!String(invoice||'').trim())return
 const duplicates=await client.query<{id:string}>('SELECT id FROM purchase_orders WHERE supplier_id=? AND LOWER(TRIM(supplier_invoice_number))=LOWER(?) AND id<>? FOR UPDATE',[supplier,String(invoice).trim(),id])
 if(duplicates.rows.length)throw new Error('Supplier invoice already belongs to another purchase. Reconcile the duplicate receipt before syncing its stock.')
}
```

**Current behavior:** Purchase creation and cloud validation compare normalized invoice numbers. Local invoice editing relies on an exact SQLite unique index and its exception, allowing case variants of an existing supplier bill.

**Expected behavior:** Creation, editing, import and synchronization apply the same normalized supplier-invoice identity.

**Root cause:** The edit path lacks the normalized validator and the physical index is not normalized.

**Reproduction / verification:** For one supplier with bill INV-1, change a different purchase to inv-1. The exact local index can accept it; the cloud LOWER/TRIM validator rejects it later.

**Business impact:** A locally accepted bill can become a sync conflict and block dependent inventory publication.

**Performance impact:** Retries increase queue backlog until an operator resolves the collision.

**Data integrity impact:** Local and cloud disagree about which supplier invoice is valid.

**Recommended solution:** Use one normalized identity rule on every path; inspect existing collisions before adding a compatible unique key.

**Regression risks:** Cancelled/blank invoice numbers, supplier changes, Unicode/case policy and old duplicates must be reviewed.

**Required tests:** Case/space variants, concurrent edits, imports, blank numbers and cloud/local agreement.

## AUD-019 — Catalogue loading performs synchronous per-product pricing queries without pagination

| Field | Assessment |
|---|---|
| Module | Product listing / Electron main process |
| Severity | High |
| Status | Confirmed — source plus synthetic measurements |
| Priority | P1 |
| Complexity | L — query contract and renderer data flow |

**Source evidence**

- [electron/ipc/products.ts:503](electron/ipc/products.ts) — `products:list` (function/handler context).

```typescript
      sql += ' ORDER BY p.name'
      return { success: true, data: db.prepare(sql).all(...params).map(row => withSellingLayers(row)) }
  })

```

- [electron/ipc/products.ts:38](electron/ipc/products.ts) — `withSellingLayers` (function/handler context).

```typescript
  const branch = branchId || String(getAuthUser()?.branch_id || '')
  return { ...product, selling_layers: getSellingLayers(getDb(), String(product.id), branch) }
}

```

- [electron/services/batchInventory.ts:252](electron/services/batchInventory.ts) — `getSellingLayers` (function/handler context).

```typescript
export function getSellingLayers(db: Database.Database, productId: string, branchId: string) {
  db.transaction(() => ensureLegacyOpeningLayer(db, productId, branchId))()
  const product=db.prepare('SELECT * FROM products WHERE id=?').get(productId) as {sale_as_latest_price?:number;selling_price?:number;inventory_pricing_mode?:string;pricing_markup_pct?:number;tax_rate?:number}|undefined
  const layers=db.prepare(`SELECT * FROM product_batches
```

**Current behavior:** products:list returns all matching rows and computes selling layers individually. A read path also opens per-product transactions and can create legacy opening layers.

**Expected behavior:** List/search reads are bounded and batch-query pricing context; detailed selling layers are fetched only when required, without untracked read-side repairs.

**Root cause:** An N+1 pricing decorator is applied to an unpaginated full catalog on the synchronous main-process database.

**Reproduction / verification:** D07, single in-memory samples after ANALYZE: 10k products/20k batches took 5,285.98 ms and 50,001 prepare calls; 50k/100k took 25,020.02 ms and 250,001 calls. Payloads were 4,965,571 and 24,961,171 bytes before IPC overhead.

**Business impact:** Large stores can experience long freezes when opening/refreshing POS, products or purchases.

**Performance impact:** The synchronous work itself occupies the event loop for seconds; IPC cloning, DOM and image rendering add unmeasured overhead.

**Data integrity impact:** No direct corruption proved; read-side batch creation also needs an explicit outbox policy.

**Recommended solution:** Remove N+1 decoration using grouped/batched reads, paginate administrative lists, preserve the fast local code index, and load layers lazily or in bounded batches.

**Regression risks:** FIFO/FEFO/MRP/weighted pricing, exact scanning, branch-specific stock and unknown opening costs must remain identical.

**Required tests:** 10k/50k products and 100k batches, concurrent typing/scanning, event-loop delay, IPC bytes, cold/warm p50/p95 and pricing equivalence.

## AUD-020 — Multiple refresh paths reload and rebuild the complete catalogue

| Field | Assessment |
|---|---|
| Module | Renderer catalog caching / IPC |
| Severity | Medium |
| Status | Confirmed — source-level repeated work |
| Priority | P1 |
| Complexity | M — scoped cache/invalidation coordination |

**Source evidence**

- [src/hooks/usePosCatalog.ts:19](src/hooks/usePosCatalog.ts) — `usePosCatalog.refresh` (function/handler context).

```typescript
          dirty = false
          const res = await window.api.products.list({ is_active: true, ...(branchId ? { branch_id: branchId } : {}) })
          if (!res.success) throw new Error(res.error || 'Cannot load local catalog')
          const aliases = window.api.keywords ? await window.api.keywords.snapshot() : undefined
```

- [src/hooks/usePosCatalog.ts:40](src/hooks/usePosCatalog.ts) — `usePosCatalog` (function/handler context).

```typescript
    // Safety net for existing inventory writers without change notifications.
    const timer = setInterval(onFocus, 60_000)
    return () => {
      disposed = true
```

- [src/components/pos/ProductGrid.tsx:334](src/components/pos/ProductGrid.tsx) — `ProductGrid.load` (function/handler context).

```typescript
    if (!silent) setLoading(true)
    window.api.products.list({ category_id: categoryId || undefined, is_active: true })
      .then((res: any) => { if (res.success) setProducts(res.data as Product[]) })
      .finally(() => setLoading(false))
```

- [src/pages/admin/ProductsPage.tsx:89](src/pages/admin/ProductsPage.tsx) — `ProductsPage.load` (function/handler context).

```typescript
  const load = async () => {
    await loadProducts(true)
    const res = await window.api.products.list({
      branch_id: branchFilter || undefined,
```

**Current behavior:** POS search and product grid maintain separate full-list loads; focus, timers, sync events and sale events trigger refreshes. ProductsPage.load first forces its store load and then directly lists again.

**Expected behavior:** One branch/session-scoped catalog source coalesces invalidation and applies bounded deltas, with a deliberate full resync fallback.

**Root cause:** Caching is local to individual hooks/components rather than the product data flow.

**Reproduction / verification:** Trace one POS mount/sale/focus cycle and one ProductsPage mutation; count products:list calls and catalog reconstructions. Existing running/dirty guards serialize one hook but do not share its result with the grid.

**Business impact:** Unnecessary freezes can occur during normal cashier actions even when few products changed.

**Performance impact:** Repeated calls multiply AUD-019; synthetic 50k catalog index construction alone took 1,283.10 ms in one sample.

**Data integrity impact:** Stale caches and mismatched refresh timing are possible; no cache memory leak was proven.

**Recommended solution:** Share scoped catalog state, coalesce event bursts and update changed rows by ID. Retain listeners cleanup and periodic recovery.

**Regression risks:** Company/login/branch changes must never reuse another scope’s data; stock/price edits must remain visible promptly.

**Required tests:** IPC-call budgets for mount/focus/sale/sync bursts, login/branch switching, unmount cleanup and stale response cancellation.

## AUD-021 — Per-record synchronization throttle creates a large backlog floor

| Field | Assessment |
|---|---|
| Module | Continuous cloud sync performance |
| Severity | Medium |
| Status | Confirmed — code-derived throughput bound, not a network benchmark |
| Priority | P1 |
| Complexity | L — client/server protocol and capacity tests |

**Source evidence**

- [electron/services/syncService.ts:22](electron/services/syncService.ts) — `SyncService constants` (function/handler context).

```typescript
// rate-limit protection, out of scope for this fix).
const BATCH_SIZE = 50
const MAX_ATTEMPTS = 5
const REQUEST_DELAY_MS = 300
```

- [electron/services/syncService.ts:24](electron/services/syncService.ts) — `SyncService constants` (function/handler context).

```typescript
const MAX_ATTEMPTS = 5
const REQUEST_DELAY_MS = 300
const STALE_PROCESSING_MINUTES = 3
const SYNC_INTERVAL_MS = 60_000
```

- [electron/services/syncService.ts:399](electron/services/syncService.ts) — `pushPending` (function/handler context).

```typescript
      await this.syncItem(cloud, item, db)
      await sleep(REQUEST_DELAY_MS)
    }
  }
```

**Current behavior:** The push loop awaits each record request and a 300 ms sleep, in batches of 50. Large imports/receipts expand into multiple product, stock, batch, line and movement events.

**Expected behavior:** Continuous delivery drains ordinary bulk workloads within an agreed freshness budget while preserving ordering, idempotency and server load limits.

**Root cause:** Rate control is per record and serial; batching is queue selection rather than a transactional network bulk-push contract.

**Reproduction / verification:** Theoretical floor from source: 10,000 actually sent records spend at least 3,000 seconds in sleeps, excluding HTTP/pull/retry overhead. This is not an observed production drain time and coalescing can reduce the sent-record count.

**Business impact:** Branches may see old stock, supplier balances and prices for a long time after offline/bulk work.

**Performance impact:** At most about 3.33 push records/second from the deliberate sleep alone, before network cost.

**Data integrity impact:** Correctness still depends on AUD-001/006/013; faster sync alone cannot make offline stock authoritative.

**Recommended solution:** Add a bounded bulk-push protocol or carefully limited dependency-aware concurrency, using durable per-event receipts and measured backpressure.

**Regression risks:** Parent-before-child repair, rate limits, negative merges, duplicate acknowledgements and immutable processing events must remain intact.

**Required tests:** Backlogs after offline periods, 429/5xx/timeout, slow internet, five devices, actual p95 propagation and complete restart recovery.

## AUD-022 — Supplier reorder advice counts expired stock as usable

| Field | Assessment |
|---|---|
| Module | Supplier low-stock / RFQ suggestions |
| Severity | Medium |
| Status | Confirmed — actual planRow reproduction; reservation handling remains a risk |
| Priority | P2 |
| Complexity | M — availability projection and planner queries |

**Source evidence**

- [electron/services/supplierQuotations.ts:37](electron/services/supplierQuotations.ts) — `planRow` (function/handler context).

```typescript
  const unit = String(product.unit || 'pcs')
  const stock = Number((db.prepare(`SELECT COALESCE(SUM(MAX(0,quantity-COALESCE(damaged_qty,0))),0) q FROM stocks WHERE product_id=? AND branch_id=? AND warehouse_id IS NULL`).get(product.id, branchId) as { q: number }).q)
  const incoming = db.prepare(`SELECT po.po_number, SUM(MAX(0, pi.quantity-COALESCE(pi.received_qty,0))) q FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.po_id
    WHERE pi.product_id=? AND po.branch_id=? AND po.status IN ('DRAFT','SENT','PARTIAL') AND po.id<>? GROUP BY po.id HAVING q>0`).all(product.id, branchId, excludePurchaseId || '') as { po_number: string; q: number }[]
```

- [electron/services/supplierQuotations.ts:51](electron/services/supplierQuotations.ts) — `planRow` (function/handler context).

```typescript
  const target = max ?? Math.max(min * 2, min + daily * coverDays, min > 0 ? min + 1 : 0)
  const available = stock + incomingQuantity
  const needs = stock <= 0 || stock <= min
  const recommended = needs ? Math.max(0, round(target - available, unit)) : 0
```

- [electron/services/purchaseReports.ts:21](electron/services/purchaseReports.ts) — `purchaseInventoryReport` (function/handler context).

```typescript
 const lowStock=db.prepare(`SELECT p.id,p.name,p.sku,p.unit,p.min_stock_level,COALESCE(s.quantity,0) stock,
  MIN(COALESCE(s.quantity,0),COALESCE(b.saleable,0)+MAX(0,COALESCE(s.quantity,0)-COALESCE(b.total_quantity,0))) saleable_stock
  FROM products p LEFT JOIN (SELECT product_id,SUM(MAX(0,quantity-COALESCE(damaged_qty,0))) quantity FROM stocks WHERE branch_id=? AND warehouse_id IS NULL GROUP BY product_id) s ON s.product_id=p.id
  LEFT JOIN (SELECT product_id,SUM(quantity) total_quantity,SUM(CASE WHEN expiry_date IS NULL OR expiry_date>=${today} THEN quantity ELSE 0 END) saleable FROM product_batches WHERE branch_id=? GROUP BY product_id) b ON b.product_id=p.id
```

**Current behavior:** planRow uses aggregate quantity minus damaged stock, not batch expiry. It considers pending draft/sent/partial purchase quantities, but not an explicit reservation budget. The inventory report uses a different saleable-stock formula.

**Expected behavior:** Reorder advice uses a consistent saleable quantity, subtracts applicable reservations and considers incoming stock without treating unconfirmed supply as guaranteed.

**Root cause:** The suggestion query and the batch availability model are separate.

**Reproduction / verification:** D09 executed planRow with physical stock 10, minimum 5 and every batch expired. It returned status=ok and recommended_quantity=0. Reservations were source-traced, not exercised against an app server.

**Business impact:** Staff may not reorder an item that cannot legally/operationally be sold.

**Performance impact:** The planner also runs several queries per supplier product; measured 50 products over 1m sales lines took 43.39 ms in the synthetic fixture, not a universal bottleneck.

**Data integrity impact:** Recommendations disagree with the inventory expiry report.

**Recommended solution:** Share a branch saleable/reserved/incoming calculation; distinguish draft/RFQ intent from confirmed delivery policy explicitly.

**Regression risks:** Unknown legacy stock, FEFO dates, pending supplier orders, unit conversions and app reservations need consistent treatment.

**Required tests:** All/part expired, damaged, reserved, pending/part-received/cancelled PO, per-branch recommendations and decimal units.

## AUD-023 — Supplier payment history silently stops at 200 entries

| Field | Assessment |
|---|---|
| Module | Suppliers |
| Severity | Medium |
| Status | Confirmed — source inspection |
| Priority | P2 |
| Complexity | M — coordinated validation and compatibility work |

**Source evidence**

- [electron/ipc/admin.ts:1544](electron/ipc/admin.ts) — `admin:suppliers:payments` (function/handler context).

```typescript
      ORDER BY sp.payment_date DESC, sp.created_at DESC
      LIMIT 200
    `).all(supplierId)
    return { success: true, data: payments }
```

**Current behavior:** Only the latest 200 payments are returned without pagination.

**Expected behavior:** All history must be accessible with an explicit cursor and total/truncation indicator.

**Root cause:** Fixed limit with no continuation contract.

**Reproduction / verification:** Create 201 fixture payments and compare returned count with ledger count; source inspection only, this fixture was not executed.

**Business impact:** See current behavior: affected availability, auditability or operational trust must be assessed against actual company records; no production loss was measured.

**Performance impact:** No separate latency measurement for this issue; see performance report for measured workloads.

**Data integrity impact:** The source contract permits the described inconsistency; existing production records were not inspected.

**Recommended solution:** Add stable cursor pagination and statement export without dropping the protective limit.

**Regression risks:** Preserve legacy clients, existing identifiers, historical documents and continuous sync; validate on a disposable upgraded database.

**Required tests:** Add a focused contract/integration regression for the reproduction, authorization denial and retry behavior; include upgrade and rollback verification.

## AUD-024 — Sync authentication does not establish an individual staff or branch actor

| Field | Assessment |
|---|---|
| Module | Cloud authorization |
| Severity | High |
| Status | Suspected deployment risk — confirmed legacy authentication contract |
| Priority | P0 |
| Complexity | M — coordinated validation and compatibility work |

**Source evidence**

- [backend/lib/auth.ts:1680](backend/lib/auth.ts) — `resolveDeviceAuthorization` (function/handler context).

```typescript
export async function resolveDeviceAuthorization(req: NextRequest, companyId: string): Promise<DeviceContext | null> {
  const deviceId = req.headers.get('x-device-id')
  if (!deviceId) return null

```

- [backend/app/api/sync/push/route.ts:2](backend/app/api/sync/push/route.ts) — `POST` (function/handler context).

```typescript
import { NextRequest, NextResponse } from 'next/server'
import { resolveCompany, AccountStatusError, resolveDeviceAuthorization, DeviceAuthorizationError } from '@/lib/auth'
import type { QueryClient } from '@/lib/db'
import { applySyncOperation } from '@/lib/sync'
```

**Current behavior:** Company-key requests may omit device identity; legacy exemptions do not establish staff-level mutation authority.

**Expected behavior:** Tenant, device, branch and authorized operation must be verifiable where business policy requires them.

**Root cause:** Backward-compatible company-key trust is broader than local staff permissions.

**Reproduction / verification:** Review a disposable valid-company-key request without a device header; no hostile or live API request was executed. This is not a cross-tenant database escape claim.

**Business impact:** See current behavior: affected availability, auditability or operational trust must be assessed against actual company records; no production loss was measured.

**Performance impact:** No separate latency measurement for this issue; see performance report for measured workloads.

**Data integrity impact:** The source contract permits the described inconsistency; existing production records were not inspected.

**Recommended solution:** Version the sync authorization contract with enrolled devices and scoped actors; migrate legacy clients before enforcing.

**Regression risks:** Preserve legacy clients, existing identifiers, historical documents and continuous sync; validate on a disposable upgraded database.

**Required tests:** Add a focused contract/integration regression for the reproduction, authorization denial and retry behavior; include upgrade and rollback verification.

## AUD-025 — Shared upload filename namespace permits overwrite across tenants

| Field | Assessment |
|---|---|
| Module | Image uploads |
| Severity | High |
| Status | Suspected deployment risk — confirmed shared-path overwrite code |
| Priority | P1 |
| Complexity | M — coordinated validation and compatibility work |

**Source evidence**

- [backend/app/api/upload/route.ts:53](backend/app/api/upload/route.ts) — `POST` (function/handler context).

```typescript
  const requestedName = request.nextUrl.searchParams.get('filename') || ''
  const requestedBase = path.basename(requestedName, path.extname(requestedName))
    .replace(/[^a-zA-Z0-9_-]/g, '')
  const fileName = `${requestedBase || randomUUID()}${EXTENSIONS[contentType]}`
```

- [backend/app/api/upload/route.ts:59](backend/app/api/upload/route.ts) — `POST` (function/handler context).

```typescript
  await mkdir(uploadDir, { recursive: true })
  await writeFile(path.join(uploadDir, fileName), buffer, { flag: 'w' })

  const baseUrl = (process.env.PUBLIC_BASE_URL || request.nextUrl.origin).replace(/\/+$/, '')
```

**Current behavior:** A caller-selected basename is written in the configured upload directory with overwrite semantics; tenant identity is absent from the filename namespace.

**Expected behavior:** A tenant must own its image path and replacement authorization.

**Root cause:** Authentication scopes the company but filesystem naming does not scope ownership.

**Reproduction / verification:** On an isolated shared-upload deployment, use two fixture tenants and the same requested basename. Not executed against a server; separate tenant-specific storage could mitigate.

**Business impact:** See current behavior: affected availability, auditability or operational trust must be assessed against actual company records; no production loss was measured.

**Performance impact:** No separate latency measurement for this issue; see performance report for measured workloads.

**Data integrity impact:** The source contract permits the described inconsistency; existing production records were not inspected.

**Recommended solution:** Use tenant-scoped immutable object IDs and authorized replacement; bound streaming input before buffering and verify image contents.

**Regression risks:** Preserve legacy clients, existing identifiers, historical documents and continuous sync; validate on a disposable upgraded database.

**Required tests:** Add a focused contract/integration regression for the reproduction, authorization denial and retry behavior; include upgrade and rollback verification.

## AUD-026 — Terminal WAL NORMAL does not guarantee power-loss durability of every acknowledged commit

| Field | Assessment |
|---|---|
| Module | Local database durability |
| Severity | High |
| Status | Suspected operational risk — documented configuration behavior |
| Priority | P1 |
| Complexity | M — coordinated validation and compatibility work |

**Source evidence**

- [electron/database.ts:31](electron/database.ts) — `getDb` (function/handler context).

```typescript
  db.pragma('foreign_keys = ON')
  db.pragma('synchronous = NORMAL')

  // Run schema if DB is fresh
```

**Current behavior:** Terminal uses WAL NORMAL; branch hub uses FULL. A power/OS failure can roll back recent committed terminal transactions.

**Expected behavior:** Choose and document a durability guarantee aligned with receipt acknowledgement and recovery.

**Root cause:** NORMAL omits the per-commit WAL sync required for the stronger guarantee.

**Reproduction / verification:** No power interruption was performed. See SQLite official synchronous documentation; this is not an observed corruption incident.

**Business impact:** See current behavior: affected availability, auditability or operational trust must be assessed against actual company records; no production loss was measured.

**Performance impact:** No separate latency measurement for this issue; see performance report for measured workloads.

**Data integrity impact:** The source contract permits the described inconsistency; existing production records were not inspected.

**Recommended solution:** Evaluate FULL on representative disks, acknowledgement ordering and recovery drills; retain WAL and continuous sync.

**Regression risks:** Preserve legacy clients, existing identifiers, historical documents and continuous sync; validate on a disposable upgraded database.

**Required tests:** Add a focused contract/integration regression for the reproduction, authorization denial and retry behavior; include upgrade and rollback verification.

## AUD-027 — FIFO ties use identifier order rather than receipt order

| Field | Assessment |
|---|---|
| Module | Batch allocation |
| Severity | Medium |
| Status | Confirmed — isolated reproduction |
| Priority | P2 |
| Complexity | M — coordinated validation and compatibility work |

**Source evidence**

- [electron/services/batchInventory.ts:15](electron/services/batchInventory.ts) — `saleBatchOrder` (function/handler context).

```typescript
  return useExpiry
    ? `CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, date(expiry_date), COALESCE(date(purchase_date), date(created_at)), created_at, id`
    : `CASE WHEN historical_cost_known=0 THEN 0 ELSE 1 END, COALESCE(date(purchase_date), date(created_at)), created_at, id`
}
```

**Current behavior:** Receipts with equal purchase date and created_at are ordered by ID; random IDs can reverse actual receipt order.

**Expected behavior:** FIFO needs a stable receipt sequence for ties.

**Root cause:** Timestamp precision plus UUID ordering is not chronological receipt sequencing.

**Reproduction / verification:** D11: first receipt ID z-old, second a-new, identical timestamps; a 60-unit allocation consumed the newer cost layer first.

**Business impact:** See current behavior: affected availability, auditability or operational trust must be assessed against actual company records; no production loss was measured.

**Performance impact:** No separate latency measurement for this issue; see performance report for measured workloads.

**Data integrity impact:** The source contract permits the described inconsistency; existing production records were not inspected.

**Recommended solution:** Add a deterministic persisted receipt sequence with an explicit legacy tie policy; preserve historical allocation records.

**Regression risks:** Preserve legacy clients, existing identifiers, historical documents and continuous sync; validate on a disposable upgraded database.

**Required tests:** Add a focused contract/integration regression for the reproduction, authorization denial and retry behavior; include upgrade and rollback verification.

## AUD-028 — POS quantity parser does not recognize the supported ltr unit alias

| Field | Assessment |
|---|---|
| Module | Weighted-product quantity entry |
| Severity | Medium |
| Status | Confirmed — isolated reproduction |
| Priority | P2 |
| Complexity | M — coordinated validation and compatibility work |

**Source evidence**

- [src/lib/posQuantity.ts:1](src/lib/posQuantity.ts) — `measuredUnits` (function/handler context).

```typescript
export const measuredUnits = new Set(['kg', 'g', 'l', 'ml', 'm', 'cm', 'mm'])

export function parsePosQuantity(input: string, unit: string): number {
```

- [electron/lib/inventoryUnits.ts:1](electron/lib/inventoryUnits.ts) — `unit conversion` (function/handler context).

```typescript
const aliases:Record<string,string>={pc:'pcs',piece:'pcs',pieces:'pcs',kg:'kg',kgs:'kg',kilogram:'kg',kilograms:'kg',g:'g',gm:'g',gram:'g',grams:'g',l:'ltr',litre:'ltr',litres:'ltr',liter:'ltr',liters:'ltr',ml:'ml',bag:'bag',bags:'bag',carton:'carton',cartons:'carton',ctn:'carton',box:'box',boxes:'box',packet:'packet',packets:'packet',pkt:'packet',pack:'pack',packs:'pack'}
export function stockUnit(unit:string){const value=unit.trim().toLowerCase();return aliases[value]||value}
/** Number of base units in one entered unit. Packs always need a product-specific factor. */
```

**Current behavior:** Purchase conversion accepts 500ml into ltr as 0.5; POS parse rejects 500ml for an ltr product.

**Expected behavior:** Equivalent litre aliases must normalize consistently across entry paths.

**Root cause:** Separate unit vocabularies differ between procurement and POS.

**Reproduction / verification:** D10: parsePosQuantity('500ml','ltr') throws unit mismatch; stockUnitFactor returns 0.5; measuredUnits.has('ltr') is false.

**Business impact:** See current behavior: affected availability, auditability or operational trust must be assessed against actual company records; no production loss was measured.

**Performance impact:** No separate latency measurement for this issue; see performance report for measured workloads.

**Data integrity impact:** The source contract permits the described inconsistency; existing production records were not inspected.

**Recommended solution:** Share canonical unit normalization and test l/ltr/litre/ml alongside kg/g and package quantities.

**Regression risks:** Preserve legacy clients, existing identifiers, historical documents and continuous sync; validate on a disposable upgraded database.

**Required tests:** Add a focused contract/integration regression for the reproduction, authorization denial and retry behavior; include upgrade and rollback verification.

For AUD-026, SQLite documents WAL NORMAL as consistent but subject to rollback of recent committed transactions after power/OS failure; an application crash alone has a different durability outcome. [SQLite synchronous documentation](https://www.sqlite.org/pragma.html#pragma_synchronous). The measured runtime is SQLite 3.53.1; the older WAL-reset bug is not reported as present. [SQLite WAL documentation](https://www.sqlite.org/wal.html).

