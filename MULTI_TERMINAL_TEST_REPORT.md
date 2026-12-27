# Multi-terminal stock verification — development checkpoint

29 November 2026, Asia/Colombo. Status: incomplete; production checkout cutover is not implemented.

Command: `npm.cmd run test:integration -- electron/branchHub/stockAuthority.integration.test.ts`

Result: 10 tests passed. The fixture creates a new temporary hub database with the actual `BranchHubStore` and `BranchStockAuthority`. Five distinct terminal identities submit work to the same single-process allocation service. It is not five independent POS installations and does not test production HTTP authorization, terminal queues or UI completion.

| Requested scenario | Executed evidence | Remaining gate |
|---|---|---|
| A: 100 stock; five sales of 10 | All five service receipts and events retained; remaining 50; five pending outbox rows | Five per-terminal SQLite intents over authenticated LAN |
| B: final units | One of five service contenders accepts the final unit; four reject; accepted sale retained | Production checkout must wait for authority acceptance and recover the accepted receipt |
| C: internet down, LAN up | Allocation core has no WAN dependency | Actual LAN terminals with disabled WAN and central retry worker |
| D: terminal disconnected | Not implemented or verified | Explicit reserved offline budgets, local budget spend, reconnect reconciliation and credit restriction |
| E: duplicate transaction | Same operation returns original receipt after close/reopen without another deduction; changed owner/content rejects | Terminal lost-HTTP-response replay and durable pending intent |
| F: reordered events | Distinct submissions 5,1,4,2,3 retained; authority versions remain contiguous | Remote reorder/dependency/acknowledgement testing and central projection |
| G: restart during sync | Forced process termination before/after core commit passes; see recovery report | VPS restart, remote acknowledgement loss and delivery-worker recovery |

Other passing core assertions cover FEFO, expired stock exclusion, persisted receipt-order ties, source cost/reference preservation, unknown costs, duplicate item demand, incompatible opening rejection and complete rollback when outbox insertion fails.

Existing branch-hub replication tests also passed in the current original regression batch (131 tests across 11 purchase/batch/hub files). Invoice replication is a different contract from stock authority. No finding is marked fixed on the strength of this report. AUD-005/006 remain unresolved.
