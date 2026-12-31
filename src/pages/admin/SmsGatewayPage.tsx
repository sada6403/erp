// SMS Gateway & Notifications (Super Admin). Text.lk settings, per-event switches with ONE English+Tamil+Sinhala template each
// (the shop chooses which languages go into each SMS: English + Tamil by default, Sinhala can be switched on)
// (live unit + cost estimate while editing), the delivery log, blocked numbers and one-off announcements.
// The API token is typed here, sent to the cloud once and never shown again (only a mask).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, RefreshCw, Send } from 'lucide-react'
import toast from 'react-hot-toast'

type Texts = { en: string; ta: string; si: string }
interface Settings {
  provider: string; providers: Array<{ id: string; label: string }>; enabled: boolean; sender_id: string; token_set: boolean; token_masked: string
  unit_cost: number; low_balance_units: number; languages?: Array<'en' | 'ta' | 'si'>; balance: number | null; balance_at: string | null; low_balance: boolean; updated_by: string | null
  usage: { units_month: number; cost_month: number; queued: number; failed_week: number }
}
interface Template {
  key: string; group: string; label: string; category: 'transactional' | 'optout_honoured'; vars: string[]; enabled: boolean
  texts: Texts; defaults: Texts; customised: boolean; estimate: { units: number; cost: number }
}
interface Est { encoding: string; length: number; units: number; per_unit: number; cost: number; preview: string }
interface LogRow { id: string; event: string; to: string; units: number; status: string; skip_reason: string | null; provider_message_id: string | null; cost: number | null; error: string | null; created_at: string }
interface Supp { id: string; phone_masked: string; kind: string; reason: string | null; created_at: string }

const TABS = [['settings', 'Gateway'], ['events', 'Events & messages'], ['log', 'Delivery log'], ['blocked', 'Blocked numbers'], ['announce', 'Announcement']] as const
type Tab = typeof TABS[number][0]
const LANGS: Array<[keyof Texts, string]> = [['en', 'English'], ['ta', 'தமிழ் (Tamil)'], ['si', 'සිංහල (Sinhala)']]

type Res<T> = { success: boolean; data?: T; error?: string }
async function call<T>(p: Promise<Res<T>>, fail = 'Something went wrong'): Promise<T | null> {
  try {
    const r = await p
    if (r.success) return (r.data ?? null) as T
    toast.error(r.error || fail)
  } catch (e) { toast.error(`${fail}: ${String(e)}`) }
  return null
}
const api = () => (window as unknown as { api: { smsGateway: Record<string, (...a: unknown[]) => Promise<Res<unknown>>> } }).api.smsGateway
const money = (n: number | null | undefined) => (n == null ? '—' : `Rs ${Number(n).toFixed(2)}`)

