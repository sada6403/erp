# Phase 1 — Recommended Fix Plan

Date: 28 November 2026. **Proposal only.** This audit does not authorize implementation. No fixes, migrations, releases or deployment were performed. Review all four reports and explicitly approve the implementation scope before work begins.

## Required invariants and decisions

1. A business event has a stable identity before submission; replay never creates a second payment, receipt, refund or stock movement.
2. Stock mutation, batch allocation, financial effect, audit entry and durable outbox share an appropriate atomic boundary.
3. A return references an original sold line and can return only its remaining eligible quantity, using its actual net refundable amount.
4. Transfers preserve receipt cost/expiry lineage. Physical counts/corrections have explicit layer reconciliation rather than changing a header alone.
5. Historical allocation costs and issued monetary document values remain immutable; descriptive snapshot/reprint policy is explicit.
6. Tenant, branch, warehouse, actor and terminal ownership are validated at the mutation boundary.
7. Continuous synchronization continues. No mandatory day-end sync is introduced.
8. Aggregate balances reconcile to valid underlying events; unknown legacy cost is disclosed rather than invented.

Business decisions required before dependent implementation: whether offline selling may exceed a shared physical quantity, what availability guarantee is promised, whether advances/landed costs/automatic promotions are required, which historic descriptions must be frozen, and what receipt durability is promised after power loss. A disconnected replica cannot learn another disconnected till's latest sale. Choose an explicit bounded allocation, reservation or accepted-conflict policy.

## Priority map

Severity and priority differ: a high-impact conditional risk can need investigation before a code change. Issue details and exact source evidence are in the [register](PHASE_1_ISSUE_REGISTER.md).

| Priority | Scope | Exit gate |
|---|---|---|
| P0 | Integrity, refunds, payments, identity and authorization contracts | Reproductions corrected, disposable-DB concurrency/reconciliation passes, migration preview approved. |
| P1 | Catalogue performance, sync drain, shared stock authority, durability/storage boundaries | Representative load distributions, failure/recovery and five-till tests pass. |
| P2 | Functional/accounting details, units, FIFO ties, complete history | Correct UI→IPC→DB→sync behavior and historic compatibility demonstrated. |
| P3 | Keyboard workflow and employee usability | Observed keyboard-only task suite and hardware acceptance pass. |
| P4 | Consolidation, observability and capacity | Stable service contracts, actionable diagnostics and recurring regression coverage. |

### P0 tracked findings

| ID | Work item | Complexity |
|---|---|---|
| AUD-001 | Equal concurrent stock deltas are silently lost | L — stock protocol and recovery semantics |
| AUD-002 | Sale-return validation permits invented, duplicate and overvalued refunds | L — return contract, ledgers and regression coverage |
| AUD-003 | Branch transfers move aggregate quantity but lose batch cost and expiry lineage | XL — cross-branch lifecycle and additive migrations |
| AUD-004 | Stock corrections and physical counts do not reconcile batch quantities | L — ledger integration and reconciliation policy |
| AUD-006 | Mutable batch and supplier balance snapshots do not have stock-style merge semantics | XL — ledger ownership and sync compatibility |
| AUD-007 | SKU collision reconciliation deletes one stock balance without proving equivalence | L — identity policy plus dependency repair |
| AUD-008 | Normal checkout drops variant identity and backend variant deduction lacks an availability guard | M — renderer contract and transactional validation |
| AUD-010 | Primary and variant barcode namespaces are not consistently unique | L — cross-writer identity contract and data review |
| AUD-011 | Saving variant metadata can overwrite live stock with a stale form value | L — form contract and stock lifecycle separation |
| AUD-012 | Profit projections use tax-inclusive/unreturned sales against net returned COGS | L — reporting semantics and reconciliation tests |
| AUD-013 | Several committed mutations have a crash window before cloud outbox persistence | L — multiple writer paths and recovery |
| AUD-014 | Supplier-payment retry can record a second payment | M — IPC/API key plus schema constraint |
| AUD-017 | Generic supplier update can overwrite due and credit balances without ledger entries | M — field policy and opening-balance path |
| AUD-024 | Sync authentication does not establish an individual staff or branch actor | M — coordinated validation and compatibility work |

### P1 tracked findings

| ID | Work item | Complexity |
|---|---|---|
| AUD-005 | Five independent offline tills have no common stock reservation authority | XL — product policy and distributed protocol |
| AUD-019 | Catalogue loading performs synchronous per-product pricing queries without pagination | L — query contract and renderer data flow |
| AUD-020 | Multiple refresh paths reload and rebuild the complete catalogue | M — scoped cache/invalidation coordination |
| AUD-021 | Per-record synchronization throttle creates a large backlog floor | L — client/server protocol and capacity tests |
| AUD-025 | Shared upload filename namespace permits overwrite across tenants | M — coordinated validation and compatibility work |
| AUD-026 | Terminal WAL NORMAL does not guarantee power-loss durability of every acknowledged commit | M — coordinated validation and compatibility work |

