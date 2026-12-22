import { describe, expect, it } from 'vitest'
import { isTextOnlyPrinter, pickReceiptPrinter } from './windowsRawPrint'

const sys = (names: string[], def?: string) => names.map(name => ({ name, isDefault: name === def }))
describe('receipt printer selection without the print dialog', () => {
  it('uses the Generic / Text Only queue a thermal printer is often installed on, never PDF/XPS/Fax', () => {
    const name = pickReceiptPrinter(sys(['Microsoft Print to PDF', 'Microsoft XPS Document Writer', 'Generic / Text Only', 'Fax'], 'Microsoft Print to PDF'))
    expect(name).toBe('Generic / Text Only')
    expect(isTextOnlyPrinter(name!)).toBe(true)
  })
  it('prefers a printer with a real thermal driver', () => {
    expect(pickReceiptPrinter(sys(['Generic / Text Only', 'EPSON TM-T82 Receipt', 'Fax']))).toBe('EPSON TM-T82 Receipt')
  })
  it('finds nothing when only virtual printers exist', () => {
    expect(pickReceiptPrinter(sys(['Microsoft Print to PDF', 'OneNote (Desktop)', 'Fax'], 'Fax'))).toBeUndefined()
  })
})
