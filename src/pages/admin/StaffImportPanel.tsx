import { useState } from 'react'
import toast from 'react-hot-toast'
import { FileSpreadsheet, MessageSquare, UserPlus } from 'lucide-react'

// Staff import (P6c): choose the sheet -> check it (duplicates by mobile / NIC are flagged) -> confirm -> create. Super Admin only.
// Pay, bank and address columns are read by the POS itself and are never shown here or sent to the cloud.
interface PreviewRow {
  row: number; status: 'ok' | 'duplicate' | 'error'; problems: string[]; warnings: string[]; name: string; mobile: string | null
  branch_name: string | null; region_name: string | null; position: string; level: string | null; kind: string | null; reports_to_name: string | null
}
interface Preview { batch_id: string; file_name: string; blank_rows: number; notes: string[]; counts: { ok: number; duplicate: number; error: number }; rows: PreviewRow[] }
interface Created { row: number; ok: boolean; agent_id?: string; code?: string; level?: string; skipped_reason?: string }

export const LEVEL_LABEL: Record<string, string> = { director: 'Director', agm: 'AGM', manager: 'Manager', zonal_manager: 'Zonal manager', regional_manager: 'Regional manager', branch_manager: 'Branch manager', field_officer: 'Field officer' }
export const LOGIN_RESULT_LABEL: Record<string, string> = {
  sent: 'Login sent', already_sent: 'Already sent (nothing sent again)', already_active: 'Already using the app', no_valid_phone: 'No valid mobile number',
  sms_off: 'SMS is switched off (turn on the gateway and the "Staff app login" message in App Control > SMS)', blocked: 'Number is blocked', not_found: 'Not found', error: 'Failed',
}

export function LoginResultDialog({ counts, onClose }: { counts: Record<string, number>; onClose: () => void }) {
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
    <div className="bg-surface-900 border border-slate-700 rounded-xl p-6 w-[28rem] space-y-3" role="dialog" aria-label="Login send result">
      <h3 className="text-lg font-semibold">Logins</h3>
      <ul className="text-sm space-y-1">{Object.entries(counts).map(([k, n]) => <li key={k} className="flex justify-between gap-4"><span>{LOGIN_RESULT_LABEL[k] ?? k}</span><b>{n}</b></li>)}</ul>
      <p className="text-xs text-slate-500">Each person got a user ID (their staff code) and a temporary password by SMS and must choose a new password at first login. Passwords are never shown or stored in a log.</p>
      <div className="flex justify-end"><button className="btn-primary btn-sm" onClick={onClose}>Close</button></div>
    </div>
  </div>
}

