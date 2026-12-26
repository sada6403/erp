import { describe, expect, it } from 'vitest'
import { buildOrderHtml, orderPdfName, orderPdfScope } from './orderPdf'

const order = {
  order_number: 'ONL-1042', channel: 'app', branch_name: 'Main', created_at: '2026-12-26 10:00:00', status: 'pending',
  customer_name: 'Fake <Customer>', customer_phone: '0771110001', customer_address: '12 Test Road, Colombo', delivery_fee: 200, total_amount: 1400, wallet_amount: 800, paid_amount: 0,
  payment_method: 'cod', placed_by: { type: 'agent', name: 'Fake Agent' }, on_behalf_of: 'Fake Customer',
  items: [{ product_name: 'Tomato Seeds', quantity: 4, unit: 'pkt', unit_price: 150, line_total: 600 }, { product_name: 'Basil', variant_name: '50g', quantity: 2, unit: 'pkt', unit_price: 300, line_total: 600 }],
}

describe('order PDF page', () => {
  it('lists the products, quantities, totals, the wallet/COD split and the address', () => {
    const h = buildOrderHtml(order, new Date('2026-12-26T10:30:00Z'))
    expect(h).toContain('Order ONL-1042')
    expect(h).toContain('Tomato Seeds')
    expect(h).toContain('Basil (50g)')
    expect(h).toContain('4 pkt')
    expect(h).toContain('Rs 600.00')
    expect(h).toContain('Rs 1,400.00')
    expect(h).toContain('- Rs 800.00') // from wallet
    expect(h).toContain('Rs 600.00</td></tr></table>') // the cash on delivery left
    expect(h).toContain('12 Test Road, Colombo')
    expect(h).toContain('Fake Agent (agent, on behalf of Fake Customer)')
  })
  it('escapes customer text and names the file after the order', () => {
    expect(buildOrderHtml(order)).toContain('Fake &lt;Customer&gt;')
    expect(orderPdfName(order)).toBe('order-ONL-1042.pdf')
    expect(orderPdfName({ order_number: '../x' })).toBe('order-x.pdf')
  })
})

describe('who may download the order PDF', () => {
  it('Super Admin: any branch; branch manager: only their own branch', () => {
    expect(orderPdfScope({ branch_id: null }, { all: true })).toEqual({ allowed: true, branchLimit: null })
    expect(orderPdfScope({ branch_id: 'br-a' }, { employees: true, pos: true })).toEqual({ allowed: true, branchLimit: 'br-a' })
  })
  it('cashiers, other roles and a manager with no branch are refused', () => {
    expect(orderPdfScope({ branch_id: 'br-a' }, { pos: true }).allowed).toBe(false)
    expect(orderPdfScope({ branch_id: 'br-a' }, { inventory: true, chits: true }).allowed).toBe(false)
    expect(orderPdfScope({ branch_id: null }, { employees: true }).allowed).toBe(false)
    expect(orderPdfScope(undefined, {}).allowed).toBe(false)
  })
})
