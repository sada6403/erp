# Phase 1 Regression Test Report

29 November 2026 (Asia/Colombo). All executed databases were disposable in-memory or newly created temporary fixtures.

## Results

- Original audited test population: 406 passing tests. Existing assertions were retained.
- Expanded applicable set: 463 passing tests across 42 files, with no failed/skipped assertions in the complete six test batches.
- Root TypeScript check: passed; Electron local compilation: passed; web build: passed; backend TypeScript: passed.
- After the final request-ID length/case refinement, full security/return files passed 87 tests and Electron compilation passed again. These are repeat checks, not additional unique tests to add to 463.
- The final root TypeScript check passed as well. See [.remediation/final-compatibility.json](.remediation/final-compatibility.json).
- The final cancellation/non-batch cost assertions also pass in the complete74-test security file, with root/Electron checks repeated; see [.remediation/final-financial-checks.json](.remediation/final-financial-checks.json).
- Raw results and exact commands are persisted in [.remediation/validation-summary.json](.remediation/validation-summary.json) and .remediation/logs/validation-0.log through validation-9.log.

## Executed command batches

| Index | Command | Exit | Elapsed seconds |
|---|---|---:|---:|
| 0 | npm.cmd run test:unit -- electron/lib/purchaseMath.test.ts electron/lib/inventoryUnits.test.ts electron/lib/catalog.test.ts electron/services/inventoryPrecision.test.ts electron/services/supermarketModule.test.ts src/lib/posCatalog.test.ts src/lib/posCatalog.keywords.test.ts src/store/cartStore.test.ts src/components/admin/StockEntryWorkbench.test.tsx src/components/admin/SupplierQuotationModal.test.tsx src/pages/admin/PurchaseOrdersPage.test.tsx src/hooks/useKeyboard.test.tsx | 0 | 13.70 |
| 1 | npm.cmd run test:integration -- electron/services/productSku.integration.test.ts electron/services/batchInventory.integration.test.ts electron/services/purchaseEntry.integration.test.ts electron/services/purchaseReceiving.integration.test.ts electron/services/purchaseReturns.integration.test.ts electron/services/inventoryPricing.integration.test.ts electron/services/purchaseImportExport.integration.test.ts electron/services/purchaseBills.integration.test.ts electron/services/appendInvoiceItems.integration.test.ts electron/branchHub/branchHub.integration.test.ts electron/branchHub/billing.integration.test.ts | 0 | 25.53 |
| 2 | npm.cmd run test:unit -- electron/services/backendSync.test.ts electron/services/cloudApi.pagination.test.ts electron/services/batchSyncSchema.test.ts electron/services/keywordSync.test.ts src/hooks/usePosCatalog.test.tsx src/components/pos/PaymentModal.keyboard.test.tsx src/pages/pos/POSPage.scanner.test.tsx src/pages/pos/POSPage.holds.test.tsx | 0 | 10.96 |
| 3 | npm.cmd run test:integration -- electron/services/importJobs.integration.test.ts electron/__qa__/product-spreadsheet.integration.test.ts electron/__qa__/security-fixes.integration.test.ts electron/__qa__/sync-reliability.integration.test.ts electron/__qa__/supplierQuotation.integration.test.ts | 0 | 37.78 |
| 4 | npm.cmd run test:unit -- src/lib/posQuantity.test.ts electron/services/uploadStorage.test.ts src/pages/admin/ProductsPage.pagination.test.tsx | 0 | 7.88 |
| 5 | npm.cmd run test:integration -- electron/services/saleReturns.integration.test.ts electron/services/productReconcile.integration.test.ts electron/services/catalogueLayers.integration.test.ts | 0 | 7.04 |
| 6 | node node_modules/typescript/bin/tsc --noEmit --incremental false | 0 | 69.06 |
| 7 | node node_modules/typescript/bin/tsc -p tsconfig.electron.json --outDir .remediation/build-electron | 0 | 16.45 |
| 8 | npm.cmd run build:web | 0 | 1015.31 |
| 9 | node node_modules/typescript/bin/tsc -p backend/tsconfig.json --noEmit --incremental false | 0 | 21.02 |

The web build elapsed time is a compilation measurement, not cashier/UI latency. No electron-builder/package/publish command was run. Root/Electron/backend checks did not execute cloud application requests.
## Before-fix failures and after-fix evidence

