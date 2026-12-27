# Phase 1 Remediation Report

29 November 2026 (Asia/Colombo). Local remediation checkpoint; **not release ready**.

## Outcome and authorization

The user approved local implementation of verified Phase 1 findings and explicitly prohibited production deployment, installer publication, update-feed changes, version bumps, remote pushes and production migrations. Those restrictions were preserved.
The result is 10 findings fixed and locally verified, 11 partially fixed and 7 blocked by unresolved distributed ownership, provenance or compatibility contracts. All 28 are accounted for below. Unresolved findings are not represented as completed.
The original 406 tests remain passing. The expanded applicable set has 463 passing tests across 42 files. Root and backend TypeScript checks, local Electron compilation and web build passed. Final canonical request-ID refinements additionally passed the full security/return files (87 tests) and Electron compilation.
Financial cancellation eligibility and non-batch remaining-quantity costs were subsequently covered by the complete74-test security/report file, root TypeScript and Electron compilation again. These repeat checks do not increase the unique test count.
This report must be read with [the tracker](PHASE_1_REMEDIATION_TRACKER.md), [regression evidence](PHASE_1_REGRESSION_TEST_REPORT.md), [performance measurements](PHASE_1_PERFORMANCE_BEFORE_AFTER.md), [release gates](PHASE_1_RELEASE_READINESS.md) and [rollback plan](PHASE_1_ROLLBACK_PLAN.md).

## Baseline and preserved work

Branch feature/release-2.10; baseline commit 8178767111e8fcad1802c04585bc16f5b8865055; version 2.11.6. All four Phase 1 audit documents were read before source changes. Each touched finding was revalidated against current implementation.
Final observed HEAD is c9290cf972d26c9537dae70dd7fe8d873f629865. During this task a separate activation hotfix commit advanced HEAD from the recorded baseline and changed 4 files. This remediation issued no Git commit/push/reset and preserved those changes. The remediation file inventory excludes clean externally committed files.
A file checkpoint preserved 753 source/config/schema files plus the original audit documents and Git status before implementation. Pre-existing temporary-file deletions were not reset or repaired. No installed customer database, production API or live cloud migration was used.
No business table/column migration was introduced by these fixes. The SQLite fresh-schema PRAGMA and runtime initialization now select synchronous FULL; existing database contents are not rewritten by that setting. Actual test migrations occurred only in newly created temporary/in-memory databases.
The audit labeled the affected profit formula context reports:transactions; revalidation established that the formula is in reports:advancedSummary. The financial defect was reproduced through the actual advancedSummary handler and corrected; the separate transaction-list handler was not mislabeled as a failed reproduction.

## Implemented groups and root causes

### Integrity and financial contracts

- Stock sync had treated equal balances as equal events. Distinct baseline-bearing events now apply their deltas under the existing receipt/lock transaction. Two/five independent offline event orderings and replay pass stateful SQL-contract tests. This is not a deployed MySQL concurrency proof.
- Customer returns trusted optional linkage, product identity and gross price. Validation now occurs inside the write transaction, requires a sold line, accumulates duplicate request quantities, derives customer/product/variant identity, limits remaining sold quantity and allocates original net refundable value in cents. Ineligible/locked/unsettled order paths fail before mutation.
- Return and supplier payment operations from the updated UI carry stable canonical request keys. Persisted replay returns the original result and changed-payload reuse fails. Keys respect existing central CHAR(36) IDs. Legacy keyless callers remain a documented limitation.
- Normal checkout and paid-bill append now share guarded branch variant stock deduction. Renderer serialization retains variant ID/title. Return/cancellation restores/reduces the same variant ledger atomically.
- Normal sale creation, product create/update, append and return/cancel now enqueue their required local replication records in the business transaction. Rejecting outbox triggers prove rollback for sale, product, append and return cases. Network delivery remains outside transactions and continuous sync remains in place.
- Advanced profit reporting now uses tax-exclusive revenue net of accepted returns against net COGS, consistently restating the original sale period. Missing/unknown batch allocations suppress unqualified profit and expose completeness. Non-supermarket historical cost remains an explicitly labeled current-cost estimate. No historical receipt cost was invented.

### Product management

