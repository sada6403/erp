// The per-order buttons (convert to invoice, assign agent, next status, cancel) and their dialogs, shared by the orders
// list and the order detail page.
import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import Modal from '@/components/shared/Modal'
import CancelOrderModal from '@/components/orders/CancelOrderModal'
import { useAuthStore } from '@/store/authStore'
import { CLOSED_STATUSES, CONVERTIBLE_STATUSES, SHIPPED_STATUSES, nextStatus, statusLabel } from '@/lib/orderStatus'

const usePermissions = (): Record<string, unknown> =>
  (useAuthStore().user as { role?: { permissions?: Record<string, unknown> } } | null)?.role?.permissions || {}

export default function OrderActions({ order, onChanged }: { order: Record<string, unknown>; onChanged: () => void }) {
  const [dialog, setDialog] = useState<'assign' | 'convert' | 'cancel' | null>(null)
  const perms = usePermissions()
  const status = String(order.status)
  const next = nextStatus(status)
  const open = !CLOSED_STATUSES.includes(status)
  const invoiceCancelled = order.invoice_status === 'cancelled'
  const needsInvoice = order.channel === 'app' && !!next && SHIPPED_STATUSES.includes(next) && (!order.invoice_number || invoiceCancelled)
  const advance = async () => {
    if (!next) return
    try {
      const res = await window.api.orders.updateStatus(order.id, next, { expected_status: status })
      if (res.success) {
        toast.success(`Order marked ${statusLabel(next)}`)
        if (res.warning) toast(res.warning, { icon: '⚠️', duration: 8000 })
        onChanged()
      } else {
        toast.error(res.error)
        if (res.changed) onChanged()
      }
    } catch (err) {
      toast.error('Failed to update order status: ' + String(err))
    }
  }
  const done = () => { setDialog(null); onChanged() }
  // Clicks here (and in the dialogs) must not open the order row underneath.
  return <div className="flex gap-2" onClick={e => e.stopPropagation()}>
    {order.channel === 'app' && (order.invoice_number
      ? invoiceCancelled
        ? <span className="badge-yellow" title="Invoice cancelled">Inv {String(order.invoice_number)} cancelled</span>
        : <span className="badge-green" title="Invoice created">Inv {String(order.invoice_number)}</span>
      : CONVERTIBLE_STATUSES.includes(status) && <button className="btn-primary btn-sm" onClick={() => setDialog('convert')}>Convert to invoice</button>)}
    {open && <button className="btn-ghost btn-sm" onClick={() => setDialog('assign')}>{order.assigned_agent_id ? 'Change agent' : 'Assign agent'}</button>}
    {next && <button className="btn-secondary btn-sm capitalize" onClick={advance} disabled={needsInvoice}
      title={needsInvoice ? (invoiceCancelled ? 'Its invoice was cancelled: cancel this order' : 'Convert to invoice first') : undefined}>Mark {statusLabel(next)}</button>}
    {open && Boolean(perms.all || perms.employees) && <button className="btn-ghost btn-sm text-red-400" onClick={() => setDialog('cancel')}>Cancel order</button>}
    {dialog === 'assign' && <AssignAgentModal order={order} onClose={() => setDialog(null)} onDone={done} />}
    {dialog === 'convert' && <ConvertModal order={order} onClose={() => setDialog(null)} onDone={done} />}
    {dialog === 'cancel' && <CancelOrderModal order={order} onClose={() => setDialog(null)} onDone={done} />}
  </div>
}

function AssignAgentModal({ order, onClose, onDone }: { order: Record<string, unknown>; onClose: () => void; onDone: () => void }) {
  const [agents, setAgents] = useState<{ id: string; code: string; name: string }[]>([])
  const [agentId, setAgentId] = useState(String(order.assigned_agent_id || ''))
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    window.api.orders.agentsForOrder(order.id)
      .then((r: any) => { if (r.success) setAgents(r.data); else toast.error(r.error || 'Failed to load agents') })
      .catch((err: unknown) => toast.error('Failed to load agents: ' + String(err)))
      .finally(() => setLoaded(true))
  }, [order.id])
  const save = async () => {
    try {
      const res = await window.api.orders.assignAgent(order.id, agentId || null)
      if (res.success) { toast.success(agentId ? 'Agent assigned' : 'Agent unassigned'); onDone() } else toast.error(res.error)
    } catch (err) {
      toast.error('Failed to assign agent: ' + String(err))
    }
  }
  return <Modal title={`Assign agent: ${String(order.order_number)}`} size="sm" onClose={onClose}
    footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></>}>
    <label className="text-xs text-slate-400">Agent (from this order's branch)</label>
    <select className="input mt-1" value={agentId} onChange={e => setAgentId(e.target.value)}>
      <option value="">Unassigned</option>
      {agents.map(a => <option key={a.id} value={a.id}>{a.name} ({a.code})</option>)}
    </select>
    {loaded && agents.length === 0 && <p className="text-xs text-slate-500 mt-2">No active agents in this branch.</p>}
  </Modal>
}

