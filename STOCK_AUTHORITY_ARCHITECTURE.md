# Stock authority: implementation contract and current gaps

29 November 2026, Asia/Colombo. Development only. This document is a cutover contract, not a claim that the cutover is implemented or certified.

## Observed ownership

Terminal business transactions use individual SQLite databases. The branch hub uses a separate SQLite database with WAL, FULL synchronous commits and immediate write transactions. Its event inbox, stock-delta projection and cloud outbox are atomic within that database. Its stock projection does not validate terminal checkout: `appendEvents` accepts negative deltas without a sale-availability decision. Invoice snapshots are replication records, not reservations.

The optional branch PostgreSQL adapter projects branch billing events. It is not an authoritative inventory allocation ledger. Central synchronization uses MySQL (`backend/lib/db.ts`), despite the older stack description in CLAUDE.md. No database-engine migration is proposed.

Relevant implementation: `electron/database.ts`, `electron/branchHub/{store,server,client,billing,postgres}.ts`, `electron/ipc/{invoices,stocks,branchTransfers,returns,purchases}.ts`, `electron/services/{batchInventory,inventoryOutbox,syncService}.ts`, `backend/lib/sync.ts`.

## Required ownership after an explicit branch cutover

| Operation | Accepting authority | Durable evidence |
|---|---|---|
| Connected checkout and append | Branch hub | Stable operation ID, canonical request fingerprint, sale revision, exact batch allocations, stock version and outbox in one transaction |
| Return or cancellation | Original sale's branch authority | Referenced original allocations, cumulative return limit, compensating movement and financial posting |
| Goods receipt | Receiving branch authority | Unique receipt operation, immutable origin identity and receipt sequence, known/unknown cost marker, batch identity |
| Transfer dispatch | Source branch authority | Allocations moved into identified transit ownership |
| Transfer receipt/damage | Destination authority with source dispatch identity | Unique receipt operation, quantity conservation, preserved source cost/expiry and unreceived transit remainder |
| Count or correction | Owning branch authority | Observed version, explicit batch choice and reason; stale count rejected rather than overwriting intervening movements |
| Supplier profile | Versioned central profile owner | Expected revision, tombstone/deactivation and conflict response |
| Supplier/customer balance | Financial transaction owner | Immutable payment/invoice/credit events with unique posting IDs; balance is a projection |
| Central stock display | Projection of accepted branch events | Contiguous per-origin cursors, durable event receipts and reconciliation totals |

An operation's terminal/device identity is not its business identity. The same operation ID cannot be replayed with different content or reassigned to another device. Receive-side deduplication must outlive local queue acknowledgements.

## Connected checkout and acknowledgement loss

1. Terminal commits a pending sale intent and durable submission outbox, retaining the operation ID across retries and application restart.
2. Hub validates enrolled device, actor, branch, price revision and policy. In a single immediate transaction, it combines duplicate product/variant lines, checks stock, selects eligible FIFO/FEFO batches, allocates quantity, records immutable price/cost snapshots and commits sale plus event/outbox.
3. Hub returns its committed receipt, including allocations and version. A repeated identical operation returns the original receipt; changed payload is a conflict.
4. Terminal transaction installs the accepted receipt, financial records and print job, then acknowledges its submission outbox. A lost response leaves the intent pending; it never creates a fresh sale ID.
5. A crash between hub acceptance and terminal installation is recovered by querying/replaying the original operation. It must not release accepted inventory or discard the sale.

Until checkout, append, return and cancellation participate in this protocol, the existing hub cannot be described as stock authority. Adding an isolated guarded stock endpoint would not resolve AUD-005.

## Partitions and offline budgets

Internet/VPS failure with working LAN leaves branch authority available. Central replication queues continuously; cashier acknowledgement does not wait for the VPS.

For hub/LAN failure, the safe default is to stop stock-affecting completion while retaining the cart and pending intent. Offline billing requires a previously committed terminal budget: granting that budget removes those units from the hub's connected-sale pool. Spending it is a local atomic budget decrement plus stable sale/outbox commit. The hub cannot reclaim a disconnected budget by timeout alone, because accepted offline sales may not yet have arrived. Explicit reconciliation or a fenced device recovery is required.

Offline credit defaults to disabled unless a separately reserved credit budget exists. Operators must see authority unavailable, pending submissions and unresolved conflicts. Fully disconnected terminals cannot share strict real-time stock availability.

## Compatibility, migration and rollback

Use additive protocol/table changes and explicit per-branch activation. Existing legacy snapshots remain on the legacy path until the branch is reconciled and all stock writers are fenced. Do not apply both a legacy baseline delta and its corresponding authoritative event.

