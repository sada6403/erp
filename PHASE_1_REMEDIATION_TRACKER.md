# Phase 1 Remediation Tracker

29 November 2026 (Asia/Colombo). Started 28 November 2026. Local source implementation only; release/deployment is not authorized.

## Baseline and recovery

- Branch: feature/release-2.10. Baseline commit: 8178767111e8fcad1802c04585bc16f5b8865055. Release version remains 2.11.6.
- Checkpoint: [.remediation/checkpoint-20261128/manifest.json](.remediation/checkpoint-20261128/manifest.json), with 753 source/config/schema files, original audit reports and original Git status. No customer database snapshot is included.
- Existing unrelated tmp/manual-python deletions were preserved. No reset, stash, branch switch, remote push or automatic commit was used.
Final observed HEAD is c9290cf972d26c9537dae70dd7fe8d873f629865. During this task a separate activation hotfix commit advanced HEAD from the recorded baseline and changed 4 files. This remediation issued no Git commit/push/reset and preserved those changes. The remediation file inventory excludes clean externally committed files.
- Declared SQLite/MySQL/branch projection schemas were captured as source files. Installed customer schema/data were not opened.
- Original 406-test baseline remains passing. Current validated set: 463 passing tests across 42 files; type checks and local builds passed.
- Validation commands/results: [.remediation/validation-summary.json](.remediation/validation-summary.json). Raw logs: .remediation/logs/validation-0.log through validation-9.log.
- Final request-key compatibility refinement was followed by 87 passing security/return tests and successful Electron compilation; it did not change renderer/backend source.
- Final root TypeScript check also passed after that refinement; repeat evidence is [.remediation/final-compatibility.json](.remediation/final-compatibility.json).
- Final cancellation/non-batch remaining-cost refinements were followed by the complete74-test security file, root type check and Electron compilation; see [.remediation/final-financial-checks.json](.remediation/final-financial-checks.json).
- Changed source inventory and hashes: [.remediation/modified-files.json](.remediation/modified-files.json).

## Status of every finding

Status counts: 10 Fixed and verified; 11 Partially fixed; 7 Blocked. No finding is marked invalid. “Fixed” describes its stated local scope, not release certification.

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

### AUD-001 — Partially fixed

Distinct baseline-bearing equal stock/damage events now apply their deltas. Stateful SQL-contract tests cover two/five independent offline events, reversed delivery and receipt replay; real MySQL locking and overlapping legacy/same-terminal snapshots remain unverified.

Evidence: [backend/lib/sync.ts:414](backend/lib/sync.ts) (applyOperation); [electron/services/backendSync.test.ts:20](electron/services/backendSync.test.ts) (stateful SQL contract tests).

Regression: [electron/services/backendSync.test.ts](electron/services/backendSync.test.ts).

### AUD-002 — Partially fixed

Original sold-line identity, cumulative quantities, net discounted/taxed refund, transaction-local validation, variant restoration/cancellation and new-client replay keys are implemented. Legacy clients without operation keys and full credit-note/exchange financial integration remain outside verification.

Evidence: [electron/services/saleReturnValidation.ts:7](electron/services/saleReturnValidation.ts) (resolveSaleReturn); [electron/ipc/returns.ts:111](electron/ipc/returns.ts) (returns:create).

Regression: [electron/services/saleReturns.integration.test.ts](electron/services/saleReturns.integration.test.ts).

### AUD-003 — Blocked

Requires a versioned transfer-allocation ledger across dispatch, in-transit, partial/damaged receipt and cancellation, for both transfer implementations. Aggregate-only historical rows cannot supply source cost/expiry lineage. No automatic cost reconstruction or stock repair was attempted.

Evidence: [electron/ipc/stocks.ts:694](electron/ipc/stocks.ts) (stocks:updateTransfer); [electron/ipc/branchTransfers.ts:77](electron/ipc/branchTransfers.ts) (branch transfer handlers).

Regression: No remediation regression implemented; architecture/policy blocker remains..

### AUD-004 — Blocked

Count/correction payloads do not identify the lost/added batch or cost. A reviewed batch-adjustment workflow, warehouse policy and stale-count protocol are needed before replacing aggregate quantities. Choosing arbitrary layers would invent shrinkage valuation.

