import { expect, it } from 'vitest'
import { measuredUnits, parsePosQuantity } from './posQuantity'

it.each(['l', 'ltr', 'litre', 'liter', 'litres', 'liters'])('converts ml into the supported litre alias %s', unit => {
  expect(parsePosQuantity('500ml', unit)).toBe(0.5)
  expect(parsePosQuantity('1ltr', unit)).toBe(1)
  expect(measuredUnits.has(unit)).toBe(true)
})
it('rejects mismatched and nonpositive quantities', () => {
  expect(() => parsePosQuantity('500g', 'ltr')).toThrow('does not match')
  expect(() => parsePosQuantity('0', 'kg')).toThrow()
  expect(parsePosQuantity('500g', 'kg')).toBe(0.5)
})
