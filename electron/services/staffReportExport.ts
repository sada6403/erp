// P7: turns a staff report (from the cloud) into an Excel workbook and a printable HTML page (the PDF is printed from the HTML).
// Pure: no Electron here, so the output is tested directly. Figures come from the cloud exactly as sent; nothing is recalculated except column totals,
// which are the cloud's own `totals`. No pay, bank or NIC data exists in a report, and none is added here.
import * as XLSX from 'xlsx'

export interface ReportRange { preset: string; from_day: string; to_day: string; days: number }
export interface Figures {
  sales_amount: number; invoices: number; orders: number; on_behalf_orders: number; orders_amount: number; members: number; new_members: number
  /** M7: Smart Buy customers the person registered in the range and the membership fees collected (optional: older cloud answers do not have them) */
  sb_registered?: number; sb_fees?: number
  collections: number; collections_waiting: number; achieved: number; target: number; achievement_pct: number | null; overdue: number
}
export interface StaffLine extends Figures {
  staff_id: string; code: string | null; name: string; status: string; branch_name: string | null; region_name: string | null; level: string | null
}
export interface GroupLine extends Figures { key: string; name: string; people: number }
export interface StaffReportData {
  range: ReportRange; group_by: 'staff' | 'branch' | 'region'; scope: string
  totals: Figures & { people: number }; staff: StaffLine[]; groups: GroupLine[]
}

export const LEVEL_LABEL: Record<string, string> = {
  director: 'Director', agm: 'AGM', manager: 'Manager', zonal_manager: 'Zonal Manager', regional_manager: 'Regional Manager', branch_manager: 'Branch Manager', field_officer: 'Field Officer',
}
const PRESET_LABEL: Record<string, string> = { today: 'Today', week: 'This week', month: 'This month', custom: 'Custom range' }
const GROUP_LABEL = { staff: 'Staff', branch: 'Branch', region: 'Region' } as const

const FIGURE_HEAD = ['Sales (Rs)', 'Invoices', 'Orders', 'Orders for customers', 'Order value (Rs)', 'Members', 'New members', 'Smart Buy registered', 'Membership fees (Rs)', 'Collected (Rs)', 'Waiting approval (Rs)', 'Achieved (Rs)', 'Target (Rs)', 'Achievement %', 'Overdue members']
const figureCells = (f: Figures): Array<number | string> => [
  f.sales_amount, f.invoices, f.orders, f.on_behalf_orders, f.orders_amount, f.members, f.new_members, f.sb_registered ?? 0, f.sb_fees ?? 0, f.collections, f.collections_waiting, f.achieved, f.target, f.achievement_pct ?? '', f.overdue,
]
export const rangeLabel = (r: ReportRange) => `${PRESET_LABEL[r.preset] ?? r.preset}: ${r.from_day === r.to_day ? r.from_day : `${r.from_day} to ${r.to_day}`}`
export const scopeLabel = (s: string) => (s === 'branch' ? 'One branch' : 'All staff')

export function staffTable(rep: StaffReportData): { head: string[]; rows: Array<Array<number | string>>; total: Array<number | string> } {
  const head = ['Code', 'Name', 'Status', 'Branch', 'Region', 'Level', ...FIGURE_HEAD]
  const rows = rep.staff.map(s => [s.code ?? '', s.name, s.status, s.branch_name ?? '', s.region_name ?? '', s.level ? LEVEL_LABEL[s.level] ?? s.level : '', ...figureCells(s)])
  return { head, rows, total: ['', `Total (${rep.totals.people})`, '', '', '', '', ...figureCells(rep.totals)] }
}
export function groupTable(rep: StaffReportData): { head: string[]; rows: Array<Array<number | string>>; total: Array<number | string> } | null {
  if (rep.group_by === 'staff') return null
  const head = [GROUP_LABEL[rep.group_by], 'People', ...FIGURE_HEAD]
  return { head, rows: rep.groups.map(g => [g.name, g.people, ...figureCells(g)]), total: ['Total', rep.totals.people, ...figureCells(rep.totals)] }
}

/** M7: one Smart Buy customer an agent registered (phone already masked by the cloud) with the fee and the agent's meeting notes. */
export interface RegistrationLine {
  created_at: string | null; agent_name: string; agent_code: string | null; branch_name: string | null; customer_name: string; phone_masked: string | null
  scheme_name: string; fee_amount: number; receipt_number: string; notes: string | null
}
export function registrationTable(regs: RegistrationLine[]): { head: string[]; rows: Array<Array<number | string>>; total: Array<number | string> } {
  const head = ['Date', 'Agent', 'Branch', 'Customer', 'Mobile', 'Scheme', 'First payment (Rs)', 'Receipt', 'Meeting notes']
  const rows = regs.map(r => [(r.created_at ?? '').slice(0, 16).replace('T', ' '), `${r.agent_name}${r.agent_code ? ` (${r.agent_code})` : ''}`, r.branch_name ?? '', r.customer_name, r.phone_masked ?? '', r.scheme_name, r.fee_amount, r.receipt_number, r.notes ?? ''])
  return { head, rows, total: ['', `Total (${regs.length})`, '', '', '', '', regs.reduce((s, r) => s + r.fee_amount, 0), '', ''] }
}