Evidence: [electron/ipc/stocks.ts:331](electron/ipc/stocks.ts) (stocks:adjustCorrection); [electron/ipc/stocks.ts:1415](electron/ipc/stocks.ts) (stockCounts:finalize).

Regression: No remediation regression implemented; architecture/policy blocker remains..

### AUD-005 — Blocked

Independent offline replicas cannot enforce a shared physical-stock budget. The hub currently replicates invoices/events; it has no stock reservation endpoint. A branch authority/offline allocation policy and split-brain recovery contract are required.

Evidence: [electron/branchHub/server.ts:57](electron/branchHub/server.ts) (createBranchHub).

Regression: No remediation regression implemented; architecture/policy blocker remains..

### AUD-006 — Blocked

Generic batch and supplier snapshots require immutable ledger/event ownership, versioned merge semantics and a reviewed opening baseline. Adding snapshot quantities together would double-count shared stock or debt. No production reconciliation input was accessed.

Evidence: [backend/lib/sync.ts:520](backend/lib/sync.ts) (generic applyOperation).

Regression: No remediation regression implemented; architecture/policy blocker remains..

### AUD-007 — Fixed and verified

Automatic destructive SKU merging is replaced by an error routed to existing durable pull quarantine. Stock, history, pending payloads and foreign keys are preserved; two real SQLite regressions pass.

Evidence: [electron/services/productReconcile.ts:12](electron/services/productReconcile.ts) (reconcileIncomingProduct).

Regression: [electron/services/productReconcile.integration.test.ts](electron/services/productReconcile.integration.test.ts).

### AUD-008 — Partially fixed

Payment payload preserves variant ID/title; normal checkout and append share active-product/variant and guarded branch availability logic. Renderer and shared append regressions pass; a complete physical/multi-terminal variant checkout matrix remains unverified.

Evidence: [electron/services/variantInventory.ts:4](electron/services/variantInventory.ts) (deductVariantStock); [src/components/pos/PaymentModal.tsx:437](src/components/pos/PaymentModal.tsx) (payment serialization).

Regression: [src/components/pos/PaymentModal.keyboard.test.tsx](src/components/pos/PaymentModal.keyboard.test.tsx), [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts).

### AUD-009 — Fixed and verified

Paid-bill append now updates the actual guarded branch variant-stock table. Three original SQL failures were reproduced; the full append suite including outbox rollback passes.

Evidence: [electron/services/appendInvoiceItems.ts:50](electron/services/appendInvoiceItems.ts) (appendInvoiceItems).

Regression: [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts).

### AUD-010 — Partially fixed

Primary/variant CRUD and additional-barcode writes validate ownership. Existing collisions, all import/cloud writers and the policy allowing one product's barcode to equal another product's SKU are not fully reconciled. No customer records were merged.

Evidence: [electron/services/productBarcodes.ts:7](electron/services/productBarcodes.ts) (assertBarcodeAvailable).

Regression: [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).

### AUD-011 — Fixed and verified

Metadata updates no longer assign stock to an existing variant. Initial stock for genuinely new variants remains supported. The actual stale-form IPC regression fails before and passes after.

Evidence: [electron/ipc/products.ts:924](electron/ipc/products.ts) (products:update).

Regression: [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).

### AUD-012 — Partially fixed

Actual affected handler is reports:advancedSummary (the audit's context label reports:transactions was imprecise). Tax-exclusive revenue net of accepted returns now agrees with net COGS in summary/product/period views; missing batch costs yield unknown profit. Non-batch historical cost snapshots cannot be reconstructed and remain explicitly estimated. Cancelled/quotation bills are excluded from COGS eligibility; non-batch estimates use unreturned quantity rather than the original gross quantity.

Evidence: [electron/services/reportRevenue.ts:9](electron/services/reportRevenue.ts) (net revenue expressions); [electron/ipc/reports.ts:312](electron/ipc/reports.ts) (reports:advancedSummary).

Regression: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-013 — Partially fixed

Normal invoice creation, product create/update, append, return and return-cancel now persist replication intent within the business transaction. Queue-failure rollback is verified for normal/create/append/return cases. Other legacy mutation/reversal/delete paths and physical crash boundaries need further coverage.

Evidence: [electron/services/saleOutbox.ts:5](electron/services/saleOutbox.ts) (queueSaleChanges); [electron/services/productOutbox.ts:4](electron/services/productOutbox.ts) (queueProductChanges).

Regression: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts), [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts), [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts), [electron/services/saleReturns.integration.test.ts](electron/services/saleReturns.integration.test.ts).

