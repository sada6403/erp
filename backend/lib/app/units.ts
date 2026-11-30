// Product units as the app sees them. products.unit is free text written by the POS and its imports;
// products.sale_by = 'weight' means "sold loose by measure" (weight, volume or length), with decimal quantities.

const ALIASES: Record<string, string> = {
  pc: 'pcs', pcs: 'pcs', piece: 'pcs', pieces: 'pcs', nos: 'pcs', unit: 'pcs', count: 'pcs',
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilogram: 'kg', kilograms: 'kg',
  g: 'g', gm: 'g', gram: 'g', grams: 'g',
  l: 'L', ltr: 'L', litre: 'L', litres: 'L', liter: 'L', liters: 'L',
  ml: 'ml',
  pack: 'pack', packs: 'pack', packet: 'pack', packets: 'pack', pkt: 'pack',
}

// Sold in whole numbers even if the product is marked loose (a quarter of a bottle is not a thing).
const COUNTED = new Set(['pcs', 'pack', 'box', 'bottle', 'can', 'bundle'])

export type UnitInfo = {
  /** Display unit: 'pcs', 'kg', 'g', 'L', 'ml', 'pack', or the POS's own text */
  unit: string
  /** Decimal quantities, price per `unit` */
  measured: boolean
  /** Quantity stepper step, also the app's minimum */
  step: number
  /** Smallest quantity the server accepts */
  minOrder: number
}

export function unitInfo(p: { unit?: unknown; sale_by?: unknown }): UnitInfo {
  const raw = String(p.unit ?? '').trim()
  const loose = String(p.sale_by) === 'weight'
  const unit = raw ? ALIASES[raw.toLowerCase()] ?? raw : loose ? 'kg' : 'pcs'
  const measured = loose && !COUNTED.has(unit.toLowerCase())
  if (!measured) return { unit, measured, step: 1, minOrder: 1 }
  const small = unit === 'g' || unit === 'ml'
  return { unit, measured, step: small ? 50 : 0.25, minOrder: small ? 1 : 0.05 }
}
