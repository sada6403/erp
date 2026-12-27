import type Database from 'better-sqlite3'
import { stockRequestFingerprint, type AuthoritySale, type AuthorityReceipt } from './stockAuthority'

type IntentRow = {operation_id:string;request_hash:string;payload:string;state:'pending'|'accepted'|'installed'|'conflict';receipt:string|null}

/** A transport intent belongs in the billing database, not a second outbox DB.
 * No caller may report a completed local sale before its installer commits.
 * Accepted rows survive installer failures and are never silently deleted. */
export class TerminalStockQueue {
  private running = false
  constructor(readonly db: Database.Database, readonly branchId: string, readonly terminalId: string) {
    if (!branchId || !/^[A-Za-z0-9_-]{1,40}$/.test(terminalId)) throw new Error('Invalid stock queue identity')
    db.exec(`CREATE TABLE IF NOT EXISTS local_branch_stock_identity (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), branch_id TEXT NOT NULL, terminal_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_branch_sale_intents (
        operation_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, payload TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','installed','conflict')),
        receipt TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE INDEX IF NOT EXISTS local_branch_sale_pending ON local_branch_sale_intents(state,created_at);`)
    const previous = db.prepare('SELECT branch_id,terminal_id FROM local_branch_stock_identity WHERE singleton=1').get() as {branch_id:string;terminal_id:string}|undefined
    if (previous && (previous.branch_id !== branchId || previous.terminal_id !== terminalId)) throw new Error('Cannot reassign a terminal stock queue; reconcile pending records first')
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='branch_billing_identity'").get()) {
      const billing=db.prepare('SELECT branch_id,terminal_id FROM branch_billing_identity WHERE singleton=1').get() as {branch_id:string;terminal_id:string}|undefined
      if(billing && (billing.branch_id!==branchId || billing.terminal_id!==terminalId)) throw new Error('Stock queue does not match the billing database identity')
    }
    db.prepare('INSERT OR IGNORE INTO local_branch_stock_identity VALUES(1,?,?)').run(branchId,terminalId)
  }

  enqueue(sale: AuthoritySale) {
    if (!/^[a-z0-9_-]{8,36}$/.test(sale?.operation_id || '')) throw new Error('Stable stock operation ID is required')
    const fingerprint = stockRequestFingerprint(sale)
    return this.db.transaction(() => {
      const previous = this.get(sale.operation_id)
      if (previous) {
        if (previous.request_hash !== fingerprint) throw new Error('Pending stock operation ID reused with different content')
        return previous.state
      }
      this.db.prepare('INSERT INTO local_branch_sale_intents(operation_id,request_hash,payload) VALUES(?,?,?)').run(sale.operation_id,fingerprint,JSON.stringify(sale))
      return 'pending' as const
    }).immediate()
  }

  private get(id: string) {
    return this.db.prepare('SELECT * FROM local_branch_sale_intents WHERE operation_id=?').get(id) as IntentRow|undefined
  }

  private validateReceipt(sale: AuthoritySale, receipt: AuthorityReceipt) {
    if (!receipt || receipt.operation_id !== sale.operation_id || receipt.terminal_id !== this.terminalId || receipt.branch_id !== this.branchId || !Number.isSafeInteger(receipt.version) || receipt.version < 1 || !Array.isArray(receipt.allocations)) throw new Error('Hub returned an invalid stock receipt')
    const expected = new Map<string,number>(),actual = new Map<string,number>()
    for (const item of sale.items) {
      const key=JSON.stringify([item.product_id,item.variant_id||''])
      expected.set(key,(expected.get(key)||0)+Math.round(item.quantity*1e6))
    }
    for (const item of receipt.allocations) {
      const quantity=item.quantity*1e6,rounded=Math.round(quantity)
      if (!item.batch_id || !item.metadata || item.metadata.id!==item.batch_id || item.metadata.product_id!==item.product_id || (item.metadata.variant_id||'')!==item.variant_id || !Number.isSafeInteger(rounded) || rounded<=0 || Math.abs(quantity-rounded)>0.001) throw new Error('Hub returned invalid batch allocation')
      const key=JSON.stringify([item.product_id,item.variant_id||''])
      actual.set(key,(actual.get(key)||0)+rounded)
    }
    if (expected.size!==actual.size || [...expected].some(([key,quantity])=>actual.get(key)!==quantity)) throw new Error('Hub stock allocation does not match the sale')
  }

  async flush(send: (sale:AuthoritySale)=>Promise<AuthorityReceipt>, install: (sale:AuthoritySale,receipt:AuthorityReceipt)=>unknown, limit=20) {
    if (this.running) return
    this.running=true
    try {
      for(let n=0;n<Math.max(1,Math.min(limit,100));n++) {
        const row=this.db.prepare("SELECT * FROM local_branch_sale_intents WHERE state IN ('pending','accepted') ORDER BY CASE state WHEN 'accepted' THEN 0 ELSE 1 END,rowid LIMIT 1").get() as IntentRow|undefined
        if(!row) return
        const sale=JSON.parse(row.payload) as AuthoritySale
        try {
          let receipt:AuthorityReceipt
          if(row.state==='accepted') receipt=JSON.parse(row.receipt!)
          else {
            this.db.prepare("UPDATE local_branch_sale_intents SET attempts=attempts+1,updated_at=datetime('now') WHERE operation_id=?").run(row.operation_id)
            receipt=await send(sale)
            this.validateReceipt(sale,receipt)
            this.db.prepare("UPDATE local_branch_sale_intents SET state='accepted',receipt=?,last_error=NULL,updated_at=datetime('now') WHERE operation_id=? AND state='pending'").run(JSON.stringify(receipt),row.operation_id)
          }
          this.validateReceipt(sale,receipt)
          this.db.transaction(()=>{
            const current=this.get(row.operation_id)
            if(current?.state==='installed') return
            if(current?.state!=='accepted' || current.receipt!==JSON.stringify(receipt)) throw new Error('Stock intent changed before installation')
            if(install.constructor.name==='AsyncFunction') throw new Error('Stock receipt installer must be synchronous')
            const installed=install(sale,receipt)
            if(installed && typeof (installed as Promise<unknown>).then==='function') throw new Error('Stock receipt installer must be synchronous')
            this.db.prepare("UPDATE local_branch_sale_intents SET state='installed',last_error=NULL,updated_at=datetime('now') WHERE operation_id=? AND state='accepted'").run(row.operation_id)
          }).immediate()
        } catch(error) {
          const message=(error as Error).message || 'Stock submission failed'
          const accepted=this.get(row.operation_id)?.state==='accepted'
          // A negative authoritative response is a visible conflict. Network or
          // local persistence failures remain retryable under the same ID.
          const conflict=!accepted && (error as {status?:number}).status===409
          this.db.prepare("UPDATE local_branch_sale_intents SET state=CASE WHEN ? THEN 'conflict' ELSE state END,last_error=?,updated_at=datetime('now') WHERE operation_id=?").run(conflict?1:0,message,row.operation_id)
          throw error
        }
      }
    } finally {this.running=false}
  }

  status() {
    return this.db.prepare('SELECT operation_id,state,attempts,last_error,created_at,updated_at FROM local_branch_sale_intents ORDER BY rowid DESC LIMIT 100').all()
  }
}