- SKU collisions no longer disable foreign keys, relabel history or delete one stock balance. They throw into the existing durable pull-quarantine path for reviewed identity resolution.
- Main product/variant CRUD and additional-barcode writes share barcode ownership checks. Existing ambiguity between SKU and barcode namespaces, historical collisions and remaining import/cloud writers are not declared resolved.
- Existing variant metadata ignores stale form stock fields; genuinely new variants retain initial-stock behavior.
- POS volume parsing accepts litre aliases consistently with ml conversion. Existing mass/length mismatch checks remain.

### Procurement and suppliers

- Supplier profile creation persists allowed contact/terms fields and queues the persisted row; profile updates reject calculated financial balances.
- Invoice metadata updates cannot silently edit paid totals; payment recording stays in Supplier Payments. Supplier bill edits normalize identity inside the transaction before balance or invoice changes.
- Reorder planning excludes known expired layers while preserving unlayered legacy quantity and existing incoming PO behavior. Cross-authority reservation guarantees remain unverified.
- Supplier payment history uses bounded stable keyset pagination; the UI exposes older pages instead of silently stopping at 200.

### Performance and usability

- Catalogue pricing uses two grouped read queries per bounded 400-product chunk rather than per-product pricing/repair queries. The projection is operation-scoped and read-only; it does not retain a stock/price cache or invent known legacy costs.
- Admin product browsing requests 100-row server pages with branch/category/brand/search filters, debounce and stale-response cancellation. Category/supplier master loading no longer triggers another full catalogue fetch.
- Actual renderer tests verify mount/page/search request budgets; existing scanner, keyboard, payment, hold and quantity tests remain passing. Full POS catalogue sharing, hardware timing and large-catalogue smooth scrolling are not certified.
- Uploads ignore caller basenames and use tenant-hashed random immutable object names with exclusive writes. Request bodies are bounded while streaming and MIME signatures are checked. Existing file URLs were not migrated or deleted.
- Terminal WAL FULL configuration was verified on a fresh temporary database. Temporary-file latency measurements quantify its cost; no physical power interruption was performed.

## Status and evidence for all 28 findings

| ID | Finding | Final local status |
|---|---|---|
| AUD-001 | Equal concurrent stock deltas are silently lost | Partially fixed |
| AUD-002 | Sale-return validation permits invented, duplicate and overvalued refunds | Partially fixed |
| AUD-003 | Branch transfers move aggregate quantity but lose batch cost and expiry lineage | Blocked |
| AUD-004 | Stock corrections and physical counts do not reconcile batch quantities | Blocked |
| AUD-005 | Five independent offline tills have no common stock reservation authority | Blocked |
| AUD-006 | Mutable batch and supplier balance snapshots do not have stock-style merge semantics | Blocked |
| AUD-007 | SKU collision reconciliation deletes one stock balance without proving equivalence | Fixed and verified |
| AUD-008 | Normal checkout drops variant identity and backend variant deduction lacks an availability guard | Partially fixed |
| AUD-009 | Adding a variant to a paid bill references a nonexistent stock column | Fixed and verified |
| AUD-010 | Primary and variant barcode namespaces are not consistently unique | Partially fixed |
| AUD-011 | Saving variant metadata can overwrite live stock with a stale form value | Fixed and verified |
| AUD-012 | Profit projections use tax-inclusive/unreturned sales against net returned COGS | Partially fixed |
| AUD-013 | Several committed mutations have a crash window before cloud outbox persistence | Partially fixed |
| AUD-014 | Supplier-payment retry can record a second payment | Partially fixed |
| AUD-015 | Editing purchase paid_amount bypasses supplier payment history | Fixed and verified |
| AUD-016 | Supplier creation drops fields collected by the form | Fixed and verified |
| AUD-017 | Generic supplier update can overwrite due and credit balances without ledger entries | Fixed and verified |
| AUD-018 | Invoice-number edits bypass normalized supplier-duplicate checks | Fixed and verified |
| AUD-019 | Catalogue loading performs synchronous per-product pricing queries without pagination | Partially fixed |
| AUD-020 | Multiple refresh paths reload and rebuild the complete catalogue | Partially fixed |
| AUD-021 | Per-record synchronization throttle creates a large backlog floor | Blocked |
| AUD-022 | Supplier reorder advice counts expired stock as usable | Partially fixed |
| AUD-023 | Supplier payment history silently stops at 200 entries | Fixed and verified |
| AUD-024 | Sync authentication does not establish an individual staff or branch actor | Blocked |
| AUD-025 | Shared upload filename namespace permits overwrite across tenants | Partially fixed |
| AUD-026 | Terminal WAL NORMAL does not guarantee power-loss durability of every acknowledged commit | Fixed and verified |
| AUD-027 | FIFO ties use identifier order rather than receipt order | Blocked |
| AUD-028 | POS quantity parser does not recognize the supported ltr unit alias | Fixed and verified |