| Finding | Observed before | Verified after |
|---|---|---|
| AUD-001 | Four new equal-sale/receipt/decimal/damage cases failed (e.g.8 rather than6). | All23 sync-contract tests pass, including independent reordered offline events and receipt replay. |
| AUD-002 | Nine original-handler cases failed after correcting the audit-log fixture: unlinked/duplicate/spoofed/ineligible returns and gross-versus-net refund. | Sold-line validation, net partial/taxed refunds, replay, variant restoration and queue-failure rollback pass in the13-test return suite. |
| AUD-007 | Real SQLite collision service did not throw and destructively merged stock/history. | Conflict throws; total13 stock and original history/FKs are preserved; same-ID replay passes. |
| AUD-008/009 | Paid-bill variant append raised no such column:stock in three new cases. Renderer dropped variant fields by source trace. | Shared branch stock ledger/rollback regressions and renderer variant payload assertion pass. No claim of a real five-terminal variant test. |
| AUD-010/011 | Actual product IPC accepted duplicate primary barcode and reset stale variant stock8 back to10. | Duplicate is rejected and metadata leaves8 unchanged; complete spreadsheet file passes. |
| AUD-012 | Correct advancedSummary handler returned profit160 instead of30 for a taxed partial return. Cancelled bills also incorrectly retained missing-cost quantity1. Initial wrong-handler fixture was corrected and is not counted as the reproduction. | Summary/product/period profit30, missing-cost null/completeness, cancelled revenue/COGS eligibility and remaining-quantity estimated costs pass. |
| AUD-013 | Rejecting queue trigger still left appended bill/product/normal-sale stock committed. | Trigger failure rolls business records and stock back; return outbox failure also rolls back. |
| AUD-014/016/017 | Lost-response payment retry reduced due twice; created supplier fields were null; profile update allowed balances. | Replay is stable, contact fields persist, calculated balances are rejected. |
| AUD-015/018/022 | Invoice edit changed paid total without journal; case-variant supplier bill accepted; expired stock recommended zero. | Metadata payment change rejected, bill identity edit rejected atomically, expired physical stock triggers replenishment. |
| AUD-023 |201 payments had no continuation cursor after200. | Two pages return201 distinct IDs, including tied dates. |
| AUD-025 | Shared overwrite code was source-confirmed; no hostile live request was sent. | Tenant/object naming, oversize/mismatched signatures and bounded reads pass helper tests; route type-checks. |
| AUD-026 | Fresh database synchronous PRAGMA was1 (NORMAL), including an override in schema.sql. | Both init and schema select2 (FULL), journal remains WAL. Physical crash durability was not experimentally certified. |
| AUD-028 | Six litre-alias cases failed. | All7 conversion/mismatch cases pass. |

Some regression scenarios were added after a source-confirmed fix; a pre-fix runtime failure is claimed only where observed above. Initial harness mistakes (missing audit ip_address, wrong report endpoint, Windows test-filter quoting and happy-dom header behavior) were corrected without weakening product assertions.
An independent activation hotfix commit also changed the scanner suite timeout to15000ms. This task did not edit that file or change its assertions; validation used the preserved resulting worktree. See [.remediation/external-preserved.json](.remediation/external-preserved.json).
## Safety and exclusions

Electron, company workspace, network, shell and external notification boundaries use the inspected test mocks. Fresh migration logs refer to temporary databases only. Benchmark databases are :memory: or newly created temporary files. No test used production endpoints or installed company data.
Known fixture/environment warnings include Vite CJS deprecation, React Router future flags, a localStorage path warning, unconfigured mocked cloud sync and a fresh-fixture credit_ledger backfill-order warning. They did not fail the completed assertions and are not evidence of a customer migration incident.
Initial sandbox runs failed before assertions due to path/config access. An automatic-review usage limit prevented a later command from running; work resumed after the user requested continuation. This was not a safety rejection, and no approval check was bypassed.
Not executed: live app-seeding suites, deployed MySQL concurrency, real PostgreSQL capacity, physical five-till stock reservations, long WAN outage/failure injection, actual power loss, hardware scanning/printing and a fully instrumented GUI performance campaign.
## Test mapping by finding

