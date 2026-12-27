# Phase 1 Release Readiness

29 November 2026 (Asia/Colombo). **NOT RELEASE READY. Production deployment/release is not authorized.**

## Locally verified

- 463 tests pass across 42 files; the original406 remain passing.
- Root/backend type checks, Electron local compilation and web build pass. Final main-process request-ID compatibility refinement has additional targeted verification.
- Source checkpoint, changed-file hashes, regression logs and reproducible synthetic benchmarks are saved.
- This remediation did not change version2.11.6 or the update feed, issue any remote operation, or publish an installer.

Final observed HEAD is c9290cf972d26c9537dae70dd7fe8d873f629865. During this task a separate activation hotfix commit advanced HEAD from the recorded baseline and changed 4 files. This remediation issued no Git commit/push/reset and preserved those changes. The remediation file inventory excludes clean externally committed files.

## Finding status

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

## Blocking contracts

| ID | Why it remains blocked |
|---|---|
| AUD-003 | Requires a versioned transfer-allocation ledger across dispatch, in-transit, partial/damaged receipt and cancellation, for both transfer implementations. Aggregate-only historical rows cannot supply source cost/expiry lineage. No automatic cost reconstruction or stock repair was attempted. |
| AUD-004 | Count/correction payloads do not identify the lost/added batch or cost. A reviewed batch-adjustment workflow, warehouse policy and stale-count protocol are needed before replacing aggregate quantities. Choosing arbitrary layers would invent shrinkage valuation. |
| AUD-005 | Independent offline replicas cannot enforce a shared physical-stock budget. The hub currently replicates invoices/events; it has no stock reservation endpoint. A branch authority/offline allocation policy and split-brain recovery contract are required. |
| AUD-006 | Generic batch and supplier snapshots require immutable ledger/event ownership, versioned merge semantics and a reviewed opening baseline. Adding snapshot quantities together would double-count shared stock or debt. No production reconciliation input was accessed. |
| AUD-021 | The shared backend sync limiter is 600 requests/minute. Removing the 300ms delay or parallelizing five tills can exceed that budget and reorder dependent writes. A bounded bulk transport/backpressure protocol must be designed with AUD-001/005/006; the current throttle is unchanged. |
| AUD-024 | Company-key replication intentionally exempts legacy clients without device identity. Enforcing staff/branch actor credentials requires a versioned enrolled-device/actor contract and legacy migration policy; silently rejecting existing clients would interrupt continuous sync. |
| AUD-027 | Same-second legacy receipts contain no recoverable true ordering. A persistent origin receipt sequence must be specified and synchronized consistently across terminal/cloud writers with a reviewed legacy tie policy. Historical allocations were not rewritten. |

## Remaining partial gates

