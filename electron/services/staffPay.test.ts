// P6c addition: the pay / bank / target form is validated before it is saved on this POS.
import { describe, expect, it } from 'vitest'
import { cleanPayEdit, PAY_FIELDS } from './staffPay'

describe('cleanPayEdit', () => {
  it('trims text, parses money (Rs, commas), empties clear a value, and rounds to cents', () => {
    expect(cleanPayEdit({ bank: '  Com  Bank ', account_no: '8000000001', basic_salary: 'Rs. 50,000.505', allowances: '', traveling: null, target: 120000 }))
      .toEqual({ bank: 'Com Bank', account_no: '8000000001', basic_salary: 50000.51, allowances: null, traveling: null, target: 120000 })
  })
  it('keeps only the fields that were sent', () => { expect(Object.keys(cleanPayEdit({ bank: 'X' }))).toEqual(['bank']) })
  it('refuses unknown fields, negative or non-numeric money, and very long text', () => {
    expect(() => cleanPayEdit({ nic: '1' })).toThrow(/Unknown pay field/)
    expect(() => cleanPayEdit({ basic_salary: -1 })).toThrow(/zero or more/)
    expect(() => cleanPayEdit({ target: 'lots' })).toThrow(/number/)
    expect(() => cleanPayEdit({ address: 'x'.repeat(301) })).toThrow(/too long/)
  })
  it('matches the staff_payroll columns', () => { expect(PAY_FIELDS).toHaveLength(12) })
})
