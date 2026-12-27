# Phase 1 Performance — Before and After

29 November 2026 (Asia/Colombo). Synthetic local fixtures only. No installed company database or live endpoint was used.

## Result and limits

Batched pricing substantially reduces synchronous catalogue load work. Admin browsing now requests bounded100-row pages. The full POS catalogue and renderer index are still loaded separately, so end-to-end initial usability, smooth scrolling and physical scanner/billing responsiveness are not certified.
The original audit reported25,020.02ms for its50k sample. The fresh paired measurements below use the same datasets/hardware/harness for the legacy versus optimized pricing path. They are the valid comparator for this remediation; do not subtract the old25-second audit sample from a new timing collected under different process load.

## Reference environment

- CPU: AMD Ryzen 7 7730U with Radeon Graphics.
- OS/runtime: win32, Electron Node 20.18.3; measured SQLite runtime3.53.1 and existing better-sqlite3 installation.
- Reported system RAM: 14GiB (rounded).
- Runs execute sequentially with deterministic synthetic rows, in-memory SQLite and fixture-only ANALYZE. Each scale has one measured catalogue-load sample per path; no p95 catalogue-load claim is made.
- The harness uses actual getSellingLayers for the legacy path and actual catalogueSellingLayers for the optimized path. It reproduces relevant list SQL, not the entire products IPC handler or renderer.
- IPC serialization/cloning, DOM rendering, image decode, physical disk/WAN traffic and user interaction are excluded.

## Paired catalogue measurements

| Products | Batches | Legacy list/pricing ms | Batched list/pricing ms | Speed ratio | Prepare calls before → after | Payload bytes |
|---:|---:|---:|---:|---:|---|---:|
| 10000 | 20000 | 8930.49 | 631.49 | 14.14x | 50001 → 51 | 4965571 |
| 50000 | 100000 | 40829.59 | 3965.91 | 10.30x | 250001 → 251 | 24961171 |
| 100000 | 200000 | 77139.88 | 7950.39 | 9.70x | 500001 → 501 | 49955671 |

The new projection uses two queries per400-product chunk plus the outer list:51,251 and501 prepare calls at these scales. It returns the same serialized fixture payload as the old decorator, while avoiding read-side opening-layer writes. Correctness tests separately cover batch/latest/weighted modes, FEFO/expiry and unknown costs.
Payload size is unchanged for a full catalogue. Admin pagination bounds rows sent per page, but that is not a measured reduction of the full POS payload. No retained stock/price cache was introduced.

## Payload equivalence

| Products | Before/after SHA-256 (identical) |
|---:|---|
| 10000 | f46f9d6edc83b54d438c9a8c753f5fbeafa407c7f721615ce26a9ca527a36e3a |
| 50000 | 35233aedc3efaa1566ea36bcb4d525d5b143d7d183b01783e4d0a4d1ca16460a |
| 100000 | e5910a44378ad9896344796ae260c843649796e0e1f066762ee18e864a0278ae |

Identical hashes prove equality for these fixture rows/order only; they do not replace the separate pricing/branch/expiry regression suite or live-data reconciliation.

## Renderer-side indexing and internal lookup/search

| Products | Index build ms before → after | Exact lookup p95 ms before → after | Search p95 ms before → after | Process RSS MB before → after |
|---:|---|---|---|---|
| 10000 | 349.15 → 345.16 | 0.002000 → 0.002200 | 0.117700 → 0.102300 | 112 → 112 |
| 50000 | 1951.42 → 1772.82 | 0.002300 → 0.002600 | 0.121900 → 0.115600 | 274 → 341 |
| 100000 | 3528.03 → 3487.66 | 0.002500 → 0.002200 | 0.067500 → 0.093300 | 606 → 736 |

Lookup p95 samples10,000 calls and search p95 samples100 calls after the in-memory index exists. These are microbenchmarks of actual PosCatalog methods, including instrumentation overhead. They exclude barcode hardware, IPC, cart rendering, debounce and cold readiness. They must not be advertised as a measured scanner-to-cart p95.
Index construction remains significant at50k/100k and was not optimized by this patch. RSS is the whole diagnostic process including compiler, fixtures, prior scale allocations and the million-line workload; the higher after value is not isolated catalogue memory or proof of a leak. It is a reason to finish bounded/incremental POS loading, not a claim of reduced memory.

## Query-plan evidence

Before fixture ANALYZE, the representative layer query selected idx_batches_branch and a temporary B-tree for ORDER BY. After fixture ANALYZE it selected idx_batches_product but still sorted. The old per-product flow repeated queries/transactions across the entire catalogue.
The new source uses bounded IN lists and a window/group projection. No production index or ANALYZE/VACUUM was executed. Candidate branch/product/order indexes must still be compared against receipt/sale write costs on realistic distributions.

## Secondary fixture measurements

The50k fixture also contains100,000 invoice headers,1,000,000 invoice_items lines and1,000 suppliers. This is not one million complete invoices.
| Probe | Legacy-path run ms | Optimized-path run ms |
|---|---:|---:|
| One supplier recommendation,50 mapped products | 76.48 | 86.00 |
| Listing1,000 suppliers | 2.64 | 2.82 |

Both runs use the current expiry-correct planner; these secondary figures are not an isolated before/after benchmark of the planner fix. Single-sample differences do not establish a planner regression or improvement.

