# Phase 1 — Performance Report

Date: 28 November 2026. All measured workloads below used synthetic in-memory fixtures. No production database was queried, modified, analyzed or vacuumed.

## Measured environment and method

Windows, AMD Ryzen 7 7730U, Electron Node v20.18.3, SQLite 3.53.1, better-sqlite3 12.10.0. Runtime default busy_timeout was 5000 ms. These are single-sample diagnostic timings, not a statistically powered latency distribution.

The harness loads actual TypeScript services through runtime transpilation and prevents live Electron/workspace database imports. It seeds relevant schema and synthetic rows in :memory:, then runs the actual getSellingLayers pricing service and actual POS catalogue helper. Catalogue list SQL recreates the relevant list/pricing pattern; it is not a full Electron IPC or GUI benchmark. Unused image joins, IPC serialization/cloning, DOM, disk, network, image decoding and user interaction are excluded. ANALYZE was run only on these throwaway fixtures, making plans more favorable than an unmaintained installation.

## Actual measurements

| Workload | 10,000 products / 20,000 batches | 50,000 products / 100,000 batches |
|---|---:|---:|
| Product list plus pricing layers | 5,285.98 ms | 25,020.02 ms |
| SQLite prepare calls in that load | 50,001 | 250,001 |
| Serialized catalogue size | 4,965,571 bytes | 24,961,171 bytes |
| Renderer-side catalogue index build | 340.83 ms | 1,283.10 ms |
| 10,000 exact lookups, total | 6.70 ms | 5.87 ms |
| 100 search calls, total | 6.56 ms | 4.09 ms |
| Process RSS snapshot | 114 MB | 294 MB |

RSS is the entire diagnostic process, including compiler/fixtures/earlier workload allocations; it is not isolated catalogue memory, proof of a leak or Electron application RSS. Different lookup totals are normal single-run variation; no claim that larger data makes search faster is justified.

A separate fixture included 50,000 products, 100,000 batches, **1,000,000 invoice_items rows across 100,000 invoices**, and 1,000 suppliers:
- A supplier recommendation plan for 50 mapped products: **43.39 ms**.
- Listing 1,000 suppliers: **1.46 ms**.

The million-row fixture contains sales line records, not one million complete invoices. This does not establish worst-case report speed, hot-product history, concurrent write latency, actual five-terminal throughput or central database capacity.

## Source and query evidence

AUD-019 provides exact source evidence: electron/ipc/products.ts products:list calls .all(...params).map(withSellingLayers), and withSellingLayers invokes electron/services/batchInventory.ts getSellingLayers per product. The measured pattern performs five prepared queries per product plus the outer list. Because better-sqlite3 executes synchronously in main, the body occupies that thread while running; actual end-to-end event-loop delay was not separately instrumented.

Observed batch query plan before fixture ANALYZE:
```text
SEARCH product_batches USING INDEX idx_batches_branch (branch_id=?)
USE TEMP B-TREE FOR ORDER BY
```

After fixture ANALYZE, the plan chose the product index and still sorted using a temporary B-tree. This supports testing a branch/product/allocation-order composite index, but does not justify adding it without measuring deployed distributions, update cost and expiry-policy ordering. There are existing indexes; “no indexes” would be incorrect.

getSellingLayers can call ensureLegacyOpeningLayer in a transaction. A nominal catalogue read may therefore do migration-like layer maintenance. Moving this maintenance to an explicit bounded reconciliation step is a candidate, provided unknown historical costs remain correctly labeled and sale semantics are preserved.

AUD-020 traces multiple catalogue refresh callers: usePosCatalog, ProductGrid and ProductsPage. A full reload rebuilds indexes and transfers a large payload. The harness measures one load, not the count of simultaneous refreshes in an actual renderer session.

AUD-021 traces syncService constants BATCH_SIZE=50, REQUEST_DELAY_MS=300 and an awaited delay in the per-record push loop. For **10,000 records that each actually incur this delay**, sleeping alone imposes approximately3,000 seconds, or50 minutes. This is arithmetic from the control flow, not a measured WAN benchmark. Coalescing/skipped records, retries and request duration change observed drain time.

## Ranked bottlenecks and investigation priorities