### AUD-001 — Equal concurrent stock deltas are silently lost

**Status:** Partially fixed.

Distinct baseline-bearing equal stock/damage events now apply their deltas. Stateful SQL-contract tests cover two/five independent offline events, reversed delivery and receipt replay; real MySQL locking and overlapping legacy/same-terminal snapshots remain unverified.

**Source/function evidence:** [backend/lib/sync.ts:414](backend/lib/sync.ts) (applyOperation); [electron/services/backendSync.test.ts:20](electron/services/backendSync.test.ts) (stateful SQL contract tests).

**Regression evidence:** [electron/services/backendSync.test.ts](electron/services/backendSync.test.ts).

### AUD-002 — Sale-return validation permits invented, duplicate and overvalued refunds

**Status:** Partially fixed.

Original sold-line identity, cumulative quantities, net discounted/taxed refund, transaction-local validation, variant restoration/cancellation and new-client replay keys are implemented. Legacy clients without operation keys and full credit-note/exchange financial integration remain outside verification.

**Source/function evidence:** [electron/services/saleReturnValidation.ts:7](electron/services/saleReturnValidation.ts) (resolveSaleReturn); [electron/ipc/returns.ts:111](electron/ipc/returns.ts) (returns:create).

**Regression evidence:** [electron/services/saleReturns.integration.test.ts](electron/services/saleReturns.integration.test.ts).

### AUD-003 — Branch transfers move aggregate quantity but lose batch cost and expiry lineage

**Status:** Blocked.

Requires a versioned transfer-allocation ledger across dispatch, in-transit, partial/damaged receipt and cancellation, for both transfer implementations. Aggregate-only historical rows cannot supply source cost/expiry lineage. No automatic cost reconstruction or stock repair was attempted.

**Source/function evidence:** [electron/ipc/stocks.ts:694](electron/ipc/stocks.ts) (stocks:updateTransfer); [electron/ipc/branchTransfers.ts:77](electron/ipc/branchTransfers.ts) (branch transfer handlers).

**Regression evidence:** No remediation regression implemented; architecture/policy blocker remains..

### AUD-004 — Stock corrections and physical counts do not reconcile batch quantities

**Status:** Blocked.

Count/correction payloads do not identify the lost/added batch or cost. A reviewed batch-adjustment workflow, warehouse policy and stale-count protocol are needed before replacing aggregate quantities. Choosing arbitrary layers would invent shrinkage valuation.

**Source/function evidence:** [electron/ipc/stocks.ts:331](electron/ipc/stocks.ts) (stocks:adjustCorrection); [electron/ipc/stocks.ts:1415](electron/ipc/stocks.ts) (stockCounts:finalize).

**Regression evidence:** No remediation regression implemented; architecture/policy blocker remains..

### AUD-005 — Five independent offline tills have no common stock reservation authority

**Status:** Blocked.

Independent offline replicas cannot enforce a shared physical-stock budget. The hub currently replicates invoices/events; it has no stock reservation endpoint. A branch authority/offline allocation policy and split-brain recovery contract are required.

**Source/function evidence:** [electron/branchHub/server.ts:57](electron/branchHub/server.ts) (createBranchHub).

**Regression evidence:** No remediation regression implemented; architecture/policy blocker remains..

### AUD-006 — Mutable batch and supplier balance snapshots do not have stock-style merge semantics

**Status:** Blocked.

Generic batch and supplier snapshots require immutable ledger/event ownership, versioned merge semantics and a reviewed opening baseline. Adding snapshot quantities together would double-count shared stock or debt. No production reconciliation input was accessed.

**Source/function evidence:** [backend/lib/sync.ts:520](backend/lib/sync.ts) (generic applyOperation).

**Regression evidence:** No remediation regression implemented; architecture/policy blocker remains..

