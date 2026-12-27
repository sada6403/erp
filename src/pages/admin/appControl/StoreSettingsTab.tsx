import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'

export default function StoreSettingsTab() {
  const [s, setS] = useState<Record<string, string> | null>(null)
  const [saved, setSaved] = useState<Record<string, string>>({})
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([])
  const [saving, setSaving] = useState(false)
  const loadSettings = useCallback(async () => {
    try {
      const r = await window.api.onlineStore.settingsGet()
      if (r.success) { setS(r.data); setSaved(r.data) } else toast.error(r.error || 'Failed to load settings')
    } catch (err) { toast.error('Failed to load settings: ' + String(err)) }
  }, [])
  useEffect(() => { void loadSettings() }, [loadSettings])
  useEffect(() => {
    window.api.onlineStore.deliveryList()
      .then((r: any) => { if (r.success) setBranches(r.data) })
      .catch(() => {})
  }, [])
  if (!s) return <p className="p-6 text-slate-500 text-sm">Loading…</p>
  const set = (k: string, v: string) => setS({ ...s, [k]: v })
  // Only what was edited is sent, so a PC that has not synced yet cannot overwrite the other settings with old values.
  const changes = Object.fromEntries(Object.entries(s).filter(([k, v]) => v !== saved[k]))
  const dirty = Object.keys(changes).length > 0
  const save = async () => {
    setSaving(true)
    try {
      const res = await window.api.onlineStore.settingsSave(changes)
      if (res.success) { toast.success('Saved. Changes reach the app after the next sync.'); await loadSettings() } else toast.error(res.error)
    } catch (err) {
      toast.error('Failed to save: ' + String(err))
    } finally { setSaving(false) }
  }
  const ordering = s.ordering_enabled === '1'
  const bank = s.bank_transfer_enabled === '1'
  const branchMissing = !!s.default_branch_id && !branches.some(b => b.id === s.default_branch_id)
  return <div className="p-6 max-w-2xl space-y-5">
    <div className="flex items-center justify-between rounded-lg bg-surface-800 p-4">
      <div><p className="font-medium">Accept orders from the app</p><p className="text-xs text-slate-500">Turn off to stop new app orders (browsing still works).</p></div>
      <button className={ordering ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => set('ordering_enabled', ordering ? '0' : '1')}>{ordering ? 'Ordering ON' : 'Ordering OFF'}</button>
    </div>
    <div><label className="text-xs text-slate-400">Maintenance message (shown in the app when ordering is off)</label>
      <textarea className="input mt-1" rows={2} maxLength={500} value={s.maintenance_message} onChange={e => set('maintenance_message', e.target.value)} /></div>
    <div className="grid grid-cols-2 gap-3">
      <div><label className="text-xs text-slate-400">Delivery fee (Rs.)</label>
        <input className="input mt-1" type="number" min={0} value={s.delivery_flat_fee} onChange={e => set('delivery_flat_fee', e.target.value)} /></div>
      <div><label className="text-xs text-slate-400">Free delivery over (Rs., blank = never)</label>
        <input className="input mt-1" type="number" min={0} value={s.delivery_free_over} onChange={e => set('delivery_free_over', e.target.value)} /></div>
      <div><label className="text-xs text-slate-400">Minimum app version</label>
        <input className="input mt-1" placeholder="1.0.0" value={s.min_app_version} onChange={e => set('min_app_version', e.target.value)} />
        <p className="text-xs text-slate-500 mt-1">Older versions are asked to update. Used only until a version is saved under App Versions; after that, App Versions decides.</p></div>
      <div><label className="text-xs text-slate-400">App download link (used in invites)</label>
        <input className="input mt-1" placeholder="https://" value={s.download_link} onChange={e => set('download_link', e.target.value)} /></div>
      <div><label className="text-xs text-slate-400" htmlFor="store-eta">Delivery date on new orders (days)</label>
        <input id="store-eta" className="input mt-1" type="number" min={0} max={90} value={s.estimated_delivery_days} onChange={e => set('estimated_delivery_days', e.target.value)} />
        <p className="text-xs text-slate-500 mt-1">The expected date shown at checkout and on the order. 0 or blank shows no date.</p></div>
      <div className="col-span-2"><label className="text-xs text-slate-400" htmlFor="store-alert-phones">Text these numbers when an order is placed</label>
        <input id="store-alert-phones" className="input mt-1" placeholder="0771234567, 0779876543" value={s.order_alert_phones ?? ''} onChange={e => set('order_alert_phones', e.target.value)} />
        <p className="text-xs text-slate-500 mt-1">Up to 5 mobile numbers get the products, total and delivery address of every new app order. The agent who registered the customer is told automatically. Needs the "New order (to the shop admin)" text switched on under SMS.</p></div>
      <div><label className="text-xs text-slate-400" htmlFor="store-branch">Branch that receives app orders</label>
        <select id="store-branch" className="input mt-1" value={s.default_branch_id} onChange={e => set('default_branch_id', e.target.value)}>
          <option value="">Automatic (oldest active branch)</option>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          {branchMissing && <option value={s.default_branch_id}>Saved branch (not active on this PC)</option>}
        </select>
        <p className="text-xs text-slate-500 mt-1">Used when the app does not name a branch. Stock is checked and reserved there.</p></div>
    </div>
    <div className="rounded-lg bg-surface-800 p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div><p className="font-medium">Bank transfer payment</p><p className="text-xs text-slate-500">Cash on delivery is always offered. Turn this off to hide bank transfer at checkout.</p></div>
        <button className={`${bank ? 'btn-primary' : 'btn-secondary'} btn-sm flex-shrink-0 whitespace-nowrap`} onClick={() => set('bank_transfer_enabled', bank ? '0' : '1')}>{bank ? 'Bank transfer ON' : 'Bank transfer OFF'}</button>
      </div>
      <div><label className="text-xs text-slate-400" htmlFor="store-bank">Bank account details shown at checkout</label>
        <textarea id="store-bank" className="input mt-1" rows={4} maxLength={1000} placeholder={'Account name\nBank and branch\nAccount number'} value={s.bank_transfer_instructions} onChange={e => set('bank_transfer_instructions', e.target.value)} />
        {bank && !s.bank_transfer_instructions.trim() && <p className="text-xs text-amber-400 mt-1">No account details: customers who choose bank transfer see only a general note, with no account to pay into.</p>}</div>
    </div>
    <button className="btn-primary" disabled={saving || !dirty} onClick={save}>{saving ? 'Saving…' : 'Save settings'}</button>
    <DeliveryTimeSection />
  </div>
}

