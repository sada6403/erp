import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: null as any, handlers: new Map<string, any>() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: any) => state.handlers.set(name, fn) } }))
vi.mock('../database', () => ({ getDb: () => state.db }))
vi.mock('./companyWorkspace', () => ({ createCompanyStore: () => ({ get: () => ({ id: 'cashier', branch_id: 'main', role: { permissions: { all: true } } }) }) }))
vi.mock('./syncQueue', () => ({ enqueuSync: vi.fn() }))
vi.mock('./stockSync', () => ({ syncStockRow: vi.fn() }))
import { registerReturnHandlers } from '../ipc/returns'

beforeEach(() => {
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys=ON')
  state.db.exec(`
    CREATE TABLE products(id TEXT PRIMARY KEY); INSERT INTO products VALUES('p');
    CREATE TABLE invoices(id TEXT PRIMARY KEY, branch_id TEXT, customer_id TEXT, status TEXT, bill_type TEXT, locked_at TEXT, source_order_id TEXT, due_amount REAL, total_amount REAL, delivery_fee REAL);
    INSERT INTO invoices VALUES('sale','main',NULL,'completed','RETAIL',NULL,NULL,0,90,0);
    CREATE TABLE invoice_items(id TEXT PRIMARY KEY, invoice_id TEXT REFERENCES invoices(id), product_id TEXT REFERENCES products(id), variant_id TEXT, quantity REAL, unit_price REAL, discount_amount REAL, tax_amount REAL, line_total REAL);
    INSERT INTO invoice_items VALUES('line','sale','p',NULL,1,100,10,0,90);
    CREATE TABLE returns(id TEXT PRIMARY KEY, invoice_id TEXT REFERENCES invoices(id),customer_id TEXT,reason TEXT,total_refund REAL,refund_method TEXT,notes TEXT,created_by TEXT,status TEXT,updated_at TEXT);
    CREATE TABLE return_items(id TEXT PRIMARY KEY,return_id TEXT REFERENCES returns(id),product_id TEXT REFERENCES products(id),invoice_item_id TEXT REFERENCES invoice_items(id),quantity REAL,unit_price REAL);
    CREATE TABLE stocks(id TEXT PRIMARY KEY,product_id TEXT,branch_id TEXT,warehouse_id TEXT,quantity REAL,damaged_qty REAL DEFAULT 0,updated_at TEXT);
    INSERT INTO stocks VALUES('stock','p','main',NULL,0,0,NULL);
    CREATE TABLE sale_batch_allocations(id TEXT,invoice_item_id TEXT);
    CREATE TABLE product_variant_stocks(id TEXT PRIMARY KEY,variant_id TEXT,product_id TEXT,branch_id TEXT,quantity REAL,damaged_qty REAL DEFAULT 0,updated_at TEXT);
    CREATE TABLE return_batch_allocations(id TEXT,return_id TEXT);
    CREATE TABLE stock_movements(id TEXT PRIMARY KEY,product_id TEXT,variant_id TEXT,from_branch_id TEXT,to_branch_id TEXT,quantity REAL,movement_type TEXT,reference_order_id TEXT,reference_transfer_id TEXT,reference_branch_transfer_id TEXT,notes TEXT,created_by TEXT,status TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY,user_id TEXT,branch_id TEXT,action TEXT,table_name TEXT,record_id TEXT,old_values TEXT,new_values TEXT,ip_address TEXT);
    CREATE TABLE sync_stock_baselines(record_id TEXT,quantity REAL,damaged_qty REAL);
    CREATE TABLE sync_queue(id TEXT PRIMARY KEY,table_name TEXT,record_id TEXT,operation TEXT,payload TEXT,status TEXT DEFAULT 'pending',attempts INTEGER DEFAULT 0,failure_cycles INTEGER DEFAULT 0,next_retry_at TEXT,last_error TEXT);
  `)
  registerReturnHandlers()
})
afterEach(() => state.db.close())
const item = (extra = {}) => ({ product_id: 'p', invoice_item_id: 'line', quantity: 1, unit_price: 999, ...extra })
const call = (items: any[], extra = {}) => state.handlers.get('returns:create')({}, { invoice_id: 'sale', reason: 'Customer return', refund_method: 'cash', items, ...extra })
const count = () => state.db.prepare('SELECT COUNT(*) n FROM returns').get().n