- AUD-001: [electron/services/backendSync.test.ts](electron/services/backendSync.test.ts).
- AUD-002: [electron/services/saleReturns.integration.test.ts](electron/services/saleReturns.integration.test.ts).
- AUD-003: No remediation regression implemented; architecture/policy blocker remains..
- AUD-004: No remediation regression implemented; architecture/policy blocker remains..
- AUD-005: No remediation regression implemented; architecture/policy blocker remains..
- AUD-006: No remediation regression implemented; architecture/policy blocker remains..
- AUD-007: [electron/services/productReconcile.integration.test.ts](electron/services/productReconcile.integration.test.ts).
- AUD-008: [src/components/pos/PaymentModal.keyboard.test.tsx](src/components/pos/PaymentModal.keyboard.test.tsx), [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts).
- AUD-009: [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts).
- AUD-010: [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).
- AUD-011: [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).
- AUD-012: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).
- AUD-013: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts), [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts), [electron/services/appendInvoiceItems.integration.test.ts](electron/services/appendInvoiceItems.integration.test.ts), [electron/services/saleReturns.integration.test.ts](electron/services/saleReturns.integration.test.ts).
- AUD-014: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).
- AUD-015: [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).
- AUD-016: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).
- AUD-017: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).
- AUD-018: [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).
- AUD-019: [electron/services/catalogueLayers.integration.test.ts](electron/services/catalogueLayers.integration.test.ts), [src/pages/admin/ProductsPage.pagination.test.tsx](src/pages/admin/ProductsPage.pagination.test.tsx).
- AUD-020: [src/pages/admin/ProductsPage.pagination.test.tsx](src/pages/admin/ProductsPage.pagination.test.tsx).
- AUD-021: No remediation regression implemented; architecture/policy blocker remains..
- AUD-022: [electron/__qa__/supplierQuotation.integration.test.ts](electron/__qa__/supplierQuotation.integration.test.ts).
- AUD-023: [electron/__qa__/security-fixes.integration.test.ts](electron/__qa__/security-fixes.integration.test.ts).
- AUD-024: No remediation regression implemented; architecture/policy blocker remains..
- AUD-025: [electron/services/uploadStorage.test.ts](electron/services/uploadStorage.test.ts).
- AUD-026: [electron/__qa__/product-spreadsheet.integration.test.ts](electron/__qa__/product-spreadsheet.integration.test.ts).
- AUD-027: No remediation regression implemented; architecture/policy blocker remains..
- AUD-028: [src/lib/posQuantity.test.ts](src/lib/posQuantity.test.ts).

Passing tests establish the exercised contracts. They do not turn blocked/partial findings into release-ready features.

## Final-remediation continuation — 29 November 2026

The latest applicable six-batch regression run passed **493 tests across 45 files**, including the original 463-test population and 30 additional cases. Existing assertions were retained. The independently committed scanner timeout remains 15000ms; its mock API now implements bounded search and exact lookup, with new assertions rather than weakened earlier ones.

| Batch | Passing files | Passing tests |
|---|---:|---:|
| Original core/math/catalog/cart/admin unit group | 12 | 100 |
| Original purchase/batch/hub integration group | 11 | 131 |
| Sync/catalog-hook/scanner/hold/payment unit group | 8 | 56 |
| Import/product/security/sync/quotation integration group | 5 | 159 |
| Quantity/upload/admin pagination/POS grid unit group | 4 | 13 |
| Returns/reconciliation/layers/submission/authority integration group | 5 | 34 |

Exact commands, exit codes, durations and raw logs are stored by `.phase2/run-validation.cjs` at `.phase2/validation-summary.json` and `.phase2/logs/validation-{0..9}.log`. The subsequent type/build steps must be read from completed records, not inferred from these test totals.

New cases cover: no master request at empty search; no full alias snapshot; exact additional/variant-code binding; preserved keyword projection hints; bounded grid and pack-unit requests; stale category response protection; two scans without grid reload/focus theft; quickly typed name retention; branch authorization and damaged/inactive lookup rules; extra barcode and variant pricing; normal checkout replay without duplicate stock/payment/invoice writes; receipt-failure rollback; and the isolated authority allocation/replay/FEFO/version/outbox/crash invariants.

Before corrections, one scanner Enter/auto-timer case duplicated quantity and one actual damaged-stock exact lookup returned10 rather than7. Both now pass. Authority crash tests terminate only spawned fixture processes at deterministic before/after-commit barriers, then verify integrity and stable replay. They are not physical power-loss or complete terminal recovery tests.

The real Electron UI benchmark also ran successfully at 10k/50k/100k with synthetic temporary databases and blocked external renderer networking. It is separate from the 493 assertion count and does not meet/certify latency targets. One intermediate timing run overlapped tests and is excluded from comparisons. See the [performance](POS_END_TO_END_PERFORMANCE_REPORT.md), [multi-terminal](MULTI_TERMINAL_TEST_REPORT.md) and [recovery](OFFLINE_RECOVERY_TEST_REPORT.md) reports for remaining gaps.

The newly implemented authority class is not called by production checkout/server routes. These tests do not certify five deployed POS terminal databases, supplier/batch convergence, offline budgets, central delivery, hardware printers or real power failures. The new local receipt and authority tables were created only in disposable fixture databases during this task. No production migration/deployment/version change occurred.

Final completed checks for this continuation: root TypeScript passed (65.51s), Electron compilation passed (14.04s), web build passed (27.32s command elapsed; Vite internal25.13s), backend TypeScript passed (13.60s). All10 recorded validation commands exited0. No packaging/publish/deploy command was run. These replace earlier in-progress notes for this source snapshot.
