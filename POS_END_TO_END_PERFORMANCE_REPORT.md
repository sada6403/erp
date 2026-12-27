# POS end-to-end performance — development checkpoint

29 November 2026, Asia/Colombo. No end-to-end latency target is certified by this checkpoint.

## Implemented access-path changes

Billing's `usePosCatalog` requests no product rows at empty search and no longer calls the full `products.list` endpoint. Typed search first checks an exact local SKU/barcode/variant match, then requests a maximum of 50 name/keyword results after a 60ms debounce; only that bounded result is indexed in the renderer. Keyword match order/hints are returned without downloading the full alias snapshot. Scanner exact lookup calls the local SQLite handler directly and does not wait for name search or a remote API. Explicit branch scope is authorized in the handler. Inactive exact matches are excluded, and damaged stock is deducted from displayed saleable availability.

The grid requests 61 rows, displays 60 and uses the extra row to enable its next-page control. It omits catalogue-wide total/brand metadata. Pack-UOM lookup requests only the current page's IDs (maximum 100 accepted by the new optional handler argument); legacy no-argument consumers remain compatible. Product images use lazy loading and asynchronous decode. Late category/branch/unit responses are discarded. Cashier, company and branch changes fence scanner responses.

The bounded read/request assertions are regression evidence, not timing measurements. Existing Phase 1 10k/50k/100k paired pricing measurements remain historical and cannot be reused as measurements of this new access path.

The grid remains mounted while searching, so completing a scan does not recreate it and reload its page. Grid/cart memoization and stable callbacks/discount-plan arrays avoid unrelated renders. Grid loading no longer steals search focus. A regression confirms two scans request the grid only once and retain search focus.

## Actual Electron renderer/IPC/SQLite diagnostic campaign

The campaign uses a newly created temporary SQLite workspace per scale, the actual POSPage/cart/grid and product IPC handlers, real Electron preload, Chromium rendering, synthetic products and two known-cost batches per product. It seeds before the measured screen load. The existing installed company workspace is never opened. Renderer external networking is blocked; auth/settings/category/hub-status reads are fixed fixture inputs and the sync scheduler is suppressed. No customer credentials are loaded. No sale is committed by this UI harness.

The window paints offscreen at a requested 60 fps, logical 1536×864 (captured PNGs are 1920×1080 under host DPI). Vite development mode and fallback fonts are used. Timings are **diagnostic offscreen measurements, not production desktop/hardware certification**. They include DOM input dispatch, React work, local IPC/SQLite, cart/result observation and two animation frames. Search includes its intentional 60ms debounce. Scans use an Enter suffix and build a cart from one to 30 lines. One first scan and 29 subsequent scan samples are recorded per scale; search has 20 samples. Readiness has one cold-module-window and one warm reload sample, not a p95 distribution, and excludes app launch/login/database initialization/seeding.

| Products / batches | Cold component ready ms | Warm reload ms | First scan ms | Warm scan p95 ms | Search p95 ms incl. debounce | Renderer JS heap MiB |
|---|---:|---:|---:|---:|---:|---:|
| 10,000 / 20,000 | 2,296 | 758 | 243.80 | 343.10 | 283.90 | 21.99 |
| 50,000 / 100,000 | 1,795 | 766 | 338.70 | 319.50 | 300.10 | 20.58 |
| 100,000 / 200,000 | 1,696 | 1,102 | 263.40 | 325.20 | 454.60 | 22.00 |

These results do not meet the barcode target. Search's end-to-end values also cannot certify its excluding-debounce target: subtracting a nominal delay from a p95 is not a measured p95 of the remaining work. Cold readiness is above one second. Warm readiness is below one second at two scales, but that is neither full application startup nor a repeated readiness p95. Similar heap sizes across these runs support bounded renderer inputs only; they do not prove a leak-free process or describe total RSS/GPU memory.

For the same 10k fixture, the earlier bounded-catalogue build before the additional grid/cart render and remount corrections measured warm scan p95 **895.80ms** and search p95 **1,611.90ms**. The subsequent 343.10/283.90ms result is a diagnostic single-run comparison of those extra renderer corrections, **not** the original Phase 1 full-catalogue before/after benchmark. A separate intermediate run overlapped regression testing and is deliberately excluded from comparisons (`ui-memo-concurrent-10000.json`). No other tests/builds ran during the three final timing runs. Source edits also did not occur during those runs.

The first hidden-window attempt stalled and was terminated; offscreen painting and explicit frame/whole-fixture timeouts were then added. This harness correction is not an application startup failure and has no successful latency result. Fixture logs retain that history. Physical scanning, visible-window GPU behavior, real images/offers, large invoice history, sustained sync and actual payment/printing remain acceptance gaps.

Artifacts: `.phase2/logs/ui-{10000,50000,100000}.json` contain raw samples, matching PNGs capture the actual renderer, and `.phase2/logs/ui-before-memo-10000.json` preserves the comparison. The 10k screenshot was inspected. Source: `.phase2/perf-electron.cjs`, `.phase2/perf-renderer.tsx`, `.phase2/perf.html`, `.phase2/run-ui-benchmarks.cjs`. Start loopback Vite on port 4176, compile the current Electron preload into `.phase2/build-electron`, then run `node .phase2/run-ui-benchmarks.cjs 10000 50000 100000` without parallel tests/builds. It creates only fresh `pos-ui-benchmark-*` temporary workspaces and hidden test processes.

## Remaining performance work

SQLite name search still uses LIKE. Keyword-enabled first search can still construct a full main-process index, with invalidation tied to database changes. FTS5, query plans, write-aware cache invalidation and sustained main-process responsiveness remain to be evaluated. New async scanner lookup needs real IPC/UI spans; its intentional burst-end wait must be reported separately and included where the metric is scan-to-cart.

| Requested measurement | Current evidence |
|---|---|
| Cold application startup and login-to-ready | Not measured; component-load samples above are narrower |
| First and warm barcode scan p95 | Actual offscreen UI/IPC measurements above; 50ms target not certified |
| Search p95 excluding debounce | Measured offscreen with debounce above; excluding-debounce p95 and indexed name search remain uncertified |
| Quantity/cart/offer latency | Existing functional tests retained; no recorded UI latency campaign |
| Durable sale completion and next-customer readiness | Retry/atomicity tests pass; complete sale timing not measured |
| Receipt print preparation | No new timing or hardware test |
| ERP initial page usability | Existing bounded page regression retained; no new cold GUI measurement |
| Sync load and renderer memory | No five-terminal sustained UI/memory measurement |

The required repeated cold/warm campaign must use identical before/after environments at 10,000, 50,000 and 100,000 products, real local IPC, representative images and background synchronization. Until those results exist, do not claim the one-second page, 50ms barcode or 200ms search targets are met. See `.phase2/validation-summary.json` for actual correctness/build commands; compile duration is not cashier latency.
