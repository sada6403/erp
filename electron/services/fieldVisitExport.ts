// v1.2: Excel / printable-HTML export of the field visits list. Pure (no Electron): shows the cloud's rows as sent.
import * as XLSX from 'xlsx'

export interface VisitLine {
  id: string; staff_id: string; staff_name: string; staff_code: string | null; branch_name: string | null; customer_name: string | null
  prospect_name: string | null; prospect_phone: string | null; visited_at: string | null; outcome: string; reason: string | null; follow_up_at: string | null
  notes: string | null; address: string | null; lat: number | null; lng: number | null; accuracy_m: number | null; gps_missing: boolean
}
export interface VisitReportData { range: { from_day: string; to_day: string }; items: VisitLine[]; total: number }
export const OUTCOME_LABEL: Record<string, string> = { purchased: 'Purchased', not_interested: 'Not interested', come_back: 'Come back', not_at_home: 'Not at home', already_member: 'Already a member' }
const when = (v: string | null) => (v ?? '').slice(0, 16).replace('T', ' ')

export function visitsTable(r: VisitReportData): { head: string[]; rows: Array<Array<number | string>> } {
  return {
    head: ['Visited at', 'Agent', 'Code', 'Branch', 'Customer / prospect', 'Phone', 'Outcome', 'Address', 'Latitude', 'Longitude', 'Accuracy (m)', 'Follow-up', 'Reason', 'Notes'],
    rows: r.items.map(v => [when(v.visited_at), v.staff_name, v.staff_code ?? '', v.branch_name ?? '', v.customer_name ?? v.prospect_name ?? '', v.prospect_phone ?? '', OUTCOME_LABEL[v.outcome] ?? v.outcome,
      v.address ?? '', v.lat ?? '', v.lng ?? '', v.accuracy_m ?? '', when(v.follow_up_at), v.reason ?? '', v.notes ?? '']),
  }
}
export function buildVisitWorkbook(r: VisitReportData, generatedAt = new Date()): Buffer {
  const wb = XLSX.utils.book_new()
  const by = new Map<string, number>(); for (const v of r.items) by.set(v.staff_name, (by.get(v.staff_name) ?? 0) + 1)
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Field visits'], [], ['Period', r.range.from_day === r.range.to_day ? r.range.from_day : `${r.range.from_day} to ${r.range.to_day}`], ['Visits', r.total],
    ['Without location', r.items.filter(v => v.gps_missing).length], [], ['Visits by agent'], ...[...by.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => [n, c]), [],
    ['Generated', generatedAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC']]), 'Summary')
  const t = visitsTable(r)
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([t.head, ...t.rows]), 'Visits')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
export function buildVisitHtml(r: VisitReportData, generatedAt = new Date()): string {
  const t = visitsTable(r)
  const keep = [0, 1, 3, 4, 6, 7, 11, 13] // a printable page: the columns people read; the workbook has every column
  return `<!doctype html><html><head><meta charset="utf-8"><title>Field visits</title><style>
    @page { size: A4 landscape; margin: 10mm } body { font-family: Segoe UI, Arial, sans-serif; font-size: 9px; color: #111 }
    h1 { font-size: 16px; margin: 0 0 2px } .meta { color: #444; margin-bottom: 8px } table { border-collapse: collapse; width: 100% }
    th, td { border: 1px solid #ccc; padding: 2px 4px; text-align: left; vertical-align: top } th { background: #eee }
  </style></head><body><h1>Field visits</h1>
  <div class="meta">${esc(r.range.from_day === r.range.to_day ? r.range.from_day : `${r.range.from_day} to ${r.range.to_day}`)} &middot; ${r.total} visits &middot; generated ${esc(generatedAt.toISOString().slice(0, 16).replace('T', ' '))} UTC</div>
  <table><thead><tr>${keep.map(i => `<th>${esc(t.head[i])}</th>`).join('')}</tr></thead><tbody>${t.rows.map(row => `<tr>${keep.map(i => `<td>${esc(row[i])}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`
}