interface EtaBranch { id: string; name: string; min_days: string; max_days: string; text: string }

function DeliveryTimeSection() {
  const [rows, setRows] = useState<EtaBranch[]>([])
  const [busy, setBusy] = useState('')
  const load = useCallback(async () => {
    try {
      const r = await window.api.onlineStore.deliveryList()
      if (r.success) setRows(r.data.map((b: any) => ({ id: b.id, name: b.name, min_days: b.delivery_eta_min_days ?? '', max_days: b.delivery_eta_max_days ?? '', text: b.delivery_eta_text ?? '' })))
      else toast.error(r.error || 'Failed to load delivery times')
    } catch (err) { toast.error('Failed to load delivery times: ' + String(err)) }
  }, [])
  useEffect(() => { void load() }, [load])
  const edit = (id: string, k: 'min_days' | 'max_days' | 'text', v: string) => setRows(rows.map(r => r.id === id ? { ...r, [k]: v } : r))
  const save = async (r: EtaBranch) => {
    setBusy(r.id)
    try {
      const res = await window.api.onlineStore.deliverySave(r.id, { min_days: r.min_days, max_days: r.max_days, text: r.text })
      if (res.success) { toast.success(`Delivery time saved for ${r.name}`); void load() } else toast.error(res.error)
    } catch (err) { toast.error('Failed to save: ' + String(err)) } finally { setBusy('') }
  }
  return <div className="rounded-lg bg-surface-800 p-4 space-y-3">
    <div><p className="font-medium">Delivery time</p>
      <p className="text-xs text-slate-500">Shown on the product page in the app. Leave a branch empty to show nothing. The text, when set, is shown instead of the days.</p></div>
    {rows.map(r => <div key={r.id} className="grid grid-cols-[1fr_5rem_5rem_1.5fr_auto] gap-2 items-end">
      <p className="text-sm truncate" title={r.name}>{r.name}</p>
      <div><label className="text-xs text-slate-400">Min days</label>
        <input className="input mt-1" type="number" min={0} max={90} value={r.min_days} onChange={e => edit(r.id, 'min_days', e.target.value)} /></div>
      <div><label className="text-xs text-slate-400">Max days</label>
        <input className="input mt-1" type="number" min={0} max={90} value={r.max_days} onChange={e => edit(r.id, 'max_days', e.target.value)} /></div>
      <div><label className="text-xs text-slate-400">Text (optional)</label>
        <input className="input mt-1" maxLength={120} placeholder="e.g. Colombo 1-2 days" value={r.text} onChange={e => edit(r.id, 'text', e.target.value)} /></div>
      <button className="btn-primary btn-sm" disabled={busy === r.id} onClick={() => save(r)}>{busy === r.id ? 'Saving…' : 'Save'}</button>
    </div>)}
    {!rows.length && <p className="text-xs text-slate-500">No active branches.</p>}
  </div>
}
