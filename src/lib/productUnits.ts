// Product form rules for `unit` and `sale_by`. 'weight' = sold loose by measure (kg, L, ml, ...), 'normal' = whole items.

/** Spellings written by imports and quick-create, mapped to the values in the product form's unit list. */
const ALIASES: Record<string, string> = {
  pc: 'pcs', piece: 'pcs', pieces: 'pcs', nos: 'pcs',
  kgs: 'kg', kilogram: 'kg', gm: 'g', gram: 'g', grams: 'g',
  ltr: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l',
  pack: 'packet', packs: 'packet', packets: 'packet', pkt: 'packet',
}

const COUNTED = new Set(['pcs', 'packet', 'box', 'bottle', 'can', 'bundle'])
const MEASURES = new Set(['kg', 'g', 'l', 'ml', 'meter'])

export function formUnit(unit?: string | null): string {
  const value = (unit || 'pcs').trim().toLowerCase()
  return ALIASES[value] || value
}

/** Counted units cannot be sold in decimals. Custom units may be. */
export function canSellLoose(unit?: string | null): boolean {
  return !COUNTED.has(formUnit(unit))
}

/** What the "Sold by" field becomes when the cashier picks a unit: measures start as loose, counted units are whole items. */
export function saleByForUnit(unit: string, current: string): 'normal' | 'weight' {
  if (!canSellLoose(unit)) return 'normal'
  if (MEASURES.has(formUnit(unit))) return 'weight'
  return current === 'weight' ? 'weight' : 'normal'
}
