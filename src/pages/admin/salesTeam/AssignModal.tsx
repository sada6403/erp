import { useState } from 'react'
import Modal from '@/components/shared/Modal'
import toast from 'react-hot-toast'

export interface Assignment { id: string; staff_id: string; name: string; code: string | null; level: string; reports_to: string | null; reports_to_name: string | null }
export interface Agent { id: string; code: string | null; name: string }
export interface Level { key: string; rank: number }
export const LEVEL_NAME: Record<string, string> = {
  director: 'Director', agm: 'Assistant General Manager', manager: 'Manager', zonal_manager: 'Zonal Manager',
  regional_manager: 'Regional Manager', branch_manager: 'Branch Manager', field_officer: 'Field Officer',
}

export default function AssignModal({ initial, presetStaff, data, rank, onClose, onDone }: { initial?: string; presetStaff?: string; data: { items: Assignment[]; agents: Agent[] }; rank: Record<string, number>; onClose: () => void; onDone: () => void }) {
  const current = data.items.find(i => i.staff_id === initial)
  const [staff, setStaff] = useState(initial ?? presetStaff ?? '')
  const [level, setLevel] = useState(current?.level ?? 'field_officer')
  const [boss, setBoss] = useState(current?.reports_to ?? '')
  const [busy, setBusy] = useState(false)
  const bosses = data.items.filter(i => i.staff_id !== staff && (rank[i.level] ?? 99) < (rank[level] ?? 0))
  const save = async () => {
    setBusy(true)
    try {
      const res = await window.api.salesTeam.assign({ staff_id: staff, level_key: level, reports_to_staff_id: level === 'director' ? undefined : boss })
      if (res.success) { toast.success('Saved'); onDone() } else toast.error(res.error || 'Could not save')
    } finally { setBusy(false) }
  }
  return <Modal title={initial ? 'Move person' : 'Add person to the sales team'} onClose={onClose} footer={<>
    <button className="btn-secondary" onClick={onClose}>Cancel</button>
    <button className="btn-primary" disabled={busy || !staff || (level !== 'director' && !boss)} onClick={save}>Save</button>
  </>}>
    <div className="flex flex-col gap-3">
      <div><label className="label">Person (agent / staff record)</label>
        <select className="input" value={staff} disabled={!!initial || !!presetStaff} onChange={e => setStaff(e.target.value)}>
          <option value="">Choose…</option>
          {data.agents.map(a => <option key={a.id} value={a.id}>{a.name}{a.code ? ` (${a.code})` : ''}</option>)}
        </select></div>
      <div><label className="label">Level</label>
        <select className="input" value={level} onChange={e => { setLevel(e.target.value); setBoss('') }}>
          {Object.keys(LEVEL_NAME).map(k => <option key={k} value={k}>{LEVEL_NAME[k]}</option>)}
        </select></div>
      {level !== 'director' && <div><label className="label">Reports to</label>
        <select className="input" value={boss} onChange={e => setBoss(e.target.value)}>
          <option value="">Choose…</option>
          {bosses.map(b => <option key={b.staff_id} value={b.staff_id}>{b.name} — {LEVEL_NAME[b.level]}</option>)}
        </select>
        {!bosses.length && <p className="text-xs text-amber-400 mt-1">Nobody on a higher level yet. Add the higher levels first.</p>}</div>}
      <p className="text-xs text-slate-500">A person always reports to someone on a higher level. Moving a person keeps their team with them; the old position is kept in the history.</p>
    </div>
  </Modal>
}
