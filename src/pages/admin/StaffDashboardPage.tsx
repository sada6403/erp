import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, FileText, RefreshCw, Search } from 'lucide-react'
import toast from 'react-hot-toast'
import PageHeader from '@/components/shared/PageHeader'
import StaffEditDialog from './StaffEditDialog'
import { LEVEL_NAME } from './salesTeam/AssignModal'

// P7: staff & sales dashboard and reports. The cloud decides who is in the answer (a branch role gets its own branch only) and does all the sums;
// this page shows them, groups them as asked, and exports the same figures to Excel / PDF.
interface Figures {
  sales_amount: number; invoices: number; orders: number; on_behalf_orders: number; orders_amount: number; members: number; new_members: number
  sb_registered?: number; sb_fees?: number
  collections: number; collections_waiting: number; achieved: number; target: number; achievement_pct: number | null; overdue: number
}
interface Registration {
  id: string; created_at: string | null; agent_name: string; agent_code: string | null; branch_name: string | null; customer_name: string; phone_masked: string | null
  scheme_name: string; fee_amount: number; receipt_number: string; notes: string | null
}
interface StaffLine extends Figures { staff_id: string; code: string | null; name: string; status: string; branch_name: string | null; region_name: string | null; level: string | null }
interface GroupLine extends Figures { key: string; name: string; people: number }
interface ReportData {
  range: { preset: string; from_day: string; to_day: string; days: number }; group_by: 'staff' | 'branch' | 'region'; scope: string
  totals: Figures & { people: number }; staff: StaffLine[]; groups: GroupLine[]; can_edit?: boolean
}
type Preset = 'today' | 'week' | 'month' | 'custom'
const PRESETS: Array<[Preset, string]> = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['custom', 'Custom']]
const money = (n: number) => n.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (offset = 0) => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10)

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="card p-3"><div className="text-xs text-slate-400">{label}</div><div className="text-lg font-semibold">{value}</div>{sub && <div className="text-xs text-slate-500">{sub}</div>}</div>
}

