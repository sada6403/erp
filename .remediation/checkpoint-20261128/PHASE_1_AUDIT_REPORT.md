# Phase 1 — POS + ERP Audit Report

Date: 28 November 2026, Asia/Colombo. Scope: existing desktop POS, procurement, inventory, suppliers, relevant cloud sync/API and branch hub. Version 2.11.6, branch feature/release-2.10, commit 8178767111e8fcad1802c04585bc16f5b8865055.

## A. Executive assessment

The system has substantial working business logic, including atomic purchase receiving, immutable sale cost allocations, import review controls, offline queues and branch invoice replication. It is not ready to be certified for unrestricted five-terminal inventory and financial correctness. Existing tests pass, but isolated additional cases expose critical return and stock synchronization defects.

| Area | Condition and evidence |
|---|---|
| Product management | SKU placeholder promotion is already covered by passing tests. Barcode uniqueness and variant checkout/edit contracts remain incomplete (AUD-008–011). |
| Purchases | Receipt transactions, duplicate-create protection, free quantities, partial receiving and batch creation are strengths. Editing invoice identity/payment state and recording supplier payments need tighter contracts (AUD-014–018). |
| Stock | The requested rice example passes for distinct receipt dates. Transfers, physical counts, corrections, returns and cloud balance merging do not all preserve the same batch/aggregate invariants (AUD-001–007). |
| Suppliers | Basic balances, invoice allocation, returns and quotation workflows exist. Generic balance editing, payment retries and incomplete history prevent strong ledger assurance (AUD-014–018,023). |
| Performance | Actual synthetic 50,000-product pricing decoration took 25.02 seconds with 250,001 prepare calls. Indexed barcode resolution itself was fast (AUD-019–021). |
| Database reliability | Transactions and WAL are present. Terminal NORMAL durability and post-commit outbox gaps require explicit recovery design (AUD-013,026). No production corruption was observed or tested. |
| Multi-terminal readiness | Branch hub is an invoice/event replication service, not a shared stock reservation authority. Independent offline stock checks can oversell; cloud merge has a separately reproduced equal-delta defect (AUD-001,005,006). |
| Production readiness | Resolve the P0 integrity items and prove concurrency/reconciliation in a disposable environment before expanding reliance on the affected workflows. This is not a recommendation to replace the existing technologies. |

The [issue register](PHASE_1_ISSUE_REGISTER.md) contains 28 individually evidenced findings: 2 Critical, 17 High and 9 Medium. Some High entries are conditional architecture or deployment risks, explicitly labeled. No monetary loss, corrupted production database or unauthorized live access is asserted.

Only the four requested Markdown audit documents are deliverables. No source fix, schema migration, production data update, release or deployment was performed. Temporary test fixtures and in-memory diagnostic databases are distinct from application databases.

## Architecture and ownership

| Layer | Actual implementation |
|---|---|
| Renderer | React 18.2, TypeScript 5.3, Vite 5.4.21, Tailwind and Zustand. POS catalogue/cart and administrative forms call the preload API. |
| Desktop main | Electron 33.4.11. Main-process IPC handlers enforce session/module/business permissions to varying degrees and perform synchronous better-sqlite3 operations. |
| Terminal persistence | Per-company workspace pos-erp.db. electron/database.ts:20–31 opens SQLite with WAL, foreign keys ON and synchronous NORMAL. Runtime additive migrations supplement database/schema.sql. |
| Branch hub | electron/branchHub/store.ts:33–38 uses SQLite WAL, FULL, busy_timeout 5000. Authenticated terminal APIs replicate holds, immutable events and invoice snapshots. |
| Optional branch PostgreSQL | electron/branchHub/postgres.ts projects branch_pos_events and branch_pos_invoices JSONB snapshots with transaction/checkpoint handling. It is not the central inventory reservation database. |
| Central VPS API | Next.js routes with company resolution, sync validation, transaction receipts and module checks. |
| Central database | backend/lib/db.ts uses mysql2/promise and MySQL. A PostgreSQL-style query adapter translates placeholders/ILIKE; it does not make this central store PostgreSQL. Default tenant pool limit is 8. |
| Continuous cloud sync | electron/services/syncService.ts drains queued rows, serializes pushes and pulls changes, retries with backoff, recovers stale processing rows and uses timestamp/ID pagination. No mandatory day-end sync is proposed. |

