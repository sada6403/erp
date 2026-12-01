import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import Modal from '@/components/shared/Modal'
import toast from 'react-hot-toast'

interface Figures { confirmed: number; confirmed_count: number; waiting: number; waiting_count: number; rejected_count: number; new_members: number; visits: number; deliveries: number }
interface Row { agent_id: string; name: string; code: string | null; branch_name: string | null; active: boolean; members: number; week: Figures; month: Figures }
interface Summary { month: string; week: { start: string; end: string }; items: Row[] }
interface Activity { type: string; id: string; at: string; who: string | null; ref: string | null; amount: number | null; status: string | null; note: string | null }
interface Log { items: Activity[]; truncated: boolean }

const TYPE_NAME: Record<string, string> = { collection: 'Collection', visit: 'Visit', member: 'New member', delivery: 'Delivery', sale: 'Sale credited' }
const money = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
const timeLabel = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Colombo', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
const monthRange = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return { from: `${month}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }
}

function Collected({ f }: { f: Figures }) {
  return <div>
    <p className="font-medium">{money(f.confirmed)}</p>
    {f.waiting_count > 0 && <p className="text-xs text-amber-400">+ {money(f.waiting)} waiting ({f.waiting_count})</p>}
    {f.rejected_count > 0 && <p className="text-xs text-red-400">{f.rejected_count} rejected</p>}
  </div>
}

export default function CollectionsTab() {
  const [week, setWeek] = useState(today())
  const [month, setMonth] = useState(today().slice(0, 7))
  const [data, setData] = useState<Summary | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [logFor, setLogFor] = useState<Row | null>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const call = ++latest.current
    setLoading(true)
    try {
      const r = await window.api.salesTeam.collections({ week, month })
      if (call !== latest.current) return
      if (r.success) { setData(r.data); setError('') } else { setData(null); setError(r.error || 'Failed to load collections') }
    } catch (err) {
      if (call === latest.current) { setData(null); setError('Failed to load collections: ' + String(err)) }
    } finally { if (call === latest.current) setLoading(false) }
  }, [week, month])
  useEffect(() => { void load() }, [load])

  const rows = data?.items ?? []
  const total = (key: 'week' | 'month') => rows.reduce((sum, r) => ({
    confirmed: sum.confirmed + r[key].confirmed, confirmed_count: sum.confirmed_count + r[key].confirmed_count,
    waiting: sum.waiting + r[key].waiting, waiting_count: sum.waiting_count + r[key].waiting_count, rejected_count: sum.rejected_count + r[key].rejected_count,
    new_members: sum.new_members + r[key].new_members, visits: sum.visits + r[key].visits, deliveries: sum.deliveries + r[key].deliveries,
  }), { confirmed: 0, confirmed_count: 0, waiting: 0, waiting_count: 0, rejected_count: 0, new_members: 0, visits: 0, deliveries: 0 })

  return <div className="flex flex-col flex-1 overflow-hidden">
    <div className="flex flex-wrap items-center gap-3 px-6 py-3 border-b border-slate-800">
      <label className="text-xs text-slate-400" htmlFor="col-week">Week of</label>
      <button className="btn-secondary btn-sm" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft size={14} /></button>
      <input id="col-week" type="date" className="input w-40" value={week} onChange={e => e.target.value && setWeek(e.target.value)} />
      <button className="btn-secondary btn-sm" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight size={14} /></button>
      <label className="text-xs text-slate-400 ml-3" htmlFor="col-month">Month</label>
      <input id="col-month" type="month" className="input w-40" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />
      <button className="btn-secondary btn-sm ml-auto" onClick={load}><RefreshCw size={14} /> {loading ? 'Loading…' : 'Refresh'}</button>
      <p className="w-full text-xs text-slate-500">Smart Buy contributions collected by each agent (Sri Lanka time, week Monday to Sunday). The large figure is confirmed money, the same that counts towards targets. “Waiting” is cash reported from the app that the branch has not approved yet.</p>
    </div>
    <div className="flex-1 overflow-auto">
      {error ? <p className="p-6 text-sm text-amber-400">{error}</p> : <table className="w-full"><thead className="sticky top-0 bg-surface-900"><tr>
        <th className="table-header px-4 py-3 text-left">Agent</th>
        <th className="table-header px-4 py-3 text-left">Members</th>
        <th className="table-header px-4 py-3 text-left">Week{data ? <span className="block normal-case font-normal">{dayLabel(data.week.start)} – {dayLabel(data.week.end)}</span> : null}</th>
        <th className="table-header px-4 py-3 text-left">Month{data ? <span className="block normal-case font-normal">{data.month}</span> : null}</th>
        <th className="table-header px-4 py-3 text-left">Visits (week / month)</th>
        <th className="table-header px-4 py-3 text-left">New members</th>
        <th className="table-header px-4 py-3 text-left">Deliveries</th>
        <th className="table-header px-4 py-3" />
      </tr></thead><tbody>
        {rows.map(r => <tr className="table-row" key={r.agent_id}>
          <td className="table-cell"><p className="font-medium">{r.name}{!r.active && <span className="badge-yellow ml-2">inactive</span>}</p>
            <p className="text-xs text-slate-500">{[r.code, r.branch_name].filter(Boolean).join(' · ') || '—'}</p></td>
          <td className="table-cell">{r.members}</td>
          <td className="table-cell"><Collected f={r.week} /></td>
          <td className="table-cell"><Collected f={r.month} /></td>
          <td className="table-cell">{r.week.visits} / {r.month.visits}</td>
          <td className="table-cell">{r.week.new_members} / {r.month.new_members}</td>
          <td className="table-cell">{r.week.deliveries} / {r.month.deliveries}</td>
          <td className="table-cell"><button className="btn-secondary btn-sm" onClick={() => setLogFor(r)}>Activity</button></td>
        </tr>)}
        {rows.length > 1 && <tr className="table-row font-semibold">
          <td className="table-cell">All agents</td><td className="table-cell">{rows.reduce((n, r) => n + r.members, 0)}</td>
          <td className="table-cell"><Collected f={total('week')} /></td><td className="table-cell"><Collected f={total('month')} /></td>
          <td className="table-cell">{total('week').visits} / {total('month').visits}</td>
          <td className="table-cell">{total('week').new_members} / {total('month').new_members}</td>
          <td className="table-cell">{total('week').deliveries} / {total('month').deliveries}</td><td className="table-cell" />
        </tr>}
        {!rows.length && <tr><td colSpan={8} className="table-cell text-center text-slate-500 py-10">{loading ? 'Loading…' : 'No agents yet.'}</td></tr>}
      </tbody></table>}
    </div>
    {logFor && data && <ActivityModal agent={logFor} week={data.week} month={data.month} onClose={() => setLogFor(null)} />}
  </div>
}

function ActivityModal({ agent, week, month, onClose }: { agent: Row; week: { start: string; end: string }; month: string; onClose: () => void }) {
  const [range, setRange] = useState(monthRange(month))
  const [type, setType] = useState('')
  const [log, setLog] = useState<Log | null>(null)
  const [error, setError] = useState('')
  const latest = useRef(0)
  useEffect(() => {
    const call = ++latest.current
    setLog(null); setError('')
    window.api.salesTeam.activity({ staff_id: agent.agent_id, from: range.from, to: range.to })
      .then((r: { success: boolean; data: Log; error?: string }) => { if (call !== latest.current) return; if (r.success) setLog(r.data); else setError(r.error || 'Failed to load the activity') })
      .catch((err: unknown) => { if (call === latest.current) setError('Failed to load the activity: ' + String(err)) })
  }, [agent.agent_id, range.from, range.to])
  const items = (log?.items ?? []).filter(i => !type || i.type === type)
  return <Modal title={`Activity — ${agent.name}`} size="xl" onClose={onClose}>
    <div className="flex flex-wrap items-center gap-2 mb-3">
      <input type="date" aria-label="From" className="input w-40" value={range.from} onChange={e => e.target.value && setRange({ ...range, from: e.target.value })} />
      <span className="text-xs text-slate-400">to</span>
      <input type="date" aria-label="To" className="input w-40" value={range.to} onChange={e => e.target.value && setRange({ ...range, to: e.target.value })} />
      <button className="btn-secondary btn-sm" onClick={() => setRange({ from: week.start, to: week.end })}>Selected week</button>
      <button className="btn-secondary btn-sm" onClick={() => setRange(monthRange(month))}>Selected month</button>
      <select aria-label="Type" className="input w-44 ml-auto" value={type} onChange={e => setType(e.target.value)}>
        <option value="">All activity</option>
        {Object.entries(TYPE_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </div>
    <p className="text-xs text-slate-500 mb-3">Orders an agent places for a customer are not recorded yet, so they are not listed here. “Sale credited” means a POS invoice credited to this agent.</p>
    {log?.truncated && <p className="text-xs text-amber-400 mb-3">Only the newest 200 of each type are listed. Choose a shorter period to see the rest.</p>}
    {error ? <p className="text-sm text-amber-400">{error}</p> : !log ? <p className="text-sm text-slate-500">Loading…</p> : <table className="w-full"><thead><tr>
      {['When', 'Activity', 'Customer', 'Reference', 'Amount', 'Status', 'Note'].map(h => <th key={h} className="table-header px-3 py-2 text-left">{h}</th>)}
    </tr></thead><tbody>
      {items.map(i => <tr className="table-row" key={`${i.type}-${i.id}`}>
        <td className="table-cell whitespace-nowrap">{timeLabel(i.at)}</td>
        <td className="table-cell">{TYPE_NAME[i.type] ?? i.type}</td>
        <td className="table-cell">{i.who ?? '—'}</td>
        <td className="table-cell font-mono text-xs">{i.ref ?? '—'}</td>
        <td className="table-cell">{i.amount == null ? '—' : money(i.amount)}</td>
        <td className="table-cell">{i.status ? i.status.replace(/_/g, ' ') : '—'}</td>
        <td className="table-cell text-xs">{i.note ?? ''}</td>
      </tr>)}
      {!items.length && <tr><td colSpan={7} className="table-cell text-center text-slate-500 py-8">Nothing recorded in this period.</td></tr>}
    </tbody></table>}
  </Modal>
}