export default function StaffDashboardPage() {
  const [preset, setPreset] = useState<Preset>('month')
  const [from, setFrom] = useState(day(-6)); const [to, setTo] = useState(day())
  const [groupBy, setGroupBy] = useState<'staff' | 'branch' | 'region'>('staff')
  const [data, setData] = useState<ReportData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [editFor, setEditFor] = useState<string | null>(null)
  const [regs, setRegs] = useState<Registration[]>([])

  const params = useMemo(() => ({ range: preset, group_by: groupBy, ...(preset === 'custom' ? { from, to } : {}) }), [preset, groupBy, from, to])
  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      const r = await window.api.staffReport.get(params)
      if (!r.success) setErr(r.error || 'Could not load the report'); else setData(r.data)
      // M7: the Smart Buy customers agents registered (fee + meeting notes); a failure here never hides the report
      const g = await window.api.staffReport.registrations?.(params).catch(() => null)
      setRegs(g?.success ? g.data.items : [])
    } catch (e) { setErr((e as Error).message) } finally { setLoading(false) }
  }, [params])
  useEffect(() => { void load() }, [load])

  async function exportAs(format: 'xlsx' | 'pdf') {
    const r = await window.api.staffReport.export({ ...params, format })
    if (r.success) toast.success(`Saved ${r.data.filePath}`); else if (!r.cancelled) toast.error(r.error || 'Could not export')
  }
  const staff = useMemo(() => (data?.staff ?? []).filter(s => !q.trim() || `${s.name} ${s.code ?? ''} ${s.branch_name ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())), [data, q])
  const t = data?.totals

  return <div className="space-y-4">
    <PageHeader title="Staff Dashboard & Reports" subtitle="Activity, sales and collections for each person, branch or region" />
    <div className="flex flex-wrap items-center gap-2">
      {PRESETS.map(([k, label]) => <button key={k} className={preset === k ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} aria-pressed={preset === k} onClick={() => setPreset(k)}>{label}</button>)}
      {preset === 'custom' && <>
        <input type="date" className="input" aria-label="From date" value={from} max={to} onChange={e => setFrom(e.target.value)} />
        <span className="text-slate-500 text-xs">to</span>
        <input type="date" className="input" aria-label="To date" value={to} min={from} onChange={e => setTo(e.target.value)} />
      </>}
      <label className="text-xs text-slate-400 ml-2">Group by
        <select className="input ml-1" aria-label="Group by" value={groupBy} onChange={e => setGroupBy(e.target.value as typeof groupBy)}>
          <option value="staff">Staff</option><option value="branch">Branch</option><option value="region">Region</option></select></label>
      <div className="ml-auto flex gap-2">
        <button className="btn-secondary btn-sm" onClick={load} disabled={loading}><RefreshCw size={14} /> Refresh</button>
        <button className="btn-secondary btn-sm" disabled={!data} onClick={() => exportAs('xlsx')}><Download size={14} /> Excel</button>
        <button className="btn-secondary btn-sm" disabled={!data} onClick={() => exportAs('pdf')}><FileText size={14} /> PDF</button>
      </div>
    </div>
    {err && <div role="alert" className="text-sm text-red-400">{err}</div>}
    {data && t && <>
      <div className="text-xs text-slate-400">{data.range.from_day === data.range.to_day ? data.range.from_day : `${data.range.from_day} to ${data.range.to_day}`} · {data.scope === 'branch' ? 'Your branch' : 'All staff'}</div>
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        <Card label="Sales" value={`Rs ${money(t.sales_amount)}`} sub={`${t.invoices} bills · ${t.orders} orders`} />
        <Card label="Collected" value={`Rs ${money(t.collections)}`} sub={t.collections_waiting ? `Rs ${money(t.collections_waiting)} waiting approval` : undefined} />
        <Card label="Achieved vs target" value={`Rs ${money(t.achieved)}`} sub={t.target ? `Target Rs ${money(t.target)}${t.achievement_pct != null ? ` · ${t.achievement_pct}%` : ''}` : 'No target set'} />
        <Card label="Smart Buy sign-ups" value={String(t.sb_registered ?? 0)} sub={`First payments Rs ${money(t.sb_fees ?? 0)}`} />
        <Card label="Overdue members" value={String(t.overdue)} sub="as of now" />
        <Card label="People" value={String(t.people)} sub={`${t.members} members · ${t.new_members} new`} />
      </div>
      {data.group_by !== 'staff' && <div className="card overflow-x-auto"><table className="w-full text-sm" aria-label={`By ${data.group_by}`}>
        <thead><tr className="table-header"><th className="table-cell text-left">{data.group_by === 'branch' ? 'Branch' : 'Region'}</th><th className="table-cell text-right">People</th><th className="table-cell text-right">Sales</th><th className="table-cell text-right">Orders</th><th className="table-cell text-right">Collected</th><th className="table-cell text-right">Target</th><th className="table-cell text-right">Achieved</th><th className="table-cell text-right">%</th><th className="table-cell text-right">Overdue</th></tr></thead>
        <tbody>{data.groups.map(g => <tr key={g.key || g.name}><td className="table-cell">{g.name}</td><td className="table-cell text-right">{g.people}</td><td className="table-cell text-right">{money(g.sales_amount)}</td><td className="table-cell text-right">{g.orders}</td><td className="table-cell text-right">{money(g.collections)}</td><td className="table-cell text-right">{g.target ? money(g.target) : '—'}</td><td className="table-cell text-right">{money(g.achieved)}</td><td className="table-cell text-right">{g.achievement_pct ?? '—'}</td><td className="table-cell text-right">{g.overdue}</td></tr>)}
          {data.groups.length === 0 && <tr><td colSpan={9} className="table-cell text-center text-slate-500 py-6">Nothing to show</td></tr>}</tbody></table></div>}
      <div className="flex items-center gap-2"><div className="relative"><Search size={14} className="absolute left-2 top-2.5 text-slate-500" /><input className="input pl-7" placeholder="Search staff" aria-label="Search staff" value={q} onChange={e => setQ(e.target.value)} /></div></div>
      <div className="card overflow-x-auto"><table className="w-full text-sm" aria-label="Staff activity">
        <thead><tr className="table-header"><th className="table-cell text-left">Staff</th><th className="table-cell text-left">Branch / region</th><th className="table-cell text-left">Level</th><th className="table-cell text-right">Sales</th><th className="table-cell text-right">Orders</th><th className="table-cell text-right">Members</th><th className="table-cell text-right">Smart Buy</th><th className="table-cell text-right">Collected</th><th className="table-cell text-right">Target</th><th className="table-cell text-right">Achieved</th><th className="table-cell text-right">%</th><th className="table-cell text-right">Overdue</th>{data.can_edit && <th className="table-cell" />}</tr></thead>
        <tbody>{staff.map(s => <tr key={s.staff_id}>
          <td className="table-cell"><div className="font-medium">{s.name}</div><div className="text-xs text-slate-500">{s.code ?? ''}{s.status !== 'active' ? ` · ${s.status}` : ''}</div></td>
          <td className="table-cell text-xs">{s.branch_name ?? '—'}<div className="text-slate-500">{s.region_name ?? ''}</div></td>
          <td className="table-cell text-xs">{s.level ? LEVEL_NAME[s.level] ?? s.level : '—'}</td>
          <td className="table-cell text-right">{money(s.sales_amount)}</td>
          <td className="table-cell text-right">{s.orders}{s.on_behalf_orders ? <span className="text-xs text-slate-500"> ({s.on_behalf_orders} for customers)</span> : null}</td>
          <td className="table-cell text-right">{s.members}{s.new_members ? <span className="text-xs text-slate-500"> (+{s.new_members})</span> : null}</td>
          <td className="table-cell text-right">{s.sb_registered ?? 0}{s.sb_fees ? <div className="text-xs text-slate-500">Rs {money(s.sb_fees)}</div> : null}</td>
          <td className="table-cell text-right">{money(s.collections)}{s.collections_waiting ? <div className="text-xs text-amber-400">+{money(s.collections_waiting)} waiting</div> : null}</td>
          <td className="table-cell text-right">{s.target ? money(s.target) : '—'}</td>
          <td className="table-cell text-right">{money(s.achieved)}</td>
          <td className="table-cell text-right">{s.achievement_pct ?? '—'}</td>
          <td className={`table-cell text-right ${s.overdue ? 'text-red-400' : ''}`}>{s.overdue}</td>
          {data.can_edit && <td className="table-cell text-right"><button className="btn-ghost btn-sm" onClick={() => setEditFor(s.staff_id)}>Edit</button></td>}
        </tr>)}
          {staff.length === 0 && <tr><td colSpan={13} className="table-cell text-center text-slate-500 py-8">No staff to show</td></tr>}</tbody></table></div>
      <div className="card overflow-x-auto">
        <div className="px-3 pt-3 text-sm font-medium">Smart Buy customers registered by agents</div>
        <table className="w-full text-sm" aria-label="Smart Buy registrations">
          <thead><tr className="table-header"><th className="table-cell text-left">Date</th><th className="table-cell text-left">Agent</th><th className="table-cell text-left">Customer</th><th className="table-cell text-left">Scheme</th><th className="table-cell text-right">First payment</th><th className="table-cell text-left">Receipt</th><th className="table-cell text-left">Meeting notes</th></tr></thead>
          <tbody>{regs.map(r => <tr key={r.id}>
            <td className="table-cell text-xs">{(r.created_at ?? '').slice(0, 10)}</td>
            <td className="table-cell">{r.agent_name}<div className="text-xs text-slate-500">{r.branch_name ?? ''}</div></td>
            <td className="table-cell">{r.customer_name}<div className="text-xs text-slate-500">{r.phone_masked ?? ''}</div></td>
            <td className="table-cell text-xs">{r.scheme_name}</td>
            <td className="table-cell text-right">{money(r.fee_amount)}</td>
            <td className="table-cell text-xs">{r.receipt_number}</td>
            <td className="table-cell text-xs max-w-xs whitespace-pre-wrap">{r.notes ?? ''}</td>
          </tr>)}
            {regs.length === 0 && <tr><td colSpan={7} className="table-cell text-center text-slate-500 py-6">No Smart Buy registrations in this period</td></tr>}</tbody></table></div>
      <p className="text-xs text-slate-500">Sales are net of the Smart Buy wallet part and returns. Collected is confirmed Smart Buy cash. Target is the monthly target, prorated for the days chosen. Members and overdue are as of now.</p>
    </>}
    {editFor && <StaffEditDialog agentId={editFor} onClose={() => setEditFor(null)} onSaved={() => { setEditFor(null); void load() }} />}
  </div>
}