export function buildWorkbook(rep: StaffReportData, generatedAt = new Date(), regs: RegistrationLine[] = []): Buffer {
  const wb = XLSX.utils.book_new()
  const summary = [
    ['Staff & sales report'], [],
    ['Period', rangeLabel(rep.range)], ['Days', rep.range.days], ['Showing', scopeLabel(rep.scope)], ['Grouped by', GROUP_LABEL[rep.group_by]],
    ['People', rep.totals.people], ['Sales (Rs)', rep.totals.sales_amount], ['Collected (Rs)', rep.totals.collections], ['Achieved (Rs)', rep.totals.achieved],
    ['Target (Rs)', rep.totals.target], ['Overdue members (now)', rep.totals.overdue], [],
    ['Sales are net of the Smart Buy wallet part and returns; collected is confirmed Smart Buy cash. Members and overdue are as of the time of the report.'],
    ['Generated', generatedAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'],
  ]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), 'Summary')
  const g = groupTable(rep)
  if (g) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([g.head, ...g.rows, g.total]), `By ${GROUP_LABEL[rep.group_by]}`)
  const s = staffTable(rep)
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([s.head, ...s.rows, s.total]), 'Staff')
  if (regs.length) { const r = registrationTable(regs); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([r.head, ...r.rows, r.total]), 'Smart Buy registrations') }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
const money = (n: number) => n.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cell = (v: number | string, head: string) => {
  if (typeof v === 'number') return /\(Rs\)/.test(head) ? money(v) : String(v) // only money columns get two decimals; counts and % stay plain
  return esc(v)
}

/** A landscape A4 page. Printed to PDF by the caller. */
export function buildReportHtml(rep: StaffReportData, generatedAt = new Date(), regs: RegistrationLine[] = []): string {
  const table = (t: { head: string[]; rows: Array<Array<number | string>>; total: Array<number | string> }) => `
    <table><thead><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
    ${t.rows.map(r => `<tr>${r.map((v, i) => `<td class="${typeof v === 'number' || /^[\d.,]+$/.test(String(v)) ? 'n' : ''}">${cell(v, t.head[i])}</td>`).join('')}</tr>`).join('')}
    <tr class="total">${t.total.map((v, i) => `<td class="${typeof v === 'number' ? 'n' : ''}">${cell(v, t.head[i])}</td>`).join('')}</tr></tbody></table>`
  const g = groupTable(rep)
  return `<!doctype html><html><head><meta charset="utf-8"><title>Staff &amp; sales report</title><style>
    @page { size: A4 landscape; margin: 10mm }
    body { font-family: Segoe UI, Arial, sans-serif; font-size: 9px; color: #111 }
    h1 { font-size: 16px; margin: 0 0 2px } h2 { font-size: 12px; margin: 14px 0 4px } .meta { color: #444; margin-bottom: 8px }
    .cards { display: flex; gap: 8px; margin: 8px 0 } .card { border: 1px solid #ccc; border-radius: 4px; padding: 6px 10px } .card b { display: block; font-size: 13px }
    table { border-collapse: collapse; width: 100% } th, td { border: 1px solid #ccc; padding: 2px 4px; text-align: left } th { background: #eee }
    td.n { text-align: right; font-variant-numeric: tabular-nums } tr.total td { font-weight: 700; background: #f6f6f6 }
    .note { margin-top: 8px; color: #555 }
  </style></head><body>
    <h1>Staff &amp; sales report</h1>
    <div class="meta">${esc(rangeLabel(rep.range))} &middot; ${esc(scopeLabel(rep.scope))} &middot; grouped by ${esc(GROUP_LABEL[rep.group_by].toLowerCase())} &middot; generated ${esc(generatedAt.toISOString().slice(0, 16).replace('T', ' '))} UTC</div>
    <div class="cards">
      <div class="card">Sales<b>Rs ${money(rep.totals.sales_amount)}</b></div><div class="card">Collected<b>Rs ${money(rep.totals.collections)}</b></div>
      <div class="card">Achieved vs target<b>Rs ${money(rep.totals.achieved)} / ${money(rep.totals.target)}${rep.totals.achievement_pct != null ? ` (${rep.totals.achievement_pct}%)` : ''}</b></div>
      <div class="card">Overdue members<b>${rep.totals.overdue}</b></div><div class="card">People<b>${rep.totals.people}</b></div>
    </div>
    ${g ? `<h2>By ${esc(GROUP_LABEL[rep.group_by].toLowerCase())}</h2>${table(g)}` : ''}
    <h2>Staff</h2>${table(staffTable(rep))}
    ${regs.length ? `<h2>Smart Buy customers registered</h2>${table(registrationTable(regs))}` : ''}
    <div class="note">Sales are net of the Smart Buy wallet part and returns. Collected is confirmed Smart Buy cash. Members and overdue members are as of the time of the report.</div>
  </body></html>`
}