## WAL durability cost

Fresh temporary disk databases each committed1,000 one-row transactions. WAL was retained; only synchronous mode varied. Files were closed and only explicitly created fixture files removed.
| Mode | Total1000 commit ms | p50 ms | p95 ms | Max ms | Rows |
|---|---:|---:|---:|---:|---:|
| NORMAL | 84.88 | 0.0416 | 0.1725 | 13.4593 | 1000 |
| FULL | 2510.82 | 2.4446 | 3.0381 | 6.0304 | 1000 |

This measures the fsync-policy cost on this reference disk, not a physical power-loss guarantee or complete sale transaction latency. No power interruption, disk-full recovery or backup restore was performed. FULL addresses the configured commit durability tradeoff documented by [SQLite](https://www.sqlite.org/pragma.html#pragma_synchronous); storage/OS correctness still requires acceptance testing.

## Target assessment

| Requested target | Evidence/status |
|---|---|
| Initial product page usable within1s | Admin fetch is bounded and actual renderer request-budget test passes. A production-like cold GUI timing is not measured; target not certified. Full50k/100k catalogue load still exceeds1s. |
| Local barcode lookup p95<50ms | Internal ready-index lookup is well below50ms in fixtures. End-to-end IPC/scanner/cart p95 is not measured. |
| Search p95<200ms excluding debounce | Internal search is below200ms. Actual paged-query/IPC/render p95 is not measured;150ms debounce is explicitly separate. |
| Smooth scrolling at scale | Admin renders one100-row page; no physical frame-rate/interaction campaign was run. POS grid remains a partial finding. |
| Responsive billing during sync | Existing scanner/keyboard/hold/payment tests pass. Sustained five-terminal sync load is not measured. |
| No freeze during bulk imports | Import correctness/rollback tests pass; actual main-thread stall during a large import remains unmeasured. |

## Continuous sync remains a separate bottleneck

AUD-021 is unchanged:300ms per actually sent row imposes a theoretical50-minute sleep floor for10,000 rows. This is source arithmetic, not a network timing. The shared backend limiter is600 requests/minute; blindly removing sleeps or parallelizing five clients can exceed it and reorder dependencies. A bounded bulk-push/backpressure protocol is still required. No mandatory day-end sync was introduced.

## Reproduction and raw evidence

Complete synthetic harness: [.remediation/catalogue-benchmark.cjs](.remediation/catalogue-benchmark.cjs). It guards against live workspace/database imports and uses only throwaway fixtures. Run from erp with existing dependencies:

```powershell
node node_modules/cross-env/src/bin/cross-env.js ELECTRON_RUN_AS_NODE=1 BENCH_VARIANT=before ./node_modules/electron/dist/electron.exe .remediation/catalogue-benchmark.cjs
node node_modules/cross-env/src/bin/cross-env.js ELECTRON_RUN_AS_NODE=1 BENCH_VARIANT=after ./node_modules/electron/dist/electron.exe .remediation/catalogue-benchmark.cjs
node node_modules/cross-env/src/bin/cross-env.js ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe .remediation/durability-benchmark.cjs
```

- [Before raw JSONL](.remediation/logs/catalogue-before.jsonl)
- [After raw JSONL](.remediation/logs/catalogue-after.jsonl)
- [Reference environment](.remediation/logs/benchmark-environment.json)
- [Durability raw results](.remediation/logs/durability.json)

The next measurement campaign should use repeated cold/warm GUI runs, actual IPC spans, representative images, five isolated terminal files and disposable MySQL, plus controlled latency/loss/outage and recovery. See [the original performance plan](PHASE_1_PERFORMANCE_REPORT.md) for dataset and instrumentation boundaries. No unavailable benchmark was represented as passing.

## Final-remediation continuation — 29 November 2026

The full billing renderer master/alias snapshot has now been removed from startup. Browsing is bounded to 60 visible products plus one lookahead; pack units are fetched for only that page and unneeded total/brand queries are omitted. Exact lookup precedes bounded name/keyword search, and scans use local IPC directly. The grid remains mounted across search/scan transitions, with memoized grid/cart and stable props to avoid unrelated renders.

Actual offscreen Electron/React/product-IPC/SQLite diagnostic measurements now exist for 10k/50k/100k products with two batches per product. Warm scan p95 was 343.10/319.50/325.20ms; search including 60ms debounce was 283.90/300.10/454.60ms. Cold POS-component readiness was 2296/1795/1696ms and warm reload 758/766/1102ms. These results do **not** certify the requested targets. The campaign excludes app launch/login, actual sale commit, background sync, physical scanner/printer, real images and production-build/visible-window behavior.

For the same 10k diagnostic fixture, the extra renderer fixes improved the earlier bounded-catalogue warm scan/search p95 from 895.80/1611.90ms to 343.10/283.90ms. This is not a comparison against the original Phase 1 full-catalogue implementation. No unmeasured large-scale original GUI timing is invented. Read [POS_END_TO_END_PERFORMANCE_REPORT.md](POS_END_TO_END_PERFORMANCE_REPORT.md) for sample counts, raw artifacts, exclusions and unsuccessful harness attempts. The historical pricing tables above remain unchanged and apply only to their original measurement boundary.