### AUD-007 — SKU collision reconciliation deletes one stock balance without proving equivalence

**Status:** Fixed and verified.

Automatic destructive SKU merging is replaced by an error routed to existing durable pull quarantine. Stock, history, pending payloads and foreign keys are preserved; two real SQLite regressions pass.

**Source/function evidence:** [electron/services/productReconcile.ts:12](electron/services/productReconcile.ts) (reconcileIncomingProduct).

**Regression evidence:** [electron/services/productReconcile.integration.test.ts](electron/services/productReconcile.integration.test.ts).

### AUD-008 — Normal checkout drops variant identity and backend variant deduction lacks an availability guard

**Status:** Partially fixed.

Payment payload preserves variant ID/title; normal checkout and append share active-product/variant and guarded branch availability logic. Renderer and shared append regressions pass; a complete physical/multi-terminal variant checkout matrix remains unverified.

**Source/function evidence:** [electron/services/variantInventory.ts:4](electron/services/variantInventory.ts) (deductVariantStock); [src/components/pos/PaymentModal.tsx:437](src/components/pos/PaymentModal.tsx) (payment serialization).

**Regression evidence:** [src/components/pos/PaymentModal.keyboard.test.tsx](src/components/pos/PaymentModal.keyboard.test.tsx), [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts).

### AUD-009 — Adding a variant to a paid bill references a nonexistent stock column

**Status:** Fixed and verified.

Paid-bill append now updates the actual guarded branch variant-stock table. Three original SQL failures were reproduced; the full append suite including outbox rollback passes.

**Source/function evidence:** [electron/services/appendInvoiceItems.ts:50](electron/services/appendInvoiceItems.ts) (appendInvoiceItems).

**Regression evidence:** [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts).

### AUD-010 — Primary and variant barcode namespaces are not consistently unique

**Status:** Partially fixed.

Primary/variant CRUD and additional-barcode writes validate ownership. Existing collisions, all import/cloud writers and the policy allowing one product's barcode to equal another product's SKU are not fully reconciled. No customer records were merged.

**Source/function evidence:** [electron/services/productBarcodes.ts:7](electron/services/productBarcodes.ts) (assertBarcodeAvailable).

**Regression evidence:** [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).

### AUD-011 — Saving variant metadata can overwrite live stock with a stale form value

**Status:** Fixed and verified.

Metadata updates no longer assign stock to an existing variant. Initial stock for genuinely new variants remains supported. The actual stale-form IPC regression fails before and passes after.

**Source/function evidence:** [electron/ipc/products.ts:924](electron/ipc/products.ts) (products:update).

**Regression evidence:** [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).

### AUD-012 — Profit projections use tax-inclusive/unreturned sales against net returned COGS

**Status:** Partially fixed.