```mermaid
flowchart LR
  R[React forms / POS] --> P[Preload / IPC]
  P --> T[Terminal SQLite transactions]
  T --> Q[Local sync queue]
  Q --> C[Company-scoped cloud API]
  C --> M[Central MySQL]
  C --> Q
  T --> H[Optional branch hub SQLite]
  H --> G[Optional PostgreSQL invoice projection]
```

Important ownership distinction: invoices can have terminal ownership and replay-safe branch revisions while physical stock still lacks a branch-wide authoritative reservation. Projection durability does not make five local sale decisions serializable.

Purchase inventory writes use synchronous queueInventoryRecord inside transactions (electron/services/inventoryOutbox.ts). Other product/sale mutations commit and subsequently enqueue asynchronously, creating AUD-013. Backend stock handling has locks, event receipts and baseline logic; the arithmetic equality shortcut is nevertheless wrong for distinct equal deltas (AUD-001). Other mutable entities can use generic snapshot updates (AUD-006).

Transactions use rollback/finally patterns; cloud connections are released in inspected paths. Tenant pool caching has no observed eviction in backend/lib/db.ts:136–143. This is a capacity question requiring measurement, not a proven connection leak. Local measured SQLite busy_timeout is already 5000 ms; a missing-timeout claim would be incorrect.

## Scope and verification standard

UI presence was not treated as implementation proof. The inspected paths include src/pages/admin/ProductsPage.tsx, PurchaseOrdersPage.tsx, SuppliersPage.tsx; src/components/admin/StockEntryWorkbench.tsx; POS catalogue, cart, payment and quantity helpers; electron/ipc/products.ts, stocks.ts, purchases.ts, returns.ts, reports.ts, admin.ts, invoices.ts; purchase/batch/pricing/import/quotation services; database schema and migrations; backend sync/auth/upload and purchase validation; branch hub billing/store/server/projection; and related tests.

A 702-file fingerprint covers relevant source/test trees and package manifests; it is a change-detection boundary, not a claim that every line of every application was reviewed. The mobile application, all customer-app endpoints, every ERP module and infrastructure configuration were not exhaustively penetration tested.

Final verification: the 702-file source/package fingerprint remained SHA-256 `ff7a04696a7203951effc939ea780ea11c35057f173651f96e3266c921fe65c9`, identical to the pre-audit baseline. Scoped git diff for those source trees was empty. The four requested report files are new, untracked documentation; unrelated pre-existing temporary-file deletions were left untouched. Report links resolved and Markdown code fences were balanced.

Evidence levels used:
- Executed: real source functions with in-memory SQLite, runtime transpilation and explicitly mocked external boundaries.
- Source-confirmed: implementation trace and contract counterexample, without claiming a live deployed reproduction.
- Suspected risk: confirmed architectural/configuration condition whose impact depends on deployment, timing or business requirements.
- Improvement opportunity: functionality absent or ambiguous in the inspected path, requiring a business decision before implementation.

## Product management coverage

