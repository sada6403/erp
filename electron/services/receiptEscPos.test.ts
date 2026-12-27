import { describe, expect, it } from 'vitest'
import { buildTextReceipt, columns, feedAndCut, needsUnicode, PrintDeduper, rasterReceipt, receiptLines, receiptProfile, wrap } from './receiptEscPos'

const settings = { company_name: 'TK Fresh Choice', company_address: 'No 12, Main Street, Jaffna', currency_symbol: 'Rs.' }
const bill = {
  invoice_number: 'MAIN-001-INV-2026-0150', invoice_date: '04 Dec 2026, 15:10', cashier_name: 'Admin', customer_name: 'Walk-in',
  items: [
    { product_name: 'ATTAKARI', quantity: 1, unit_price: 250, line_total: 250 },
    { product_name: 'ANCHOR FULL CREAM MILK POWDER 400G FAMILY PACK SPECIAL OFFER', quantity: 12, unit_price: 1300, line_total: 15600, discount_amount: 600 },
    { product_name: 'KEERI SAMBA', quantity: 2.5, unit: 'kg', unit_price: 300, line_total: 750 },
    { product_name: 'Bulk sugar', quantity: 12345, unit_price: 245.5, line_total: 3030697.5 },
  ],
  subtotal: 3047297.5, discount_amount: 600, tax_amount: 1250.25, total_amount: 3047947.75, paid_amount: 3050000, change_amount: 2052.25, payment_method: 'cash',
}
const ESC_D1 = Buffer.from([0x1B, 0x64, 1])
const split = (buf: Buffer) => { const out: string[] = []; let start = 0
  for (let i = 0; i < buf.length - 2; i++) if (buf[i] === 0x1B && buf[i + 1] === 0x64 && buf[i + 2] === 1) { out.push(buf.subarray(start, i).toString('latin1').replace(/\x1B[@Ea]./g, '').replace(/[\x1B\x1D][\s\S]{2}/g, '')); start = i + 3 }
  return out }

describe('thermal printer profile', () => {
  it('defaults to 48 columns on 80mm and 32 on 58mm with a partial cut after a feed', () => {
    expect(receiptProfile({}, '80mm')).toMatchObject({ paperWidth: '80mm', charsPerLine: 48, dotsPerLine: 576, cutMode: 'partial', feedLines: 4 })
    expect(receiptProfile({ paper_width: '58mm' })).toMatchObject({ charsPerLine: 32, dotsPerLine: 384 })
  })
  it('keeps a terminal’s saved values and rejects invalid ones', () => {
    expect(receiptProfile({ paper_width: '80mm', chars_per_line: 42, feed_lines: 6, cut_mode: 'full', render_mode: 'image' }))
      .toMatchObject({ charsPerLine: 42, feedLines: 6, cutMode: 'full', renderMode: 'image' })
    expect(receiptProfile({ chars_per_line: 500, feed_lines: -3, cut_mode: 'chop' })).toMatchObject({ charsPerLine: 48, feedLines: 4, cutMode: 'partial' })
  })
})

describe('receipt layout', () => {
  for (const [paper, width] of [['80mm', 48], ['58mm', 32]] as const) {
    it(`never exceeds the printable width on ${paper}`, () => {
      const profile = receiptProfile({ paper_width: paper })
      const { header, body, footer } = receiptLines(bill, settings, profile.charsPerLine - 1)
      for (const line of [...body, ...footer.map(text => ({ text }))]) expect(line.text.length).toBeLessThan(width)
      for (const h of header) expect(h.text.length * (h.big ? 2 : 1)).toBeLessThanOrEqual(width)
    })
  }
  it('wraps a long product name instead of truncating it, with the amount right aligned', () => {
    const lines = receiptLines(bill, settings, 47).body.map(line => line.text)
    expect(lines.join(' ')).toContain('ANCHOR FULL CREAM MILK POWDER 400G FAMILY PACK SPECIAL OFFER'.split(' ').slice(-3).join(' '))
    const amount = lines.find(line => line.trim().startsWith('12 x'))!
    expect(amount).toMatch(/12 x Rs\.1300\.00\s+Rs\.15600\.00$/)
    expect(amount.length).toBe(47)
  })
  it('shows weighed quantity, line discount, tax, total, paid and change', () => {
    const text = receiptLines(bill, settings, 47).body.map(line => line.text).join('\n')
    expect(text).toMatch(/2\.5 kg x Rs\.300\.00\s+Rs\.750\.00/)
    expect(text).toMatch(/12345 x Rs\.245\.50\s+Rs\.3030697\.50/)
    expect(text).toMatch(/Discount\s+-Rs\.600\.00/)
    expect(text).toMatch(/Tax\s+Rs\.1250\.25/)
    expect(text).toMatch(/TOTAL\s+Rs\.3047947\.75/)
    expect(text).toMatch(/Change\s+Rs\.2052\.25/)
  })
  it('splits a word longer than the line and keeps very long values on their own line', () => {
    expect(wrap('X'.repeat(70), 32)).toEqual(['X'.repeat(32), 'X'.repeat(32), 'X'.repeat(6)])
    const lines = columns('Customer', 'A'.repeat(40), 32)
    expect(lines.every(line => line.length <= 32)).toBe(true)
  })
})

