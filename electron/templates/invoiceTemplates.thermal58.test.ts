// 58 mm thermal receipt: the "Qty" header must not wrap inside the word ("QT/Y"), and the Total label and its amount
// must never run together ("TotalRs.") whatever the size of the total.
import { describe, expect, it } from 'vitest'
import { resolveInvoiceHtml, type InvoicePayload } from './invoiceTemplates'
import { columns } from '../services/receiptEscPos'

const payload = (total: number): InvoicePayload => ({
  invoice_number: 'MAIN-001-INV-2026-0001', cashier_name: 'Admin', customer_name: 'Walk-in',
  items: [{ product_name: 'Small item', quantity: 1, unit_price: total, line_total: total }],
  subtotal: total, discount_amount: 0, tax_amount: 0, total_amount: total, paid_amount: total, change_amount: 0, payment_method: 'cash',
})
const settings58 = { invoice_active_design: 'thermal', invoice_thermal_paper_type: '58mm', currency_symbol: 'Rs.' }

describe('58 mm thermal invoice HTML', () => {
  it('keeps the Qty header on one line and gives the column room for it', async () => {
    const html = await resolveInvoiceHtml(payload(50), settings58, 'thermal')
    expect(html).toMatch(/th\{[^}]*white-space:nowrap[^}]*\}/)
    expect(html).toMatch(/th\{[^}]*overflow-wrap:normal[^}]*\}/)
    expect(html).toMatch(/<th style="text-align:right;width:17%">Qty<\/th>/)
    const widths = [...html.matchAll(/<th style="[^"]*width:(\d+)%/g)].map(m => Number(m[1]))
    expect(widths.reduce((a, b) => a + b, 0)).toBe(100)
  })
  it.each([0.5, 5, 50, 4999.5])('separates the Total label from the amount (total %s)', async (total) => {
    const html = await resolveInvoiceHtml(payload(total), settings58, 'thermal')
    expect(html).toMatch(/\.trow\{[^}]*display:flex[^}]*gap:\d+px/)
    expect(html).toMatch(/\.tv\{[^}]*white-space:nowrap/)
    expect(html).toContain('<span class="tl">Total</span><span class="tv">Rs.')
  })
})

describe('plain-text receipt total line at 32 characters', () => {
  it.each(['Rs.0.50', 'Rs.5.00', 'Rs.50.00', 'Rs.1234567.89'])('keeps a space between TOTAL and %s', (amount) => {
    const [line] = columns('TOTAL', amount, 32)
    expect(line).toHaveLength(32)
    expect(line.startsWith('TOTAL ')).toBe(true)
    expect(line.endsWith(amount)).toBe(true)
  })
})