export default function StaffImportPanel({ onChanged, branches = [] }: { onChanged: () => void; branches?: Array<{ id: string; name: string }> }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ created: Created[] } | null>(null)
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [office, setOffice] = useState({ position: 'Director', name: '', mobile: '', nic: '', branch: '' })

  const pick = async () => {
    setBusy(true); setDone(null)
    try {
      const res = await window.api.appAccess.staffImportPick()
      if (res.success) setPreview(res.data); else if (!res.cancelled) toast.error(res.error || 'Could not read the file')
    } catch (err) { toast.error('Could not read the file: ' + String(err)) } finally { setBusy(false) }
  }
  const commit = async () => {
    if (!preview) return
    if (!window.confirm(`Create ${preview.counts.ok} staff record${preview.counts.ok === 1 ? '' : 's'}? Duplicates and rows with problems are skipped.`)) return
    setBusy(true)
    try {
      const res = await window.api.appAccess.staffImportCommit(preview.batch_id)
      if (res.success) { setDone({ created: res.data.results }); setPreview(null); toast.success(`${res.data.created} staff created`); onChanged() } else toast.error(res.error)
    } catch (err) { toast.error('Import failed: ' + String(err)) } finally { setBusy(false) }
  }
  const sendAll = async () => {
    const ids = (done?.created ?? []).filter(c => c.ok && c.agent_id).map(c => c.agent_id as string)
    if (!ids.length) return
    if (!window.confirm(`Send a login (user ID + temporary password) by SMS to ${ids.length} people? Anyone already texted is not texted again.`)) return
    setBusy(true)
    try {
      const res = await window.api.appAccess.sendStaffLogins({ agent_ids: ids })
      if (res.success) setCounts(res.data.counts); else toast.error(res.error)
    } catch (err) { toast.error('Could not send logins: ' + String(err)) } finally { setBusy(false) }
  }
  const addOffice = async () => {
    setBusy(true)
    try {
      const res = await window.api.appAccess.addOfficeStaff(office)
      if (res.success) { toast.success(`${office.position} added (${res.data.code})`); setOffice({ ...office, name: '', mobile: '', nic: '' }); onChanged() } else toast.error(res.error)
    } catch (err) { toast.error('Could not add: ' + String(err)) } finally { setBusy(false) }
  }

  return <div className="flex-1 overflow-auto p-6 space-y-5">
    <div className="space-y-2">
      <p className="text-xs text-slate-400 max-w-3xl">Choose the staff spreadsheet (No, Join Date, Name, Region, Branch, Position, Address, NIC No, Mobile No, Bank, …). Blank separator rows are ignored. Name, mobile, NIC, branch, region and position are used to create each person's login and team position; pay, bank and address details stay on this computer.</p>
      <button className="btn-primary btn-sm" disabled={busy} onClick={pick}><FileSpreadsheet size={14} /> Choose spreadsheet…</button>
    </div>

    {preview && <div className="space-y-3">
      <p className="text-sm">{preview.file_name}: <b className="text-green-400">{preview.counts.ok} ready</b>, <b className="text-yellow-400">{preview.counts.duplicate} duplicate</b>, <b className="text-red-400">{preview.counts.error} with problems</b>{preview.blank_rows ? <span className="text-slate-500"> ({preview.blank_rows} blank rows ignored)</span> : null}</p>
      <div className="overflow-auto max-h-[28rem] border border-slate-800 rounded-lg"><table className="w-full text-sm"><thead className="sticky top-0 bg-surface-900"><tr>
        {['Row', 'Name', 'Mobile', 'Branch', 'Position', 'Becomes', 'Reports to', 'Check'].map(h => <th key={h} className="table-header px-3 py-2 text-left">{h}</th>)}</tr></thead><tbody>
        {preview.rows.map(r => <tr key={r.row} className="table-row" data-status={r.status}>
          <td className="table-cell">{r.row}</td><td className="table-cell font-medium">{r.name || '—'}</td><td className="table-cell text-slate-400">{r.mobile || '—'}</td>
          <td className="table-cell text-slate-400">{r.branch_name || '—'}</td><td className="table-cell text-slate-400">{r.position || '—'}</td>
          <td className="table-cell">{r.level ? <>{LEVEL_LABEL[r.level] ?? r.level}{r.kind === 'office' && <span className="badge-blue ml-1">Office, no commission</span>}</> : '—'}</td>
          <td className="table-cell text-slate-400">{r.reports_to_name || '—'}</td>
          <td className="table-cell">{r.status === 'ok' ? <span className="badge-green">Ready</span> : <span className={r.status === 'duplicate' ? 'badge-yellow' : 'badge-red'}>{r.status === 'duplicate' ? 'Duplicate' : 'Problem'}</span>}
            {[...r.problems, ...r.warnings].map((p, i) => <p key={i} className="text-xs text-slate-500">{p}</p>)}</td>
        </tr>)}</tbody></table></div>
      <div className="flex gap-2">
        <button className="btn-primary btn-sm" disabled={busy || preview.counts.ok === 0} onClick={commit}>Create {preview.counts.ok} staff</button>
        <button className="btn-secondary btn-sm" onClick={() => { window.api.appAccess.staffImportDiscard(); setPreview(null) }}>Cancel</button>
      </div>
    </div>}

    {done && <div className="bg-surface-900 border border-slate-800 rounded-xl p-4 space-y-2">
      <p className="text-sm"><b>{done.created.filter(c => c.ok).length}</b> created, {done.created.filter(c => !c.ok).length} skipped.</p>
      <button className="btn-primary btn-sm" disabled={busy || !done.created.some(c => c.ok)} onClick={sendAll}><MessageSquare size={14} /> Send login to all ({done.created.filter(c => c.ok).length})</button>
    </div>}

    <div className="bg-surface-900 border border-slate-800 rounded-xl p-4 space-y-2 max-w-xl">
      <h3 className="text-sm font-semibold flex items-center gap-2"><UserPlus size={14} /> Add office staff or a branch manager</h3>
      <p className="text-xs text-slate-400">A Director, AGM or Branch Manager record has no commission. The person signs in to the app and gets the manager layout; a branch manager sees every agent who reports to them. After adding, invite them from the People tab.</p>
      <div className="grid grid-cols-2 gap-2">
        <select className="input" aria-label="Office position" value={office.position} onChange={e => setOffice({ ...office, position: e.target.value })}><option>Director</option><option>AGM</option><option>Branch Manager</option></select>
        {office.position === 'Branch Manager' && <select className="input" aria-label="Branch" value={office.branch} onChange={e => setOffice({ ...office, branch: e.target.value })}><option value="">Choose branch…</option>{branches.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}</select>}
        <input className="input" aria-label="Office name" placeholder="Name" value={office.name} onChange={e => setOffice({ ...office, name: e.target.value })} />
        <input className="input" aria-label="Office mobile" placeholder="Mobile" value={office.mobile} onChange={e => setOffice({ ...office, mobile: e.target.value })} />
        <input className="input" aria-label="Office NIC" placeholder="NIC" value={office.nic} onChange={e => setOffice({ ...office, nic: e.target.value })} />
      </div>
      <button className="btn-secondary btn-sm" disabled={busy || !office.name || !office.mobile || !office.nic || (office.position === 'Branch Manager' && !office.branch)} onClick={addOffice}>Add</button>
    </div>
    {counts && <LoginResultDialog counts={counts} onClose={() => setCounts(null)} />}
  </div>
}
