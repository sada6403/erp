// v1.2: Excel / printable-HTML export of the agent cash & handover report. Pure (no Electron): the cloud's figures are shown exactly as sent.
import * as XLSX from 'xlsx'

export interface CashAgentLine {
  agent_id: string; agent_name: string; agent_code: string | null; branch_id: string | null; branch_name: string | null
  collected: number; sb: number; cod: number; handed_over: number; outstanding: number; collections_count: number; handovers_count: number
}
export interface CashCollectionLine {
  agent_id: string; source: 'sb' | 'cod'; source_id: string; customer_name: string; reference: string | null; amount: number; collected_at: string | null
  handover_id: string | null; handover_status: 'not_handed_over' | 'pending' | 'accepted' | 'rejected' | string
}
export interface CashHandoverLine {
  id: string; agent_id: string; agent_name: string; agent_code: string | null; branch_name: string | null; amount: number; sb_amount: number; cod_amount: number; items_count: number
  status: string; requested_at: string | null; decided_at: string | null; decided_by_name: string | null; voucher_no: string | null; reject_reason: string | null
}
export interface CashReportData {
  range: { from: string; to: string }
  agents: CashAgentLine[]; collections: CashCollectionLine[]; handovers: CashHandoverLine[]
  totals: { collected: number; sb: number; cod: number; handed_over: number; outstanding: number }
}
type Table = { head: string[]; rows: Array<Array<number | string>>; total?: Array<number | string> }

const when = (v: string | null) => (v ?? '').slice(0, 16).replace('T', ' ')
const SOURCE = { sb: 'Smart Buy', cod: 'Order (COD)' } as const
const STATUS: Record<string, string> = { not_handed_over: 'Not handed over', pending: 'Waiting for manager', accepted: 'Handed over', rejected: 'Rejected' }

export function agentsTable(r: CashReportData): Table {
  return {
    head: ['Code', 'Agent', 'Branch', 'Collections', 'Collected (Rs)', 'Smart Buy (Rs)', 'COD (Rs)', 'Handed over (Rs)', 'Not yet handed over (Rs)', 'Handovers'],
    rows: r.agents.map(a => [a.agent_code ?? '', a.agent_name, a.branch_name ?? '', a.collections_count, a.collected, a.sb, a.cod, a.handed_over, a.outstanding, a.handovers_count]),
    total: ['', `Total (${r.agents.length})`, '', r.collections.length, r.totals.collected, r.totals.sb, r.totals.cod, r.totals.handed_over, r.totals.outstanding, r.handovers.length],
  }
}
export function collectionsTable(r: CashReportData): Table {
  const name = new Map(r.agents.map(a => [a.agent_id, `${a.agent_name}${a.agent_code ? ` (${a.agent_code})` : ''}`]))
  const ho = new Map(r.handovers.map(h => [h.id, h]))
  return {
    head: ['Collected at', 'Agent', 'Customer', 'Type', 'Receipt / order', 'Amount (Rs)', 'Status', 'Handover accepted', 'Voucher'],
    rows: r.collections.map(c => { const h = c.handover_id ? ho.get(c.handover_id) : undefined; return [when(c.collected_at), name.get(c.agent_id) ?? '', c.customer_name, SOURCE[c.source] ?? c.source, c.reference ?? '', c.amount, STATUS[c.handover_status] ?? c.handover_status, when(h?.decided_at ?? null), h?.voucher_no ?? ''] }),
    total: ['', '', `Total (${r.collections.length})`, '', '', r.totals.collected, '', '', ''],
  }
}
export function handoversTable(r: CashReportData): Table {
  return {
    head: ['Requested at', 'Agent', 'Branch', 'Amount (Rs)', 'Smart Buy (Rs)', 'COD (Rs)', 'Collections', 'Status', 'Decided at', 'Decided by', 'Voucher', 'Reason'],
    rows: r.handovers.map(h => [when(h.requested_at), `${h.agent_name}${h.agent_code ? ` (${h.agent_code})` : ''}`, h.branch_name ?? '', h.amount, h.sb_amount, h.cod_amount, h.items_count, STATUS[h.status] ?? h.status, when(h.decided_at), h.decided_by_name ?? '', h.voucher_no ?? '', h.reject_reason ?? '']),
  }
}