| Requested area | Trace and conclusion |
|---|---|
| Create/update, SKU, duplicates | ProductsPage → products IPC → productSku → SQLite → outbox/cloud. Placeholder SKU promotion is implemented and tested; primary/variant barcode uniqueness is not uniformly enforced (AUD-010). Concurrent SKU reconciliation can delete a non-equivalent stock row (AUD-007). |
| Multiple barcodes | Dedicated alias path validates ownership; normal primary-barcode CRUD does not share the same complete namespace constraint. |
| Names, normalization, search | posCatalog and keyword tests cover token matching/normalization; exact lookup is indexed in memory. Full catalogue transport dominates the measured load (AUD-019,020). |
| Categories/subcategories | Category CRUD and hierarchy metadata exist in admin IPC. Self-parent/cycle behavior was not dynamically verified; no unsupported “cycle bug” is asserted. |
| Variants/package sizes | Variant tables, separate variant stock and form editing exist. Checkout drops variant ID, update can replace stock from a stale form, and paid-bill append uses a nonexistent stock column (AUD-008,009,011). |
| Pieces/packets/kg/g/l/ml | Decimal precision and purchase conversions have tests; ltr differs between purchase and POS parsers (AUD-028). Package conversion is distinct from treating a pack count as weight. |
| Loose products | Batch allocation accepts decimal quantities and uses precision helpers; source SQLite INTEGER affinity alone does not forbid decimals. |
| Cost/selling prices | Batch costs are immutable receipt/allocation values; weighted/latest/batch selling layers exist. Existing unknown-cost opening stock remains explicitly unknown rather than silently using latest cost. |
| Wholesale/promotions | Wholesale fields and discount/offer metadata exist, but observed cart insertion uses selling_price and zero initial discount. The intended automatic promotion versus maximum allowed discount contract needs clarification; no automatic wholesale enforcement was demonstrated. |
| Manual price permission | Local session/module/discount controls exist. Direct mutation boundaries need continued field-level tests; supplier balance generic update is a confirmed example of UI validation being insufficient (AUD-017). |
| Activation/deletion | Products have active-state and history-related handling; reconciliation bypasses FK protection and is a separate integrity concern (AUD-007). A full deletion matrix for every dependent module was not executed. |
| Images | app-img containment checks in electron/main.ts:188–196 are positive. Server upload storage ownership is conditional risk AUD-025. No actual image-size/render profiling was run. |
| Excel/CSV imports | Unified jobs persist mapping/review state, validate rows, deduplicate inputs, chunk writes and support bounded atomic mode. Legacy paths coexist. Executed import suites pass; their safety is not proof that every direct CRUD path has equivalent validation. |
| Keyboard/autocomplete | Quantity, scanner, keyboard and payment suites pass. Physical keyboard-only tab traversal, scanner hardware and every purchase/supplier form were not manually exercised. |

Product edits do not overwrite immutable supermarket batch allocation costs. Historical invoice print/display joins current product name/SKU/unit in electron/ipc/reports.ts:743–775, so descriptive history may change after master edits. The non-supermarket profit path can use current product cost (reports.ts:448–475); do not generalize immutable batch profit guarantees to that mode. These are source observations requiring a separate snapshot policy in the fix plan, not an assertion that stored invoice totals are rewritten.

## Stock and batch coverage / business logic

Receipt processing creates cost-bearing layers. Automatic allocation uses FEFO when active dated batches exist, otherwise FIFO; expired layers are excluded using the business date. sale_batch_allocations stores actual consumed unit cost. Unknown legacy layers carry historical_cost_known=0 and cost 0; a zero placeholder must not be presented as reliable profit.

### Requested rice verification (executed D04)

Assumptions: two distinct receipt dates, no expiry restriction, no tax/discount, selling price Rs.250/kg. New receipt cost does not alter old receipt cost.

| State | Quantity | Latest cost | Weighted cost | Inventory value | Sale COGS | Sale profit |
|---|---:|---:|---:|---:|---:|---:|
| 50 kg @150 then 100 kg @200 | 150 kg | 200 | 183.33333333333334 | 27,500 | — | — |
| Sell 60 kg: 50 @150 +10 @200 | 90 kg | 200 | 200 | 18,000 | 9,500 | 5,500 |
| Sell remaining 90 kg @200 | 0 kg | 200 latest receipt field | No remaining weighted stock | 0 | 18,000 | 4,500 |

This proves the isolated normal path, not transfer, count, return or distributed consistency. D11 separately proves that identical purchase/creation timestamps can select a newer receipt first because the tie breaker is random ID (AUD-027).