### AUD-014 — Partially fixed

The new supplier-payment UI supplies a stable canonical request key; replay returns the persisted payment result and mismatched reuse is rejected. Keys fit the existing central CHAR(36) IDs. Legacy callers without a key remain compatible and cannot receive the same retry guarantee.

Evidence: [electron/ipc/admin.ts:1558](electron/ipc/admin.ts) (admin:suppliers:payDue).

Regression: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-015 — Fixed and verified

Invoice metadata editing cannot silently change paid totals. The backend rejects the change and the existing UI directs payment recording through Supplier Payments; purchase creation/opening paths are preserved.

Evidence: [electron/ipc/purchases.ts:1029](electron/ipc/purchases.ts) (purchases:updateInvoice).

Regression: [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).

### AUD-016 — Fixed and verified

An explicit supplier profile DTO persists all accepted contact/terms fields locally and queues the saved row transactionally; full-field creation regression fails before and passes after.

Evidence: [electron/services/supplierProfile.ts:2](electron/services/supplierProfile.ts) (supplierProfile).

Regression: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-017 — Fixed and verified

Calculated due/credit/opening balances are rejected through supplier profile updates. Only allowed contact/terms fields reach SQL; the business authorization regression fails before and passes after.

Evidence: [electron/services/supplierProfile.ts:3](electron/services/supplierProfile.ts) (supplierProfile).

Regression: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-018 — Fixed and verified

Invoice edits check normalized supplier invoice identity inside the write transaction. Case/space duplicate edits fail before any invoice or balance mutation.

Evidence: [electron/ipc/purchases.ts:1035](electron/ipc/purchases.ts) (purchases:updateInvoice).

Regression: [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).

### AUD-019 — Partially fixed

Pricing projection uses bounded read-only chunk queries and admin products use 100-row server pages, search/debounce and stale-response guards. Full POS catalogue/index payloads remain large; initial usable UI, IPC and physical scanner timing targets are not certified.

Evidence: [electron/services/catalogueLayers.ts:6](electron/services/catalogueLayers.ts) (catalogueSellingLayers); [src/pages/admin/ProductsPage.tsx:98](src/pages/admin/ProductsPage.tsx) (ProductsPage.load).

Regression: [electron/services/catalogueLayers.integration.test.ts](electron/services/catalogueLayers.integration.test.ts), [src/pages/admin/ProductsPage.pagination.test.tsx](src/pages/admin/ProductsPage.pagination.test.tsx).

### AUD-020 — Partially fixed

Admin page no longer fetches a full product list for masters or duplicates a forced product load; actual renderer request-budget test passes. POS grid and usePosCatalog still maintain separate full-catalogue refresh paths.

Evidence: [src/pages/admin/ProductsPage.tsx:125](src/pages/admin/ProductsPage.tsx) (masters-only loading).

Regression: [src/pages/admin/ProductsPage.pagination.test.tsx](src/pages/admin/ProductsPage.pagination.test.tsx).

### AUD-021 — Blocked

The shared backend sync limiter is 600 requests/minute. Removing the 300ms delay or parallelizing five tills can exceed that budget and reorder dependent writes. A bounded bulk transport/backpressure protocol must be designed with AUD-001/005/006; the current throttle is unchanged.

Evidence: [electron/services/syncService.ts:24](electron/services/syncService.ts) (sync throttle); [backend/lib/rateLimit.ts:69](backend/lib/rateLimit.ts) (shared syncLimiter).

Regression: No remediation regression implemented; architecture/policy blocker remains..

### AUD-022 — Partially fixed

Confirmed expiry omission is corrected using saleable batch quantity plus unlayered legacy stock. Pending PO behavior is retained. Cross-authority app reservations and a shared branch stock budget remain unverified.

Evidence: [electron/services/supplierQuotations.ts:42](electron/services/supplierQuotations.ts) (planRow).

Regression: [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).

### AUD-023 — Fixed and verified

Stable keyset pagination exposes payments beyond 200, with a Load older payments UI. A fixture of 201 tied-date rows returns all IDs without duplicate or omission.