| Rank | Evidence / affected operation | Finding and action to validate |
|---|---|---|
| 1 | AUD-019; measured catalogue pricing | Remove per-product queries via set-based layer selection or cached versioned projections; retain correct branch/date/cost policy. |
| 2 | AUD-019; synchronous main | Paginate/incrementally fetch catalogue and move suitable reads off main. Preserve transaction serialization; a worker alone does not repair inefficient SQL. |
| 3 | AUD-020; measured payload/index | Share one catalogue cache with in-flight request deduplication and incremental invalidation. Avoid repeat25 MB transfers/index rebuilds. |
| 4 | AUD-021; source-derived floor | Batch compatible pushes and reduce unconditional per-row delay with bounded concurrency/backpressure; preserve parent dependencies, order and retry identity. |
| 5 | Batch query plans above | Benchmark composite indexes and keyset/order access; quantify receipt/sale write amplification before adopting. |
| 6 | getSellingLayers transaction path | Separate opening-layer maintenance from routine list reads; prove no stock/cost drift and compare startup load. |
| 7 | admin:suppliers:payments LIMIT200 / history | Use bounded cursor pagination. Simply removing the limit repairs completeness by creating an unbounded payload problem. |
| 8 | Supplier planning / invoice-line fixture | Current 50-product sample was43.39 ms. Test hot suppliers with thousands of products and skewed million-line histories before asserting scalability. |
| 9 | backend/lib/db.ts tenantPools cache | Default8 connections per tenant pool and cached pools require capacity/eviction tests. No connection leak or pool exhaustion was measured. Central DB is MySQL; branch PostgreSQL capacity is a separate test. |
| 10 | Image upload/loading and background refresh | Profile decode/storage size and refresh duty cycle. Upload arrayBuffer allocation occurs before size rejection; test oversized input only on isolated server. No image benchmark or listener leak was measured. |

Other requested checks: full-table/SELECT * usage exists in list/history paths but usefulness depends on size and projection. Dashboard recalculation frequency, React commit count, listener duplication, startup wall time, lock wait percentiles, long-transaction percentiles and retained heap were not measured. They are instrumentation tasks, not proven leaks or numerical bottlenecks. The executed import suite validates behavior, not large-file throughput.

## Proposed reproducible acceptance campaign

Use a new disposable directory and isolated MySQL database with no production credentials or sync endpoint. Seed deterministic IDs and save the random seed/workload version. Never point a load generator at an installed company workspace.

| Scenario | Fixture and procedure | Required output |
|---|---|---|
| Catalogue | 10k/50k products; 20k/100k batches; varied branch, expiry, SKU, barcode, unknown-cost layers | 5 warmups +30 repetitions, cold/warm p50/p95/max, query count, IPC bytes/clone time, index/render time, main-thread stall. |
| Sales history | 1m lines first; separately1m invoice headers plus representative lines, taxes/returns and hot-product skew | EXPLAIN plans, report latency, ledger totals, IO/CPU and memory. Do not label the first fixture as the second. |
| Suppliers | 1k suppliers; varied mapped products, receipts, due dates and >200 payments each | Suggestion correctness, statement completeness, p95 query/IPC latency. |
| Five tills | Five separate SQLite files + one isolated branch hub + central MySQL | Simultaneous same-item sales/receipts/returns; accepted quantity, conflicts, duplicate event count, final aggregate and batch reconciliation. |
| Multiple branches | Two or more branches with distinct warehouses/permissions | No cross-branch mutation; transfer cost/expiry lineage; central totals and revision identity. |
| Slow WAN | Controlled proxy with500 ms RTT,1 Mbps, jitter and20% request loss | Backlog size/age, drain rate, request amplification, memory, retry counts and final reconciliation. Parameters are test proposals, not observed network conditions. |
| Complete outage | Disconnect only fixture network for30 minutes while tills continue; restore | Loss/duplication/conflicts, oldest queue age, convergence and visible uncertainty. |
| Restart/crash | Kill fixture process before/after transaction commit, queue insert and acknowledgement | Exactly-once business effect, replay safety and durable audit linkage. |
| Power/disk | Disposable VM snapshots and dedicated test disk; controlled power loss/disk-full | integrity_check, committed receipt survival, queue recovery and restored-backup reconciliation. |
| Imports | 2k atomic mode and larger chunked CSVs including duplicates and interrupted jobs | Rows/sec, peak memory, commit duration, rollback scope, review-state preservation. |
| GUI/hardware | Representative laptop and scanner/virtual printer, then physical printer | Cold/warm startup, keyboard-only task timing, focus, first barcode response and print latency. |

Use OS CPU/RSS/IO counters, Electron tracing, React Profiler and database instrumentation. Sample event-loop delay and lock waits separately from total request time. Attach raw distributions and plans rather than presenting only averages.

