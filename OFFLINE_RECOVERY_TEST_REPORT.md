# Offline and crash recovery — development checkpoint

29 November 2026, Asia/Colombo. All executed databases are disposable fixtures.

The branch authority core suite passed 10 tests, including two actual child-process termination cases. The child runs the actual TypeScript allocation service using the installed TypeScript compiler and Electron-compatible SQLite driver. A deterministic barrier pauses the process inside the transaction before its outbox insert, or immediately after the accepted transaction commits. The parent terminates only that spawned fixture process, then reopens the fixture database.

| Interruption | Observed recovery |
|---|---|
| Before commit | Stock remains 10; no accepted event; SQLite integrity check is ok. Retrying the original ID accepts once and leaves 8. |
| After commit | Stock remains 8; exactly one accepted event survives; integrity check is ok. Replaying the original ID returns the receipt without another deduction. |

These are simulated application/process crashes. They do not test physical power loss, storage firmware, OS failure, disk-full behavior, network failure or printer hardware.

Normal checkout also has four receipt-service tests and two actual invoice-handler tests for lost-response replay, changed payload/owner rejection and full rollback when receipt persistence fails. The complete 76-test security file and receipt tests passed together (80 tests). PaymentModal keeps a stable request ID while mounted. A durable pre-submission intent and restart/resume workflow are still required; closing/reopening a modal or restarting the application must not be described as covered by the current receipt mechanism.

Not yet implemented/verified: configured offline stock budgets, budget reclaim fencing, offline credit limits, five independent terminal queues, LAN/VPS failure injection, supplier/batch ledger convergence, durable print jobs and printer retry. The architecture document defines the required policy; there is no claim that fully disconnected terminals have strict shared stock consistency.

Reproduce: `npm.cmd run test:integration -- electron/branchHub/stockAuthority.integration.test.ts electron/services/saleSubmission.integration.test.ts electron/__qa__/security-fixes.integration.test.ts`.
