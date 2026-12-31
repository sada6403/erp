import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Megaphone, RefreshCw, Wallet } from 'lucide-react'
import toast from 'react-hot-toast'
import PageHeader from '@/components/shared/PageHeader'

// v1.4: announce the winner of each Smart Buy draw (members are notified in the app, the winner sees the award on their dashboard),
// then approve the award, which credits the winner's Smart Buy wallet once.
export interface WinnerRow {
  draw_id: string; scheme_id: string; scheme_name: string; cycle_no: number; draw_date: string | null
  member_id: string; member_no: number; customer_id: string | null; customer_name: string | null; phone_masked: string | null
  default_amount: number; announcement_id: string | null; award_amount: number | null
  status: 'pending' | 'announced' | 'credited'; announced_at: string | null; approved_at: string | null; redeemed: boolean; has_app_account: boolean
  /** the video link given when the winner was announced (every customer of the scheme sees it in the app) */
  video_url?: string | null
}
const money = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const when = (v: string | null) => (v ? v.slice(0, 16).replace('T', ' ') : '—')
const BADGE: Record<WinnerRow['status'], string> = { pending: 'bg-slate-500/20 text-slate-300', announced: 'bg-amber-500/20 text-amber-300', credited: 'bg-emerald-500/20 text-emerald-300' }
const LABEL: Record<WinnerRow['status'], string> = { pending: 'Not announced', announced: 'Announced · award waiting', credited: 'Credited to wallet' }
const key = (r: WinnerRow) => `${r.draw_id}:${r.member_id}`

