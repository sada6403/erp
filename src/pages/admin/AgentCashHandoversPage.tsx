import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Download, FileText, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import PageHeader from '@/components/shared/PageHeader'

// v1.2: agent cash collected and handed over. The cloud does the sums and the branch scoping; this page lists, per agent, who they collected from and when,
// the handovers (requested, accepted, voucher) and exports the same figures to Excel / PDF.
interface AgentLine { agent_id: string; agent_name: string; agent_code: string | null; branch_name: string | null; collected: number; sb: number; cod: number; handed_over: number; outstanding: number; collections_count: number; handovers_count: number }
interface Collection { agent_id: string; source: 'sb' | 'cod'; source_id: string; customer_name: string; reference: string | null; amount: number; collected_at: string | null; handover_id: string | null; handover_status: string }
interface Handover { id: string; agent_id: string; agent_name: string; amount: number; items_count: number; status: string; requested_at: string | null; decided_at: string | null; decided_by_name: string | null; voucher_no: string | null; reject_reason: string | null }
interface Report { range: { from: string; to: string }; agents: AgentLine[]; collections: Collection[]; handovers: Handover[]; totals: { collected: number; sb: number; cod: number; handed_over: number; outstanding: number } }
interface Options { branches: Array<{ id: string; name: string }>; agents: Array<{ id: string; name: string; code: string | null; branch_id: string | null }> }
type Preset = 'today' | 'week' | 'month' | 'custom'
const PRESETS: Array<[Preset, string]> = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['custom', 'Custom']]
const money = (n: number) => n.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (offset = 0) => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10)
const when = (v: string | null) => (v ? v.slice(0, 16).replace('T', ' ') : '—')
const STATUS: Record<string, string> = { not_handed_over: 'Not handed over', pending: 'Waiting for manager', accepted: 'Handed over', rejected: 'Rejected' }
const TONE: Record<string, string> = { accepted: 'text-green-400', pending: 'text-amber-400', rejected: 'text-red-400', not_handed_over: 'text-slate-400' }

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="card p-3"><div className="text-xs text-slate-400">{label}</div><div className="text-lg font-semibold">{value}</div>{sub && <div className="text-xs text-slate-500">{sub}</div>}</div>
}

