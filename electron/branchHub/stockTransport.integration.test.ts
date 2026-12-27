import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {mkdtempSync,rmSync} from 'fs'
import os from 'os'
import path from 'path'
import Database from 'better-sqlite3'
import {createBranchHub} from './server'
import {TerminalHubClient,HubTransportError} from './client'
import {TerminalStockQueue} from './stockQueue'
import type {AuthoritySale,AuthorityReceipt} from './stockAuthority'

const tokens=Object.fromEntries(Array.from({length:6},(_,i)=>[`T${i+1}`,String.fromCharCode(97+i).repeat(32)]))
let directory:string,hub:ReturnType<typeof createBranchHub>,port:number
let clients:TerminalHubClient[],databases:Database.Database[],queues:TerminalStockQueue[]
const operation=(id:number,quantity=10):AuthoritySale=>({operation_id:`transport-sale-${String(id).padStart(8,'0')}`,items:[{product_id:'milk',quantity}],invoice:{id:`invoice-${id}`,total:quantity*100}})
const remaining=()=>(hub.store.db.prepare('SELECT SUM(remaining_units)/1000000.0 quantity FROM authority_inventory_batches').get() as {quantity:number}).quantity
function createServer(protocol:2|undefined=2){return createBranchHub({branchId:'branch',database:path.join(directory,'hub.db'),terminals:tokens,stockAuthorityProtocol:protocol})}
const installer=(index:number)=>(sale:AuthoritySale,receipt:AuthorityReceipt)=>{
  databases[index].prepare('INSERT INTO installed_sales VALUES(?,?,?)').run(sale.operation_id,receipt.version,JSON.stringify(sale))
}
const sender=(index:number)=>(sale:AuthoritySale)=>clients[index].submitStockSale(sale)
beforeEach(async()=>{
 directory=mkdtempSync(path.join(os.tmpdir(),'stock-transport-'))
 hub=createServer();port=await hub.listen(0)
 hub.authority!.initializeOpening([{id:'milk-batch',product_id:'milk',quantity:100,unit_cost:70,received_date:'2026-11-01'}])
 clients=[];databases=[];queues=[]
 for(let index=0;index<5;index++){
  const terminalId=`T${index+1}`
  clients.push(new TerminalHubClient({url:`http://127.0.0.1:${port}`,branchId:'branch',terminalId,token:tokens[terminalId]},path.join(directory,`${terminalId}-transport.db`)))
  const db=new Database(path.join(directory,`${terminalId}-billing.db`));db.pragma('journal_mode=WAL');db.pragma('synchronous=FULL')
  db.exec('CREATE TABLE installed_sales(id TEXT PRIMARY KEY,stock_version INTEGER,payload TEXT)')
  databases.push(db);queues.push(new TerminalStockQueue(db,'branch',terminalId))
 }
})
afterEach(async()=>{
 for(const client of clients)await client.close()
 for(const db of databases)db.close()
 await hub.close()
 if(path.dirname(path.resolve(directory))!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('stock-transport-'))throw new Error('Unsafe fixture cleanup')
 rmSync(directory,{recursive:true,force:true})
})

it('records five HTTP terminal submissions in five billing files and leaves 50 from 100',async()=>{
 for(let i=0;i<5;i++)queues[i].enqueue(operation(i))
 await Promise.all(queues.map((queue,i)=>queue.flush(sender(i),installer(i))))
 expect(remaining()).toBe(50)
 for(let i=0;i<5;i++){
  expect(databases[i].prepare('SELECT count(*) n FROM installed_sales').get()).toEqual({n:1})
  expect(queues[i].status()[0]).toMatchObject({state:'installed',attempts:1,last_error:null})
  const changes=await clients[i].stockChanges(0)
  expect(changes.branch_id).toBe('branch');expect(changes.events).toHaveLength(5)
 }
 expect(hub.authority!.status()).toMatchObject({version:5,pending_events:5})
})

it('enforces the final-unit policy across simultaneous authenticated HTTP clients',async()=>{
 hub.store.db.prepare('UPDATE authority_inventory_batches SET remaining_units=1000000').run()
 queues.forEach((queue,i)=>queue.enqueue(operation(i,1)))
 const results=await Promise.allSettled(queues.map((queue,i)=>queue.flush(sender(i),installer(i))))
 expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1)
 expect(remaining()).toBe(0)
 expect(queues.flatMap(queue=>queue.status()).filter((row:any)=>row.state==='installed')).toHaveLength(1)
 expect(queues.flatMap(queue=>queue.status()).filter((row:any)=>row.state==='conflict')).toHaveLength(4)
 expect(hub.authority!.changes(0)).toHaveLength(1)
})

it('recovers a lost acknowledgement across hub and terminal database reopen without duplicate stock',async()=>{
 queues[0].enqueue(operation(1))
 await expect(queues[0].flush(async sale=>{await clients[0].submitStockSale(sale);throw new HubTransportError('Acknowledgement lost')},installer(0))).rejects.toThrow('lost')
 expect(remaining()).toBe(90)
 expect(queues[0].status()[0]).toMatchObject({state:'pending'})
 await hub.close();hub=createServer();await hub.listen(port)
 databases[0].close();databases[0]=new Database(path.join(directory,'T1-billing.db'))
 databases[0].pragma('journal_mode=WAL');databases[0].pragma('synchronous=FULL')
 queues[0]=new TerminalStockQueue(databases[0],'branch','T1')
 await queues[0].flush(sender(0),installer(0))
 expect(remaining()).toBe(90)
 expect(hub.authority!.changes(0)).toHaveLength(1)
 expect(databases[0].prepare('SELECT count(*) n FROM installed_sales').get()).toEqual({n:1})
 expect(queues[0].status()[0]).toMatchObject({state:'installed',attempts:2})
})