| Lifecycle area | Conclusion |
|---|---|
| Branch quantities and negatives | Sale SQL guards local aggregate availability. It cannot reserve another offline terminal's replica (AUD-005); variants have additional identity/guard defects (AUD-008). |
| Stock entry, corrections, physical counts | Receipt path builds layers, but correction/count paths can change aggregate stock alone (AUD-004). |
| Manufacturing/expiry/batch identity | Receipt/batch schema supports dates and layer identifiers. Every manual versus automatic batch-number UI path was not physically exercised. |
| FIFO/FEFO/latest/weighted | Implemented and covered by isolated tests; FIFO ties AUD-027 and unknown-cost layers require explicit reporting. |
| Damage/expiry | Allocation excludes expired usable layers; reorder suggestions use aggregate physical stock and can miss an expired-stock replenishment need (AUD-022). |
| Sales returns | Critical validation defects can invent quantity/refund and restock more than sold (AUD-002). |
| Purchase returns | Batch-linked returns and supplier credit are implemented, integration tested. These do not repair the different customer-return handler. |
| Branch transfers | Aggregate movement loses cost/expiry lineage; destination may create unknown-cost opening stock (AUD-003). |
| Reconciliation | SKU merge can discard distinct stock; aggregate and layer mutation paths need a common reconciliation contract (AUD-004,007). |
| Decimal/currency precision | Quantity precision and purchase math tests pass. REAL monetary storage and mixed rounding require property tests across tax, returns and split payments; a global penny-drift result was not measured. |

Profit defect AUD-012 is separate from correct rice costing. Source report logic can subtract net returned COGS from unadjusted invoice sales and can include sales tax in gross profit. For example, tax-inclusive sales 115 and net COGS70 gives45 under that formula, while tax-exclusive revenue100 gives30. For two items sold at100/cost70 with one returned, leaving revenue200 but COGS70 gives130 rather than net revenue100 minus70=30. These are source-formula counterexamples, not a live accounting export.

No actual company reconciliation was run. Future verification must reconcile event identity, aggregate stock, classified layers, allocations, returns, transfers and supplier ledger, rather than summing only one convenient table.

## Purchase workflow coverage

PurchaseOrdersPage / StockEntryWorkbench → purchases IPC → purchaseEntry / purchaseReceiving / purchaseAccounting → transaction + batches + movements + synchronous inventory outbox → backend purchase identity/dependency validation.

| Requested area | Evidence and limit |
|---|---|
| Request/approval/order | Quotation/reorder and PO workflows exist. A separate fully approved purchase-requisition lifecycle was not demonstrated. branchAccess enforces main-branch procurement/admin policy; this is not universal multi-branch purchasing authorization. |
| Draft/direct | Drafts do not add stock; direct receipts are implemented. |
| Partial/full/multiple deliveries | purchaseReceiving compares already_received, rejects over-receipt and stale retry, and determines completion across all lines. Integration tests pass. |
| Cancel/retry | Status controls and create receipt identity exist. Test passed for inspected scenarios; supplier payDue lacks equivalent stable retry identity (AUD-014). |
| Supplier bill/duplicate | Create normalizes invoice identity and cloud validator lower-trims identity. Local edit relies on an exact index and can diverge (AUD-018). |
| Free/bonus/discount | Purchase math spreads paid net cost over received paid+free quantity with conversion; tests pass. Unknown historical cost is not replaced by latest cost. |
| Price adjustment | Receipt/allocation historical cost is preserved. Updating a purchase paid header affects financial traceability (AUD-015). |
| Tax/additional/freight | Inspected receipt input/math does not establish a complete landed-cost allocation of transport/additional charges. Treat this as a business scope opportunity, not a demonstrated tax compliance failure. |
| Batches/dates/new products | Stock workbench supports receipt batches/dates and product matching/creation paths. Atomic stock receipt requires bill staging where enforced; full keyboard usability of nested forms was not manually certified. |
| Bulk imports | Legacy purchase imports and reviewed unified stock_in use transaction and duplicate controls. Unified import permissions, row review, review token and rollback guards were inspected and tested. |
| Outstanding quantities | Receipts use ordered versus received quantities; quotation plan considers pending purchase incoming quantities. Expiry/reservation availability policy remains incomplete (AUD-022). |
| Atomicity | Receipt/batch/balance/outbox paths roll back together. A failed isolated append-variant test also rolled back its invoice changes, despite exposing a runtime error. |