Opening stock requires a consistent aggregate/batch baseline and recorded origin cursors. Unknown legacy cost stays unknown; old UUID/timestamp ties cannot establish true historical receipt order. New receipts receive an immutable origin sequence without rewriting prior sale allocations.

Batch quantities become projections of receipts, sales, returns, transfers and adjustments. Newer movements cannot be replaced by absolute snapshots. Preserve immutable batch identity and source cost/expiry; reject or quarantine conflicting metadata rather than silently merging it. Supplier balances likewise cannot be accepted from generic profile snapshots.

Rollback before activation can restore reviewed source from `.phase2/checkpoint-scoped-20261129/manifest.json`. HEAD was `c9290cf972d26c9537dae70dd7fe8d873f629865`; the checkpoint includes the existing remediation and activation work. The earlier incomplete `.phase2/checkpoint-final-remediation` copy is not the rollback manifest. No customer database backup or migration was performed.

After authoritative sales exist, binary rollback alone is unsafe. Preserve accepted operations, budgets, allocations, tombstones, outboxes and receipts; fence writers and replay compatible projections or use explicit compensating events. Never restore an older terminal database over accepted hub history.

## Verification gate

Required isolated coverage: five clients sell 10 each from 100 (50 left and five recorded sales); final-unit contention; LAN operation without internet; budget exhaustion and reconnect; duplicate/mismatched replay; reordered events; hub restart and lost acknowledgements; queue failure rollback; batch valuation/expiry conservation; supplier concurrent updates and duplicate payment prevention.

The production checkout-to-hub scenarios have not yet been executed. The older five-terminal invoice replication tests do not certify them. No physical power-loss, printer or production migration validation has been performed. Release remains NOT READY.

## Implemented allocation core, not yet connected to checkout

`electron/branchHub/stockAuthority.ts` now provides an isolated additive hub ledger. Reviewed opening batches are fingerprinted and cannot be overwritten with another opening snapshot. Positive quantities use integer millionths. An immediate SQLite transaction combines duplicate demand, allocates eligible FEFO/FIFO batches using a persistent receipt sequence, deducts remaining quantities, saves an operation/terminal fingerprint and original receipt, and commits a contiguous event plus durable outbox record. Failed stock validation or outbox insertion rolls all of these back. Original batch cost, expiry, supplier and purchase metadata are retained; unknown cost remains null.

The class is not instantiated by the existing hub server, and is not called by POS checkout. Its invoice payload is recorded evidence, not an independently authorized/priced financial posting. It does not yet implement enrollment, offline budgets, receipt/transfer/return/count events, terminal pending-intent installation or a central delivery worker. Do not enable a cutover on the strength of this class or its tests alone. Existing POS behavior continues through the legacy path.

Ten isolated tests pass, including five terminal identities selling from 100, final-unit contenders, reordered operations, fingerprint replay, FEFO/source metadata, unknown cost, outbox failure and forced process termination before/after commit. These service tests do not substitute for five separate POS terminal databases and authenticated production LAN submission. See [MULTI_TERMINAL_TEST_REPORT.md](MULTI_TERMINAL_TEST_REPORT.md) and [OFFLINE_RECOVERY_TEST_REPORT.md](OFFLINE_RECOVERY_TEST_REPORT.md).

These new authority tables are local to the separate hub SQLite database and are created only when the class is explicitly constructed. They are not terminal/cloud snapshot tables and have no automatic MySQL/PostgreSQL schema migration. No runtime enrollment or activation path currently constructs them. Before any future activation, add a verified baseline/compatibility gate and the event delivery protocol; do not add these tables to generic mutable snapshot synchronization.

## Next transport increment: compatibility contract before implementation

The next increment adds an explicitly opt-in protocol2 hub transport and a terminal-side durable intent queue. Existing hub configuration remains protocol1 by default. Merely setting protocol2 does not import or infer opening stock: without a separately reviewed opening, submissions fail closed. No terminal route may seed/reseed inventory. Removing the old five-entry credential-map cap supports additional configured identities but is not a device-enrollment/authorization UI.

The terminal queue will keep pending, accepted, installed and conflict records in its own billing SQLite file, with immutable branch/terminal identity. It must save acceptance before attempting a synchronous local installation transaction. Failed installation retains the accepted receipt; lost acknowledgement retains the original pending ID. Network failure does not authorize offline stock spend; the initial offline budget is zero. No queue row is silently deleted or treated as synchronized on a send attempt.

Protocol2 endpoints/queue alone do not fence legacy POS checkout, validate all financial prices/promotions/credit or deliver central events. They therefore remain development-stage until production checkout, append/reversal/transfer/count flows, reconciliation and policy gates participate. Do not turn on this mode for a customer branch based only on the transport tests. An enabled protocol2 ledger must never be rolled back to legacy stock snapshots after it has accepted operations.