Evidence: [electron/ipc/admin.ts:1547](electron/ipc/admin.ts) (admin:suppliers:payments).

Regression: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).

### AUD-024 — Blocked

Company-key replication intentionally exempts legacy clients without device identity. Enforcing staff/branch actor credentials requires a versioned enrolled-device/actor contract and legacy migration policy; silently rejecting existing clients would interrupt continuous sync.

Evidence: [backend/lib/auth.ts:1681](backend/lib/auth.ts) (resolveDeviceAuthorization).

Regression: No remediation regression implemented; architecture/policy blocker remains..

### AUD-025 — Partially fixed

Uploads now ignore caller filenames, use tenant-hashed UUID object names and exclusive writes, and bound body reads with MIME-signature checks. Helper tests and backend type checking pass; a deployed HTTP/storage compatibility campaign was not performed.

Evidence: [backend/app/api/upload/route.ts:44](backend/app/api/upload/route.ts) (POST upload); [backend/lib/uploadStorage.ts:11](backend/lib/uploadStorage.ts) (readImageBody).

Regression: [electron/services/uploadStorage.test.ts](electron/services/uploadStorage.test.ts).

### AUD-026 — Fixed and verified

Terminal initialization and fresh schema both use WAL FULL. A fresh-database regression verifies the setting. A temporary-file benchmark records the added commit latency; physical power-loss/backup recovery remains an acceptance limitation.

Evidence: [electron/database.ts:33](electron/database.ts) (initDatabase); [database/schema.sql:6](database/schema.sql) (fresh schema).

Regression: [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).

### AUD-027 — Blocked

Same-second legacy receipts contain no recoverable true ordering. A persistent origin receipt sequence must be specified and synchronized consistently across terminal/cloud writers with a reviewed legacy tie policy. Historical allocations were not rewritten.

Evidence: [electron/services/batchInventory.ts:15](electron/services/batchInventory.ts) (saleBatchOrder).

Regression: No remediation regression implemented; architecture/policy blocker remains..

### AUD-028 — Fixed and verified

POS quantity parsing normalizes l/ltr/litre/liter/plural aliases; seven conversion/mismatch regressions pass.

Evidence: [src/lib/posQuantity.ts:2](src/lib/posQuantity.ts) (parsePosQuantity).

Regression: [src/lib/posQuantity.test.ts](src/lib/posQuantity.test.ts).

## Incremental log

1. Read all four audit documents and remediation request; recorded source/schema checkpoint before implementation. Revalidated AUD-001 and AUD-002 against current source. No source changes yet.

2. Group 1 checkpoint: modified backend/lib/sync.ts; electron/ipc/{returns,invoices,admin}.ts; services/{saleReturnValidation,variantInventory,supplierProfile,productReconcile,appendInvoiceItems}; POS PaymentModal, ReturnsPage, SuppliersPage and posQuantity. New/extended regression fixtures saved. No schema/version/deployment changes. Initial security rerun stalled during host interruption; fresh rerun passed78 tests (68 existing+10 returns).

3. 29 November2026 checkpoint: additional changes saved for supplier payment cursor, purchase paid-total protection, advanced financial reports, product pagination/batched pricing, tenant upload storage, normal/product/append/return atomic outbox, and FULL durability. New regressions preserve existing assertions. Full baseline+new validation is running via `.remediation/run-validation.cjs`; raw logs and per-command JSON are persisted after every command. No installer/version/deployment/remote change.

4. Completed the original test-file batches plus new regressions: 463 passed. Root TypeScript, local Electron compilation, web build and backend TypeScript all passed. No existing tests were removed or weakened.
5. Corrected request ID limits/case to match central CHAR(36) identifiers; the full security and return files passed 87 tests after that change, and Electron compilation passed again.
6. Blocked findings were revalidated in source and documented without speculative stock repairs, fabricated costs, legacy client lockouts or unsafe parallel sync.
7. Final source/document review and reproducible before/after performance capture are recorded in the companion reports. Release readiness remains NOT READY while blockers/partial findings remain.

## Final-remediation continuation — 29 November 2026

Baseline HEAD: `c9290cf972d26c9537dae70dd7fe8d873f629865`. A verified SHA-256 manifest of 753 source/report files is saved at `.phase2/checkpoint-scoped-20261129/manifest.json`, including the existing activation and remediation changes. No Git reset, version increment, installer publication, deployment or production migration was performed.