No blanket double-receipt defect is claimed for the tested purchase service. The identified retry problem is specifically supplier payments and other post-commit synchronization gaps.

## Supplier management coverage

SuppliersPage → admin supplier IPC / purchase history and quotation services → suppliers, purchase_orders, supplier_payments, returns and mappings → cloud snapshot sync.

| Requested area | Assessment |
|---|---|
| Registration/contact/duplicates | Basic create/update is implemented. Extra form fields are dropped on creation (AUD-016). Exhaustive normalized duplicate-supplier identity was not demonstrated. |
| Product mappings/multiple suppliers | Supplier-product and receipt history underpin suggestions and source pricing. Supplier quotation suite passes. |
| Last price/comparison/history | Purchase history and quotation source paths exist. A comprehensive interactive supplier-price comparison and full history pagination were not proven. Payment history truncates at200 (AUD-023). |
| Quotation/PO/manual additions | Existing procurement UI and quotation service support the workflow; pending POs are considered by the planner. |
| Low-stock suggestions | Actual planRow treats expired physical stock as available (D09, AUD-022). App-order reservations are managed in another authority; integration with all local recommendations was not verified. |
| Opening/credit/advances | Balances and credit fields exist. A fully allocated opening-balance journal, invoice-due ageing schedule and general advance-payment workflow were not demonstrated. payDue rejects amounts above current due; this is a scope gap if advances are required. |
| Partial/full payments | Allocations and payment records exist. Lost-response retries can create another payment (AUD-014); generic updates can bypass ledger mutation rules (AUD-017). |
| Returns/credit notes | Purchase returns create supplier credit and link batch effects; no claim that supplier credits are absent. |
| Statements/ageing/due dates | Full reconcilable statements and due-date-based ageing were not verified. Free-text terms are not proof of an executable due-date schedule. |
| Deactivate/delete | Master lifecycle paths exist, but a full historical dependency/deletion matrix was not executed. Descriptive supplier joins may reflect later profile edits. |

Counterexample for generic balance snapshot sync (AUD-006): two replicas begin due1000; one receipt produces1100 while another payment produces800. Generic last writer may leave1100 or800 instead of combined900. This is a source-based risk example, not a real central concurrent transaction measurement.

## Multi-terminal, outages and recovery

Five tills can each start with a replicated availability of10 and independently sell3 while disconnected, accepting15 total. No branch-wide reservation is consulted in the inspected checkout. Local SQL negative-stock prevention only protects one SQLite database. Branch event uniqueness, invoice ownership and PostgreSQL projection replay do not prevent this scenario.

UUIDs, sync event receipts, dependency handling, per-row quarantine and replay tests are strengths. Equal-result stock deltas are still lost (AUD-001); generic batch/supplier snapshots can overwrite concurrent changes (AUD-006). Product price snapshots similarly need a defined owner/version policy; correctness across every concurrent editor was not experimentally established.

Internet failure leaves local work possible; retry/backoff and stale processing recovery are present. Branch server loss must not silently change invoice ownership or stock allocation policy; VPS loss must not lose committed outbox work. AUD-013 exposes mutations whose outbox is not yet durable when the application stops. SQLite WAL NORMAL has a power-loss durability tradeoff (AUD-026), not evidence of an existing corrupt file.

