# Phase 1 Rollback and Recovery Plan

29 November 2026 (Asia/Colombo). Plan only; no rollback or production operation has been performed.

## Saved baseline

- Source branch/commit: feature/release-2.10 /8178767111e8fcad1802c04585bc16f5b8865055.
Final observed HEAD is c9290cf972d26c9537dae70dd7fe8d873f629865. During this task a separate activation hotfix commit advanced HEAD from the recorded baseline and changed 4 files. This remediation issued no Git commit/push/reset and preserved those changes. The remediation file inventory excludes clean externally committed files.
- Do not restore checkpoint copies of these independently changed files: electron/ipc/activation.ts, src/pages/ActivationPage.tsx, src/pages/SetupWizardPage.tsx, src/pages/pos/POSPage.scanner.test.tsx. Use only the task-owned remediation inventory when reviewing source rollback.
- File checkpoint: [.remediation/checkpoint-20261128/manifest.json](.remediation/checkpoint-20261128/manifest.json). Original753 source/config/schema files and audit documents were copied without Git resets or staging user changes.
- Original Git status: [.remediation/checkpoint-20261128/git-status.txt](.remediation/checkpoint-20261128/git-status.txt). Pre-existing temporary-file deletions are unrelated and must remain untouched.
- Current changed/new source hashes: [.remediation/modified-files.json](.remediation/modified-files.json). New regression/helper files are not present in the original checkpoint.
- Checkpoint contains source schemas, not customer data backups. No customer database was opened or modified in this task.

## Local source rollback before business use

1. Preserve the current source changes, logs and new helper/tests in a separate verified local copy before replacing anything.
2. Compare the current hash inventory with the checkpoint manifest. Restore only explicitly reviewed application files from the checkpoint; do not reset the repository or remove unrelated untracked/user files.
3. New helpers become unused when their importing source files are restored. Do not recursively delete directories; remove only a reviewed list of task-owned files if needed after preserving them.
4. Compile and validate the chosen rollback source in a disposable environment. New regression tests may correctly fail against the original defects; do not weaken them to describe the old code as fixed.
5. Keep all original audit and remediation records. Do not reuse a compiled/new installer with old source assumptions.

## Data and protocol compatibility

No new business table/column or engine migration was added. New request IDs remain within existing central CHAR(36) fields; local IDs are canonicalized to avoid case-dependent identity disagreement. Existing read contracts are preserved, with additional optional payment-history cursors and product-page metadata.
The stronger WAL FULL setting is a connection/fresh-schema durability policy, not a financial data rewrite. Retain the stronger durability setting where possible; reverting it lowers the acknowledgement guarantee and should not be treated as a routine data-recovery fix.
New quarantine records must not be bypassed by restoring the old destructive product reconciliation logic. Preserve conflicting products, balances, history and pending event payloads for reviewed resolution.
## If local test data or a future approved candidate has processed transactions

Do not overwrite a database with an older file or restore one terminal replica over newer events. Preserve the complete current database and WAL/SHM state using a consistent backup method appropriate to the stopped/test system, retain outbox/event receipts and record the last acknowledged IDs.
Disable affected operations and investigate the specific transaction/outbox boundary. Re-deliver existing event IDs where safe; do not create fresh financial identities for a retry. Use approved compensating journal/movement events for corrections instead of editing historical invoice, batch cost or payment rows.
The checkpoint does not authorize a production restore. Any future customer-data recovery requires a verified backup, the latest accepted events, a reviewed reconciliation report and separate operational approval.
## Rollback verification

- PRAGMA integrity_check and foreign_key_check on an isolated consistent copy.
- Compare invoice/payment/return IDs and totals, stock aggregates, batch quantities/cost/expiry lineage and supplier ledger balances before/after.
- Confirm no unsent queue rows or quarantined identity conflicts were discarded.
- Test stable operation replay, barcode/variant behavior, type/build checks and the original audited regression set.
- Verify continuous sync resumes under a compatible protocol without automatic duplicate payments, stock additions or mandatory day-end processing.

## Recovery blockers

| ID | Why it remains blocked |
|---|---|
| AUD-003 | Requires a versioned transfer-allocation ledger across dispatch, in-transit, partial/damaged receipt and cancellation, for both transfer implementations. Aggregate-only historical rows cannot supply source cost/expiry lineage. No automatic cost reconstruction or stock repair was attempted. |
| AUD-004 | Count/correction payloads do not identify the lost/added batch or cost. A reviewed batch-adjustment workflow, warehouse policy and stale-count protocol are needed before replacing aggregate quantities. Choosing arbitrary layers would invent shrinkage valuation. |
| AUD-005 | Independent offline replicas cannot enforce a shared physical-stock budget. The hub currently replicates invoices/events; it has no stock reservation endpoint. A branch authority/offline allocation policy and split-brain recovery contract are required. |
| AUD-006 | Generic batch and supplier snapshots require immutable ledger/event ownership, versioned merge semantics and a reviewed opening baseline. Adding snapshot quantities together would double-count shared stock or debt. No production reconciliation input was accessed. |
| AUD-021 | The shared backend sync limiter is 600 requests/minute. Removing the 300ms delay or parallelizing five tills can exceed that budget and reorder dependent writes. A bounded bulk transport/backpressure protocol must be designed with AUD-001/005/006; the current throttle is unchanged. |
| AUD-024 | Company-key replication intentionally exempts legacy clients without device identity. Enforcing staff/branch actor credentials requires a versioned enrolled-device/actor contract and legacy migration policy; silently rejecting existing clients would interrupt continuous sync. |
| AUD-027 | Same-second legacy receipts contain no recoverable true ordering. A persistent origin receipt sequence must be specified and synchronized consistently across terminal/cloud writers with a reviewed legacy tie policy. Historical allocations were not rewritten. |

These missing contracts are why this checkpoint is not release ready; a binary/source rollback alone cannot reconstruct absent historical batch attribution or a shared offline stock authority.