Actual affected handler is reports:advancedSummary (the audit's context label reports:transactions was imprecise). Tax-exclusive revenue net of accepted returns now agrees with net COGS in summary/product/period views; missing batch costs yield unknown profit. Non-batch historical cost snapshots cannot be reconstructed and remain explicitly estimated. Cancelled/quotation bills are excluded from COGS eligibility; non-batch estimates use unreturned quantity rather than the original gross quantity.

**Source/function evidence:** [electron/services/reportRevenue.ts:9](electron/services/reportRevenue.ts) (net revenue expressions); [electron/ipc/reports.ts:312](electron/ipc/reports.ts) (reports:advancedSummary).

**Regression evidence:** [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-013 — Several committed mutations have a crash window before cloud outbox persistence

**Status:** Partially fixed.

Normal invoice creation, product create/update, append, return and return-cancel now persist replication intent within the business transaction. Queue-failure rollback is verified for normal/create/append/return cases. Other legacy mutation/reversal/delete paths and physical crash boundaries need further coverage.

**Source/function evidence:** [electron/services/saleOutbox.ts:5](electron/services/saleOutbox.ts) (queueSaleChanges); [electron/services/productOutbox.ts:4](electron/services/productOutbox.ts) (queueProductChanges).

**Regression evidence:** [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts), [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts), [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts), [electron/services/saleReturns.integration.test.ts](electron/services/saleReturns.integration.test.ts).

### AUD-014 — Supplier-payment retry can record a second payment

**Status:** Partially fixed.

The new supplier-payment UI supplies a stable canonical request key; replay returns the persisted payment result and mismatched reuse is rejected. Keys fit the existing central CHAR(36) IDs. Legacy callers without a key remain compatible and cannot receive the same retry guarantee.

**Source/function evidence:** [electron/ipc/admin.ts:1558](electron/ipc/admin.ts) (admin:suppliers:payDue).

**Regression evidence:** [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-015 — Editing purchase paid_amount bypasses supplier payment history

**Status:** Fixed and verified.

Invoice metadata editing cannot silently change paid totals. The backend rejects the change and the existing UI directs payment recording through Supplier Payments; purchase creation/opening paths are preserved.

**Source/function evidence:** [electron/ipc/purchases.ts:1029](electron/ipc/purchases.ts) (purchases:updateInvoice).

**Regression evidence:** [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).

### AUD-016 — Supplier creation drops fields collected by the form

**Status:** Fixed and verified.

An explicit supplier profile DTO persists all accepted contact/terms fields locally and queues the saved row transactionally; full-field creation regression fails before and passes after.

**Source/function evidence:** [electron/services/supplierProfile.ts:2](electron/services/supplierProfile.ts) (supplierProfile).

**Regression evidence:** [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-017 — Generic supplier update can overwrite due and credit balances without ledger entries

**Status:** Fixed and verified.

Calculated due/credit/opening balances are rejected through supplier profile updates. Only allowed contact/terms fields reach SQL; the business authorization regression fails before and passes after.

**Source/function evidence:** [electron/services/supplierProfile.ts:3](electron/services/supplierProfile.ts) (supplierProfile).

**Regression evidence:** [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-018 — Invoice-number edits bypass normalized supplier-duplicate checks

**Status:** Fixed and verified.

Invoice edits check normalized supplier invoice identity inside the write transaction. Case/space duplicate edits fail before any invoice or balance mutation.

**Source/function evidence:** [electron/ipc/purchases.ts:1035](electron/ipc/purchases.ts) (purchases:updateInvoice).

**Regression evidence:** [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).

### AUD-019 — Catalogue loading performs synchronous per-product pricing queries without pagination

**Status:** Partially fixed.

Pricing projection uses bounded read-only chunk queries and admin products use 100-row server pages, search/debounce and stale-response guards. Full POS catalogue/index payloads remain large; initial usable UI, IPC and physical scanner timing targets are not certified.

**Source/function evidence:** [electron/services/catalogueLayers.ts:6](electron/services/catalogueLayers.ts) (catalogueSellingLayers); [src/pages/admin/ProductsPage.tsx:98](src/pages/admin/ProductsPage.tsx) (ProductsPage.load).

**Regression evidence:** [electron/services/catalogueLayers.integration.test.ts](electron/services/catalogueLayers.integration.test.ts), [src/pages/admin/ProductsPage.pagination.test.tsx](src/pages/admin/ProductsPage.pagination.test.tsx).

### AUD-020 — Multiple refresh paths reload and rebuild the complete catalogue

**Status:** Partially fixed.

Admin page no longer fetches a full product list for masters or duplicates a forced product load; actual renderer request-budget test passes. POS grid and usePosCatalog still maintain separate full-catalogue refresh paths.

**Source/function evidence:** [src/pages/admin/ProductsPage.tsx:125](src/pages/admin/ProductsPage.tsx) (masters-only loading).

**Regression evidence:** [src/pages/admin/ProductsPage.pagination.test.tsx](src/pages/admin/ProductsPage.pagination.test.tsx).

### AUD-021 — Per-record synchronization throttle creates a large backlog floor

**Status:** Blocked.

The shared backend sync limiter is 600 requests/minute. Removing the 300ms delay or parallelizing five tills can exceed that budget and reorder dependent writes. A bounded bulk transport/backpressure protocol must be designed with AUD-001/005/006; the current throttle is unchanged.

**Source/function evidence:** [electron/services/syncService.ts:24](electron/services/syncService.ts) (sync throttle); [backend/lib/rateLimit.ts:69](backend/lib/rateLimit.ts) (shared syncLimiter).

**Regression evidence:** No remediation regression implemented; architecture/policy blocker remains..

### AUD-022 — Supplier reorder advice counts expired stock as usable

**Status:** Partially fixed.

Confirmed expiry omission is corrected using saleable batch quantity plus unlayered legacy stock. Pending PO behavior is retained. Cross-authority app reservations and a shared branch stock budget remain unverified.

**Source/function evidence:** [electron/services/supplierQuotations.ts:42](electron/services/supplierQuotations.ts) (planRow).

**Regression evidence:** [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).

### AUD-023 — Supplier payment history silently stops at 200 entries

**Status:** Fixed and verified.

Stable keyset pagination exposes payments beyond 200, with a Load older payments UI. A fixture of 201 tied-date rows returns all IDs without duplicate or omission.

**Source/function evidence:** [electron/ipc/admin.ts:1547](electron/ipc/admin.ts) (admin:suppliers:payments).

**Regression evidence:** [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-024 — Sync authentication does not establish an individual staff or branch actor

**Status:** Blocked.

Company-key replication intentionally exempts legacy clients without device identity. Enforcing staff/branch actor credentials requires a versioned enrolled-device/actor contract and legacy migration policy; silently rejecting existing clients would interrupt continuous sync.

**Source/function evidence:** [backend/lib/auth.ts:1681](backend/lib/auth.ts) (resolveDeviceAuthorization).

**Regression evidence:** No remediation regression implemented; architecture/policy blocker remains..

### AUD-025 — Shared upload filename namespace permits overwrite across tenants

**Status:** Partially fixed.

Uploads now ignore caller filenames, use tenant-hashed UUID object names and exclusive writes, and bound body reads with MIME-signature checks. Helper tests and backend type checking pass; a deployed HTTP/storage compatibility campaign was not performed.

**Source/function evidence:** [backend/app/api/upload/route.ts:44](backend/app/api/upload/route.ts) (POST upload); [backend/lib/uploadStorage.ts:11](backend/lib/uploadStorage.ts) (readImageBody).

**Regression evidence:** [electron/services/uploadStorage.test.ts](electron/services/uploadStorage.test.ts).

### AUD-026 — Terminal WAL NORMAL does not guarantee power-loss durability of every acknowledged commit

**Status:** Fixed and verified.

Terminal initialization and fresh schema both use WAL FULL. A fresh-database regression verifies the setting. A temporary-file benchmark records the added commit latency; physical power-loss/backup recovery remains an acceptance limitation.

**Source/function evidence:** [electron/database.ts:33](electron/database.ts) (initDatabase); [database/schema.sql:6](database/schema.sql) (fresh schema).

**Regression evidence:** [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).

### AUD-027 — FIFO ties use identifier order rather than receipt order

**Status:** Blocked.

Same-second legacy receipts contain no recoverable true ordering. A persistent origin receipt sequence must be specified and synchronized consistently across terminal/cloud writers with a reviewed legacy tie policy. Historical allocations were not rewritten.

**Source/function evidence:** [electron/services/batchInventory.ts:15](electron/services/batchInventory.ts) (saleBatchOrder).

**Regression evidence:** No remediation regression implemented; architecture/policy blocker remains..

### AUD-028 — POS quantity parser does not recognize the supported ltr unit alias

**Status:** Fixed and verified.

POS quantity parsing normalizes l/ltr/litre/liter/plural aliases; seven conversion/mismatch regressions pass.

**Source/function evidence:** [src/lib/posQuantity.ts:2](src/lib/posQuantity.ts) (parsePosQuantity).

**Regression evidence:** [src/lib/posQuantity.test.ts](src/lib/posQuantity.test.ts).

## Architectural blockers

| ID | Why it remains blocked |
|---|---|
| AUD-003 | Requires a versioned transfer-allocation ledger across dispatch, in-transit, partial/damaged receipt and cancellation, for both transfer implementations. Aggregate-only historical rows cannot supply source cost/expiry lineage. No automatic cost reconstruction or stock repair was attempted. |
| AUD-004 | Count/correction payloads do not identify the lost/added batch or cost. A reviewed batch-adjustment workflow, warehouse policy and stale-count protocol are needed before replacing aggregate quantities. Choosing arbitrary layers would invent shrinkage valuation. |
| AUD-005 | Independent offline replicas cannot enforce a shared physical-stock budget. The hub currently replicates invoices/events; it has no stock reservation endpoint. A branch authority/offline allocation policy and split-brain recovery contract are required. |
| AUD-006 | Generic batch and supplier snapshots require immutable ledger/event ownership, versioned merge semantics and a reviewed opening baseline. Adding snapshot quantities together would double-count shared stock or debt. No production reconciliation input was accessed. |
| AUD-021 | The shared backend sync limiter is 600 requests/minute. Removing the 300ms delay or parallelizing five tills can exceed that budget and reorder dependent writes. A bounded bulk transport/backpressure protocol must be designed with AUD-001/005/006; the current throttle is unchanged. |
| AUD-024 | Company-key replication intentionally exempts legacy clients without device identity. Enforcing staff/branch actor credentials requires a versioned enrolled-device/actor contract and legacy migration policy; silently rejecting existing clients would interrupt continuous sync. |
| AUD-027 | Same-second legacy receipts contain no recoverable true ordering. A persistent origin receipt sequence must be specified and synchronized consistently across terminal/cloud writers with a reviewed legacy tie policy. Historical allocations were not rewritten. |

These blockers do not justify a database-engine migration or mandatory day-end sync. The existing SQLite, central MySQL/mysql2 and optional branch PostgreSQL architecture was retained. The safe next design work is versioned ownership/event/identity contracts and reviewed reconciliation inputs. No automatic merge, cost reconstruction or financial journal backfill was attempted.
## Modified source inventory

The full hash inventory is [.remediation/modified-files.json](.remediation/modified-files.json). Existing audit reports and package release versions are preserved.

| File | Kind |
|---|---|
| [src/components/pos/PaymentModal.keyboard.test.tsx](src/components/pos/PaymentModal.keyboard.test.tsx) | modified |
| [src/components/pos/PaymentModal.tsx](src/components/pos/PaymentModal.tsx) | modified |
| [src/lib/posQuantity.test.ts](src/lib/posQuantity.test.ts) | new |
| [src/lib/posQuantity.ts](src/lib/posQuantity.ts) | modified |
| [src/pages/admin/AdvancedReportsPage.tsx](src/pages/admin/AdvancedReportsPage.tsx) | modified |
| [src/pages/admin/ProductsPage.pagination.test.tsx](src/pages/admin/ProductsPage.pagination.test.tsx) | new |
| [src/pages/admin/ProductsPage.tsx](src/pages/admin/ProductsPage.tsx) | modified |
| [src/pages/admin/PurchaseOrdersPage.tsx](src/pages/admin/PurchaseOrdersPage.tsx) | modified |
| [src/pages/admin/ReturnsPage.tsx](src/pages/admin/ReturnsPage.tsx) | modified |
| [src/pages/admin/SuppliersPage.tsx](src/pages/admin/SuppliersPage.tsx) | modified |
| [src/store/productsStore.ts](src/store/productsStore.ts) | modified |
| [electron/database.ts](electron/database.ts) | modified |
| [electron/ipc/admin.ts](electron/ipc/admin.ts) | modified |
| [electron/ipc/invoices.ts](electron/ipc/invoices.ts) | modified |
| [electron/ipc/products.ts](electron/ipc/products.ts) | modified |
| [electron/ipc/purchases.ts](electron/ipc/purchases.ts) | modified |
| [electron/ipc/reports.ts](electron/ipc/reports.ts) | modified |
| [electron/ipc/returns.ts](electron/ipc/returns.ts) | modified |
| [electron/preload.ts](electron/preload.ts) | modified |
| [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts) | modified |
| [electron/services/appendInvoiceItems.ts](electron/services/appendInvoiceItems.ts) | modified |
| [electron/services/backendSync.test.ts](electron/services/backendSync.test.ts) | modified |
| [electron/services/catalogueLayers.integration.test.ts](electron/services/catalogueLayers.integration.test.ts) | new |
| [electron/services/catalogueLayers.ts](electron/services/catalogueLayers.ts) | new |
| [electron/services/productBarcodes.ts](electron/services/productBarcodes.ts) | modified |
| [electron/services/productOutbox.ts](electron/services/productOutbox.ts) | new |
| [electron/services/productReconcile.integration.test.ts](electron/services/productReconcile.integration.test.ts) | new |
| [electron/services/productReconcile.ts](electron/services/productReconcile.ts) | modified |
| [electron/services/reportRevenue.ts](electron/services/reportRevenue.ts) | new |
| [electron/services/saleOutbox.ts](electron/services/saleOutbox.ts) | new |
| [electron/services/saleReturns.integration.test.ts](electron/services/saleReturns.integration.test.ts) | new |
| [electron/services/saleReturnValidation.ts](electron/services/saleReturnValidation.ts) | new |
| [electron/services/supplierProfile.ts](electron/services/supplierProfile.ts) | new |
| [electron/services/supplierQuotations.ts](electron/services/supplierQuotations.ts) | modified |
| [electron/services/uploadStorage.test.ts](electron/services/uploadStorage.test.ts) | new |
| [electron/services/variantInventory.ts](electron/services/variantInventory.ts) | new |
| [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts) | modified |
| [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts) | modified |
| [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts) | modified |
| [backend/lib/sync.ts](backend/lib/sync.ts) | modified |
| [backend/lib/uploadStorage.ts](backend/lib/uploadStorage.ts) | new |
| [backend/app/api/upload/route.ts](backend/app/api/upload/route.ts) | modified |
| [database/schema.sql](database/schema.sql) | modified |

## Limits and next gate

No deployed MySQL locking test, physical five-till stock authority test, hostile live API request, customer-data reconciliation, physical power-loss drill or printer/scanner acceptance was run. Synthetic measurements are not end-to-end UI guarantees.
The reviewed source changes and tests are saved locally. A production release remains prohibited and technically blocked until the unresolved findings and acceptance gates in the readiness report are satisfied.

## Final-remediation continuation — 29 November 2026

The new rollback baseline is `.phase2/checkpoint-scoped-20261129/manifest.json` (753 hashed source/report files; HEAD `c9290cf972d26c9537dae70dd7fe8d873f629865`). Existing activation commits and earlier remediation are preserved.

Implemented additional safe work:

- Billing startup no longer transfers/indexes the complete product master or all aliases. Local exact barcode/SKU/variant lookup precedes bounded name/keyword search. The grid displays 60 products, fetches page-only pack units and omits unneeded metadata; images are lazy. Keyword match order/hints are projected from main process. Explicit branch authorization, damaged quantity subtraction and inactive exact-match rejection are covered by actual SQLite handler regressions.
- The grid remains mounted when scanning/searching, avoiding page reload per scan. Grid/cart memoization and stable handlers reduce unrelated renderer work. Product loading no longer steals search focus. Scanner duplicate-add races and quickly typed name handling have regression coverage.
- An additive local `local_sale_submissions` receipt stores canonical request fingerprint/actor/branch and original response within the normal checkout transaction. The payment modal retains its ID across mounted retries; replay does not duplicate stock/payments, and receipt-write failure rolls business/outbox changes back. Legacy unkeyed callers remain compatible. Durable pending intents across restart and the complete reversal/append/print lifecycles remain unfinished.
- `BranchStockAuthority` implements an isolated additive opening/batch/operation/event/outbox ledger with integer quantities, guarded FEFO/FIFO allocation, immutable source metadata, stable receipt replay, contiguous versions and atomic rollback. Ten service tests pass, including before/after-commit forced process termination. It is deliberately not constructed by the existing server or POS checkout: the complete price/actor validation, pending-intent mirror, offline budgets and central event delivery must precede cutover.

Actual Electron renderer/IPC/SQLite diagnostic measurements have been recorded at 10k/50k/100k. They expose remaining latency gaps and do not certify the requested targets. See [POS_END_TO_END_PERFORMANCE_REPORT.md](POS_END_TO_END_PERFORMANCE_REPORT.md); the original Phase 1 microbenchmarks remain historical rather than relabelled as new UI results.

All 28 original finding entries remain in the tracker. Statuses stay 10 fixed, 11 partial and 7 blocked; no new complete-fix claim is made. The outstanding architecture implementation and external/hardware acceptance gaps are stated separately in the four new reports. Full validation commands and raw results are saved incrementally under `.phase2`; only completed results may be claimed. No release, deployment, production migration, installer publication or version change was performed.

The final recorded run for this continuation completed493 tests in45 files, retaining the original463-test baseline, with root/backend TypeScript, Electron compilation and web build all passing. All10 validation commands exited0. The remaining architecture and measured performance failures above still prevent release readiness.