function ConvertModal({ order, onClose, onDone }: { order: Record<string, unknown>; onClose: () => void; onDone: () => void }) {
  const perms = usePermissions()
  const canEditPrice = Boolean(perms.all || perms.reports || perms.employees || perms.settings || perms.branches)
  const [lines, setLines] = useState<{ id: string; product_name: string; quantity: number; unit?: string; unit_price: number }[]>([])
  const [prices, setPrices] = useState<Record<string, number>>({})
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  // The status the person saw when they opened this, so an order that moved meanwhile is not invoiced.
  const [seen] = useState(String(order.status))
  useEffect(() => {
    window.api.orders.get(order.id)
      .then((r: any) => { if (r.success) { setLines(r.data.items); setPrices(Object.fromEntries(r.data.items.map((i: any) => [i.id, Number(i.unit_price)]))) } else toast.error(r.error || 'Failed to load order') })
      .catch((err: unknown) => toast.error('Failed to load order: ' + String(err)))
  }, [order.id])
  const changed = lines.filter(l => Math.abs((prices[l.id] ?? l.unit_price) - l.unit_price) > 0.005)
  const total = lines.reduce((s, l) => s + (prices[l.id] ?? l.unit_price) * l.quantity, 0)
  const save = async () => {
    setBusy(true)
    try {
      const res = await window.api.orders.convertToInvoice(order.id, {
        price_overrides: changed.map(l => ({ item_id: l.id, unit_price: prices[l.id] })), reason, expected_status: seen,
      })
      if (res.success) {
        toast.success(res.data.already_existed ? `Invoice ${res.data.invoice_number} already exists` : `Invoice ${res.data.invoice_number} created`)
        if (res.warning) toast(res.warning, { icon: '⚠️', duration: 8000 })
        onDone()
      } else {
        toast.error(res.error)
        if (res.changed) onDone()
      }
    } catch (err) {
      toast.error('Failed to convert order: ' + String(err))
    } finally { setBusy(false) }
  }
  return <Modal title={`Convert ${String(order.order_number)} to invoice`} size="md" onClose={onClose}
    footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={busy || (changed.length > 0 && reason.trim().length < 3)} onClick={save}>Create invoice</button></>}>
    <p className="text-xs text-slate-400 mb-3">Prices are the ones the customer saw when ordering (locked). Stock is deducted now.
      {order.payment_status === 'paid' ? ' Payment is already verified, so the invoice is created as paid.' : ' The invoice stays due until the order is marked paid.'}</p>
    <table className="w-full text-sm"><thead><tr><th className="table-header text-left px-2 py-2">Item</th><th className="table-header px-2 py-2">Qty</th><th className="table-header px-2 py-2 text-right">Price</th></tr></thead>
      <tbody>{lines.map(l => <tr key={l.id} className="table-row"><td className="table-cell">{l.product_name}</td><td className="table-cell text-center">{l.quantity} {l.unit}</td>
        <td className="table-cell text-right">{canEditPrice
          ? <input className="input w-28 text-right" type="number" value={prices[l.id] ?? l.unit_price} onChange={e => setPrices(p => ({ ...p, [l.id]: Number(e.target.value) }))} />
          : Number(l.unit_price).toLocaleString()}</td></tr>)}</tbody></table>
    <p className="text-right font-semibold mt-3">Items total: Rs.{total.toLocaleString()}</p>
    {changed.length > 0 && <div className="mt-3"><label className="text-xs text-yellow-400">Price changed on {changed.length} line(s). Reason (audited) *</label>
      <input className="input mt-1" value={reason} onChange={e => setReason(e.target.value)} /></div>}
  </Modal>
}
