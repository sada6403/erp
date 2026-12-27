// Development-only real Electron/React/IPC/SQLite fixture. Never loads main.ts
// or an installed workspace. No company credentials or customer data are read.
const {app,BrowserWindow,ipcMain,session}=require('electron');
const fs=require('fs'),os=require('os'),path=require('path'),Module=require('module');
const root=path.resolve(__dirname,'..'),count=Number(process.argv[2]);
if(![10000,50000,100000].includes(count))throw new Error('Synthetic scale must be 10000,50000 or100000');
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'pos-ui-benchmark-'));
fs.mkdirSync(path.join(root,'.phase2/logs'),{recursive:true});
fs.writeFileSync(path.join(root,`.phase2/logs/ui-process-${count}.json`),JSON.stringify({pid:process.pid,fixture}));
const log=(message)=>fs.appendFileSync(path.join(root,`.phase2/logs/ui-progress-${count}.log`),String(message)+'\n');
log('created isolated fixture');
app.setPath('userData',fixture);
app.commandLine.appendSwitch('enable-precise-memory-info');
const ts=require('typescript');
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}
}).outputText,file);
// This campaign excludes background network synchronization. Preserve actual
// SQL/outbox writes but suppress the follow-up scheduler, not business handlers.
const load=Module._load;
Module._load=function(request,parent,...rest){
 if(/(?:^|[\\/])syncService$/.test(request))return {getSyncService:()=>({runSoon(){}})};
 return load.call(this,request,parent,...rest);
};
app.whenReady().then(async()=>{
 const watchdog=setTimeout(()=>{log('benchmark timeout');app.exit(2)},90000);
 log('Electron ready');
 session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!details.url.startsWith('http://127.0.0.1:4176/')&&!details.url.startsWith('ws://127.0.0.1:4176/')&&!details.url.startsWith('data:')&&!details.url.startsWith('devtools:')}));
 const {initDatabase,getDb}=require(path.join(root,'electron/database.ts'));
 await initDatabase();const db=getDb();log('database initialized');
 const branch=db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get().id;
 const actor=db.prepare('SELECT id,name FROM users LIMIT 1').get();
 const user={id:actor.id,name:actor.name,branch_id:branch,branch:{id:branch,name:'Synthetic branch'},company_id:'synthetic',role:{permissions:{all:true}}};
 const settings={business_type:'supermarket',branch_id:branch,keywords_enabled:false,allow_negative_stock:false};
 const store=require(path.join(root,'electron/services/companyWorkspace.ts')).createCompanyStore();
 store.set('auth_user',user);store.set('app_settings',settings);
 const insert=db.prepare('INSERT INTO products(id,name,sku,barcode,unit,selling_price,cost_price,is_active) VALUES(?,?,?,?,?,100,70,1)');
 const stock=db.prepare('INSERT INTO stocks(id,product_id,branch_id,quantity) VALUES(?,?,?,10)');
 const batch=db.prepare('INSERT INTO product_batches(id,product_id,branch_id,batch_number,quantity,original_quantity,cost_price,selling_price,historical_cost_known,purchase_date) VALUES(?,?,?,?,5,5,70,100,1,?)');
 const seeded=Date.now();db.transaction(()=>{for(let i=1;i<=count;i++){
  const id='perf-'+i;insert.run(id,`Benchmark item ${String(i).padStart(6,'0')}`,`BENCH-${String(i).padStart(6,'0')}`,String(6000000000000+i),'pcs');stock.run('stock-'+i,id,branch);
  for(let b=1;b<=2;b++)batch.run(`batch-${i}-${b}`,id,branch,`B-${i}-${b}`,'2026-11-01');
 }})();db.exec('ANALYZE');const seedElapsed=Date.now()-seeded;log('seeded '+count+' products');
 require(path.join(root,'electron/ipc/products.ts')).registerProductHandlers(ipcMain);
 require(path.join(root,'electron/ipc/discounts.ts')).registerDiscountHandlers();
 const fixtureRead=(channel,data)=>ipcMain.handle(channel,()=>({success:true,data}));
 fixtureRead('auth:whoami',user);fixtureRead('settings:get',settings);
 fixtureRead('admin:categories:list',[]);fixtureRead('invoices:nextNumber','PERF-ONLY-NOT-A-SALE');
 fixtureRead('holds:hubStatus',{configured:false,online:false,pending:0});fixtureRead('testing:status',{enabled:false});
 const win=new BrowserWindow({width:1536,height:864,show:false,webPreferences:{preload:path.join(root,'.phase2/build-electron/preload.js'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,offscreen:true}});
 win.webContents.setFrameRate(60);
 win.webContents.on('console-message',(_event,level,message)=>{if(level>=3){log('[renderer] '+message);console.error('[renderer]',message)}});
 log('loading renderer');
 const start=Date.now();await win.loadURL('http://127.0.0.1:4176/.phase2/perf.html');
 await win.webContents.executeJavaScript('window.__perf.ready()');log('renderer ready');
 const coldReady=Date.now()-start;
 const sample=setInterval(()=>{void win.webContents.executeJavaScript('window.__perfProgress').then(value=>log('UI phase: '+value)).catch(()=>{})},5000);
 const measurements=await win.webContents.executeJavaScript('window.__perf.run()');clearInterval(sample);
 const reload=Date.now();const reloaded=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));win.reload();await reloaded;
 await win.webContents.executeJavaScript('window.__perf.ready()');
 const result={count,batches:count*2,seed_ms:seedElapsed,cold_component_ready_ms:coldReady,warm_reload_ready_ms:Date.now()-reload,...measurements,
  boundary:'Hidden real Electron window; development Vite build; actual React/IPC/product SQLite handlers; synthetic fixture. Auth/settings/category/hub-status reads fixed; no sale, WAN, background sync, external fonts, physical scanner or printer.'};
 fs.mkdirSync(path.join(root,'.phase2/logs'),{recursive:true});
 fs.writeFileSync(path.join(root,`.phase2/logs/ui-${count}.json`),JSON.stringify(result,null,2));
 fs.writeFileSync(path.join(root,`.phase2/logs/ui-${count}.png`),(await win.webContents.capturePage()).toPNG());
 console.log('PERFORMANCE_RESULT '+JSON.stringify(result));
 clearTimeout(watchdog);win.destroy();db.close();log('complete');app.quit();
}).catch(error=>{log(error.stack);console.error(error.stack);app.exit(1)});
