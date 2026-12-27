import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import Modal from '@/components/shared/Modal'
import { LEVEL_NAME } from './salesTeam/AssignModal'

// P6c addition: edit one staff record. Name, mobile, branch, region, level and reports-to go to the cloud (audited there and here);
// salary / bank / target stay on this POS (staff_payroll) and are only ever shown on this screen.
interface EditData {
  agent: { id: string; code: string; name: string; phone: string | null; branch_id: string | null; region_id: string | null }
  level: string | null; reports_to: string | null
  pay: Record<string, string | number | null> | null
  bosses: Array<{ id: string; name: string; code: string | null }>
  branches: Array<{ id: string; name: string }>; regions: Array<{ id: string; name: string }>
  can: { branch: boolean; level: boolean; level_field_officer_only: boolean; pay?: boolean }
}
const PAY_TEXT: Array<[string, string]> = [['address', 'Address'], ['bank', 'Bank'], ['bank_branch', 'Bank branch'], ['account_no', 'Account number']]
const PAY_MONEY: Array<[string, string]> = [['basic_salary', 'Basic salary'], ['total_sales', 'Total sales amount'], ['target', 'Target'], ['completion', 'Target completion'], ['allowances', 'Allowances'], ['traveling', 'Traveling'], ['car_tender', 'Car tender'], ['total_salary', 'Total salary']]
const s = (v: unknown) => (v == null ? '' : String(v))

export default function StaffEditDialog({ agentId, onClose, onSaved }: { agentId: string; onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<EditData | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [f, setF] = useState({ name: '', phone: '', branch_id: '', region_id: '', level_key: '', reports_to: '' })
  const [pay, setPay] = useState<Record<string, string>>({})
  const [showPay, setShowPay] = useState(false)

  useEffect(() => {
    let live = true
    window.api.appAccess.staffEditGet(agentId).then((r: { success: boolean; data?: EditData; error?: string }) => {
      if (!live) return
      if (!r.success || !r.data) { setErr(r.error || 'Could not open this record'); return }
      setData(r.data)
      setF({ name: r.data.agent.name, phone: s(r.data.agent.phone), branch_id: s(r.data.agent.branch_id), region_id: s(r.data.agent.region_id), level_key: s(r.data.level), reports_to: s(r.data.reports_to) })
      setPay(Object.fromEntries([...PAY_TEXT, ...PAY_MONEY].map(([k]) => [k, s(r.data!.pay?.[k])])))
    }).catch((e: Error) => live && setErr(e.message))
    return () => { live = false }
  }, [agentId])

  async function save() {
    if (!data) return
    setBusy(true); setErr('')
    // only what changed is sent
    const body: Record<string, unknown> = { agent_id: agentId }
    if (f.name.trim() !== data.agent.name) body.name = f.name.trim()
    if (f.phone.trim() !== s(data.agent.phone)) body.phone = f.phone.trim()
    if (data.can.branch && f.branch_id !== s(data.agent.branch_id)) body.branch_id = f.branch_id || null
    if (f.region_id !== s(data.agent.region_id)) body.region_id = f.region_id || null
    if (f.level_key !== s(data.level) && f.level_key) body.level_key = f.level_key
    if (f.reports_to !== s(data.reports_to)) body.reports_to_staff_id = f.reports_to || null
    const payChanged = !data.can.pay ? {} : Object.fromEntries(Object.entries(pay).filter(([k, v]) => v.trim() !== s(data.pay?.[k])))
    if (Object.keys(payChanged).length) body.pay = payChanged
    try {
      const r = await window.api.appAccess.staffEditSave(body)
      if (!r.success) { setErr(r.error || 'Could not save'); return }
      toast.success(r.data.changed.length || r.data.pay_changed ? 'Saved' : 'Nothing to change')
      onSaved()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const levels = data?.can.level ? Object.keys(LEVEL_NAME) : ['field_officer']
  return <Modal title={data ? `Edit ${data.agent.name} (${data.agent.code})` : 'Edit staff'} size="lg" onClose={onClose}
    footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !data || !f.name.trim()} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></>}>
    {!data && !err && <div className="text-sm text-slate-400">Loading…</div>}
    {err && <div role="alert" className="text-sm text-red-400 mb-2">{err}</div>}
    {data && <div className="space-y-3 text-sm">
      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1"><span className="text-xs text-slate-400">Name</span><input className="input w-full" aria-label="Staff name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
        <label className="space-y-1"><span className="text-xs text-slate-400">Mobile (also the app login)</span><input className="input w-full" aria-label="Staff mobile" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></label>
        <label className="space-y-1"><span className="text-xs text-slate-400">Branch</span>
          <select className="input w-full" aria-label="Staff branch" disabled={!data.can.branch} value={f.branch_id} onChange={e => setF({ ...f, branch_id: e.target.value })}>
            <option value="">None (office)</option>{data.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="space-y-1"><span className="text-xs text-slate-400">Region</span>
          <select className="input w-full" aria-label="Staff region" value={f.region_id} onChange={e => setF({ ...f, region_id: e.target.value })}>
            <option value="">None</option>{data.regions.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label className="space-y-1"><span className="text-xs text-slate-400">Level{data.can.level_field_officer_only ? ' (you can only set Field Officer)' : ''}</span>
          <select className="input w-full" aria-label="Staff level" value={f.level_key} disabled={data.can.level_field_officer_only && data.level !== null && data.level !== 'field_officer'} onChange={e => setF({ ...f, level_key: e.target.value })}>
            {f.level_key === '' && <option value="">Not on the sales team</option>}
            {levels.map(k => <option key={k} value={k}>{LEVEL_NAME[k]}</option>)}</select></label>
        <label className="space-y-1"><span className="text-xs text-slate-400">Reports to</span>
          <select className="input w-full" aria-label="Staff reports to" value={f.reports_to} onChange={e => setF({ ...f, reports_to: e.target.value })}>
            <option value="">Nobody (top of the team)</option>{data.bosses.map(b => <option key={b.id} value={b.id}>{b.name}{b.code ? ` (${b.code})` : ''}</option>)}</select></label>
      </div>
      {data.can.pay && <button type="button" className="btn-ghost btn-sm" aria-expanded={showPay} onClick={() => setShowPay(v => !v)}>{showPay ? 'Hide' : 'Show'} pay, bank and target (kept on this POS only)</button>}
      {data.can.pay && showPay && <div className="grid grid-cols-2 gap-3 border border-surface-700 rounded-lg p-3">
        {PAY_TEXT.map(([k, label]) => <label key={k} className="space-y-1"><span className="text-xs text-slate-400">{label}</span><input className="input w-full" aria-label={label} value={pay[k] ?? ''} onChange={e => setPay({ ...pay, [k]: e.target.value })} /></label>)}
        {PAY_MONEY.map(([k, label]) => <label key={k} className="space-y-1"><span className="text-xs text-slate-400">{label}</span><input className="input w-full" inputMode="decimal" aria-label={label} value={pay[k] ?? ''} onChange={e => setPay({ ...pay, [k]: e.target.value })} /></label>)}
      </div>}
      <p className="text-xs text-slate-500">Every change is written to the audit log. {data.can.pay ? 'Pay, bank and target are never sent to the cloud or the mobile app.' : 'Pay, bank, salary and target can only be seen and changed by a Super Admin.'}</p>
    </div>}
  </Modal>
}