### P2 tracked findings

| ID | Work item | Complexity |
|---|---|---|
| AUD-009 | Adding a variant to a paid bill references a nonexistent stock column | M — shared variant handling |
| AUD-015 | Editing purchase paid_amount bypasses supplier payment history | L — accounting model compatibility |
| AUD-016 | Supplier creation drops fields collected by the form | S — validated column mapping |
| AUD-018 | Invoice-number edits bypass normalized supplier-duplicate checks | M — shared validation plus additive index review |
| AUD-022 | Supplier reorder advice counts expired stock as usable | M — availability projection and planner queries |
| AUD-023 | Supplier payment history silently stops at 200 entries | M — coordinated validation and compatibility work |
| AUD-027 | FIFO ties use identifier order rather than receipt order | M — coordinated validation and compatibility work |
| AUD-028 | POS quantity parser does not recognize the supported ltr unit alias | M — coordinated validation and compatibility work |

## Dependency order and deliverable batches

### Batch 1 — contain financial/stock contract defects (P0)

Application/domain owner and QA owner jointly specify expected behavior before implementation.

First add regression fixtures for AUD-001,002,007,008,010,011,012,014,017,018. Refund validation and stable supplier payment identity can be delivered independently of catalogue optimization. Preserve authorization and receipt audit identity on failures. Correct report revenue/COGS matching without rewriting historic source transactions.

Define event delta/version semantics before altering AUD-001/006 cloud merging. Include initial snapshots, acknowledged baselines, equal-result distinct events, duplicate delivery, out-of-order delivery and concurrent supplier/batch updates. Run real disposable MySQL transactions; a mocked SQL contract alone is insufficient.

Consolidate stock mutation contracts for receipt, sale, return, damage, transfer, count and correction (AUD-003,004). Each must specify aggregate, layer, movement and valuation consequences. Resolve SKU ownership conflicts without silently adding or discarding quantities; quarantine ambiguous identities for reviewed reconciliation (AUD-007).

Batch 1 tests: invented products, absent line IDs, duplicate lines in one refund, earlier returns, discounts/taxes, mixed-unit quantities, stale variant forms, cross-branch attempts, negative/NaN/Infinity inputs, repeated payment requests and rollback on injected failures.

### Batch 2 — atomic outbox and distributed authority (P0/P1)

Depends on event identity and mutation invariants. Extend the synchronous transactional outbox pattern already used by purchase inventory to affected mutations (AUD-013). Keep processing event payloads immutable; coalesce only safe pending state where dependency/replay rules allow.

Define branch stock authority or explicit offline quantity allocations (AUD-005). The existing hub invoice projection is not a stock reservation service. Do not relabel it as one. Test hub down, LAN partition, cloud down and reconnect independently. Add observability for uncertain stock and conflicts rather than silently accepting inconsistent snapshots.

Version actor/device authorization (AUD-024), preserving a reviewed migration window for legacy clients. Removing legacy exemptions abruptly could lock out working terminals. Verify company/branch scoping and actor role without exposing tenant secrets to renderer or mobile clients.

Batch 2 tests: five same-product sellers; concurrent receiving/sales/returns; local crash at every commit/queue/ack boundary; stale processing recovery; duplicate/out-of-order cloud/hub events; mixed old/new clients; parent purchase dependency retries.

### Batch 3 — measured performance and durability (P1)

Depends on stable pricing/allocation semantics. Replace catalogue per-product pricing queries with set-based/bounded projections; measure equivalent results before and after. Add shared cache/in-flight deduplication and versioned incremental refresh (AUD-019,020). Paginate search/browse as appropriate while retaining fast barcode resolution and offline operation.

Tune sync batch transport/throttling (AUD-021) only after idempotency, dependency order and backpressure are proven. Do not trade a50-minute source-derived delay floor for unlimited parallel mutation races.

Benchmark candidate composite indexes with realistic branch/product/expiry skew and sale/receipt writes. Measure main-thread stall, IPC cloning and renderer work separately. Evaluate FULL durability and local disk costs for AUD-026; do not change durability policy without comparing recovery behavior and receipt acknowledgements.

Scope upload ownership by tenant and authorized immutable object identity (AUD-025). Existing shared filenames need a mapping/compatibility plan; replacing all URLs blindly can break receipts and product images.

### Batch 4 — functional and accounting completion (P2)

Fix paid-bill variant append using the actual stock table/availability contract (AUD-009), payment-header/ledger traceability (AUD-015), supplier form persistence (AUD-016), expiry-aware recommendation (AUD-022), complete paginated payment history (AUD-023), deterministic FIFO tie policy (AUD-027) and unit normalization (AUD-028).

Review business scope opportunities separately: allocated opening balances/advances, invoice due-date ageing, landed-cost freight/additional-charge allocation, wholesale/automatic promotion pricing and historic descriptive snapshots. They need written acceptance examples before adding financial behavior. Existing supplier returns/credits and immutable supermarket allocation costs must be retained.

