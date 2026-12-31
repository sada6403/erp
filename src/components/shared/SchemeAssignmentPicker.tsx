import { useMemo, useState } from 'react'

type Agent = Record<string, unknown>
export interface SchemeAssignmentValue { type: 'open' | 'assigned'; agentIds: string[] }

/**
 * Who may add customers to a Smart Buy scheme in the mobile app.
 *  Open     - every agent of every branch can add customers to it and sees it.
 *  Assigned - only the chosen agent(s) can add customers to it, and only they see it in their app.
 */
export default function SchemeAssignmentPicker({ agents, value, onChange }: { agents: Agent[]; value: SchemeAssignmentValue; onChange: (v: SchemeAssignmentValue) => void }) {
  const [q, setQ] = useState('')
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return agents.filter(a => !needle || String(a.name ?? '').toLowerCase().includes(needle) || String(a.code ?? '').toLowerCase().includes(needle))
  }, [agents, q])
  const toggle = (id: string) => onChange({ ...value, agentIds: value.agentIds.includes(id) ? value.agentIds.filter(x => x !== id) : [...value.agentIds, id] })
  const radio = (type: 'open' | 'assigned', title: string, sub: string) => (
    <label className="flex items-start gap-2 cursor-pointer" data-testid={`assign-${type}`}>
      <input type="radio" name="scheme-assignment" checked={value.type === type} onChange={() => onChange({ ...value, type })} className="mt-1" />
      <span><span className="text-sm font-medium" style={{ color: 'var(--text-1)' }}>{title}</span><span className="block text-xs" style={{ color: 'var(--text-3)' }}>{sub}</span></span>
    </label>
  )
  return (
    <div className="space-y-2 rounded-lg p-3" style={{ border: '1px solid var(--border)' }}>
      <div className="text-xs font-medium text-slate-400">Who can add customers to this scheme (mobile app)</div>
      {radio('open', 'Open', 'All branches and all agents can add customers to it, and all agents see it.')}
      {radio('assigned', 'Assigned', 'Only the agent(s) you choose can add customers to it, and only they see it in their app.')}
      {value.type === 'assigned' && (
        <div className="space-y-2 pt-1">
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search agents by name or code" className="input" />
          <div className="max-h-40 overflow-y-auto space-y-1" data-testid="assign-agents">
            {list.length === 0 ? <p className="text-xs" style={{ color: 'var(--text-3)' }}>No agents found.</p> : list.map(a => {
              const id = String(a.id)
              return (
                <label key={id} className="flex items-center gap-2 text-sm cursor-pointer" style={{ color: 'var(--text-1)' }}>
                  <input type="checkbox" checked={value.agentIds.includes(id)} onChange={() => toggle(id)} />
                  {String(a.name ?? '')} <span style={{ color: 'var(--text-3)' }}>({String(a.code ?? '')})</span>
                </label>
              )
            })}
          </div>
          <p className="text-xs" style={{ color: value.agentIds.length ? 'var(--text-3)' : '#f87171' }}>{value.agentIds.length ? `${value.agentIds.length} agent(s) selected` : 'Choose at least one agent'}</p>
        </div>
      )}
    </div>
  )
}
