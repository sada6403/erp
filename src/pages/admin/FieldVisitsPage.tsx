import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, ExternalLink, FileText, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import PageHeader from '@/components/shared/PageHeader'

// v1.2: field visits made by the agents with the app: who, when, where (address and phone location), the outcome. Filter by date, branch and agent; export to Excel / PDF.
interface Visit {
  id: string; staff_id: string; staff_name: string; staff_code: string | null; branch_name: string | null; customer_name: string | null; prospect_name: string | null; prospect_phone: string | null
  visited_at: string | null; outcome: string; reason: string | null; follow_up_at: string | null; notes: string | null; address: string | null
  lat: number | null; lng: number | null; accuracy_m: number | null; gps_missing: boolean
}
interface Report { range: { from_day: string; to_day: string }; items: Visit[]; total: number }
interface Options { branches: Array<{ id: string; name: string }>; agents: Array<{ id: string; name: string; code: string | null; branch_id: string | null }> }
type Preset = 'today' | 'week' | 'month' | 'custom'
const PRESETS: Array<[Preset, string]> = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['custom', 'Custom']]
const OUTCOME: Record<string, string> = { purchased: 'Purchased', not_interested: 'Not interested', come_back: 'Come back', not_at_home: 'Not at home', already_member: 'Already a member' }
const day = (offset = 0) => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10)
const when = (v: string | null) => (v ? v.slice(0, 16).replace('T', ' ') : '—')

export default function FieldVisitsPage() {
  const [preset, setPreset] = useState<Preset>('week')
  const [from, setFrom] = useState(day(-6)); const [to, setTo] = useState(day())
  const [branchId, setBranchId] = useState(''); const [agentId, setAgentId] = useState('')
  const [opts, setOpts] = useState<Options>({ branches: [], agents: [] })
  const [data, setData] = useState<Report | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => { void window.api.cashHandovers.options().then((r: { success: boolean; data: Options }) => { if (r.success) setOpts(r.data) }).catch(() => undefined) }, [])
  const params = useMemo(() => ({ range: preset, ...(preset === 'custom' ? { from, to } : {}), ...(branchId ? { branch_id: branchId } : {}), ...(agentId ? { agent_id: agentId } : {}) }), [preset, from, to, branchId, agentId])
  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      const r = await window.api.fieldVisits.get(params)
      if (!r.success) setErr(r.error || 'Could not load the visits'); else setData(r.data)
    } catch (e) { setErr((e as Error).message) } finally { setLoading(false) }
  }, [params])
  useEffect(() => { void load() }, [load])

  async function exportAs(format: 'xlsx' | 'pdf') {
    const r = await window.api.fieldVisits.export({ ...params, format })
    if (r.success) toast.success(`Saved ${r.data.filePath}`); else if (!r.cancelled) toast.error(r.error || 'Could not export')
  }
  const agentChoices = opts.agents.filter(a => !branchId || a.branch_id === branchId)
  const noGps = data?.items.filter(v => v.gps_missing).length ?? 0

  return <div className="space-y-4">
    <PageHeader title="Field Visits" subtitle="Visits the agents logged in the app: who, when, where and the outcome" />
    <div className="flex flex-wrap items-center gap-2">
      {PRESETS.map(([k, label]) => <button key={k} className={preset === k ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} aria-pressed={preset === k} onClick={() => setPreset(k)}>{label}</button>)}
      {preset === 'custom' && <>
        <input type="date" className="input" aria-label="From date" value={from} max={to} onChange={e => setFrom(e.target.value)} />
        <span className="text-slate-500 text-xs">to</span>
        <input type="date" className="input" aria-label="To date" value={to} min={from} onChange={e => setTo(e.target.value)} />
      </>}
      {opts.branches.length > 1 && <select className="input" aria-label="Branch" value={branchId} onChange={e => { setBranchId(e.target.value); setAgentId('') }}>
        <option value="">All branches</option>{opts.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
      <select className="input" aria-label="Agent" value={agentId} onChange={e => setAgentId(e.target.value)}>
        <option value="">All agents</option>{agentChoices.map(a => <option key={a.id} value={a.id}>{a.name}{a.code ? ` (${a.code})` : ''}</option>)}</select>
      <div className="ml-auto flex gap-2">
        <button className="btn-secondary btn-sm" onClick={load} disabled={loading}><RefreshCw size={14} /> Refresh</button>
        <button className="btn-secondary btn-sm" disabled={!data} onClick={() => exportAs('xlsx')}><Download size={14} /> Excel</button>
        <button className="btn-secondary btn-sm" disabled={!data} onClick={() => exportAs('pdf')}><FileText size={14} /> PDF</button>
      </div>
    </div>
    {err && <div role="alert" className="text-sm text-red-400">{err}</div>}
    {data && <>
      <div className="text-xs text-slate-400">{data.range.from_day === data.range.to_day ? data.range.from_day : `${data.range.from_day} to ${data.range.to_day}`} · {data.total} visits{noGps ? ` · ${noGps} without a location` : ''}{data.total > data.items.length ? ` · showing the latest ${data.items.length}` : ''}</div>
      <div className="card overflow-x-auto"><table className="w-full text-sm" aria-label="Field visits">
        <thead><tr className="table-header"><th className="table-cell text-left">When</th><th className="table-cell text-left">Agent</th><th className="table-cell text-left">Customer / prospect</th><th className="table-cell text-left">Outcome</th><th className="table-cell text-left">Where</th><th className="table-cell text-left">Notes</th></tr></thead>
        <tbody>{data.items.map(v => <tr key={v.id}>
          <td className="table-cell text-xs whitespace-nowrap">{when(v.visited_at)}</td>
          <td className="table-cell"><div className="font-medium">{v.staff_name}</div><div className="text-xs text-slate-500">{[v.staff_code, v.branch_name].filter(Boolean).join(' · ')}</div></td>
          <td className="table-cell">{v.customer_name ?? v.prospect_name ?? '—'}{v.prospect_phone ? <div className="text-xs text-slate-500">{v.prospect_phone}</div> : null}</td>
          <td className="table-cell text-xs">{OUTCOME[v.outcome] ?? v.outcome}{v.follow_up_at ? <div className="text-slate-500">Follow-up {when(v.follow_up_at)}</div> : null}{v.reason ? <div className="text-slate-500">{v.reason}</div> : null}</td>
          <td className="table-cell text-xs max-w-xs">{v.address ?? <span className="text-slate-500">No address</span>}
            {v.lat != null && v.lng != null
              ? <div><a className="text-sky-400 inline-flex items-center gap-1" href={`https://www.google.com/maps?q=${v.lat},${v.lng}`} target="_blank" rel="noreferrer">{v.lat.toFixed(5)}, {v.lng.toFixed(5)}<ExternalLink size={11} /></a>{v.accuracy_m != null ? <span className="text-slate-500"> ±{Math.round(v.accuracy_m)} m</span> : null}</div>
              : <div className="text-amber-400">No location</div>}</td>
          <td className="table-cell text-xs max-w-xs whitespace-pre-wrap">{v.notes ?? ''}</td>
        </tr>)}
          {data.items.length === 0 && <tr><td colSpan={6} className="table-cell text-center text-slate-500 py-8">No visits in this period</td></tr>}</tbody></table></div>
    </>}
  </div>
}
