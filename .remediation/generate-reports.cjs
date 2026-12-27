const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const findings=JSON.parse(fs.readFileSync('.remediation/finding-status.json','utf8'));
const auditRegister=fs.readFileSync('PHASE_1_ISSUE_REGISTER.md','utf8');
const titles=new Map([...auditRegister.matchAll(/^## (AUD-\d+) — (.+)$/gm)].map(match=>[match[1],match[2].trim()]));
const validation=JSON.parse(fs.readFileSync('.remediation/validation-summary.json','utf8'));
if(validation.length!==10||validation.some(row=>row.exit!==0))throw Error('Full validation is incomplete');
const evidence={
'AUD-001':[['backend/lib/sync.ts','if (base || !same)','applyOperation'],['electron/services/backendSync.test.ts','converges independent offline deltas','stateful SQL contract tests']],
'AUD-002':[['electron/services/saleReturnValidation.ts','export function resolveSaleReturn','resolveSaleReturn'],['electron/ipc/returns.ts','Invalid return operation identity','returns:create']],
'AUD-003':[['electron/ipc/stocks.ts',"'stocks:updateTransfer'",'stocks:updateTransfer'],['electron/ipc/branchTransfers.ts','export function register','branch transfer handlers']],
'AUD-004':[['electron/ipc/stocks.ts',"'stocks:adjustCorrection'",'stocks:adjustCorrection'],['electron/ipc/stocks.ts',"'stockCounts:finalize'",'stockCounts:finalize']],
'AUD-005':[['electron/branchHub/server.ts',"!['/v1/holds', '/v1/holds/consume', '/v1/events'].includes",'createBranchHub']],
'AUD-006':[['backend/lib/sync.ts','const updateKeys = keys.filter','generic applyOperation']],
'AUD-007':[['electron/services/productReconcile.ts','if (conflict) throw','reconcileIncomingProduct']],
'AUD-008':[['electron/services/variantInventory.ts','export function deductVariantStock','deductVariantStock'],['src/components/pos/PaymentModal.tsx','variant_title:   i.variant_name','payment serialization']],
'AUD-009':[['electron/services/appendInvoiceItems.ts','const stock = deductVariantStock','appendInvoiceItems']],
'AUD-010':[['electron/services/productBarcodes.ts','export function assertBarcodeAvailable','assertBarcodeAvailable']],
'AUD-011':[['electron/ipc/products.ts','if (!existingVar &&','products:update']],
'AUD-012':[['electron/services/reportRevenue.ts','export const invoiceNetRevenueSql','net revenue expressions'],['electron/ipc/reports.ts',"'reports:advancedSummary'",'reports:advancedSummary']],
'AUD-013':[['electron/services/saleOutbox.ts','export function queueSaleChanges','queueSaleChanges'],['electron/services/productOutbox.ts','export function queueProductChanges','queueProductChanges']],
'AUD-014':[['electron/ipc/admin.ts','const requestId = p.request_id','admin:suppliers:payDue']],
'AUD-015':[['electron/ipc/purchases.ts','paid totals cannot be changed','purchases:updateInvoice']],
'AUD-016':[['electron/services/supplierProfile.ts','export function supplierProfile','supplierProfile']],
'AUD-017':[['electron/services/supplierProfile.ts','Supplier balances require','supplierProfile']],
'AUD-018':[['electron/ipc/purchases.ts','LOWER(TRIM(supplier_invoice_number))=LOWER(?) AND id<>?','purchases:updateInvoice']],
'AUD-019':[['electron/services/catalogueLayers.ts','export function catalogueSellingLayers','catalogueSellingLayers'],['src/pages/admin/ProductsPage.tsx','limit:PRODUCT_PAGE_SIZE','ProductsPage.load']],
'AUD-020':[['src/pages/admin/ProductsPage.tsx','loadProducts(true, true)','masters-only loading']],
'AUD-021':[['electron/services/syncService.ts','const REQUEST_DELAY_MS = 300','sync throttle'],['backend/lib/rateLimit.ts','export const syncLimiter','shared syncLimiter']],
'AUD-022':[['electron/services/supplierQuotations.ts','const stock = Math.min','planRow']],
'AUD-023':[['electron/ipc/admin.ts','ORDER BY sp.payment_date DESC,sp.created_at DESC,sp.id DESC','admin:suppliers:payments']],
'AUD-024':[['backend/lib/auth.ts','if (!deviceId) return null','resolveDeviceAuthorization']],
'AUD-025':[['backend/app/api/upload/route.ts','const fileName = uploadObjectName','POST upload'],['backend/lib/uploadStorage.ts','export async function readImageBody','readImageBody']],
'AUD-026':[['electron/database.ts',"synchronous = FULL",'initDatabase'],['database/schema.sql','PRAGMA synchronous = FULL','fresh schema']],
'AUD-027':[['electron/services/batchInventory.ts','created_at, id','saleBatchOrder']],
'AUD-028':[['src/lib/posQuantity.ts','const normalizeUnit','parsePosQuantity']]
};
function sourceLinks(id){return evidence[id].map(([file,needle,fn])=>{
 const lines=fs.readFileSync(file,'utf8').split(/\r?\n/),at=lines.findIndex(line=>line.includes(needle));
 if(at<0)throw Error('Missing source anchor '+id+' '+file+' '+needle);
 return '['+file+':'+(at+1)+']('+file+') ('+fn+')';
}).join('; ')}
const testMap={
'AUD-001':['electron/services/backendSync.test.ts'],
'AUD-002':['electron/services/saleReturns.integration.test.ts'],
'AUD-007':['electron/services/productReconcile.integration.test.ts'],
'AUD-008':['src/components/pos/PaymentModal.keyboard.test.tsx','electron/services/appendInvoiceItems.integration.test.ts'],
'AUD-009':['electron/services/appendInvoiceItems.integration.test.ts'],
'AUD-010':['electron/__qa__/product-spreadsheet.integration.test.ts'],
'AUD-011':['electron/__qa__/product-spreadsheet.integration.test.ts'],
'AUD-012':['electron/__qa__/security-fixes.integration.test.ts'],
'AUD-013':['electron/__qa__/security-fixes.integration.test.ts','electron/__qa__/product-spreadsheet.integration.test.ts','electron/services/appendInvoiceItems.integration.test.ts','electron/services/saleReturns.integration.test.ts'],
'AUD-014':['electron/__qa__/security-fixes.integration.test.ts'],
'AUD-015':['electron/__qa__/supplierQuotation.integration.test.ts'],
'AUD-016':['electron/__qa__/security-fixes.integration.test.ts'],
'AUD-017':['electron/__qa__/security-fixes.integration.test.ts'],
'AUD-018':['electron/__qa__/supplierQuotation.integration.test.ts'],
'AUD-019':['electron/services/catalogueLayers.integration.test.ts','src/pages/admin/ProductsPage.pagination.test.tsx'],
'AUD-020':['src/pages/admin/ProductsPage.pagination.test.tsx'],
'AUD-022':['electron/__qa__/supplierQuotation.integration.test.ts'],
'AUD-023':['electron/__qa__/security-fixes.integration.test.ts'],
'AUD-025':['electron/services/uploadStorage.test.ts'],
'AUD-026':['electron/__qa__/product-spreadsheet.integration.test.ts'],
'AUD-028':['src/lib/posQuantity.test.ts']
};
function testLinks(id){return (testMap[id]||[]).map(file=>'['+file+']('+file+')').join(', ')||'No remediation regression implemented; architecture/policy blocker remains.'}
const counts=findings.reduce((result,row)=>(result[row.status]=(result[row.status]||0)+1,result),{});
const totalTests=validation.slice(0,6).reduce((sum,row)=>sum+Number(row.summary.join('\n').match(/^\s*Tests\s+(\d+)\s+passed/m)[1]),0);
const fileCount=validation.slice(0,6).reduce((sum,row)=>sum+Number(row.summary.join('\n').match(/^\s*Test Files\s+(\d+)\s+passed/m)[1]),0);
const baseline=JSON.parse(fs.readFileSync('.remediation/checkpoint-20261128/manifest.json','utf8'));
const originals=new Map(baseline.entries.map(row=>[row.path.replace(/\\/g,'/'),row.sha256]));
const currentHead=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const externalPaths=cp.execFileSync('git',['diff','--name-only',baseline.commit+'..HEAD'],{encoding:'utf8'}).trim().split(/\r?\n/).filter(Boolean);
const worktreePaths=new Set(cp.execFileSync('git',['diff','--name-only','HEAD','--','src','electron','backend','database'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split(/\r?\n/));
const preservedNote='Final observed HEAD is '+currentHead+'. During this task a separate activation hotfix commit advanced HEAD from the recorded baseline and changed '+externalPaths.length+' files. This remediation issued no Git commit/push/reset and preserved those changes. The remediation file inventory excludes clean externally committed files.';
fs.writeFileSync('.remediation/external-preserved.json',JSON.stringify({baseline:baseline.commit,finalHead:currentHead,paths:externalPaths,scannerTestChange:'Independent commit changed the scanner suite timeout to 15000ms; its assertions were preserved. No activation or scanner-test edit was made by this remediation.'},null,2));
const changed=[];
for(const root of ['src','electron','backend/lib','backend/app','database']){
 function walk(directory){for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
  const file=path.join(directory,entry.name);
  if(entry.isDirectory()){if(!['node_modules','dist','dist-electron'].includes(entry.name))walk(file)}
  else if(/\.(ts|tsx|js|mjs|cjs|sql|inc)$/.test(file)){
   const normalized=file.replace(/\\/g,'/'),hash=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
   if(originals.get(normalized)!==hash && !(externalPaths.includes(normalized) && !worktreePaths.has(normalized)))changed.push({path:normalized,sha256:hash,kind:originals.has(normalized)?'modified':'new'});
  }
 }}walk(root);
}
fs.writeFileSync('.remediation/modified-files.json',JSON.stringify(changed,null,2));
const date='29 November 2026 (Asia/Colombo)';
const F=String.fromCharCode(96).repeat(3);
function save(file,lines){fs.writeFileSync(file,lines.join('\n')+'\n')}
function statusTable(){return ['| ID | Finding | Final local status |','|---|---|---|',...findings.map(row=>'| '+row.id+' | '+titles.get(row.id)+' | '+row.status+' |')]}
function blockerTable(){return ['| ID | Why it remains blocked |','|---|---|',...findings.filter(row=>row.status==='Blocked').map(row=>'| '+row.id+' | '+row.note+' |')]}
const history=(fs.readFileSync('PHASE_1_REMEDIATION_TRACKER.md','utf8').split('## Incremental log')[1]||'').split('\n4. Completed the original test-file batches')[0];
const tracker=[
'# Phase 1 Remediation Tracker','',date+'. Started 28 November 2026. Local source implementation only; release/deployment is not authorized.','',
'## Baseline and recovery','',
'- Branch: feature/release-2.10. Baseline commit: 8178767111e8fcad1802c04585bc16f5b8865055. Release version remains 2.11.6.',
'- Checkpoint: [.remediation/checkpoint-20261128/manifest.json](.remediation/checkpoint-20261128/manifest.json), with 753 source/config/schema files, original audit reports and original Git status. No customer database snapshot is included.',
'- Existing unrelated tmp/manual-python deletions were preserved. No reset, stash, branch switch, remote push or automatic commit was used.',
preservedNote,
'- Declared SQLite/MySQL/branch projection schemas were captured as source files. Installed customer schema/data were not opened.',
'- Original 406-test baseline remains passing. Current validated set: '+totalTests+' passing tests across '+fileCount+' files; type checks and local builds passed.',
'- Validation commands/results: [.remediation/validation-summary.json](.remediation/validation-summary.json). Raw logs: .remediation/logs/validation-0.log through validation-9.log.',
'- Final request-key compatibility refinement was followed by 87 passing security/return tests and successful Electron compilation; it did not change renderer/backend source.',
'- Final root TypeScript check also passed after that refinement; repeat evidence is [.remediation/final-compatibility.json](.remediation/final-compatibility.json).',
'- Final cancellation/non-batch remaining-cost refinements were followed by the complete74-test security file, root type check and Electron compilation; see [.remediation/final-financial-checks.json](.remediation/final-financial-checks.json).',
'- Changed source inventory and hashes: [.remediation/modified-files.json](.remediation/modified-files.json).','',
'## Status of every finding','',
'Status counts: '+counts['Fixed and verified']+' Fixed and verified; '+counts['Partially fixed']+' Partially fixed; '+counts.Blocked+' Blocked. No finding is marked invalid. “Fixed” describes its stated local scope, not release certification.','',
...statusTable(),'',
...findings.flatMap(row=>['### '+row.id+' — '+row.status,'',row.note,'','Evidence: '+sourceLinks(row.id)+'.','','Regression: '+testLinks(row.id)+'.','']),
'## Incremental log','',history.trim(),'',
'4. Completed the original test-file batches plus new regressions: '+totalTests+' passed. Root TypeScript, local Electron compilation, web build and backend TypeScript all passed. No existing tests were removed or weakened.',
'5. Corrected request ID limits/case to match central CHAR(36) identifiers; the full security and return files passed 87 tests after that change, and Electron compilation passed again.',
'6. Blocked findings were revalidated in source and documented without speculative stock repairs, fabricated costs, legacy client lockouts or unsafe parallel sync.',
'7. Final source/document review and reproducible before/after performance capture are recorded in the companion reports. Release readiness remains NOT READY while blockers/partial findings remain.'
];
save('PHASE_1_REMEDIATION_TRACKER.md',tracker);
const report=[
'# Phase 1 Remediation Report','',date+'. Local remediation checkpoint; **not release ready**.','',
'## Outcome and authorization','',
'The user approved local implementation of verified Phase 1 findings and explicitly prohibited production deployment, installer publication, update-feed changes, version bumps, remote pushes and production migrations. Those restrictions were preserved.',
'The result is '+counts['Fixed and verified']+' findings fixed and locally verified, '+counts['Partially fixed']+' partially fixed and '+counts.Blocked+' blocked by unresolved distributed ownership, provenance or compatibility contracts. All 28 are accounted for below. Unresolved findings are not represented as completed.',
'The original 406 tests remain passing. The expanded applicable set has '+totalTests+' passing tests across '+fileCount+' files. Root and backend TypeScript checks, local Electron compilation and web build passed. Final canonical request-ID refinements additionally passed the full security/return files (87 tests) and Electron compilation.',
'Financial cancellation eligibility and non-batch remaining-quantity costs were subsequently covered by the complete74-test security/report file, root TypeScript and Electron compilation again. These repeat checks do not increase the unique test count.',
'This report must be read with [the tracker](PHASE_1_REMEDIATION_TRACKER.md), [regression evidence](PHASE_1_REGRESSION_TEST_REPORT.md), [performance measurements](PHASE_1_PERFORMANCE_BEFORE_AFTER.md), [release gates](PHASE_1_RELEASE_READINESS.md) and [rollback plan](PHASE_1_ROLLBACK_PLAN.md).','',
'## Baseline and preserved work','',
'Branch feature/release-2.10; baseline commit 8178767111e8fcad1802c04585bc16f5b8865055; version 2.11.6. All four Phase 1 audit documents were read before source changes. Each touched finding was revalidated against current implementation.',
preservedNote,
'A file checkpoint preserved 753 source/config/schema files plus the original audit documents and Git status before implementation. Pre-existing temporary-file deletions were not reset or repaired. No installed customer database, production API or live cloud migration was used.',
'No business table/column migration was introduced by these fixes. The SQLite fresh-schema PRAGMA and runtime initialization now select synchronous FULL; existing database contents are not rewritten by that setting. Actual test migrations occurred only in newly created temporary/in-memory databases.',
'The audit labeled the affected profit formula context reports:transactions; revalidation established that the formula is in reports:advancedSummary. The financial defect was reproduced through the actual advancedSummary handler and corrected; the separate transaction-list handler was not mislabeled as a failed reproduction.','',
'## Implemented groups and root causes','',
'### Integrity and financial contracts','',
'- Stock sync had treated equal balances as equal events. Distinct baseline-bearing events now apply their deltas under the existing receipt/lock transaction. Two/five independent offline event orderings and replay pass stateful SQL-contract tests. This is not a deployed MySQL concurrency proof.',
'- Customer returns trusted optional linkage, product identity and gross price. Validation now occurs inside the write transaction, requires a sold line, accumulates duplicate request quantities, derives customer/product/variant identity, limits remaining sold quantity and allocates original net refundable value in cents. Ineligible/locked/unsettled order paths fail before mutation.',
'- Return and supplier payment operations from the updated UI carry stable canonical request keys. Persisted replay returns the original result and changed-payload reuse fails. Keys respect existing central CHAR(36) IDs. Legacy keyless callers remain a documented limitation.',
'- Normal checkout and paid-bill append now share guarded branch variant stock deduction. Renderer serialization retains variant ID/title. Return/cancellation restores/reduces the same variant ledger atomically.',
'- Normal sale creation, product create/update, append and return/cancel now enqueue their required local replication records in the business transaction. Rejecting outbox triggers prove rollback for sale, product, append and return cases. Network delivery remains outside transactions and continuous sync remains in place.',
'- Advanced profit reporting now uses tax-exclusive revenue net of accepted returns against net COGS, consistently restating the original sale period. Missing/unknown batch allocations suppress unqualified profit and expose completeness. Non-supermarket historical cost remains an explicitly labeled current-cost estimate. No historical receipt cost was invented.','',
'### Product management','',
'- SKU collisions no longer disable foreign keys, relabel history or delete one stock balance. They throw into the existing durable pull-quarantine path for reviewed identity resolution.',
'- Main product/variant CRUD and additional-barcode writes share barcode ownership checks. Existing ambiguity between SKU and barcode namespaces, historical collisions and remaining import/cloud writers are not declared resolved.',
'- Existing variant metadata ignores stale form stock fields; genuinely new variants retain initial-stock behavior.',
'- POS volume parsing accepts litre aliases consistently with ml conversion. Existing mass/length mismatch checks remain.','',
'### Procurement and suppliers','',
'- Supplier profile creation persists allowed contact/terms fields and queues the persisted row; profile updates reject calculated financial balances.',
'- Invoice metadata updates cannot silently edit paid totals; payment recording stays in Supplier Payments. Supplier bill edits normalize identity inside the transaction before balance or invoice changes.',
'- Reorder planning excludes known expired layers while preserving unlayered legacy quantity and existing incoming PO behavior. Cross-authority reservation guarantees remain unverified.',
'- Supplier payment history uses bounded stable keyset pagination; the UI exposes older pages instead of silently stopping at 200.','',
'### Performance and usability','',
'- Catalogue pricing uses two grouped read queries per bounded 400-product chunk rather than per-product pricing/repair queries. The projection is operation-scoped and read-only; it does not retain a stock/price cache or invent known legacy costs.',
'- Admin product browsing requests 100-row server pages with branch/category/brand/search filters, debounce and stale-response cancellation. Category/supplier master loading no longer triggers another full catalogue fetch.',
'- Actual renderer tests verify mount/page/search request budgets; existing scanner, keyboard, payment, hold and quantity tests remain passing. Full POS catalogue sharing, hardware timing and large-catalogue smooth scrolling are not certified.',
'- Uploads ignore caller basenames and use tenant-hashed random immutable object names with exclusive writes. Request bodies are bounded while streaming and MIME signatures are checked. Existing file URLs were not migrated or deleted.',
'- Terminal WAL FULL configuration was verified on a fresh temporary database. Temporary-file latency measurements quantify its cost; no physical power interruption was performed.','',
'## Status and evidence for all 28 findings','',
...statusTable(),'',
...findings.flatMap(row=>['### '+row.id+' — '+titles.get(row.id),'','**Status:** '+row.status+'.','',row.note,'','**Source/function evidence:** '+sourceLinks(row.id)+'.','','**Regression evidence:** '+testLinks(row.id)+'.','']),
'## Architectural blockers','',
...blockerTable(),'',
'These blockers do not justify a database-engine migration or mandatory day-end sync. The existing SQLite, central MySQL/mysql2 and optional branch PostgreSQL architecture was retained. The safe next design work is versioned ownership/event/identity contracts and reviewed reconciliation inputs. No automatic merge, cost reconstruction or financial journal backfill was attempted.',
'## Modified source inventory','',
'The full hash inventory is [.remediation/modified-files.json](.remediation/modified-files.json). Existing audit reports and package release versions are preserved.','',
'| File | Kind |','|---|---|',...changed.map(row=>'| ['+row.path+']('+row.path+') | '+row.kind+' |'),'',
'## Limits and next gate','',
'No deployed MySQL locking test, physical five-till stock authority test, hostile live API request, customer-data reconciliation, physical power-loss drill or printer/scanner acceptance was run. Synthetic measurements are not end-to-end UI guarantees.',
'The reviewed source changes and tests are saved locally. A production release remains prohibited and technically blocked until the unresolved findings and acceptance gates in the readiness report are satisfied.'
];
save('PHASE_1_REMEDIATION_REPORT.md',report);
const regression=[
'# Phase 1 Regression Test Report','',date+'. All executed databases were disposable in-memory or newly created temporary fixtures.','',
'## Results','',
'- Original audited test population: 406 passing tests. Existing assertions were retained.',
'- Expanded applicable set: '+totalTests+' passing tests across '+fileCount+' files, with no failed/skipped assertions in the complete six test batches.',
'- Root TypeScript check: passed; Electron local compilation: passed; web build: passed; backend TypeScript: passed.',
'- After the final request-ID length/case refinement, full security/return files passed 87 tests and Electron compilation passed again. These are repeat checks, not additional unique tests to add to '+totalTests+'.',
'- The final root TypeScript check passed as well. See [.remediation/final-compatibility.json](.remediation/final-compatibility.json).',
'- The final cancellation/non-batch cost assertions also pass in the complete74-test security file, with root/Electron checks repeated; see [.remediation/final-financial-checks.json](.remediation/final-financial-checks.json).',
'- Raw results and exact commands are persisted in [.remediation/validation-summary.json](.remediation/validation-summary.json) and .remediation/logs/validation-0.log through validation-9.log.','',
'## Executed command batches','',
'| Index | Command | Exit | Elapsed seconds |','|---|---|---:|---:|',
...validation.map(row=>'| '+row.index+' | '+row.command+' | '+row.exit+' | '+(row.elapsedMs/1000).toFixed(2)+' |'),'',
'The web build elapsed time is a compilation measurement, not cashier/UI latency. No electron-builder/package/publish command was run. Root/Electron/backend checks did not execute cloud application requests.',
'## Before-fix failures and after-fix evidence','',
'| Finding | Observed before | Verified after |','|---|---|---|',
'| AUD-001 | Four new equal-sale/receipt/decimal/damage cases failed (e.g.8 rather than6). | All23 sync-contract tests pass, including independent reordered offline events and receipt replay. |',
'| AUD-002 | Nine original-handler cases failed after correcting the audit-log fixture: unlinked/duplicate/spoofed/ineligible returns and gross-versus-net refund. | Sold-line validation, net partial/taxed refunds, replay, variant restoration and queue-failure rollback pass in the13-test return suite. |',
'| AUD-007 | Real SQLite collision service did not throw and destructively merged stock/history. | Conflict throws; total13 stock and original history/FKs are preserved; same-ID replay passes. |',
'| AUD-008/009 | Paid-bill variant append raised no such column:stock in three new cases. Renderer dropped variant fields by source trace. | Shared branch stock ledger/rollback regressions and renderer variant payload assertion pass. No claim of a real five-terminal variant test. |',
'| AUD-010/011 | Actual product IPC accepted duplicate primary barcode and reset stale variant stock8 back to10. | Duplicate is rejected and metadata leaves8 unchanged; complete spreadsheet file passes. |',
'| AUD-012 | Correct advancedSummary handler returned profit160 instead of30 for a taxed partial return. Cancelled bills also incorrectly retained missing-cost quantity1. Initial wrong-handler fixture was corrected and is not counted as the reproduction. | Summary/product/period profit30, missing-cost null/completeness, cancelled revenue/COGS eligibility and remaining-quantity estimated costs pass. |',
'| AUD-013 | Rejecting queue trigger still left appended bill/product/normal-sale stock committed. | Trigger failure rolls business records and stock back; return outbox failure also rolls back. |',
'| AUD-014/016/017 | Lost-response payment retry reduced due twice; created supplier fields were null; profile update allowed balances. | Replay is stable, contact fields persist, calculated balances are rejected. |',
'| AUD-015/018/022 | Invoice edit changed paid total without journal; case-variant supplier bill accepted; expired stock recommended zero. | Metadata payment change rejected, bill identity edit rejected atomically, expired physical stock triggers replenishment. |',
'| AUD-023 |201 payments had no continuation cursor after200. | Two pages return201 distinct IDs, including tied dates. |',
'| AUD-025 | Shared overwrite code was source-confirmed; no hostile live request was sent. | Tenant/object naming, oversize/mismatched signatures and bounded reads pass helper tests; route type-checks. |',
'| AUD-026 | Fresh database synchronous PRAGMA was1 (NORMAL), including an override in schema.sql. | Both init and schema select2 (FULL), journal remains WAL. Physical crash durability was not experimentally certified. |',
'| AUD-028 | Six litre-alias cases failed. | All7 conversion/mismatch cases pass. |','',
'Some regression scenarios were added after a source-confirmed fix; a pre-fix runtime failure is claimed only where observed above. Initial harness mistakes (missing audit ip_address, wrong report endpoint, Windows test-filter quoting and happy-dom header behavior) were corrected without weakening product assertions.',
'An independent activation hotfix commit also changed the scanner suite timeout to15000ms. This task did not edit that file or change its assertions; validation used the preserved resulting worktree. See [.remediation/external-preserved.json](.remediation/external-preserved.json).',
'## Safety and exclusions','',
'Electron, company workspace, network, shell and external notification boundaries use the inspected test mocks. Fresh migration logs refer to temporary databases only. Benchmark databases are :memory: or newly created temporary files. No test used production endpoints or installed company data.',
'Known fixture/environment warnings include Vite CJS deprecation, React Router future flags, a localStorage path warning, unconfigured mocked cloud sync and a fresh-fixture credit_ledger backfill-order warning. They did not fail the completed assertions and are not evidence of a customer migration incident.',
'Initial sandbox runs failed before assertions due to path/config access. An automatic-review usage limit prevented a later command from running; work resumed after the user requested continuation. This was not a safety rejection, and no approval check was bypassed.',
'Not executed: live app-seeding suites, deployed MySQL concurrency, real PostgreSQL capacity, physical five-till stock reservations, long WAN outage/failure injection, actual power loss, hardware scanning/printing and a fully instrumented GUI performance campaign.',
'## Test mapping by finding','',
...findings.flatMap(row=>['- '+row.id+': '+testLinks(row.id)+'.']),'',
'Passing tests establish the exercised contracts. They do not turn blocked/partial findings into release-ready features.'
];
save('PHASE_1_REGRESSION_TEST_REPORT.md',regression);
const readiness=[
'# Phase 1 Release Readiness','',date+'. **NOT RELEASE READY. Production deployment/release is not authorized.**','',
'## Locally verified','',
'- '+totalTests+' tests pass across '+fileCount+' files; the original406 remain passing.',
'- Root/backend type checks, Electron local compilation and web build pass. Final main-process request-ID compatibility refinement has additional targeted verification.',
'- Source checkpoint, changed-file hashes, regression logs and reproducible synthetic benchmarks are saved.',
'- This remediation did not change version2.11.6 or the update feed, issue any remote operation, or publish an installer.','',
preservedNote,'',
'## Finding status','',
...statusTable(),'',
'## Blocking contracts','',
...blockerTable(),'',
'## Remaining partial gates','',
...findings.filter(row=>row.status==='Partially fixed').flatMap(row=>['- '+row.id+': '+row.note]),'',
'## Mandatory acceptance before a later release proposal','',
'1. Define and implement branch stock authority/offline allocations and batch/supplier event ownership, including mixed client versions and app reservations.',
'2. Provide transfer/count batch attribution and a reviewed reconciliation policy; never invent historical cost or discard stock because SKU matches.',
'3. Run disposable real MySQL concurrency/replay/rollback tests and five separate terminal files against the actual branch authority, then test partitions/recovery.',
'4. Complete import/cloud code-ownership validation and legacy operation-ID/device compatibility. Resolve existing collisions through reviewed evidence.',
'5. Finish physical crash/restore, backup validation, printer/scanner and keyboard-only acceptance on reference hardware.',
'6. Measure actual first usable product screen, IPC-to-cart barcode p95, search p95 excluding debounce, scrolling and import responsiveness. Internal algorithm timings alone are insufficient.',
'7. Preserve continuous synchronization, validate parent dependencies/rate backpressure and compare immutable events to materialized stock/financial balances.',
'8. Review the concrete candidate and obtain separate explicit release/deployment approval. Existing local implementation approval is not release approval.','',
'No readiness gate is waived merely because the existing test suite is green. There is no production migration or installer artifact to approve in this checkpoint.'
];
save('PHASE_1_RELEASE_READINESS.md',readiness);
const rollback=[
'# Phase 1 Rollback and Recovery Plan','',date+'. Plan only; no rollback or production operation has been performed.','',
'## Saved baseline','',
'- Source branch/commit: feature/release-2.10 /8178767111e8fcad1802c04585bc16f5b8865055.',
preservedNote,
'- Do not restore checkpoint copies of these independently changed files: '+externalPaths.join(', ')+'. Use only the task-owned remediation inventory when reviewing source rollback.',
'- File checkpoint: [.remediation/checkpoint-20261128/manifest.json](.remediation/checkpoint-20261128/manifest.json). Original753 source/config/schema files and audit documents were copied without Git resets or staging user changes.',
'- Original Git status: [.remediation/checkpoint-20261128/git-status.txt](.remediation/checkpoint-20261128/git-status.txt). Pre-existing temporary-file deletions are unrelated and must remain untouched.',
'- Current changed/new source hashes: [.remediation/modified-files.json](.remediation/modified-files.json). New regression/helper files are not present in the original checkpoint.',
'- Checkpoint contains source schemas, not customer data backups. No customer database was opened or modified in this task.','',
'## Local source rollback before business use','',
'1. Preserve the current source changes, logs and new helper/tests in a separate verified local copy before replacing anything.',
'2. Compare the current hash inventory with the checkpoint manifest. Restore only explicitly reviewed application files from the checkpoint; do not reset the repository or remove unrelated untracked/user files.',
'3. New helpers become unused when their importing source files are restored. Do not recursively delete directories; remove only a reviewed list of task-owned files if needed after preserving them.',
'4. Compile and validate the chosen rollback source in a disposable environment. New regression tests may correctly fail against the original defects; do not weaken them to describe the old code as fixed.',
'5. Keep all original audit and remediation records. Do not reuse a compiled/new installer with old source assumptions.','',
'## Data and protocol compatibility','',
'No new business table/column or engine migration was added. New request IDs remain within existing central CHAR(36) fields; local IDs are canonicalized to avoid case-dependent identity disagreement. Existing read contracts are preserved, with additional optional payment-history cursors and product-page metadata.',
'The stronger WAL FULL setting is a connection/fresh-schema durability policy, not a financial data rewrite. Retain the stronger durability setting where possible; reverting it lowers the acknowledgement guarantee and should not be treated as a routine data-recovery fix.',
'New quarantine records must not be bypassed by restoring the old destructive product reconciliation logic. Preserve conflicting products, balances, history and pending event payloads for reviewed resolution.',
'## If local test data or a future approved candidate has processed transactions','',
'Do not overwrite a database with an older file or restore one terminal replica over newer events. Preserve the complete current database and WAL/SHM state using a consistent backup method appropriate to the stopped/test system, retain outbox/event receipts and record the last acknowledged IDs.',
'Disable affected operations and investigate the specific transaction/outbox boundary. Re-deliver existing event IDs where safe; do not create fresh financial identities for a retry. Use approved compensating journal/movement events for corrections instead of editing historical invoice, batch cost or payment rows.',
'The checkpoint does not authorize a production restore. Any future customer-data recovery requires a verified backup, the latest accepted events, a reviewed reconciliation report and separate operational approval.',
'## Rollback verification','',
'- PRAGMA integrity_check and foreign_key_check on an isolated consistent copy.',
'- Compare invoice/payment/return IDs and totals, stock aggregates, batch quantities/cost/expiry lineage and supplier ledger balances before/after.',
'- Confirm no unsent queue rows or quarantined identity conflicts were discarded.',
'- Test stable operation replay, barcode/variant behavior, type/build checks and the original audited regression set.',
'- Verify continuous sync resumes under a compatible protocol without automatic duplicate payments, stock additions or mandatory day-end processing.','',
'## Recovery blockers','',
...blockerTable(),'',
'These missing contracts are why this checkpoint is not release ready; a binary/source rollback alone cannot reconstruct absent historical batch attribution or a shared offline stock authority.'
];
save('PHASE_1_ROLLBACK_PLAN.md',rollback);
console.log(JSON.stringify({reportsWritten:5,tests:totalTests,testFiles:fileCount,sourceFilesChanged:changed.length,statuses:counts}));