describe('ESC/POS output', () => {
  it('ends every line with ESC d 1 so printers that ignore LF still start a new line', () => {
    const bytes = buildTextReceipt(bill, settings, receiptProfile({}, '80mm'))
    expect(bytes.includes(0x0A)).toBe(false)
    const lines = split(bytes)
    expect(lines.some(line => line.includes('Bill') && line.includes('MAIN-001-INV-2026-0150'))).toBe(true)
    expect(lines.some(line => /^TOTAL\s+Rs\.3047947\.75$/.test(line))).toBe(true)
    expect(lines.find(line => line.startsWith('Date'))).not.toContain('Cashier')
  })
  it('sends feed then cut as the very last bytes, once', () => {
    for (const [cut, code] of [['partial', 66], ['full', 65]] as const) {
      const profile = receiptProfile({ cut_mode: cut, feed_lines: 5 })
      const bytes = buildTextReceipt(bill, settings, profile)
      expect([...bytes.subarray(-7)]).toEqual([0x1B, 0x64, 5, 0x1D, 0x56, code, 0])
      expect(bytes.indexOf(Buffer.from([0x1D, 0x56]))).toBe(bytes.length - 4)
    }
    expect([...feedAndCut(receiptProfile({ cut_mode: 'none', feed_lines: 3 }))]).toEqual([0x1B, 0x64, 3])
  })
  it('detects Tamil so it can be printed as an image instead of being dropped', () => {
    expect(needsUnicode('அரிசி 5kg')).toBe(true)
    expect(needsUnicode('RICE 5kg')).toBe(false)
    expect(buildTextReceipt({ ...bill, items: [{ product_name: 'அரிசி RICE', quantity: 1, unit_price: 1, line_total: 1 }] }, settings, receiptProfile()).toString('latin1')).toContain('RICE')
  })
})

describe('raster fallback', () => {
  it('encodes dark pixels across the printable dots, trims blank rows and ends with feed and cut', () => {
    const width = 600, height = 300
    const px = new Uint8Array(width * height * 4).fill(255)
    for (let y = 10; y < 20; y++) for (let x = 0; x < 8; x++) { const i = (y * width + x) * 4; px[i] = px[i + 1] = px[i + 2] = 0 }
    const profile = receiptProfile({}, '80mm')
    const out = rasterReceipt(px, width, height, profile)
    const header = out.indexOf(Buffer.from([0x1D, 0x76, 0x30, 0]))
    expect([...out.subarray(header + 4, header + 8)]).toEqual([72, 0, 20, 0])
    expect(out[header + 8 + 10 * 72]).toBe(0xFF)
    expect([...out.subarray(-7)]).toEqual([0x1B, 0x64, 4, 0x1D, 0x56, 66, 0])
  })
})

describe('duplicate jobs', () => {
  it('prints the same bill once within a few seconds, and again later for a real reprint', () => {
    let now = 0
    const dedupe = new PrintDeduper(4000, () => now)
    expect(dedupe.shouldPrint('INV-1')).toBe(true)
    now = 1500; expect(dedupe.shouldPrint('INV-1')).toBe(false)
    expect(dedupe.shouldPrint('INV-2')).toBe(true)
    now = 6000; expect(dedupe.shouldPrint('INV-1')).toBe(true)
  })
})
