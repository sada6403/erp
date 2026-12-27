// P6c: mapping rules for the staff spreadsheet. Pure (no imports) so the tests and the POS can use the same rules.
export type StaffLevelKey = 'director' | 'agm' | 'manager' | 'zonal_manager' | 'regional_manager' | 'branch_manager' | 'field_officer'
export type StaffKind = 'office' | 'field'

/** Position text in the sheet -> hierarchy level. Anything else is refused (never guessed). */
const POSITION_LEVEL: Record<string, StaffLevelKey> = {
  'manager': 'branch_manager',
  'branch manager': 'branch_manager',
  'field officer': 'field_officer',
  'director': 'director',
  'agm': 'agm',
}
export const clean = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim()

export function levelForPosition(position: unknown): StaffLevelKey | null {
  return POSITION_LEVEL[clean(position).toLowerCase()] ?? null
}
/** Director / AGM log in through an office-staff record: no commission, no field work. */
export const kindOfLevel = (level: StaffLevelKey): StaffKind => (level === 'director' || level === 'agm' ? 'office' : 'field')

/** "T,Antonythas" -> "T.Antonythas" (a comma straight after one initial is a typing slip); spaces tidied. */
export function cleanName(v: unknown): string {
  return clean(v).replace(/(^|\s)([A-Za-z]),(?=\S)/g, '$1$2.')
}

/** 01.12.2026, 1/12/2026 or 2026-12-01 -> 2026-12-01 (day first, as the sheet is written). Null when it is not a real date. */
export function parseJoinDate(v: unknown): string | null {
  const s = clean(v)
  if (!s) return null
  let y: number, m: number, d: number
  let r = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s)
  if (r) { d = +r[1]; m = +r[2]; y = +r[3] } else {
    r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
    if (!r) return null
    y = +r[1]; m = +r[2]; d = +r[3]
  }
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export type BossCandidate = { staffId: string; level: StaffLevelKey; scopeId: string | null }
const BOSS_ORDER: Record<StaffLevelKey, StaffLevelKey[]> = {
  director: [],
  agm: ['director'],
  manager: ['agm', 'director'],
  zonal_manager: ['manager', 'agm', 'director'],
  regional_manager: ['zonal_manager', 'manager', 'agm', 'director'],
  branch_manager: ['regional_manager', 'zonal_manager', 'manager', 'agm', 'director'],
  field_officer: ['branch_manager', 'regional_manager', 'zonal_manager', 'manager', 'agm', 'director'],
}
/**
 * Who a new person reports to: the nearest level above them that exists. A branch / regional / zonal manager only counts when it is
 * for THIS branch / region / zone; the company-wide levels count for everyone. Null = nobody yet (they sit at the top for now).
 */
export function pickBoss(level: StaffLevelKey, where: { branchId: string | null; regionId: string | null; zoneId: string | null }, cands: BossCandidate[]): string | null {
  const scopeFor: Partial<Record<StaffLevelKey, string | null>> = { branch_manager: where.branchId, regional_manager: where.regionId, zonal_manager: where.zoneId }
  for (const lv of BOSS_ORDER[level]) {
    const of = cands.filter(c => c.level === lv).sort((a, b) => a.staffId.localeCompare(b.staffId))
    if (lv in scopeFor) {
      const want = scopeFor[lv]
      const hit = want ? of.find(c => c.scopeId === want) : undefined
      if (hit) return hit.staffId
    } else if (of[0]) return of[0].staffId
  }
  return null
}