export default function AgentCashHandoversPage() {
  const [preset, setPreset] = useState<Preset>('week')
  const [from, setFrom] = useState(day(-6)); const [to, setTo] = useState(day())
  const [branchId, setBranchId] = useState(''); const [agentId, setAgentId] = useState('')
  const [opts, setOpts] = useState<Options>({ branches: [], agents: [] })
  const [data, setData] = useState<Report | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => { void window.api.cashHandovers.options().then((r: { success: boolean; data: Options }) => { if (r.success) setOpts(r.data) }).catch(() => undefined) }, [])
  const params = useMemo(() => ({ range: preset, ...(preset === 'custom' ? { from, to } : {}), ...(branchId ? { branch_id: branchId } : {}), ...(agentId ? { agent_id: agentId } : {}) }), [preset, from, to, branchId, agentId])
  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      const r = await window.api.cashHandovers.get(params)
      if (!r.success) setErr(r.error || 'Could not load the report'); else setData(r.data)
    } catch (e) { setErr((e as Error).message) } finally { setLoading(false) }
  }, [params])
  useEffect(() => { void load() }, [load])

  async function exportAs(format: 'xlsx' | 'pdf') {
    const r = await window.api.cashHandovers.export({ ...params, format })
    if (r.success) toast.success(`Saved ${r.data.filePath}`); else if (!r.cancelled) toast.error(r.error || 'Could not export')
  }
  const agentChoices = opts.agents.filter(a => !branchId || a.branch_id === branchId)
  const hoById = useMemo(() => new Map((data?.handovers ?? []).map(h => [h.id, h])), [data])
  const t = data?.totals

  return <div className="space-y-4">
    <PageHeader title="Agent Cash & Handovers" subtitle="Who each agent collected cash from, when they handed it over, and the vouchers" />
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
    {data && t && <>
      <div className="text-xs text-slate-400">{data.range.from === data.range.to ? data.range.from : `${data.range.from} to ${data.range.to}`}</div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card label="Cash collected" value={`Rs ${money(t.collected)}`} sub={`Smart Buy Rs ${money(t.sb)} · COD Rs ${money(t.cod)}`} />
        <Card label="Handed over (accepted)" value={`Rs ${money(t.handed_over)}`} />
        <Card label="Not yet handed over" value={`Rs ${money(t.outstanding)}`} sub="with agents or waiting for a manager" />
        <Card label="Agents" value={String(data.agents.length)} sub={`${data.handovers.length} handovers`} />
      </div>
      <div className="card overflow-x-auto"><table className="w-full text-sm" aria-label="Cash by agent">
        <thead><tr className="table-header"><th className="table-cell text-left">Agent</th><th className="table-cell text-left">Branch</th><th className="table-cell text-right">Collected</th><th className="table-cell text-right">Smart Buy</th><th className="table-cell text-right">COD</th><th className="table-cell text-right">Handed over</th><th className="table-cell text-right">Not yet handed over</th><th className="table-cell text-right">Handovers</th><th className="table-cell" /></tr></thead>
        <tbody>{data.agents.map(a => <Fragment key={a.agent_id}>
          <tr>
            <td className="table-cell"><div className="font-medium">{a.agent_name}</div><div className="text-xs text-slate-500">{a.agent_code ?? ''}</div></td>
            <td className="table-cell text-xs">{a.branch_name ?? '—'}</td>
            <td className="table-cell text-right">{money(a.collected)}<div className="text-xs text-slate-500">{a.collections_count} collections</div></td>
            <td className="table-cell text-right">{money(a.sb)}</td><td className="table-cell text-right">{money(a.cod)}</td>
            <td className="table-cell text-right">{money(a.handed_over)}</td>
            <td className={`table-cell text-right ${a.outstanding > 0 ? 'text-amber-400' : ''}`}>{money(a.outstanding)}</td>
            <td className="table-cell text-right">{a.handovers_count}</td>
            <td className="table-cell text-right"><button className="btn-ghost btn-sm" aria-expanded={open === a.agent_id} onClick={() => setOpen(open === a.agent_id ? null : a.agent_id)}>{open === a.agent_id ? 'Hide' : 'Details'}</button></td>
          </tr>
          {open === a.agent_id && <tr><td colSpan={9} className="table-cell bg-slate-900/40">
            <div className="text-xs font-medium text-slate-300 mb-1">Collected from</div>
            <table className="w-full text-xs mb-3"><thead><tr className="text-slate-400"><th className="text-left py-1">Collected at</th><th className="text-left">Customer</th><th className="text-left">Type</th><th className="text-left">Receipt / order</th><th className="text-right">Amount</th><th className="text-left pl-3">Status</th><th className="text-left">Accepted at</th><th className="text-left">Voucher</th></tr></thead>
              <tbody>{data.collections.filter(c => c.agent_id === a.agent_id).map(c => { const h = c.handover_id ? hoById.get(c.handover_id) : undefined; return <tr key={`${c.source}-${c.source_id}`}>
                <td className="py-1">{when(c.collected_at)}</td><td>{c.customer_name}</td><td>{c.source === 'sb' ? 'Smart Buy' : 'Order (COD)'}</td><td>{c.reference ?? ''}</td><td className="text-right">{money(c.amount)}</td>
                <td className={`pl-3 ${TONE[c.handover_status] ?? ''}`}>{STATUS[c.handover_status] ?? c.handover_status}</td><td>{h?.decided_at ? when(h.decided_at) : '—'}</td><td>{h?.voucher_no ?? ''}</td></tr> })}
                {data.collections.every(c => c.agent_id !== a.agent_id) && <tr><td colSpan={8} className="py-2 text-slate-500">No collections in this period</td></tr>}</tbody></table>
            <div className="text-xs font-medium text-slate-300 mb-1">Handovers</div>
            <table className="w-full text-xs"><thead><tr className="text-slate-400"><th className="text-left py-1">Requested</th><th className="text-right">Amount</th><th className="text-right">Collections</th><th className="text-left pl-3">Status</th><th className="text-left">Decided</th><th className="text-left">By</th><th className="text-left">Voucher</th></tr></thead>
              <tbody>{data.handovers.filter(h => h.agent_id === a.agent_id).map(h => <tr key={h.id}>
                <td className="py-1">{when(h.requested_at)}</td><td className="text-right">{money(h.amount)}</td><td className="text-right">{h.items_count}</td>
                <td className={`pl-3 ${TONE[h.status] ?? ''}`}>{STATUS[h.status] ?? h.status}{h.reject_reason ? ` — ${h.reject_reason}` : ''}</td><td>{when(h.decided_at)}</td><td>{h.decided_by_name ?? ''}</td><td>{h.voucher_no ?? ''}</td></tr>)}
                {data.handovers.every(h => h.agent_id !== a.agent_id) && <tr><td colSpan={7} className="py-2 text-slate-500">No handovers in this period</td></tr>}</tbody></table>
          </td></tr>}
        </Fragment>)}
          {data.agents.length === 0 && <tr><td colSpan={9} className="table-cell text-center text-slate-500 py-8">No cash collected in this period</td></tr>}</tbody></table></div>
      <p className="text-xs text-slate-500">Cash is Smart Buy cash contributions the agent recorded and order (COD) cash collected at delivery. A collection counts as handed over once the branch manager accepts the handover.</p>
    </>}
  </div>
}
