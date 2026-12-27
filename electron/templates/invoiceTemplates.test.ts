import { describe, it, expect } from 'vitest'
import {
  resolveInvoiceHtml,
  formatReceiptDate,
  type InvoicePayload,
} from './invoiceTemplates'

function makePayload(overrides: Partial<InvoicePayload> = {}): InvoicePayload {
  return {
    invoice_number: 'INV-2026-0001',
    invoice_date: '2026-12-27T03:15:25.000Z',
    cashier_name: 'Kasun',
    customer_name: 'Walk-in',
    items: [
      {
        product_name: 'Organic Green Tea',
        sku: 'TEA-001',
        quantity: 2,
        unit_price: 135,
        discount_amount: 0,
        line_total: 270,
      },
    ],
    subtotal: 270,
    discount_amount: 0,
    tax_amount: 0,
    total_amount: 270,
    paid_amount: 300,
    change_amount: 30,
    payment_method: 'cash',
    ...overrides,
  }
}

describe('invoiceTemplates — thermal receipt & preservation', () => {
  it('renders dedicated 80mm thermal receipt HTML with dynamic height and explicit separators', async () => {
    const html = await resolveInvoiceHtml(
      makePayload(),
      {
        company_name: 'Nature Plantation',
        company_address: '123 Main St',
        company_phone: '011-2345678',
        currency_symbol: 'Rs.',
        invoice_thermal_paper_type: '80mm',
        invoice_thermal_header_message: 'Welcome to our store',
      },
      'thermal',
    )

    expect(html).toContain('@page{size:80mm auto;margin:0}')
    expect(html).not.toContain('297mm')
    expect(html).toContain('width:100%')
    expect(html).toContain('max-width:80mm')
    expect(html).toContain('SALES RECEIPT')
    expect(html).not.toContain('Official Tax Invoice')
    expect(html).not.toContain('Product / Description')

    // Explicit spaces/separators so text-only drivers never concatenate labels & values
    expect(html).toContain('Receipt No: ')
    expect(html).toContain('Date: ')
    expect(html).toContain('Subtotal: ')
    expect(html).toContain('TOTAL: ')
    expect(html).toContain('Amount Paid: ')
    expect(html).toContain('Cash: ')
    expect(html).toContain('Change: ')
    expect(html).toContain('2 x Rs.135.00')
    expect(html).toContain(' Rs.270.00')
  })

  it('supports 58mm thermal receipt paper width with dynamic height', async () => {
    const html = await resolveInvoiceHtml(
      makePayload(),
      {
        company_name: 'Nature Plantation',
        currency_symbol: 'Rs.',
        invoice_thermal_paper_type: '58mm',
      },
      'thermal',
    )

    expect(html).toContain('@page{size:58mm auto;margin:0}')
    expect(html).toContain('max-width:58mm')
    expect(html).toContain('paper-58mm')
    expect(html).not.toContain('297mm')
  })

  it('formats ISO invoice_date cleanly and preserves already-formatted dates', async () => {
    const formatted = formatReceiptDate('2026-12-27T03:15:25.000Z')
    expect(formatted).not.toContain('T03:15:25')
    expect(formatted).toMatch(/\d{2}\s+[A-Za-z]{3}\s+2026/)
    expect(formatted).toMatch(/\b(AM|PM)\b/)

    const alreadyFormatted = '27 Dec 2026, 08:45 AM'
    expect(formatReceiptDate(alreadyFormatted)).toBe(alreadyFormatted)

    const thermalHtml = await resolveInvoiceHtml(
      makePayload({ invoice_date: '2026-12-27T03:15:25.000Z' }),
      { invoice_thermal_paper_type: '80mm' },
      'thermal',
    )
    expect(thermalHtml).not.toContain('2026-12-27T03:15:25.000Z')
    expect(thermalHtml).toContain(formatted)
  })

  it('preserves A4 letterhead template, pre-printed dot mode, and custom thermal JSON layout', async () => {
    const a4Html = await resolveInvoiceHtml(
      makePayload({ invoice_design: 'a4' }),
      { company_name: 'Nature Plantation', invoice_a4_paper_type: 'A4' },
      'a4',
    )
    expect(a4Html).toContain('@page{size:A4;margin:0}')
    expect(a4Html).toContain('Official Tax Invoice')
    expect(a4Html).toContain('Product / Description')

    const dotPreprintedHtml = await resolveInvoiceHtml(
      makePayload({ invoice_design: 'dot' }),
      { invoice_dot_preprinted_mode: true },
      'dot',
    )
    expect(dotPreprintedHtml).toContain('241mm 279mm')

    const customThermalHtml = await resolveInvoiceHtml(
      makePayload(),
      {
        invoice_thermal_custom_layout_json: JSON.stringify({
          enabled: true,
          page: { w: 80, h: 200 },
          prePrinted: false,
          calibration: { offsetX: 0, offsetY: 0 },
          elements: [
            { id: 'lbl', type: 'text', staticText: 'CUSTOM THERMAL', x: 5, y: 5 },
          ],
          itemTable: { x: 5, y: 20, rowHeight: 5, columns: [] },
          totals: {},
        }),
      },
      'thermal',
    )
    expect(customThermalHtml).toContain('CUSTOM THERMAL')
    expect(customThermalHtml).toContain('size: 80mm 200mm')
  })

  it('renders SmartBuy voucher block on both thermal receipts and A4 invoices', async () => {
    const payloadWithVoucher = makePayload({
      smartbuy_voucher: {
        code: 'SB-998877',
        scheme_name: 'Loyalty Bonus',
        amount_used: 100,
        balance: 400,
      },
    })

    const thermalHtml = await resolveInvoiceHtml(
      payloadWithVoucher,
      { currency_symbol: 'Rs.', invoice_thermal_paper_type: '80mm' },
      'thermal',
    )
    expect(thermalHtml).toContain('data-smartbuy-voucher="true"')
    expect(thermalHtml).toContain('SB-998877')
    expect(thermalHtml).toContain('Loyalty Bonus')
    expect(thermalHtml).toContain('Rs.100.00')
    expect(thermalHtml).toContain('Rs.400.00')

    const a4Html = await resolveInvoiceHtml(
      payloadWithVoucher,
      { currency_symbol: 'Rs.', invoice_a4_paper_type: 'A4' },
      'a4',
    )
    expect(a4Html).toContain('data-smartbuy-voucher="true"')
    expect(a4Html).toContain('SB-998877')
  })
})
