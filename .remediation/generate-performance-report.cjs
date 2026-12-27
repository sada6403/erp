const fs=require('fs');
const read=file=>fs.readFileSync(file,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
const before=read('.remediation/logs/catalogue-before.jsonl'),after=read('.remediation/logs/catalogue-after.jsonl');
const rows=before.filter(row=>row.probe==='synthetic-product-scale').map(old=>({old,next:after.find(row=>row.products===old.products)}));
if(rows.length!==3||rows.some(row=>!row.next||!Number.isFinite(row.next.lookupP95Ms)))throw Error('Final performance capture incomplete');
if(rows.some(row=>row.old.payloadSha256!==row.next.payloadSha256))throw Error('Pricing payload equivalence failed');
const environment=JSON.parse(fs.readFileSync('.remediation/logs/benchmark-environment.json','utf8'));
const durability=JSON.parse(fs.readFileSync('.remediation/logs/durability.json','utf8'));
const F=String.fromCharCode(96).repeat(3),fmt=(n,d=2)=>Number(n).toFixed(d);
const report=[
'# Phase 1 Performance — Before and After','',
'29 November 2026 (Asia/Colombo). Synthetic local fixtures only. No installed company database or live endpoint was used.','',
'## Result and limits','',
'Batched pricing substantially reduces synchronous catalogue load work. Admin browsing now requests bounded100-row pages. The full POS catalogue and renderer index are still loaded separately, so end-to-end initial usability, smooth scrolling and physical scanner/billing responsiveness are not certified.',
'The original audit reported25,020.02ms for its50k sample. The fresh paired measurements below use the same datasets/hardware/harness for the legacy versus optimized pricing path. They are the valid comparator for this remediation; do not subtract the old25-second audit sample from a new timing collected under different process load.','',
'## Reference environment','',
'- CPU: '+environment.cpu.trim()+'.',
'- OS/runtime: '+environment.platform+', Electron Node '+environment.node+'; measured SQLite runtime3.53.1 and existing better-sqlite3 installation.',
'- Reported system RAM: '+environment.memoryGB+'GiB (rounded).',
'- Runs execute sequentially with deterministic synthetic rows, in-memory SQLite and fixture-only ANALYZE. Each scale has one measured catalogue-load sample per path; no p95 catalogue-load claim is made.',
'- The harness uses actual getSellingLayers for the legacy path and actual catalogueSellingLayers for the optimized path. It reproduces relevant list SQL, not the entire products IPC handler or renderer.',
'- IPC serialization/cloning, DOM rendering, image decode, physical disk/WAN traffic and user interaction are excluded.','',
'## Paired catalogue measurements','',
'| Products | Batches | Legacy list/pricing ms | Batched list/pricing ms | Speed ratio | Prepare calls before → after | Payload bytes |',
'|---:|---:|---:|---:|---:|---|---:|',
...rows.map(({old,next})=>'| '+old.products+' | '+old.batches+' | '+fmt(old.sourceSellingLayersAndListMs)+' | '+fmt(next.sourceSellingLayersAndListMs)+' | '+fmt(old.sourceSellingLayersAndListMs/next.sourceSellingLayersAndListMs)+'x | '+old.prepareCalls+' → '+next.prepareCalls+' | '+next.payloadBytes+' |'),'',
'The new projection uses two queries per400-product chunk plus the outer list:51,251 and501 prepare calls at these scales. It returns the same serialized fixture payload as the old decorator, while avoiding read-side opening-layer writes. Correctness tests separately cover batch/latest/weighted modes, FEFO/expiry and unknown costs.',
'Payload size is unchanged for a full catalogue. Admin pagination bounds rows sent per page, but that is not a measured reduction of the full POS payload. No retained stock/price cache was introduced.','',
'## Payload equivalence','',
'| Products | Before/after SHA-256 (identical) |','|---:|---|',
...rows.map(({old})=>'| '+old.products+' | '+old.payloadSha256+' |'),'',
'Identical hashes prove equality for these fixture rows/order only; they do not replace the separate pricing/branch/expiry regression suite or live-data reconciliation.','',
'## Renderer-side indexing and internal lookup/search','',
'| Products | Index build ms before → after | Exact lookup p95 ms before → after | Search p95 ms before → after | Process RSS MB before → after |',
'|---:|---|---|---|---|',
...rows.map(({old,next})=>'| '+old.products+' | '+fmt(old.catalogIndexMs)+' → '+fmt(next.catalogIndexMs)+' | '+fmt(old.lookupP95Ms,6)+' → '+fmt(next.lookupP95Ms,6)+' | '+fmt(old.searchP95Ms,6)+' → '+fmt(next.searchP95Ms,6)+' | '+old.rssMB+' → '+next.rssMB+' |'),'',
'Lookup p95 samples10,000 calls and search p95 samples100 calls after the in-memory index exists. These are microbenchmarks of actual PosCatalog methods, including instrumentation overhead. They exclude barcode hardware, IPC, cart rendering, debounce and cold readiness. They must not be advertised as a measured scanner-to-cart p95.',
'Index construction remains significant at50k/100k and was not optimized by this patch. RSS is the whole diagnostic process including compiler, fixtures, prior scale allocations and the million-line workload; the higher after value is not isolated catalogue memory or proof of a leak. It is a reason to finish bounded/incremental POS loading, not a claim of reduced memory.','',
'## Query-plan evidence','',
'Before fixture ANALYZE, the representative layer query selected idx_batches_branch and a temporary B-tree for ORDER BY. After fixture ANALYZE it selected idx_batches_product but still sorted. The old per-product flow repeated queries/transactions across the entire catalogue.',
'The new source uses bounded IN lists and a window/group projection. No production index or ANALYZE/VACUUM was executed. Candidate branch/product/order indexes must still be compared against receipt/sale write costs on realistic distributions.','',
'## Secondary fixture measurements','',
'The50k fixture also contains100,000 invoice headers,1,000,000 invoice_items lines and1,000 suppliers. This is not one million complete invoices.',
'| Probe | Legacy-path run ms | Optimized-path run ms |','|---|---:|---:|',
...(()=>{const old=before.find(row=>row.probe==='synthetic-sales-and-suppliers'),next=after.find(row=>row.probe==='synthetic-sales-and-suppliers');return [
'| One supplier recommendation,50 mapped products | '+fmt(old.reorderOneSupplierMs)+' | '+fmt(next.reorderOneSupplierMs)+' |',
'| Listing1,000 suppliers | '+fmt(old.suppliersListMs)+' | '+fmt(next.suppliersListMs)+' |']})(),'',
'Both runs use the current expiry-correct planner; these secondary figures are not an isolated before/after benchmark of the planner fix. Single-sample differences do not establish a planner regression or improvement.','',
'## WAL durability cost','',
'Fresh temporary disk databases each committed1,000 one-row transactions. WAL was retained; only synchronous mode varied. Files were closed and only explicitly created fixture files removed.',
'| Mode | Total1000 commit ms | p50 ms | p95 ms | Max ms | Rows |','|---|---:|---:|---:|---:|---:|',
...durability.map(row=>'| '+row.mode+' | '+fmt(row.totalMs)+' | '+fmt(row.p50Ms,4)+' | '+fmt(row.p95Ms,4)+' | '+fmt(row.maxMs,4)+' | '+row.rowCount+' |'),'',
'This measures the fsync-policy cost on this reference disk, not a physical power-loss guarantee or complete sale transaction latency. No power interruption, disk-full recovery or backup restore was performed. FULL addresses the configured commit durability tradeoff documented by [SQLite](https://www.sqlite.org/pragma.html#pragma_synchronous); storage/OS correctness still requires acceptance testing.','',
'## Target assessment','',
'| Requested target | Evidence/status |','|---|---|',
'| Initial product page usable within1s | Admin fetch is bounded and actual renderer request-budget test passes. A production-like cold GUI timing is not measured; target not certified. Full50k/100k catalogue load still exceeds1s. |',
'| Local barcode lookup p95<50ms | Internal ready-index lookup is well below50ms in fixtures. End-to-end IPC/scanner/cart p95 is not measured. |',
'| Search p95<200ms excluding debounce | Internal search is below200ms. Actual paged-query/IPC/render p95 is not measured;150ms debounce is explicitly separate. |',
'| Smooth scrolling at scale | Admin renders one100-row page; no physical frame-rate/interaction campaign was run. POS grid remains a partial finding. |',
'| Responsive billing during sync | Existing scanner/keyboard/hold/payment tests pass. Sustained five-terminal sync load is not measured. |',
'| No freeze during bulk imports | Import correctness/rollback tests pass; actual main-thread stall during a large import remains unmeasured. |','',
'## Continuous sync remains a separate bottleneck','',
'AUD-021 is unchanged:300ms per actually sent row imposes a theoretical50-minute sleep floor for10,000 rows. This is source arithmetic, not a network timing. The shared backend limiter is600 requests/minute; blindly removing sleeps or parallelizing five clients can exceed it and reorder dependencies. A bounded bulk-push/backpressure protocol is still required. No mandatory day-end sync was introduced.','',
'## Reproduction and raw evidence','',
'Complete synthetic harness: [.remediation/catalogue-benchmark.cjs](.remediation/catalogue-benchmark.cjs). It guards against live workspace/database imports and uses only throwaway fixtures. Run from erp with existing dependencies:','',
F+'powershell',
'node node_modules/cross-env/src/bin/cross-env.js ELECTRON_RUN_AS_NODE=1 BENCH_VARIANT=before ./node_modules/electron/dist/electron.exe .remediation/catalogue-benchmark.cjs',
'node node_modules/cross-env/src/bin/cross-env.js ELECTRON_RUN_AS_NODE=1 BENCH_VARIANT=after ./node_modules/electron/dist/electron.exe .remediation/catalogue-benchmark.cjs',
'node node_modules/cross-env/src/bin/cross-env.js ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe .remediation/durability-benchmark.cjs',
F,'',
'- [Before raw JSONL](.remediation/logs/catalogue-before.jsonl)',
'- [After raw JSONL](.remediation/logs/catalogue-after.jsonl)',
'- [Reference environment](.remediation/logs/benchmark-environment.json)',
'- [Durability raw results](.remediation/logs/durability.json)','',
'The next measurement campaign should use repeated cold/warm GUI runs, actual IPC spans, representative images, five isolated terminal files and disposable MySQL, plus controlled latency/loss/outage and recovery. See [the original performance plan](PHASE_1_PERFORMANCE_REPORT.md) for dataset and instrumentation boundaries. No unavailable benchmark was represented as passing.'
];
fs.writeFileSync('PHASE_1_PERFORMANCE_BEFORE_AFTER.md',report.join('\n')+'\n');
console.log(JSON.stringify({samples:rows.length,hashesEqual:true,products:rows.map(row=>row.old.products),speed50k:rows[1].old.sourceSellingLayersAndListMs/rows[1].next.sourceSellingLayersAndListMs}));

