import { describe, expect, it } from 'vitest'
import { canSellLoose, formUnit, saleByForUnit } from './productUnits'
import { measuredUnits, parsePosQuantity } from './posQuantity'

describe('product units', () => {
  it('maps imported spellings onto the form values', () => {
    expect(['ltr', 'Litre', 'L'].map(formUnit)).toEqual(['l', 'l', 'l'])
    expect(['pack', 'pkt', 'packet'].map(formUnit)).toEqual(['packet', 'packet', 'packet'])
    expect(formUnit(null)).toBe('pcs')
    expect(formUnit('roll')).toBe('roll')
  })

  it('never lets counted units be sold in decimals', () => {
    for (const unit of ['pcs', 'packet', 'pack', 'box', 'bottle', 'can', 'bundle']) {
      expect(canSellLoose(unit)).toBe(false)
      expect(saleByForUnit(unit, 'weight')).toBe('normal')
    }
  })

  it('starts measures as loose and keeps the choice for custom units', () => {
    for (const unit of ['kg', 'g', 'l', 'ltr', 'ml', 'meter']) expect(saleByForUnit(unit, 'normal')).toBe('weight')
    expect(saleByForUnit('roll', 'normal')).toBe('normal')
    expect(saleByForUnit('roll', 'weight')).toBe('weight')
  })
})

describe('POS quantity entry for litres', () => {
  it('asks for a quantity for products stored as ltr, and converts ml', () => {
    expect(measuredUnits.has('ltr')).toBe(true)
    expect(parsePosQuantity('1.5', 'ltr')).toBe(1.5)
    expect(parsePosQuantity('500ml', 'ltr')).toBe(0.5)
    expect(parsePosQuantity('2l', 'ltr')).toBe(2)
    expect(parsePosQuantity('1ltr', 'ml')).toBe(1000)
    expect(() => parsePosQuantity('1kg', 'ltr')).toThrow()
  })
})
