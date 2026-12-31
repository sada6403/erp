import { useEffect, useState } from 'react'

interface Registration {
  id: string
  created_at: string | null
  full_name: string
  phone: string | null
  nic_number: string | null
  address: string | null
  notes: string | null
  scheme_name: string | null
  scheme_number: string | null
  agent_name: string | null
  agent_code: string | null
  branch_name: string | null
  member_no: string | null
  fee_amount: number
  payment_collected: boolean
  receipt_number: string | null
  has_nic_front: boolean
  has_nic_back: boolean
}

function NicPhoto({ id, side }: { id: string; side: 'front' | 'back' }) {
  const [src, setSrc] = useState<string | null>(null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    let live = true
    window.api.appRequests.registrationPhoto(id, side)
      .then((r: any) => { if (!live) return; if (r?.success && r.data) setSrc(r.data); else setErr(true) })
      .catch(() => live && setErr(true))
    return () => { live = false }
  }, [id, side])
  const label = side === 'front' ? 'NIC front' : 'NIC back'
  return <div>
    <p className="text-xs text-slate-400 mb-1">{label}</p>
    {src ? <img src={src} alt={label} className="w-full rounded-lg border border-slate-700" />
      : <div className="h-28 rounded-lg border border-slate-700 flex items-center justify-center text-xs text-slate-500">{err ? 'Photo not available' : 'Loading…'}</div>}
  </div>
}

const Row = ({ k, v }: { k: string; v: string | null | undefined }) =>
  <div className="flex justify-between gap-3 text-xs"><span className="text-slate-400">{k}</span><span className="font-medium text-right break-words">{v || '—'}</span></div>

/**
 * What an agent entered when registering this customer in the app: NIC number and photos,
 * address, notes, scheme, agent and the registration fee. Super Admin only — the section stays
 * hidden when the cloud says no, when there is no registration, or when the cloud is unreachable.
 */
export default function CustomerRegistrationPanel({ customerId }: { customerId: string }) {
  const [items, setItems] = useState<Registration[] | null>(null)
  useEffect(() => {
    let live = true
    setItems(null)
    window.api.appRequests.registrations(customerId)
      .then((r: any) => { if (live && r?.success && Array.isArray(r.data?.items)) setItems(r.data.items) })
      .catch(() => undefined)
    return () => { live = false }
  }, [customerId])
  if (!items || items.length === 0) return null
  return <div data-testid="customer-registrations">
    <h3 className="text-sm font-semibold mb-2">Registered by an agent</h3>
    <div className="space-y-3">
      {items.map(r => <div key={r.id} className="px-3 py-3 rounded-lg space-y-1.5" style={{ background: 'var(--bg-page)', border: '1px solid var(--border)' }}>
        <Row k="Name" v={r.full_name} />
        <Row k="NIC number" v={r.nic_number} />
        <Row k="Phone" v={r.phone} />
        <Row k="Address" v={r.address} />
        <Row k="Notes" v={r.notes} />
        <Row k="Scheme" v={[r.scheme_number, r.scheme_name].filter(Boolean).join(' — ')} />
        <Row k="Agent" v={[r.agent_name, r.agent_code && `(${r.agent_code})`].filter(Boolean).join(' ')} />
        <Row k="Branch" v={r.branch_name} />
        <Row k="App login ID" v={r.member_no} />
        <Row k="Registration fee" v={`Rs ${Number(r.fee_amount || 0).toLocaleString()} — ${r.payment_collected ? `collected${r.receipt_number ? ` (receipt ${r.receipt_number})` : ''}` : 'not collected'}`} />
        <Row k="Registered" v={r.created_at ? new Date(r.created_at).toLocaleString() : null} />
        {(r.has_nic_front || r.has_nic_back) && <div className="grid grid-cols-2 gap-3 pt-2">
          {r.has_nic_front && <NicPhoto id={r.id} side="front" />}
          {r.has_nic_back && <NicPhoto id={r.id} side="back" />}
        </div>}
      </div>)}
    </div>
  </div>
}