it('retains a hub-accepted receipt when local installation fails and retries installation without resubmitting',async()=>{
 queues[0].enqueue(operation(1))
 await expect(queues[0].flush(sender(0),(sale,receipt)=>{installer(0)(sale,receipt);throw new Error('local installation failed')})).rejects.toThrow('installation failed')
 expect(remaining()).toBe(90)
 expect(databases[0].prepare('SELECT count(*) n FROM installed_sales').get()).toEqual({n:0})
 expect(queues[0].status()[0]).toMatchObject({state:'accepted'})
 const send=vi.fn().mockRejectedValue(new Error('Must not resubmit accepted operation'))
 await queues[0].flush(send,installer(0));expect(send).not.toHaveBeenCalled()
 expect(queues[0].status()[0]).toMatchObject({state:'installed',last_error:null})
})

it('does not install a disconnected pending sale under the zero offline budget policy',async()=>{
 await hub.close()
 queues[0].enqueue(operation(1))
 await expect(queues[0].flush(sender(0),installer(0))).rejects.toThrow()
 expect(queues[0].status()[0]).toMatchObject({state:'pending'})
 expect(databases[0].prepare('SELECT count(*) n FROM installed_sales').get()).toEqual({n:0})
 hub=createServer();await hub.listen(port)
 await queues[0].flush(sender(0),installer(0))
 expect(remaining()).toBe(90)
 expect(queues[0].status()[0]).toMatchObject({state:'installed'})
})

it('retains out-of-order business IDs and resumes the authority event cursor',async()=>{
 for(const id of [5,1,4,2,3]){queues[0].enqueue(operation(id));await queues[0].flush(sender(0),installer(0))}
 const changes=await clients[0].stockChanges(2)
 expect(changes.events.map(row=>row.version)).toEqual([3,4,5])
 expect(remaining()).toBe(50)
 expect(databases[0].prepare('SELECT count(*) n FROM installed_sales').get()).toEqual({n:5})
})

it('serializes local installation across two queue instances sharing one billing file',async()=>{
 const second=new TerminalStockQueue(databases[0],'branch','T1')
 queues[0].enqueue(operation(1))
 let delivered=0,release!:()=>void
 const both=new Promise<void>(resolve=>{release=resolve})
 const send=async(sale:AuthoritySale)=>{const receipt=await sender(0)(sale);if(++delivered===2)release();await both;return receipt}
 const install=vi.fn(installer(0))
 await Promise.all([queues[0].flush(send,install),second.flush(send,install)])
 expect(install).toHaveBeenCalledTimes(1)
 expect(remaining()).toBe(90)
 expect(queues[0].status()[0]).toMatchObject({state:'installed'})
})

it('supports more than five configured terminal identities without changing existing credentials',async()=>{
 const client=new TerminalHubClient({url:`http://127.0.0.1:${port}`,branchId:'branch',terminalId:'T6',token:tokens.T6},path.join(directory,'T6-transport.db'))
 clients.push(client)
 expect((await client.submitStockSale(operation(6,1))).terminal_id).toBe('T6')
 expect(remaining()).toBe(99)
})

it('keeps protocol1 disabled for stock submission and preserves a rejected intent',async()=>{
 await hub.close();hub=createBranchHub({branchId:'branch',database:path.join(directory,'legacy-hub.db'),terminals:tokens});await hub.listen(port)
 queues[0].enqueue(operation(1))
 await expect(queues[0].flush(sender(0),installer(0))).rejects.toThrow('not enabled')
 expect(queues[0].status()[0]).toMatchObject({state:'conflict'})
 expect(databases[0].prepare('SELECT count(*) n FROM installed_sales').get()).toEqual({n:0})
})

it('fences legacy rollback after an authority opening and rejects legacy stock deltas',async()=>{
 await expect((clients[0] as any).request('/v1/events',{events:[{event_id:'legacy-movement',kind:'stock.delta',payload:{product_id:'milk',delta:-1}}]})).rejects.toThrow('reconciliation')
 expect(remaining()).toBe(100)
 await hub.close()
 expect(()=>createBranchHub({branchId:'branch',database:path.join(directory,'hub.db'),terminals:tokens})).toThrow('refusing a legacy')
})

it('rejects changed intent content, wrong terminal assignment and an asynchronous installer',async()=>{
 queues[0].enqueue(operation(1))
 expect(()=>queues[0].enqueue(operation(1,11))).toThrow('reused')
 expect(()=>new TerminalStockQueue(databases[0],'branch','T2')).toThrow('reassign')
 let called=false
 await expect(queues[0].flush(sender(0),async()=>{called=true})).rejects.toThrow('synchronous')
 expect(called).toBe(false)
 expect(queues[0].status()[0]).toMatchObject({state:'accepted'})
 expect(remaining()).toBe(90)
})