SQLite WAL files should remain local to one host; this report does not recommend a shared network-mounted terminal database. [SQLite WAL deployment constraints](https://www.sqlite.org/wal.html). Physical power cuts, disk-full behavior, long outages and recovery from an actual backup were not executed.

## Security and code quality

Positive controls: renderer contextIsolation=true, nodeIntegration=false and webSecurity=true; controlled external-window opening; image-path containment; parameterized values/allowlisted SQL fields; company resolution; local sessions and main-branch policy; module entitlement checks; upload authentication; isolated import review.

Remaining boundaries:
- Generic IPC wrapper is an error wrapper, not a universal role or sender validator (electron/ipc/ipcHandler.ts:19–27). Electron sandbox is false (main.ts:122–127). Each exposed financial handler needs its own authorization contract; this configuration alone is not proof of arbitrary code execution.
- AUD-002 and017 show that bypassing the renderer can reach insufficient business validation. Allowed SQL columns prevent SQL injection but do not authorize direct balance editing.
- AUD-024 is a legacy company/device trust risk; no cross-tenant access was demonstrated.
- AUD-025 depends on shared upload storage. No live overwrite was attempted.
- Sensitive secrets, customer datasets and production configuration were not copied into reports. Infrastructure TLS, WAF, backups, secret rotation and dependency advisory status were not independently verified.
- Duplicated import/catalogue/mutation paths increase inconsistency risk. Large handlers and differently named unit vocabularies have concrete consequences in the register; no speculative dead-code inventory is presented as a proven runtime defect.
- TypeScript passed. Runtime SQL can still reference nonexistent columns (AUD-009), and static typing cannot prove return/balance rules.

## UX findings and proposed evaluation

Existing scanner, payment keyboard, hold and quantity tests passed. Product full-load latency can make a correct shortcut feel unresponsive. Keyboard-only receiving, supplier form focus order, Enter-to-next behavior, popup burden and physical printer/scanner behavior require an observed UI session.

Source-level priorities: keep search/quantity/total/payment visible; expose a coherent shortcut legend; preserve focus after adding a product; make quantity entry explicit; support bill-number lookup, append validation and reprint from a consistent flow. Paid-bill variant append must first fix AUD-009, and editing old bills must keep immutable revision/audit semantics. These are proposed improvements, not changes implemented in this audit.

Do not claim click counts without observation. Measure a standard employee task set: create product, receive a mixed weighted/package bill, partially pay supplier, return one discounted line, retrieve/reprint/append bill. Record keystrokes, focus escapes, lost form state, duplicate-submit behavior and p50/p95 task time. Use safe fixtures and a virtual printer before hardware acceptance.

## Testing and diagnostics

Existing tests: **406 passed across 36 test files**; root TypeScript check passed. Test runtimes are runner durations, not application performance benchmarks.

| Batch | Files | Tests | Duration |
|---|---:|---:|---:|
| Core unit/UI | 12 | 99 | 10.98 s |
| Purchase/batch/hub integration | 11 | 127 | 20.95 s |
| Sync/catalogue/keyboard unit/UI | 8 | 42 | 11.39 s |
| Import/security/sync/quotation integration | 5 | 138 | 36.25 s |

Executed commands from erp (npm.cmd avoids PowerShell script-policy interference):

```powershell
npm.cmd run test:unit -- electron/lib/purchaseMath.test.ts electron/lib/inventoryUnits.test.ts electron/lib/catalog.test.ts electron/services/inventoryPrecision.test.ts electron/services/supermarketModule.test.ts src/lib/posCatalog.test.ts src/lib/posCatalog.keywords.test.ts src/store/cartStore.test.ts src/components/admin/StockEntryWorkbench.test.tsx src/components/admin/SupplierQuotationModal.test.tsx src/pages/admin/PurchaseOrdersPage.test.tsx src/hooks/useKeyboard.test.tsx
npm.cmd run test:integration -- electron/services/productSku.integration.test.ts electron/services/batchInventory.integration.test.ts electron/services/purchaseEntry.integration.test.ts electron/services/purchaseReceiving.integration.test.ts electron/services/purchaseReturns.integration.test.ts electron/services/inventoryPricing.integration.test.ts electron/services/purchaseImportExport.integration.test.ts electron/services/purchaseBills.integration.test.ts electron/services/appendInvoiceItems.integration.test.ts electron/branchHub/branchHub.integration.test.ts electron/branchHub/billing.integration.test.ts
npm.cmd run test:unit -- electron/services/backendSync.test.ts electron/services/cloudApi.pagination.test.ts electron/services/batchSyncSchema.test.ts electron/services/keywordSync.test.ts src/hooks/usePosCatalog.test.tsx src/components/pos/PaymentModal.keyboard.test.tsx src/pages/pos/POSPage.scanner.test.tsx src/pages/pos/POSPage.holds.test.tsx
npm.cmd run test:integration -- electron/services/importJobs.integration.test.ts electron/__qa__/product-spreadsheet.integration.test.ts electron/__qa__/security-fixes.integration.test.ts electron/__qa__/sync-reliability.integration.test.ts electron/__qa__/supplierQuotation.integration.test.ts
node node_modules/typescript/bin/tsc --noEmit --incremental false
```

Tests inspected here use in-memory or newly created temporary appData databases and mocks for external effects. Fresh fixture migrations printed a credit_ledger backfill-before-table warning; suites passed. Its production upgrade impact was not demonstrated. Vite CJS/router/localStorage environment warnings are not failed assertions.

| Diagnostic | Actual result / boundary |
|---|---|
| D01 stock merge | Real backend sync function, mocked QueryClient; baseline10/cloud8/incoming8 captured write8 instead of6. No MySQL access. |
| D02 barcode | Actual SQLite schema and SKU resolver accepted two distinct-SKU products with identical primary barcode. |
| D03 paid-bill variant append | Actual append service/schema failed “no such column: stock”; transaction left original one line intact. |
| D04 rice | Actual purchase/batch/pricing services produced the quantities/costs shown above. |
| D05 transfer lineage | Executed source-equivalent aggregate transfer SQL plus actual opening-layer service: source aggregate5 but source batch10; destination5 unknown-cost/expiry-null. Not a full UI transfer invocation. |
| D06 customer return | Actual returns:create handler with FK-enabled fixture and mocked session/audit/network: unlinked qty100 @999 refunded99,900 against one net90 line; duplicate linked rows refunded200 for one sold quantity1. No external money movement. |
| D07 performance | In-memory synthetic catalogue/pricing/search and supplier workload; full details and executable harness in performance report. |
| D09 reorder | Actual planRow treated10 expired physical units/min5 as “ok”, recommendation0. |
| D09b reconciliation | Actual reconcileIncomingProduct transformed local5+canonical8 total13 into8 and removed local product. |
| D10 unit alias | Actual POS parser rejected500ml for ltr; purchase conversion returned0.5. |
| D11 FIFO tie | Identical receipt timestamps ordered a-new before z-old, consuming newer-cost units first. |

Diagnostic numbering retains execution labels; D08 was not a separate reported experiment. No missing number represents a claimed result.

Early diagnostic harness attempts failed because of PowerShell glob parsing, loader guards, fixture parameter/FK/schema setup and executable resolution. Corrected isolated runs produced the results above; these setup failures are not product defects. One diagnostic attempt was prevented by an automatic-review usage limit, then completed after continuation. No safety rejection was bypassed.

Not executed: live production DB inspection, full e2e/hardware suite, customer-app live seed suites, deployed MySQL concurrency, real PostgreSQL capacity, five physical tills under load, multi-branch WAN shaping, physical power interruption or one million invoice headers. Branch tests use loopback terminals and a PostgreSQL-compatible test projection; they do not establish deployed five-terminal inventory correctness.

## Missing coverage and business gates

The highest-value missing regressions are equal stock deltas, invented/duplicate/discounted customer returns, transfer expiry/cost lineage, count-to-layer reconciliation, stale variant metadata edits, retry-safe supplier payments and cloud crash-boundary recovery. Existing passing suites do not cover every one of these counterexamples.

Performance instrumentation should separate main-process query time, payload cloning, renderer indexing/rendering, image decoding and physical scanning. See [performance report](PHASE_1_PERFORMANCE_REPORT.md). Implementation order, migration safeguards, test gates and rollback are specified in [fix plan](PHASE_1_FIX_PLAN.md). No implementation is authorized by this audit itself.

