import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import { BranchHubStore } from './store'
import { BranchStockAuthority, type AuthoritySale } from './stockAuthority'

let directory: string, store: BranchHubStore, authority: BranchStockAuthority
const sale = (operation: number, quantity = 10): AuthoritySale => ({
  operation_id: `stock-sale-${String(operation).padStart(8,'0')}`,
  items:[{product_id:'milk',quantity}], invoice:{total:quantity*100},
})
const remaining = () => (store.db.prepare('SELECT SUM(remaining_units)/1000000.0 quantity FROM authority_inventory_batches').get() as {quantity:number}).quantity
beforeEach(() => {
  directory=mkdtempSync(path.join(os.tmpdir(),'stock-authority-'))
  store=new BranchHubStore(path.join(directory,'hub.db'),'branch')
  authority=new BranchStockAuthority(store,()=>new Date('2026-11-29T06:00:00Z'))
})
afterEach(() => {
  store.close()
  if(path.dirname(path.resolve(directory))!==path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('stock-authority-')) throw new Error('Unsafe fixture cleanup')
  rmSync(directory,{recursive:true,force:true})
})
function opening(quantity: number) {
  authority.initializeOpening([{id:'batch',product_id:'milk',quantity,unit_cost:70,received_date:'2026-11-01',supplier_id:'supplier',purchase_id:'purchase'}])
}

it('records all five terminal sales and leaves 50 from 100', async () => {
  opening(100)
  const receipts=await Promise.all(Array.from({length:5},(_,i)=>Promise.resolve().then(()=>authority.acceptSale(`T${i}`,sale(i)))))
  expect(new Set(receipts.map(receipt=>receipt.operation_id)).size).toBe(5)
  expect(remaining()).toBe(50)
  expect(authority.changes(0)).toHaveLength(5)
  expect(store.db.prepare('SELECT count(*) n FROM authority_inventory_outbox WHERE acknowledged_at IS NULL').get()).toEqual({n:5})
})

it('accepts just one final-unit contender without discarding its sale', async () => {
  opening(1)
  const results=await Promise.allSettled(Array.from({length:5},(_,i)=>Promise.resolve().then(()=>authority.acceptSale(`T${i}`,sale(i,1)))))
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1)
  expect(results.filter(result=>result.status==='rejected')).toHaveLength(4)
  expect(remaining()).toBe(0)
  expect(authority.changes(0)).toHaveLength(1)
})

it('replays after a hub reopen and rejects changed payload or ownership', () => {
  opening(10)
  const accepted=authority.acceptSale('T1',sale(1,2))
  store.close()
  store=new BranchHubStore(path.join(directory,'hub.db'),'branch')
  authority=new BranchStockAuthority(store)
  expect(authority.acceptSale('T1',sale(1,2))).toEqual(accepted)
  expect(remaining()).toBe(8)
  expect(()=>authority.acceptSale('T2',sale(1,2))).toThrow('reused')
  expect(()=>authority.acceptSale('T1',sale(1,3))).toThrow('reused')
})

it('retains reordered distinct operations and uses a contiguous authority cursor', () => {
  opening(100)
  for(const id of [5,1,4,2,3]) authority.acceptSale(`T${id}`,sale(id))
  expect(remaining()).toBe(50)
  expect(authority.changes(2).map((row:any)=>row.version)).toEqual([3,4,5])
  expect(authority.changes(0)).toHaveLength(5)
})

it('uses FEFO, retains source cost and references and never consumes expired stock', () => {
  authority.initializeOpening([
    {id:'expired',product_id:'milk',quantity:5,unit_cost:1,received_date:'2026-01-01',expiry_date:'2026-11-28'},
    {id:'later',product_id:'milk',quantity:2,unit_cost:80,received_date:'2026-11-01',expiry_date:'2026-12-30'},
    {id:'earlier',product_id:'milk',quantity:2,unit_cost:60,received_date:'2026-11-02',expiry_date:'2026-12-01',supplier_id:'source',purchase_id:'receipt'},
  ])
  const accepted=authority.acceptSale('T1',sale(1,3))
  expect(accepted.allocations.map(row=>[row.batch_id,row.quantity,row.metadata.unit_cost])).toEqual([['earlier',2,60],['later',1,80]])
  expect(accepted.allocations[0].metadata).toMatchObject({supplier_id:'source',purchase_id:'receipt',expiry_date:'2026-12-01'})
  expect(()=>authority.acceptSale('T2',sale(2,2))).toThrow('Insufficient')
  expect(remaining()).toBe(6)
})