Additional tests: old-bill reprint after product/supplier edits; tax/return-aware profit; unknown-cost disclosure; mixed discounted/free receipt quantities; expiry today/business-date boundary; l/ltr/ml and kg/g round trips; >200 payments and stable pagination under inserts.

### Batch 5 — cashier and procurement workflows (P3)

Use the existing POS as the starting point. Measure the user's requested single-screen flow on representative resolutions: search, add item, direct quantity edit, total, payment, bill-number retrieval, append and reprint. Keep keyboard focus visible and predictable. Confirm shortcut collisions across search, payment and global handlers.

Perform keyboard-only tasks for products, supplier selection, bulk stock receiving and partial payment. Count actual actions, validate loading/error states, preserve form data on failure and prevent duplicate submits with stable operation IDs. Physical scanner/printer validation follows virtual-printer testing. Screenshot evidence and timed employee tasks are acceptance artifacts; no invented click-count targets.

### Batch 6 — maintainability and capacity (P4)

Consolidate duplicated validation/unit/pricing contracts behind existing services rather than a technology rewrite. Reduce large IPC handlers incrementally with contract tests. Introduce structured request/event IDs, queue-age/conflict metrics, slow query spans and redacted logs.

Measure tenant pool footprint/eviction needs (backend/lib/db.ts), branch PostgreSQL projection lag and recovery, startup work and retained renderer heap. A bounded pool per tenant is not proof of a global safe connection budget. Establish tested backup/restore and repair playbooks, not automatic destructive repair.

## Migration and data review strategy

All future migrations must begin against a disposable restored copy with no live sync endpoints or production credentials.

| Change family | Risk | Safe migration/verification approach |
|---|---|---|
| Barcode/SKU identity | Existing duplicates may make uniqueness constraints fail; same SKU does not prove same stock | Read-only collision report with provenance, reviewed mapping, quarantine conflicts, add constraints only after approved resolution. Never auto-delete balances. |
| Stock event/batch lineage | Old transfers/counts may lack recoverable cost/expiry detail | Preserve originals; add explicit unknown provenance, reviewed corrective events, reconcile counts and valuation. Never invent historical purchase cost. |
| Supplier ledger | Cached due/credit and history may already differ | Compare invoices, returns, payments, opening/adjustment evidence; generate a review-only discrepancy report. Corrections require approved journal events. |
| Payment/receipt idempotency | Existing clients lack stable request keys | Version requests, preserve old identifiers, log compatibility use, enforce progressively with replay tests. |
| Outbox | Re-enqueuing old committed records may duplicate effects | Backfill only with deterministic event IDs and documented server dedupe; dry-run missing-event inventory first. |
| FIFO sequence | Same-time legacy receipts have ambiguous actual order | Keep historical allocations unchanged; establish reviewed deterministic policy for future/unallocated stock. |
| Snapshot fields | Product/supplier descriptions can be mutable | Add nullable snapshot/version fields with known provenance; do not claim reconstructed text is original. |
| Upload namespace | Existing URLs/filenames may be shared | Preserve old resolver during migration, map tenant ownership, copy verified objects and validate references before retirement. |
| Indexes/durability | Locks, disk growth and write latency | Measure on a copy; schedule approved bounded operation; validate free space, startup/migration time and rollback path. |

Do not deploy a schema-only constraint without compatible readers/writers on all terminals and the cloud. SQLite and MySQL schemas must be checked independently; optional branch PostgreSQL is a different projection.

## Rollback and release gates

Before an explicitly approved release, record schema/protocol versions, verified backup/restore evidence, source commit, migration preview and reconciliation baseline. Stage feature flags where dual-compatible behavior is possible. Canary one non-production branch fixture, then a controlled approved deployment.

Rollback must not erase committed financial activity or restore one disconnected replica over newer events. Disable affected new operations, preserve queues/event logs, roll back compatible application behavior and use approved compensating events if required. A binary downgrade is unsafe after incompatible schema/protocol changes; provide a tested forward recovery path.

Release gates:
- Existing406-test baseline remains green; new counterexample tests pass.
- Disposable MySQL and five-file terminal concurrency converge with no unexplained balance difference.
- Stock/batch/return/transfer and supplier ledger invariants pass independently.
- Permission failures leave no business mutation/outbox residue.
- Crash, reconnect and mixed-version tests show no duplicate business effects.
- Performance comparison includes distributions, query counts and correctness, not only faster wall time.
- Keyboard/print tasks pass for required hardware/resolutions.
- Migration/rollback logs contain no secrets and no unreviewed data repair.
- User explicitly approves the concrete implementation and release scope.

## Estimation boundary

Complexities in the register are engineering size/risk estimates, not calendar promises. Financial/event-protocol and stock-authority work is large because it crosses clients, central database, migration and recovery; small form persistence or alias fixes can be isolated after the contracts are agreed. Estimate delivery dates only after the selected scope, deployment topology, data quality and acceptance policy are known.

No code or deployment approval is requested before the user has the complete reports. The next authorized step remains review of this audit.