export default function WinnersAnnouncePage() {
  const [items, setItems] = useState<WinnerRow[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [scheme, setScheme] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [videos, setVideos] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      const r = await window.api.winners.list({})
      if (!r.success) setErr(r.error || 'Could not load the winners'); else setItems(r.data.items as WinnerRow[])
    } catch (e) { setErr((e as Error).message) } finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const schemes = useMemo(() => Array.from(new Map(items.map(i => [i.scheme_id, i.scheme_name])).entries()), [items])
  const shown = useMemo(() => items.filter(i => !scheme || i.scheme_id === scheme), [items, scheme])
  const amountOf = (r: WinnerRow) => amounts[key(r)] ?? String(r.default_amount)
  const videoOf = (r: WinnerRow) => (videos[key(r)] ?? '').trim()

  async function announce(r: WinnerRow) {
    const amount = Number(amountOf(r))
    if (!Number.isFinite(amount) || amount < 0) return toast.error('Enter a valid award amount')
    const video = videoOf(r)
    if (video && !/^https?:\/\/\S+$/i.test(video)) return toast.error('The video link must start with http:// or https://')
    if (!window.confirm(`Announce ${r.customer_name ?? 'this member'} (Member #${r.member_no}) as the winner of ${r.scheme_name}, cycle ${r.cycle_no}?\n\nEvery customer of the scheme gets a notification and an SMS${video ? ' with the video link' : ''}, and the agents and managers are told in their app. Award: Rs ${money(amount)}.`)) return
    setBusy(key(r))
    try {
      const res = await window.api.winners.announce({ draw_id: r.draw_id, member_id: r.member_id, award_amount: amount, ...(video ? { video_url: video } : {}) })
      if (!res.success) toast.error(res.error || 'Could not announce'); else { toast.success(res.data.already ? 'Already announced' : `Announced. ${res.data.notified} members notified.`); await load() }
    } catch (e) { toast.error((e as Error).message) } finally { setBusy(null) }
  }

  async function approve(r: WinnerRow) {
    if (!r.announcement_id) return
    if (!window.confirm(`Approve the award and add Rs ${money(r.award_amount ?? 0)} to ${r.customer_name ?? 'the winner'}'s Smart Buy wallet?\n\nThis can only be done once and cannot be undone.`)) return
    setBusy(key(r))
    try {
      const res = await window.api.winners.approve({ announcement_id: r.announcement_id })
      if (!res.success) toast.error(res.error || 'Could not approve'); else { toast.success(res.data.already ? 'Already credited' : `Rs ${money(res.data.credited_amount)} added to the wallet`); await load() }
    } catch (e) { toast.error((e as Error).message) } finally { setBusy(null) }
  }

  return <div className="p-6 space-y-4">
    <PageHeader title="Announce Winners" subtitle="Tell the members who won each draw, then approve the award to add it to the winner's wallet." />
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-xs text-slate-400">Scheme
        <select className="input mt-1 block" aria-label="Scheme" value={scheme} onChange={e => setScheme(e.target.value)}>
          <option value="">All schemes</option>
          {schemes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <button className="btn-secondary btn-sm" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh</button>
    </div>
    {err && <div role="alert" className="text-sm text-red-400">{err}</div>}
    <div className="card overflow-x-auto"><table className="w-full text-sm" aria-label="Draw winners">
      <thead><tr className="table-header">
        <th className="table-cell text-left">Scheme / cycle</th><th className="table-cell text-left">Winner</th><th className="table-cell text-right">Award (Rs)</th><th className="table-cell text-left">Video link</th><th className="table-cell text-left">Status</th><th className="table-cell text-left">Action</th>
      </tr></thead>
      <tbody>{shown.map(r => {
        const k = key(r)
        return <tr key={k}>
          <td className="table-cell"><div className="font-medium">{r.scheme_name}</div><div className="text-xs text-slate-500">Cycle {r.cycle_no} · drawn {when(r.draw_date)}</div></td>
          <td className="table-cell"><div>{r.customer_name ?? '—'} <span className="text-xs text-slate-500">Member #{r.member_no}</span></div>
            <div className="text-xs text-slate-500">{r.phone_masked ?? 'No phone'}{r.has_app_account ? '' : ' · no app account yet'}</div></td>
          <td className="table-cell text-right">{r.status === 'pending'
            ? <input className="input w-28 text-right" aria-label={`Award for ${r.customer_name ?? 'winner'} cycle ${r.cycle_no}`} inputMode="decimal" value={amountOf(r)} onChange={e => setAmounts(a => ({ ...a, [k]: e.target.value }))} />
            : money(r.award_amount ?? 0)}</td>
          <td className="table-cell">{r.status === 'pending'
            ? <input className="input w-56" type="url" aria-label={`Video link for ${r.customer_name ?? 'winner'} cycle ${r.cycle_no}`} placeholder="https://… (optional)" value={videos[k] ?? ''} onChange={e => setVideos(v => ({ ...v, [k]: e.target.value }))} />
            : r.video_url ? <a className="text-xs text-sky-400 underline break-all" href={r.video_url} target="_blank" rel="noreferrer">Open video</a> : <span className="text-xs text-slate-500">None</span>}</td>
          <td className="table-cell"><span className={`px-2 py-0.5 rounded-full text-xs ${BADGE[r.status]}`}>{LABEL[r.status]}</span>
            {r.status !== 'pending' && <div className="text-xs text-slate-500 mt-1">{r.status === 'credited' ? `Approved ${when(r.approved_at)}` : `Announced ${when(r.announced_at)}`}</div>}
            {r.redeemed && r.status !== 'credited' && <div className="text-xs text-amber-400 mt-1">Already took the prize as a product: do not credit the wallet too.</div>}</td>
          <td className="table-cell">
            {r.status === 'pending' && <button className="btn-primary btn-sm" disabled={busy === k} onClick={() => void announce(r)}><Megaphone size={14} /> Announce</button>}
            {r.status === 'announced' && <button className="btn-primary btn-sm" disabled={busy === k || r.redeemed || !r.customer_id} onClick={() => void approve(r)}><Wallet size={14} /> Approve &amp; credit wallet</button>}
            {r.status === 'credited' && <span className="inline-flex items-center gap-1 text-xs text-emerald-400"><CheckCircle2 size={14} /> Done</span>}
          </td>
        </tr>
      })}
        {shown.length === 0 && <tr><td colSpan={6} className="table-cell text-center text-slate-500 py-8">{loading ? 'Loading…' : 'No draws with a winner yet. Winners appear here after a draw is run in Smart Buy.'}</td></tr>}</tbody></table></div>
  </div>
}