it('orders equal receipt dates by persisted sequence and preserves unknown cost', () => {
  authority.initializeOpening([
    {id:'z-first',product_id:'milk',quantity:1,unit_cost:null,received_date:'2026-11-01'},
    {id:'a-second',product_id:'milk',quantity:1,unit_cost:90,received_date:'2026-11-01'},
  ])
  const accepted=authority.acceptSale('T1',sale(1,1))
  expect(accepted.allocations[0].batch_id).toBe('z-first')
  expect(accepted.allocations[0].metadata.unit_cost).toBeNull()
})

it('rolls allocations, accepted receipt, version and event back on outbox failure', () => {
  opening(10)
  store.db.exec("CREATE TRIGGER reject_authority_outbox BEFORE INSERT ON authority_inventory_outbox BEGIN SELECT RAISE(ABORT,'outbox failed'); END")
  expect(()=>authority.acceptSale('T1',sale(1))).toThrow('outbox failed')
  expect(remaining()).toBe(10)
  expect(authority.changes(0)).toHaveLength(0)
  expect(store.db.prepare('SELECT count(*) n FROM authority_sale_receipts').get()).toEqual({n:0})
  store.db.exec('DROP TRIGGER reject_authority_outbox')
  expect(authority.acceptSale('T1',sale(1)).version).toBe(1)
})

it('combines duplicate item demand atomically and fences a different opening', () => {
  opening(10)
  expect(()=>authority.acceptSale('T1',{...sale(1),items:[{product_id:'milk',quantity:6},{product_id:'milk',quantity:6}]})).toThrow('Insufficient')
  expect(remaining()).toBe(10)
  opening(10)
  expect(()=>opening(11)).toThrow('different opening')
  expect(()=>authority.acceptSale('T1',sale(1,0.0000001))).toThrow('six decimal')
})

for (const phase of ['before-commit','after-commit'] as const) {
 it(`recovers after forced process termination ${phase}`, async () => {
  opening(10)
  store.close()
  const script = `
    const fs=require('fs'), ts=require(process.argv[1]+'/node_modules/typescript');
    require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
      compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}
    }).outputText,file);
    const {BranchHubStore}=require(process.argv[1]+'/electron/branchHub/store.ts');
    const {BranchStockAuthority}=require(process.argv[1]+'/electron/branchHub/stockAuthority.ts');
    const store=new BranchHubStore(process.argv[2],'branch');
    const authority=new BranchStockAuthority(store);
    const barrier=()=>{process.stdout.write('CRASH_BARRIER\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);};
    if(process.argv[3]==='before-commit') {
      store.db.function('crash_barrier',barrier);
      store.db.exec('CREATE TRIGGER pause_outbox BEFORE INSERT ON authority_inventory_outbox BEGIN SELECT crash_barrier(); END');
    }
    authority.acceptSale('T1',${JSON.stringify(sale(1,2))});
    barrier();
  `
  const child=spawn(process.execPath,['-e',script,process.cwd(),path.join(directory,'hub.db'),phase],{
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true,
  })
  try {
    await new Promise<void>((resolve,reject)=>{
      let output='',error=''
      const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Crash fixture did not reach barrier: '+error))},15000)
      child.stdout.on('data',chunk=>{output+=String(chunk);if(output.includes('CRASH_BARRIER')){clearTimeout(timer);resolve()}})
      child.stderr.on('data',chunk=>{error+=String(chunk)})
      child.once('error',err=>{clearTimeout(timer);reject(err)})
      child.once('exit',code=>{clearTimeout(timer);if(!output.includes('CRASH_BARRIER'))reject(new Error('Crash fixture exited '+code+': '+error))})
    })
    await new Promise<void>((resolve)=>{child.once('exit',()=>resolve());child.kill('SIGKILL')})
  } finally {
    if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
    store=new BranchHubStore(path.join(directory,'hub.db'),'branch')
    authority=new BranchStockAuthority(store)
  }
  store.db.exec('DROP TRIGGER IF EXISTS pause_outbox')
  expect(store.db.pragma('integrity_check',{simple:true})).toBe('ok')
  expect(remaining()).toBe(phase==='before-commit'?10:8)
  expect(authority.changes(0)).toHaveLength(phase==='before-commit'?0:1)
  expect(authority.acceptSale('T1',sale(1,2)).version).toBe(1)
  expect(remaining()).toBe(8)
  expect(authority.changes(0)).toHaveLength(1)
 },25000)
}