- **AUD-019/020 — still partially fixed:** billing startup no longer loads the full master through `usePosCatalog`; empty search transfers no products. Name search uses bounded local IPC results with a 60ms debounce. Scanner exact lookup is independent of the search snapshot and cloud; product grid shows 60 rows plus one lookahead result with keyboard-accessible paging and lazy images. Scope guards reject older branch/category responses. Product lookup now receives an explicit branch and deducts damaged quantities; inactive exact matches are excluded. Keyword-enabled main-process indexing, name-query indexing, full pack-UOM loading, complete price freshness and 10k/50k/100k end-to-end latency remain unfinished. This change is not a new performance certification.
- **AUD-013/014 — still partially fixed:** normal checkout now accepts an optional canonical stable `request_id`, records its request fingerprint/owner and original response in `local_sale_submissions` inside the business transaction, and replays an accepted request without new stock/payment writes. PaymentModal retains one request ID across retries while mounted. Receipt failure rolls back invoice, stock and outbox. Legacy callers are preserved. Durable pending intents across renderer/application restart and the complete append/cancel/credit/print paths remain unfinished.
- **AUD-005/006 — still blocked pending implementation:** source ownership, branch cutover, offline budgets, supplier financial projections, transfer/count migration and lost-acknowledgement protocol are documented in [STOCK_AUTHORITY_ARCHITECTURE.md](STOCK_AUTHORITY_ARCHITECTURE.md). This is a design contract; the checkout-to-hub authority cutover and five-terminal stock acceptance scenarios have not yet been implemented or certified.

Observed focused checks: 23 POS UI tests passed; 28 actual SQLite product-handler tests passed; 80 security/sale-submission tests passed. Counts overlap the full baseline and must not be added together. One scanner duplicate-add regression and one damaged-stock lookup regression failed before the corresponding corrections and passed afterward. Existing scanner assertions and the independently committed timeout remain intact; API mocks now exercise the bounded search/exact lookup contract.

Full original applicable regression batches plus new tests, root/Electron/backend checks and web build are being recorded incrementally by `.phase2/run-validation.cjs` in `.phase2/validation-summary.json` and `.phase2/logs/`. Do not infer completion from a command having started. All 28 finding statuses above remain unchanged until the remaining paths and verification gates are satisfied.

### Subsequent verified progress in this continuation

The earlier continuation bullets record an intermediate checkpoint. Full pack-UOM fetching has since been removed from the POS grid, and all-alias downloading has been replaced with bounded main-process match projections. Exact extra barcode/variant codes bind to the returned product without a name-search request. Grid/cart memoization, stable callbacks and retaining the grid across scans remove repeated page loads; a regression confirms two scans load that page only once and keep search focus.

The isolated authority allocation implementation now exists in `electron/branchHub/stockAuthority.ts`. Its 10 tests pass for five identities, final-unit contention, stable replay, reorder, source metadata/FEFO, quantity bounds, outbox rollback and two actual process termination cases. It is **not connected to POS checkout or the hub HTTP server**. Pending intents, offline budgets, authoritative financial validation and central delivery remain implementation gaps, not proven acceptance results. AUD-005/006 remain unresolved.

Actual 10k/50k/100k offscreen Electron UI/IPC/SQLite measurements are now saved. Warm barcode p95 is 343.10/319.50/325.20ms; search including debounce is 283.90/300.10/454.60ms. Targets remain uncertified. See [POS_END_TO_END_PERFORMANCE_REPORT.md](POS_END_TO_END_PERFORMANCE_REPORT.md) for the restricted development boundary, raw samples and the 10k renderer comparison. No readiness status is promoted.

The latest six applicable regression batches completed **493 passing tests across 45 files** (100+131+56+159+13+34). The original 463 assertions are retained; API mocks changed only to exercise the new access contract. Final type/build checks for this exact source snapshot are recorded separately in `.phase2/validation-summary.json` as they complete.

The final root/Electron/backend checks and web build have now completed successfully; all10 commands in `.phase2/validation-summary.json` exited0. No finding status or release gate is promoted by that result. Additional current source hashes and final preservation checks are saved in `.phase2/modified-files.json` and `.phase2/final-review.json`.