describe('AUD-002 original-sale return boundary', () => {
  it('AUD-013 rolls refund and inventory back if its outbox cannot be saved',async()=>{
    state.db.exec("CREATE TRIGGER reject_queue BEFORE INSERT ON sync_queue BEGIN SELECT RAISE(ABORT,'outbox failed'); END")
    expect((await call([item()])).success).toBe(false)
    expect(count()).toBe(0)
    expect(state.db.prepare('SELECT quantity FROM stocks').get()).toEqual({quantity:0})
  })
  it('rejects an unlinked invented return without writing inventory', async () => {
    expect((await call([item({ invoice_item_id: undefined, quantity: 100 })])).success).toBe(false)
    expect(count()).toBe(0)
  })
  it('caps cumulative duplicate line quantities atomically', async () => {
    expect((await call([item(), item()])).success).toBe(false)
    expect(count()).toBe(0)
  })
  it('refunds the original discounted amount rather than gross or submitted price', async () => {
    expect((await call([item()])).data.total_refund).toBe(90)
  })
  it('rejects product identity spoofing', async () => {
    state.db.exec("INSERT INTO products VALUES('other')")
    expect((await call([item({ product_id: 'other' })])).success).toBe(false)
    expect(count()).toBe(0)
  })
  it.each(['draft', 'cancelled', 'held'])('rejects an ineligible %s bill', async status => {
    state.db.prepare('UPDATE invoices SET status=?').run(status)
    expect((await call([item()])).success).toBe(false)
  })
  it('prevents returning an already returned quantity', async () => {
    expect((await call([item()])).success).toBe(true)
    expect((await call([item()])).success).toBe(false)
    expect(count()).toBe(1)
  })
  it('allocates invoice-wide discounts and residual cents across partial returns', async () => {
    state.db.exec('UPDATE invoice_items SET quantity=3,line_total=100,discount_amount=0;UPDATE invoices SET total_amount=90')
    const results = []
    for (let i = 0; i < 3; i++) results.push((await call([item()])).data.total_refund)
    expect(results).toEqual([30, 30, 30])
  })
  it('includes original line tax without exceeding original invoice value', async () => {
    state.db.exec('UPDATE invoice_items SET discount_amount=0,tax_amount=15,line_total=115;UPDATE invoices SET total_amount=115')
    expect((await call([item()])).data.total_refund).toBe(115)
  })
  it('replays one return operation without double refund or restock', async () => {
    const first=await call([item()],{request_id:'return-operation-001'})
    const replay=await call([item()],{request_id:'return-operation-001'})
    expect(first.success).toBe(true)
    expect(replay.data).toEqual(first.data)
    expect((await call([item()],{request_id:'RETURN-OPERATION-001'})).data).toEqual(first.data)
    expect((await call([item()],{request_id:'x'.repeat(37)})).success).toBe(false)
    expect(count()).toBe(1)
    expect(state.db.prepare('SELECT quantity FROM stocks').get()).toEqual({quantity:1})
    expect((await call([item({quantity:0.5})],{request_id:'return-operation-001'})).success).toBe(false)
  })
  it('restores and cancels the original branch variant quantity atomically', async () => {
    state.db.exec("UPDATE invoice_items SET variant_id='small';INSERT INTO product_variant_stocks VALUES('vs','small','p','main',0,0,NULL)")
    const result=await call([item()])
    expect(result.success).toBe(true)
    expect(state.db.prepare('SELECT quantity FROM product_variant_stocks').get()).toEqual({quantity:1})
    expect((await state.handlers.get('returns:cancel')({},result.data.id)).success).toBe(true)
    expect(state.db.prepare('SELECT quantity FROM product_variant_stocks').get()).toEqual({quantity:0})
  })
})