export function buildCashWorkbook(r: CashReportData, generatedAt = new Date()): Buffer {
  const wb = XLSX.utils.book_new()
  const sum = [['Agent cash collection & handover report'], [], ['Period', r.range.from === r.range.to ? r.range.from : `${r.range.from} to ${r.range.to}`], ['Agents', r.agents.length],
    ['Collected (Rs)', r.totals.collected], ['  Smart Buy (Rs)', r.totals.sb], ['  Order / COD (Rs)', r.totals.cod], ['Handed over and accepted (Rs)', r.totals.handed_over], ['Not yet handed over (Rs)', r.totals.outstanding], [],
    ['Generated', generatedAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC']]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), 'Summary')
  for (const [name, t] of [['Agents', agentsTable(r)], ['Collections', collectionsTable(r)], ['Handovers', handoversTable(r)]] as Array<[string, Table]>) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([t.head, ...t.rows, ...(t.total ? [t.total] : [])]), name)
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
const money = (n: number) => n.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cell = (v: number | string, head: string) => (typeof v === 'number' ? (/\(Rs\)/.test(head) ? money(v) : String(v)) : esc(v))

export function buildCashHtml(r: CashReportData, generatedAt = new Date()): string {
  const table = (t: Table) => `<table><thead><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
    ${t.rows.map(row => `<tr>${row.map((v, i) => `<td class="${typeof v === 'number' ? 'n' : ''}">${cell(v, t.head[i])}</td>`).join('')}</tr>`).join('')}
    ${t.total ? `<tr class="total">${t.total.map((v, i) => `<td class="${typeof v === 'number' ? 'n' : ''}">${cell(v, t.head[i])}</td>`).join('')}</tr>` : ''}</tbody></table>`
  return `<!doctype html><html><head><meta charset="utf-8"><title>Agent cash &amp; handovers</title><style>
    @page { size: A4 landscape; margin: 10mm }
    body { font-family: Segoe UI, Arial, sans-serif; font-size: 9px; color: #111 }
    h1 { font-size: 16px; margin: 0 0 2px } h2 { font-size: 12px; margin: 14px 0 4px } .meta { color: #444; margin-bottom: 8px }
    .cards { display: flex; gap: 8px; margin: 8px 0 } .card { border: 1px solid #ccc; border-radius: 4px; padding: 6px 10px } .card b { display: block; font-size: 13px }
    table { border-collapse: collapse; width: 100% } th, td { border: 1px solid #ccc; padding: 2px 4px; text-align: left } th { background: #eee }
    td.n { text-align: right; font-variant-numeric: tabular-nums } tr.total td { font-weight: 700; background: #f6f6f6 }
  </style></head><body>
    <h1>Agent cash collection &amp; handover report</h1>
    <div class="meta">${esc(r.range.from === r.range.to ? r.range.from : `${r.range.from} to ${r.range.to}`)} &middot; generated ${esc(generatedAt.toISOString().slice(0, 16).replace('T', ' '))} UTC</div>
    <div class="cards"><div class="card">Collected<b>Rs ${money(r.totals.collected)}</b></div><div class="card">Handed over<b>Rs ${money(r.totals.handed_over)}</b></div><div class="card">Not yet handed over<b>Rs ${money(r.totals.outstanding)}</b></div></div>
    <h2>By agent</h2>${table(agentsTable(r))}
    <h2>Handovers</h2>${table(handoversTable(r))}
    <h2>Collections</h2>${table(collectionsTable(r))}
  </body></html>`
}
