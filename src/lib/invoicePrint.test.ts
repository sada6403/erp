import { describe, expect, it } from 'vitest'
import { buildInvoicePrintPayload, type InvoiceDetail } from './invoicePrint'

describe('buildInvoicePrintPayload', () => {
  it('maps database line_total and discount_amount when total/discount aliases are absent', () => {
    const detail = {
      id: 'inv-1',
      invoice_number: 'MAIN-001-INV-2026-0390',
      status: 'completed',
      bill_type: 'RETAIL',
      branch_name: 'Main Branch',
      customer_name: null,
      customer_phone: null,
      cashier_name: 'Admin',
      subtotal: 190,
      discount_amount: 0,
      tax_amount: 0,
      total_amount: 190,
      paid_amount: 190,
      due_amount: 0,
      notes: null,
      created_at: '2026-12-08T17:06:46Z',
      items: [
        {
          id: 'item-1',
          product_name: 'Vim Soap',
          sku: 'TKF-014',
          barcode: '',
          unit: 'pcs',
          quantity: 1,
          unit_price: 65,
          discount_amount: 0,
          tax_amount: 0,
          line_total: 65,
        } as unknown as InvoiceDetail['items'][number],
        {
          id: 'item-2',
          product_name: 'sudumal 50g',
          sku: '4796022841771',
          barcode: '4796022841771',
          unit: 'pcs',
          quantity: 5,
          unit_price: 25,
          discount_amount: 5,
          tax_amount: 0,
          line_total: 120,
        } as unknown as InvoiceDetail['items'][number],
      ],
      payments: [{ id: 'p-1', method: 'cash', amount: 190, reference: null, paid_at: '2026-12-08T17:06:46Z' }],
    } satisfies InvoiceDetail

    const payload = buildInvoicePrintPayload(detail)
    expect(payload.items).toEqual([
      { product_name: 'Vim Soap', sku: 'TKF-014', quantity: 1, unit_price: 65, discount_amount: 0, line_total: 65 },
      { product_name: 'sudumal 50g', sku: '4796022841771', quantity: 5, unit_price: 25, discount_amount: 5, line_total: 120 },
    ])
  })
})
