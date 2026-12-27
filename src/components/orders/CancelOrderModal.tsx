import { useState } from 'react'
import toast from 'react-hot-toast'
import Modal from '@/components/shared/Modal'
import { statusLabel } from '@/lib/orderStatus'

/** Asks for the reason, then cancels. The main process decides whether the order may be cancelled. */
export default function CancelOrderModal({ order, onClose, onDone }: { order: Record<string, unknown>; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  // The status the person saw when they opened this, so a change made meanwhile is not overwritten.
  const [seen] = useState(String(order.status))
  const invoiced = Boolean(order.invoice_number) && order.invoice_status !== 'cancelled'
  const close = stale ? onDone : onClose

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await window.api.orders.cancel(order.id, reason.trim(), { expected_status: seen })
      if (res.success) {
        toast.success(`Order ${String(order.order_number)} cancelled`)
        if (res.warning) toast(res.warning, { icon: '⚠️', duration: 8000 })
        onDone()
        return
      }
      if (res.changed) setStale(true)
      setError(res.error || 'Failed to cancel the order')
    } catch (err) {
      setError('Failed to cancel the order: ' + String(err))
    }
    setBusy(false)
  }

  return <Modal title={`Cancel order ${String(order.order_number)}`} size="sm" onClose={busy ? () => {} : close}
    footer={<><button className="btn-secondary" onClick={close} disabled={busy}>Keep order</button>
      <button className="btn-danger" onClick={save} disabled={busy || stale || invoiced || reason.trim().length < 3}>Cancel order</button></>}>
    {invoiced
      ? <p className="text-sm text-yellow-500">Invoice {String(order.invoice_number)} has already taken the stock. Cancel that invoice first, then cancel the order.</p>
      : <>
        <p className="text-sm text-slate-400">
          {order.channel === 'app'
            ? 'The reserved stock is released and the customer is told once this change syncs. The reason is not sent to the customer.'
            : 'The order is closed. It cannot be reopened.'}
        </p>
        {['dispatched', 'in_transit'].includes(seen) && <p className="text-sm text-yellow-500 mt-2">This order is {statusLabel(seen)}. Make sure the goods come back.</p>}
        {order.payment_status === 'paid' && <p className="text-sm text-yellow-500 mt-2">This order is marked paid. Refund the customer separately.</p>}
        <label className="block text-xs text-slate-400 mt-3">Reason (kept in the order history) *
          <textarea className="input mt-1" rows={3} maxLength={500} autoFocus value={reason} onChange={e => setReason(e.target.value)} />
        </label>
      </>}
    {error && <p className="text-sm text-red-400 mt-3" role="alert">{error}</p>}
  </Modal>
}
