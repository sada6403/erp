// P6c: reads the staff spreadsheet. Pure (no Electron, no xlsx): the caller hands in the sheet as two grids, one as displayed and one
// with raw values (so a 12-digit NIC typed as a number is not turned into 2.0E+11). Blank separator rows are ignored and "No" (which
// restarts for each branch group) is only kept as a hint for the staff code. Pay, bank and address columns go into `pay` only: they are
// kept in the POS and never sent to the cloud.
export interface CloudRow { row: number; no: number | null; join_date: string | null; name: string; region: string; branch: string; position: string; nic: string; mobile: string }
export interface PayRecord {
  address: string; bank: string; bank_branch: string; account_no: string
  basic_salary: number | null; total_sales: number | null; target: number | null; completion: number | null
  allowances: number | null; traveling: number | null; car_tender: number | null; total_salary: number | null
}
export interface ParsedSheet { rows: CloudRow[]; pay: Map<number, PayRecord>; blankRows: number; usedHeader: boolean; problems: string[] }

const ORDER = ['no', 'joindate', 'name', 'region', 'branch', 'position', 'address', 'nicno', 'mobileno', 'bank', 'bankbranch', 'accountno', 'basicsalary', 'totalsalesamount', 'target', 'tcompletion', 'allowances', 'traveling', 'cartender', 'totalsalary'] as const
type Col = typeof ORDER[number]
const key = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const text = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim()

/** "Rs. 50,000.00" -> 50000; empty or not a number -> null. */
export function parseMoney(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v ?? '').replace(/rs\.?|lkr/gi, '').replace(/[,\s]/g, '')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}
/** A digits-only identifier (NIC, mobile, account) that Excel may have stored as a number. */
function ident(display: unknown, raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Number.isInteger(raw) ? String(raw) : String(display ?? '')
  return text(raw ?? display)
}

export function parseStaffSheet(display: unknown[][], raw: unknown[][] = display): ParsedSheet {
  const problems: string[] = []
  // find the header row (the one that names Name and Mobile No); without one, the 20 columns are taken in the agreed order
  let headerAt = -1
  for (let i = 0; i < Math.min(display.length, 15); i++) {
    const keys = (display[i] ?? []).map(key)
    if (keys.includes('name') && (keys.includes('mobileno') || keys.includes('mobile'))) { headerAt = i; break }
  }
  const idx = {} as Record<Col, number>
  if (headerAt >= 0) {
    const keys = display[headerAt].map(key)
    for (const c of ORDER) idx[c] = keys.indexOf(c === 'mobileno' && !keys.includes('mobileno') ? 'mobile' : c)
    for (const need of ['name', 'position', 'branch', 'nicno', 'mobileno'] as Col[]) if (idx[need] < 0) problems.push(`The sheet has no "${need}" column`)
  } else ORDER.forEach((c, i) => { idx[c] = i })
  const cell = (g: unknown[][], r: number, c: Col) => (idx[c] >= 0 ? g[r]?.[idx[c]] : undefined)
  const rows: CloudRow[] = []; const pay = new Map<number, PayRecord>(); let blank = 0
  for (let r = headerAt + 1; r < display.length; r++) {
    const name = text(cell(display, r, 'name')), mobile = ident(cell(display, r, 'mobileno'), cell(raw, r, 'mobileno')), nic = ident(cell(display, r, 'nicno'), cell(raw, r, 'nicno')), position = text(cell(display, r, 'position'))
    if (!name && !mobile && !nic && !position) { blank++; continue } // separator row
    const rowNo = r + 1 // the line number in Excel
    const no = Number(text(cell(display, r, 'no')))
    rows.push({ row: rowNo, no: Number.isFinite(no) && text(cell(display, r, 'no')) ? no : null, join_date: text(cell(display, r, 'joindate')) || null, name, region: text(cell(display, r, 'region')), branch: text(cell(display, r, 'branch')), position, nic, mobile })
    const m = (c: Col) => parseMoney(cell(raw, r, c) ?? cell(display, r, c))
    pay.set(rowNo, {
      address: text(cell(display, r, 'address')), bank: text(cell(display, r, 'bank')), bank_branch: text(cell(display, r, 'bankbranch')), account_no: ident(cell(display, r, 'accountno'), cell(raw, r, 'accountno')),
      basic_salary: m('basicsalary'), total_sales: m('totalsalesamount'), target: m('target'), completion: m('tcompletion'), allowances: m('allowances'), traveling: m('traveling'), car_tender: m('cartender'), total_salary: m('totalsalary'),
    })
  }
  if (!rows.length) problems.push('No staff rows were found in the sheet')
  return { rows, pay, blankRows: blank, usedHeader: headerAt >= 0, problems }
}
