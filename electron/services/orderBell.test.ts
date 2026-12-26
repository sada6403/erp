import { describe, expect, it, vi } from 'vitest'
import { notifyNewAppOrders } from './orderBell'

// better-sqlite3 here is built for Electron, so the database is a small stand-in that answers the three queries by their text.
type Row = Record<string, unknown>
function fakeDb(orders: Row[], items: Record<string, Array<{ name: string; quantity: number }>>, told: string[] = []) {
  return {
    told,
    prepare: (sql: string) => ({
      all: (id?: string) => (sql.includes('FROM customer_orders') ? orders : (items[String(id)] ?? [])),
      get: (like?: string) => (sql.includes('FROM notifications') && told.some(t => String(like).includes(t)) ? { 1: 1 } : undefined),
    }),
  } as never
}
const base = { branch_id: 'b1', customer_name: 'Fake Customer', customer_phone: '0771110001', customer_address: '1 Test Road', total_amount: 900, wallet_amount: 300 }

describe('POS bell for new app orders', () => {
  it('announces a new app order once, with products, total and address', () => {
    const told: string[] = []
    const db = fakeDb([{ ...base, id: 'a', order_number: 'ONL-1' }], { a: [{ name: 'Tomato Seeds', quantity: 4 }] }, told)
    const seen: string[] = []
    const notify = vi.fn((_t: string, _title: string, message: string, data: Row, _target?: unknown) => { seen.push(message); told.push(`"order_id":"${data.order_id}"`) })
    expect(notifyNewAppOrders(db, notify as never)).toBe(1)
    expect(seen[0]).toContain('Tomato Seeds x 4')
    expect(seen[0]).toContain('Total Rs.900.00, wallet Rs.300.00')
    expect(seen[0]).toContain('1 Test Road')
    expect(notify.mock.calls[0][4]).toEqual({ branchId: 'b1', requiredPermission: 'pos' })
    expect(notifyNewAppOrders(db, notify as never)).toBe(0) // not again
  })
  it('does not announce an order whose lines have not arrived yet', () => {
    const notify = vi.fn()
    expect(notifyNewAppOrders(fakeDb([{ ...base, id: 'e', order_number: 'ONL-2' }], {}), notify as never)).toBe(0)
    expect(notify).not.toHaveBeenCalled()
  })
  it('asks only for recent pending app orders', () => {
    let sql = ''
    const db = { prepare: (s: string) => { if (s.includes('FROM customer_orders')) sql = s; return { all: () => [], get: () => undefined } } } as never
    notifyNewAppOrders(db, vi.fn() as never)
    expect(sql).toContain("channel = 'app'"); expect(sql).toContain("status = 'pending'"); expect(sql).toContain("'-2 days'")
  })
})