export default function SmsGatewayPage() {
  const [tab, setTab] = useState<Tab>('settings')
  return <div className="p-6 space-y-4 max-w-5xl">
    <div className="flex flex-wrap gap-2">
      {TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-xs ${tab === k ? 'bg-brand-600 text-white' : 'bg-surface-800 text-slate-400'}`}>{l}</button>)}
    </div>
    {tab === 'settings' && <SettingsPanel />}
    {tab === 'events' && <EventsPanel />}
    {tab === 'log' && <LogPanel />}
    {tab === 'blocked' && <BlockedPanel />}
    {tab === 'announce' && <AnnouncePanel />}
  </div>
}

function SettingsPanel() {
  const [s, setS] = useState<Settings | null>(null)
  const [token, setToken] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [form, setForm] = useState({ provider: 'textlk', sender_id: '', enabled: false, unit_cost: '0', low_balance_units: '0', languages: ['en', 'ta'] as string[] })
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    const d = await call<Settings>(api().getSettings() as Promise<Res<Settings>>, 'Could not load SMS settings')
    if (!d) return
    setS(d); setForm({ provider: d.provider, sender_id: d.sender_id || '', enabled: d.enabled, unit_cost: String(d.unit_cost), low_balance_units: String(d.low_balance_units), languages: d.languages?.length ? d.languages : ['en', 'ta'] })
    setReplacing(false); setToken('')
  }, [])
  useEffect(() => { load() }, [load])

  const save = async () => {
    if (form.languages.length === 0) { toast.error('Choose at least one SMS language'); return }
    setBusy(true)
    const d = await call<Settings>(api().saveSettings({ ...form, unit_cost: Number(form.unit_cost), low_balance_units: Number(form.low_balance_units), token: token.trim() ? token.trim() : undefined }) as Promise<Res<Settings>>, 'Could not save')
    setBusy(false)
    if (d) { toast.success(d.token_set ? 'SMS settings saved. The API token is stored.' : 'SMS settings saved (no API token yet)'); setToken(''); await load() }
  }
  const unsaved = Boolean(token.trim()) || form.sender_id.trim() !== (s?.sender_id || '')
  const test = async () => {
    setBusy(true); setNote('')
    const d = await call<{ result: string; units: number; cost: number | null; error: string | null; message?: string }>(api().test(phone) as never, 'Test failed')
    setBusy(false)
    if (!d) return
    setNote(d.result === 'sent' ? `Sent (${d.units} unit${d.units === 1 ? '' : 's'}${d.cost != null ? `, ${money(d.cost)}` : ''}).` : d.message || `Result: ${d.result}${d.error ? ` — ${d.error}` : ''}`)
    load()
  }
  const refreshBal = async () => {
    const d = await call<{ available: boolean; reason?: string }>(api().balance() as never, 'Could not check the balance')
    if (d && !d.available) toast(`Balance not available from the provider${d.reason ? `: ${d.reason}` : ''}`)
    load()
  }
  if (!s) return <p className="text-sm text-slate-500">Loading…</p>
  return <div className="space-y-4">
    {s.low_balance && <div role="alert" className="flex items-center gap-2 rounded-lg border border-amber-600/50 bg-amber-900/20 p-3 text-sm text-amber-200"><AlertTriangle size={16} /> SMS balance is low ({s.balance} units left). Top up your Text.lk account so customers keep getting delivery codes and bills.</div>}
    <div role="note" data-testid="cred-status" className={`rounded-lg border p-3 text-sm ${s.token_set && s.sender_id ? 'border-emerald-600/50 bg-emerald-900/20 text-emerald-200' : 'border-amber-600/50 bg-amber-900/20 text-amber-200'}`}>
      {s.token_set && s.sender_id
        ? <>✔ Credentials saved: API token {s.token_masked} (stored encrypted) · Sender ID {s.sender_id}. “Send test” and the SMS switch use these saved values.</>
        : <>Credentials not saved yet: {s.token_set ? '' : 'API token missing'}{!s.token_set && !s.sender_id ? ' and ' : ''}{s.sender_id ? '' : 'Sender ID missing'}. Fill them in and press Save.</>}
    </div>
    <div className="card p-4 grid gap-3 md:grid-cols-2">
      <label className="text-xs text-slate-400">Provider
        <select className="input mt-1" value={form.provider} onChange={e => setForm({ ...form, provider: e.target.value })}>
          {s.providers.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select></label>
      <label className="text-xs text-slate-400">Sender ID (as approved by Text.lk)
        <input className="input mt-1" value={form.sender_id} maxLength={15} onChange={e => setForm({ ...form, sender_id: e.target.value })} /></label>
      <div className="text-xs text-slate-400 md:col-span-2">API token
        {s.token_set && !replacing
          ? <div className="mt-1 flex items-center gap-2"><code className="input flex-1" data-testid="token-mask">{s.token_masked}</code>
              <button className="btn-secondary btn-sm" onClick={() => setReplacing(true)}>Replace token</button></div>
          : <input className="input mt-1" type="password" autoComplete="off" placeholder="Paste the Text.lk API token" value={token} onChange={e => setToken(e.target.value)} />}
        <span className="block mt-1 text-slate-500">Stored encrypted on the server. It is never shown again and never written to logs.</span></div>
      <label className="text-xs text-slate-400">Cost per SMS unit (Rs)
        <input className="input mt-1" inputMode="decimal" value={form.unit_cost} onChange={e => setForm({ ...form, unit_cost: e.target.value })} /></label>
      <label className="text-xs text-slate-400">Warn when balance is below (units)
        <input className="input mt-1" inputMode="numeric" value={form.low_balance_units} onChange={e => setForm({ ...form, low_balance_units: e.target.value })} /></label>
      <fieldset className="md:col-span-2 text-xs text-slate-400"><legend>Languages in every SMS</legend>
        <div className="mt-1 flex flex-wrap gap-4 text-sm text-slate-200">
          {LANGS.map(([k, label]) => <label key={k} className="flex items-center gap-2"><input type="checkbox" aria-label={`SMS language ${label}`} checked={form.languages.includes(k)}
            onChange={e => setForm({ ...form, languages: e.target.checked ? [...form.languages, k] : form.languages.filter(x => x !== k) })} /> {label}</label>)}
        </div>
        <span className="block mt-1 text-slate-500">English + Tamil by default. Sinhala texts are kept for each event — tick Sinhala to include them again. Fewer languages = fewer SMS units.</span></fieldset>
      <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} /> SMS is ON for this shop (turn off to stop every SMS)</label>
      <div className="md:col-span-2 flex items-center gap-3"><button className="btn-primary" disabled={busy} onClick={save}>Save</button>{unsaved && <span className="text-xs text-amber-300">You have unsaved changes. Press Save before sending a test.</span>}</div>
    </div>
    <div className="card p-4 space-y-2">
      <p className="text-sm font-medium">Balance &amp; usage</p>
      <p className="text-sm text-slate-300">Balance: {s.balance == null ? 'not available' : `${s.balance} units`}{s.balance_at ? ` (checked ${new Date(s.balance_at).toLocaleString()})` : ''} <button className="btn-secondary btn-sm ml-2" onClick={refreshBal}><RefreshCw size={12} /> Check</button></p>
      <p className="text-xs text-slate-500">If Text.lk does not offer a balance check to this account, it stays “not available” — check it on the Text.lk dashboard.</p>
      <p className="text-sm text-slate-300">This month: {s.usage.units_month} units sent, {money(s.usage.cost_month)} · waiting: {s.usage.queued} · failed this week: {s.usage.failed_week}</p>
    </div>
    <div className="card p-4 space-y-2">
      <p className="text-sm font-medium">Send a test SMS</p>
      <div className="flex gap-2"><input className="input w-56" placeholder="0771234567" value={phone} onChange={e => setPhone(e.target.value)} />
        <button className="btn-secondary" disabled={busy || !phone} onClick={test}><Send size={14} /> Send test</button></div>
      <p className="text-xs text-slate-500">A test uses real SMS units. It ignores the on/off switches but never a blocked number.</p>
      {note && <p className="text-sm text-slate-200" role="status">{note}</p>}
    </div>
  </div>
}

function EventsPanel() {
  const [items, setItems] = useState<Template[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const load = useCallback(async () => { const d = await call<{ items: Template[] }>(api().templates() as never, 'Could not load the messages'); if (d) setItems(d.items) }, [])
  useEffect(() => { load() }, [load])
  const groups = useMemo(() => { const m = new Map<string, Template[]>(); for (const t of items) m.set(t.group, [...(m.get(t.group) ?? []), t]); return [...m.entries()] }, [items])
  const toggle = async (t: Template) => {
    const d = await call<{ items: Template[] }>(api().saveTemplate(t.key, { enabled: !t.enabled }) as never, 'Could not change the switch')
    if (d) setItems(prev => prev.map(x => (x.key === t.key ? { ...x, ...d.items[0] } : x)))
  }
  return <div className="space-y-5">
    <p className="text-xs text-slate-500">Every SMS is ONE message in the languages ticked on the Gateway tab (English, then Tamil, then Sinhala if switched on). Keep lines short — Tamil and Sinhala count 70 characters per unit (67 when the SMS has more than one part), English 160 (153). Everything is OFF until you switch it on.</p>
    {groups.map(([g, ts]) => <div key={g} className="card p-3">
      <p className="text-sm font-medium mb-2">{g}</p>
      <div className="divide-y divide-slate-800">
        {ts.map(t => <div key={t.key} className="py-2">
          <div className="flex items-center gap-3">
            <input type="checkbox" aria-label={`${t.label} on/off`} checked={t.enabled} onChange={() => toggle(t)} />
            <button className="flex-1 text-left text-sm" onClick={() => setOpen(open === t.key ? null : t.key)}>{t.label}</button>
            <span className={`text-[10px] px-2 py-0.5 rounded ${t.category === 'transactional' ? 'bg-emerald-900/40 text-emerald-300' : 'bg-slate-800 text-slate-400'}`}>{t.category === 'transactional' ? 'always sent' : 'honours opt-out'}</span>
            <span className="text-xs text-slate-500 w-16 text-right">{t.estimate.units} unit{t.estimate.units === 1 ? '' : 's'}</span>
          </div>
          {open === t.key && <TemplateEditor t={t} onSaved={tt => setItems(prev => prev.map(x => (x.key === tt.key ? tt : x)))} />}
        </div>)}
      </div>
    </div>)}
  </div>
}

function TemplateEditor({ t, onSaved }: { t: Template; onSaved: (t: Template) => void }) {
  const [texts, setTexts] = useState<Texts>(t.texts)
  const [est, setEst] = useState<Est | null>(null)
  const seq = useRef(0)
  useEffect(() => {
    const n = ++seq.current
    const h = setTimeout(async () => {
      const d = await call<Est>(api().estimate(texts) as never, 'Could not estimate')
      if (d && n === seq.current) setEst(d)
    }, 350)
    return () => clearTimeout(h)
  }, [texts])
  const dirty = JSON.stringify(texts) !== JSON.stringify(t.texts)
  const save = async () => {
    const d = await call<{ items: Template[] }>(api().saveTemplate(t.key, { texts }) as never, 'Could not save the message')
    if (d?.items[0]) { toast.success('Message saved'); onSaved(d.items[0]) }
  }
  return <div className="mt-3 space-y-3 pl-6">
    {LANGS.map(([k, label]) => <label key={k} className="block text-xs text-slate-400">{label}
      <textarea className="input mt-1 h-16" maxLength={300} value={texts[k]} onChange={e => setTexts({ ...texts, [k]: e.target.value })} /></label>)}
    <p className="text-xs text-slate-500">You can use: {t.vars.map(v => <code key={v} className="mx-0.5 px-1 rounded bg-slate-800">{`{${v}}`}</code>)}</p>
    <p className="text-sm" data-testid="estimate">{est ? <><b>{est.units} SMS unit{est.units === 1 ? '' : 's'}</b> · {est.length} characters · {est.encoding === 'ucs2' ? 'Unicode (70/67 per unit)' : 'English only (160/153 per unit)'} · about {money(est.cost)} per message</> : 'Counting…'}</p>
    {est && <pre className="text-xs whitespace-pre-wrap rounded bg-slate-900 p-2 text-slate-300">{est.preview}</pre>}
    <div className="flex gap-2">
      <button className="btn-primary btn-sm" disabled={!dirty} onClick={save}>Save message</button>
      <button className="btn-secondary btn-sm" onClick={() => setTexts(t.defaults)}>Reset to default</button>
    </div>
  </div>
}

function LogPanel() {
  const [rows, setRows] = useState<LogRow[]>([])
  const [status, setStatus] = useState('')
  const load = useCallback(async () => { const d = await call<{ items: LogRow[] }>(api().log({ status: status || undefined, limit: 200 }) as never, 'Could not load the log'); if (d) setRows(d.items) }, [status])
  useEffect(() => { load() }, [load])
  return <div className="space-y-3">
    <div className="flex gap-2 items-center">
      <select className="input w-40" value={status} onChange={e => setStatus(e.target.value)}>{['', 'queued', 'sent', 'failed', 'skipped'].map(x => <option key={x} value={x}>{x || 'All'}</option>)}</select>
      <button className="btn-secondary btn-sm" onClick={load}><RefreshCw size={12} /> Refresh</button>
    </div>
    <table className="w-full text-xs"><thead className="text-slate-500 text-left"><tr><th>When</th><th>Event</th><th>To</th><th>Units</th><th>Status</th><th>Cost</th><th>Provider id</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.id} className="border-t border-slate-800">
        <td>{new Date(r.created_at).toLocaleString()}</td><td>{r.event}</td><td>{r.to}</td><td>{r.units}</td>
        <td title={r.error || r.skip_reason || ''}>{r.status}{r.skip_reason ? ` (${r.skip_reason})` : ''}</td><td>{money(r.cost)}</td><td>{r.provider_message_id || '—'}</td></tr>)}
        {rows.length === 0 && <tr><td colSpan={7} className="py-4 text-slate-500">Nothing yet.</td></tr>}</tbody></table>
    <p className="text-[11px] text-slate-500">Numbers are masked and message text is not kept once an SMS is final.</p>
  </div>
}

function BlockedPanel() {
  const [items, setItems] = useState<Supp[]>([])
  const [phone, setPhone] = useState('')
  const [kind, setKind] = useState<'blacklist' | 'optout'>('blacklist')
  const load = useCallback(async () => { const d = await call<{ items: Supp[] }>(api().suppressions() as never, 'Could not load the list'); if (d) setItems(d.items) }, [])
  useEffect(() => { load() }, [load])
  const add = async () => { const d = await call<{ items: Supp[] }>(api().addSuppression({ phone, kind }) as never, 'Could not add'); if (d) { setItems(d.items); setPhone(''); toast.success('Added') } }
  const remove = async (id: string) => { if (await call(api().removeSuppression(id) as never, 'Could not remove')) load() }
  return <div className="space-y-3">
    <p className="text-xs text-slate-500">Blacklist: nothing at all is sent to this number. Opt-out: no reminders, winner news or announcements — but delivery codes, bills, order updates and receipts still go.</p>
    <div className="flex gap-2"><input className="input w-48" placeholder="0771234567" value={phone} onChange={e => setPhone(e.target.value)} />
      <select className="input w-40" value={kind} onChange={e => setKind(e.target.value as 'blacklist' | 'optout')}><option value="blacklist">Blacklist</option><option value="optout">Opt-out</option></select>
      <button className="btn-primary btn-sm" disabled={!phone} onClick={add}>Add</button></div>
    <table className="w-full text-xs"><tbody>{items.map(i => <tr key={i.id} className="border-t border-slate-800"><td>{i.phone_masked}</td><td>{i.kind === 'blacklist' ? 'Blacklist' : 'Opt-out'}</td><td>{i.reason || ''}</td>
      <td className="text-right"><button className="btn-secondary btn-sm" onClick={() => remove(i.id)}>Remove</button></td></tr>)}</tbody></table>
  </div>
}

function AnnouncePanel() {
  const [texts, setTexts] = useState<Texts>({ en: '', ta: '', si: '' })
  const [audience, setAudience] = useState('app_users')
  const [sum, setSum] = useState<Record<string, number | string | boolean> | null>(null)
  const batch = useRef(`b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
  const preview = async () => { const d = await call<Record<string, number | string | boolean>>(api().broadcast({ audience, texts }) as never, 'Could not prepare the announcement'); if (d) setSum(d) }
  const send = async () => {
    if (!window.confirm(`Send this SMS to ${sum?.recipients} people (${sum?.total_units} units)?`)) return
    const d = await call<Record<string, number>>(api().broadcast({ audience, texts, confirm: true, batch_id: batch.current }) as never, 'Could not send')
    if (d) { toast.success(`${d.queued} SMS queued`); setSum(null); batch.current = `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }
  }
  return <div className="space-y-3">
    <p className="text-xs text-slate-500">One announcement for many people. It honours opt-outs and the blacklist. No { } placeholders — everyone gets the same words.</p>
    <select className="input w-56" value={audience} onChange={e => { setAudience(e.target.value); setSum(null) }}>
      <option value="app_users">App users</option><option value="smartbuy">Smart Buy members</option><option value="customers">All customers</option></select>
    {LANGS.map(([k, label]) => <label key={k} className="block text-xs text-slate-400">{label}
      <textarea className="input mt-1 h-16" maxLength={300} value={texts[k]} onChange={e => { setTexts({ ...texts, [k]: e.target.value }); setSum(null) }} /></label>)}
    <button className="btn-secondary" disabled={!texts.en && !texts.ta && !texts.si} onClick={preview}>Check who gets it</button>
    {sum && <div className="card p-3 text-sm space-y-1" data-testid="broadcast-summary">
      <p>{String(sum.recipients)} people · {String(sum.units_each)} unit(s) each · {String(sum.total_units)} units · about {money(Number(sum.estimated_cost))}</p>
      <p className="text-xs text-slate-500">Skipped: {String(sum.skipped_opted_out)} opted out, {String(sum.skipped_blacklisted)} blacklisted.</p>
      <button className="btn-primary btn-sm" disabled={Number(sum.recipients) === 0} onClick={send}>Send now</button></div>}
  </div>
}