Suggested initial targets for review, **not measured guarantees or approved product requirements**: barcode-to-cart p95<50 ms after catalogue readiness, ordinary paged data p95<300 ms, no recurring main-thread block>100 ms, and zero duplicate business effects or unexplained reconciliation differences. WAN backlog drain and degraded offline stock policy require an explicit business budget.

## Executable synthetic harness

Run from erp with the already installed dependencies. This command creates only in-memory databases; it does not open the live workspace. It reproduces the diagnostic method rather than exact timing on another machine. Running it may temporarily consume substantial CPU/RAM. Inspect the guard and fixture setup before execution.

```powershell
@'
const fs=require('fs'),ts=require('typescript'),Module=require('module');const real=Module._load;Module._load=function(r,p,...a){if(r==='electron'||/companyWorkspace/.test(r)||r==='../database'||r==='../../database')throw Error('Audit guard: live runtime access forbidden');return real.call(this,r,p,...a)};require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText,f);
const Database=require('better-sqlite3'),{migrateSupermarketPurchases}=require('./electron/services/supermarketSchema.ts'),{createStockPurchase}=require('./electron/services/purchaseEntry.ts'),{allocateSaleBatches,ensureLegacyOpeningLayer}=require('./electron/services/batchInventory.ts'),{inventoryPricingContext}=require('./electron/services/inventoryPricing.ts');
const fixture=fs.readFileSync('electron/services/purchaseReturns.integration.test.ts','utf8').match(/db\.exec\(`([\s\S]*?)`\)/)[1];if(fixture.includes('$'+'{'))throw Error('Static SQL required');
function setup(){const d=new Database(':memory:');d.exec(fixture);migrateSupermarketPurchases(d);d.exec('CREATE TABLE sale_batch_allocations(id TEXT,invoice_id TEXT,invoice_item_id TEXT,product_id TEXT,batch_id TEXT,branch_id TEXT,quantity REAL,returned_quantity REAL,unit_cost REAL,unit_selling_price REAL,cost_known INTEGER)');return d}
function buy(d,id,q,c){return createStockPurchase(d,{id,poNumber:id,branchId:'main',supplierId:'supplier',purchaseType:'direct',purchaseDate:'2026-11-01',invoiceNumber:id,items:[{product_id:'rice',quantity:q,unit_cost:c,selling_price:250}]},pid=>d.prepare('INSERT INTO purchase_attachments(id,purchase_id) VALUES(?,?)').run('bill-'+pid,pid))}

const {performance}=require('perf_hooks'),{getSellingLayers}=require('./electron/services/batchInventory.ts'),{PosCatalog}=require('./src/lib/posCatalog.ts'),{supplierReorderPlan}=require('./electron/services/supplierQuotations.ts');
const time=fn=>{const t=performance.now(),value=fn();return {ms:+(performance.now()-t).toFixed(2),value}};
for(const n of [10000,50000]){
const d=setup();d.exec("ALTER TABLE products ADD COLUMN supplier_id TEXT;CREATE TABLE product_variants(id TEXT,product_id TEXT,is_active INTEGER);CREATE INDEX idx_prod_var_prod ON product_variants(product_id);CREATE INDEX idx_products_sku ON products(sku);CREATE INDEX idx_products_barcode ON products(barcode);CREATE INDEX idx_products_name ON products(name);CREATE INDEX idx_stocks_product ON stocks(product_id);CREATE INDEX idx_stocks_branch ON stocks(branch_id);CREATE INDEX idx_batches_product ON product_batches(product_id);CREATE INDEX idx_batches_branch ON product_batches(branch_id);CREATE INDEX idx_batches_expiry ON product_batches(expiry_date)");
const p=d.prepare('INSERT INTO products(id,name,sku,barcode,unit,is_active,cost_price,selling_price,tax_rate,supplier_id,min_stock_level) VALUES(?,?,?,?,?,1,100,150,0,?,5)'),s=d.prepare("INSERT INTO stocks(id,product_id,branch_id,quantity,damaged_qty) VALUES(?,?,'main',10,0)"),b=d.prepare("INSERT INTO product_batches(id,product_id,branch_id,batch_number,quantity,cost_price,selling_price,historical_cost_known,purchase_date,original_quantity,sold_quantity,returned_quantity,status) VALUES(?,?,'main',?,5,100,150,1,?,5,0,0,'available')");
d.transaction(()=>{for(let i=0;i<n;i++){const id='p'+String(i).padStart(5,'0');p.run(id,'Tea Product '+i,'SKU'+i,'BC'+i,'kg','supplier'+i%1000);s.run('s'+i,id);for(let j=0;j<2;j++)b.run('b'+i+'-'+j,id,'B'+j,'2026-11-0'+(j+1))}})();
const sql="SELECT * FROM product_batches WHERE product_id=? AND branch_id=? AND quantity>0 AND (expiry_date IS NULL OR date(expiry_date)>=date('now','+5 hours','+30 minutes')) ORDER BY COALESCE(date(purchase_date),date(created_at)),created_at,id";
const planBefore=d.prepare('EXPLAIN QUERY PLAN '+sql).all('p00000','main').map(r=>r.detail);d.exec('ANALYZE');const planAfter=d.prepare('EXPLAIN QUERY PLAN '+sql).all('p00000','main').map(r=>r.detail);
let prepareCalls=0;const original=d.prepare;d.prepare=function(sql){prepareCalls++;return original.call(this,sql)};
const listing=time(()=>d.prepare("SELECT p.*,MAX(COALESCE(s.quantity,0)-COALESCE(s.damaged_qty,0),0) stock,(SELECT COUNT(*) FROM product_variants pv WHERE pv.product_id=p.id AND pv.is_active=1) variant_count FROM products p LEFT JOIN stocks s ON s.product_id=p.id AND s.branch_id=? WHERE p.id!='rice' AND p.is_active=1 ORDER BY p.name").all('main').map(row=>({...row,selling_layers:getSellingLayers(d,row.id,'main')})));
const count=prepareCalls,index=time(()=>new PosCatalog(listing.value)),lookup=time(()=>{for(let i=0;i<10000;i++)index.value.lookup('BC'+(i%n))}),search=time(()=>{for(let i=0;i<100;i++)index.value.search('Tea Product '+(i%n))});
console.log(JSON.stringify({probe:'synthetic-product-scale',products:n,batches:2*n,sourceSellingLayersAndListMs:listing.ms,prepareCalls:count,payloadBytes:Buffer.byteLength(JSON.stringify(listing.value)),catalogIndexMs:index.ms,exactLookups10000Ms:lookup.ms,searches100Ms:search.ms,planBeforeAnalyze:planBefore,planAfterAnalyze:planAfter,rssMB:Math.round(process.memoryUsage().rss/1048576),fixtureOnly:true}));
if(n===50000){d.exec("CREATE TABLE invoices(id TEXT PRIMARY KEY,branch_id TEXT,status TEXT,bill_type TEXT,created_at TEXT);CREATE TABLE invoice_items(id TEXT PRIMARY KEY,invoice_id TEXT,product_id TEXT,quantity REAL);CREATE INDEX idx_invoice_items_product ON invoice_items(product_id);CREATE INDEX idx_invoice_items_invoice ON invoice_items(invoice_id);CREATE INDEX idx_invoices_branch ON invoices(branch_id);CREATE INDEX idx_invoices_created ON invoices(created_at);WITH RECURSIVE c(n) AS(SELECT 0 UNION ALL SELECT n+1 FROM c WHERE n<99999) INSERT INTO invoices SELECT 'i'||n,'main','completed','RETAIL','2026-11-27' FROM c;WITH RECURSIVE c(n) AS(SELECT 0 UNION ALL SELECT n+1 FROM c WHERE n<999999) INSERT INTO invoice_items SELECT 'ii'||n,'i'||(n/10),'p'||printf('%05d',n%50000),1 FROM c;");
d.transaction(()=>{const q=d.prepare('INSERT INTO suppliers(id,name,is_active) VALUES(?,?,1)');for(let i=0;i<1000;i++)q.run('supplier'+i,'Supplier '+i)})();d.exec('ANALYZE');const reorder=time(()=>supplierReorderPlan(d,{supplierId:'supplier0',branchId:'main'}));console.log(JSON.stringify({probe:'synthetic-sales-and-suppliers',invoiceItems:1000000,invoices:100000,suppliers:1000,reorderProducts:reorder.value.rows.length,reorderOneSupplierMs:reorder.ms,suppliersListMs:time(()=>d.prepare('SELECT * FROM suppliers ORDER BY name').all()).ms,fixtureOnly:true}));}
d.close();
}
'@ | node node_modules/cross-env/src/bin/cross-env.js ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe -
```

Results support optimizing the existing architecture. They do not demonstrate a need to replace SQLite, Electron or the central database.