- AUD-001: Distinct baseline-bearing equal stock/damage events now apply their deltas. Stateful SQL-contract tests cover two/five independent offline events, reversed delivery and receipt replay; real MySQL locking and overlapping legacy/same-terminal snapshots remain unverified.
- AUD-002: Original sold-line identity, cumulative quantities, net discounted/taxed refund, transaction-local validation, variant restoration/cancellation and new-client replay keys are implemented. Legacy clients without operation keys and full credit-note/exchange financial integration remain outside verification.
- AUD-008: Payment payload preserves variant ID/title; normal checkout and append share active-product/variant and guarded branch availability logic. Renderer and shared append regressions pass; a complete physical/multi-terminal variant checkout matrix remains unverified.
- AUD-010: Primary/variant CRUD and additional-barcode writes validate ownership. Existing collisions, all import/cloud writers and the policy allowing one product's barcode to equal another product's SKU are not fully reconciled. No customer records were merged.
- AUD-012: Actual affected handler is reports:advancedSummary (the audit's context label reports:transactions was imprecise). Tax-exclusive revenue net of accepted returns now agrees with net COGS in summary/product/period views; missing batch costs yield unknown profit. Non-batch historical cost snapshots cannot be reconstructed and remain explicitly estimated. Cancelled/quotation bills are excluded from COGS eligibility; non-batch estimates use unreturned quantity rather than the original gross quantity.
- AUD-013: Normal invoice creation, product create/update, append, return and return-cancel now persist replication intent within the business transaction. Queue-failure rollback is verified for normal/create/append/return cases. Other legacy mutation/reversal/delete paths and physical crash boundaries need further coverage.
- AUD-014: The new supplier-payment UI supplies a stable canonical request key; replay returns the persisted payment result and mismatched reuse is rejected. Keys fit the existing central CHAR(36) IDs. Legacy callers without a key remain compatible and cannot receive the same retry guarantee.
- AUD-019: Pricing projection uses bounded read-only chunk queries and admin products use 100-row server pages, search/debounce and stale-response guards. Full POS catalogue/index payloads remain large; initial usable UI, IPC and physical scanner timing targets are not certified.
- AUD-020: Admin page no longer fetches a full product list for masters or duplicates a forced product load; actual renderer request-budget test passes. POS grid and usePosCatalog still maintain separate full-catalogue refresh paths.
- AUD-022: Confirmed expiry omission is corrected using saleable batch quantity plus unlayered legacy stock. Pending PO behavior is retained. Cross-authority app reservations and a shared branch stock budget remain unverified.
- AUD-025: Uploads now ignore caller filenames, use tenant-hashed UUID object names and exclusive writes, and bound body reads with MIME-signature checks. Helper tests and backend type checking pass; a deployed HTTP/storage compatibility campaign was not performed.

## Mandatory acceptance before a later release proposal

1. Define and implement branch stock authority/offline allocations and batch/supplier event ownership, including mixed client versions and app reservations.
2. Provide transfer/count batch attribution and a reviewed reconciliation policy; never invent historical cost or discard stock because SKU matches.
3. Run disposable real MySQL concurrency/replay/rollback tests and five separate terminal files against the actual branch authority, then test partitions/recovery.
4. Complete import/cloud code-ownership validation and legacy operation-ID/device compatibility. Resolve existing collisions through reviewed evidence.
5. Finish physical crash/restore, backup validation, printer/scanner and keyboard-only acceptance on reference hardware.
6. Measure actual first usable product screen, IPC-to-cart barcode p95, search p95 excluding debounce, scrolling and import responsiveness. Internal algorithm timings alone are insufficient.
7. Preserve continuous synchronization, validate parent dependencies/rate backpressure and compare immutable events to materialized stock/financial balances.
8. Review the concrete candidate and obtain separate explicit release/deployment approval. Existing local implementation approval is not release approval.

No readiness gate is waived merely because the existing test suite is green. There is no production migration or installer artifact to approve in this checkpoint.

## Final-remediation continuation — 29 November 2026

**Still NOT READY.** Bounded renderer catalogue access, explicit branch/damaged-stock lookups, normal checkout retry receipts and an isolated authoritative allocation core have been added. The allocation core is not wired into POS checkout or the hub HTTP server. Ten isolated allocation/crash tests do not establish five deployed terminals, and the current production path still uses legacy local checkout/replication.

The required architecture cutover, durable pending-intent recovery, offline stock/credit budgets, supplier financial event ownership, stale batch/supplier snapshot prevention, transfer/count integration, device authorization migration and central authority-event delivery remain unresolved. The supplier/batch consistency gates must remain closed. No finding is promoted to fully fixed merely because the new service tests pass.

The actual offscreen Electron diagnostic campaign at 10k/50k/100k did not certify the 50ms barcode, 200ms excluding-debounce search or one-second cold readiness targets. See [the performance report](POS_END_TO_END_PERFORMANCE_REPORT.md), [stock authority contract](STOCK_AUTHORITY_ARCHITECTURE.md), [multi-terminal coverage](MULTI_TERMINAL_TEST_REPORT.md) and [recovery evidence](OFFLINE_RECOVERY_TEST_REPORT.md). Simulated process termination is not physical power-loss validation.

No release version, production update feed, installer, deployment or customer database migration was changed. This continuation does not authorize any of those actions, and no major UI redesign was started.
