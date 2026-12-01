import { useCallback, useEffect, useState } from 'react'
import Modal from '@/components/shared/Modal'
import toast from 'react-hot-toast'

export type WalletReview = {
  id: string
  customer_name: string | null
  customer_phone: string | null
  invoice_number: string | null
  invoice_id: string | null
  source: string | null
  amount: number
  ledger_balance: number
  created_at: string
}
type Action = 'collected' | 'written_off'

const rs = (value: number) => `Rs.${Number(value).toFixed(2)}`
const saleName = (item: WalletReview) => item.invoice_number
  || (item.source === 'redemption_reversed' ? 'Redemption reversal' : item.source === 'manual_usage' ? 'Manual deduction' : '-')

/** Wallet payments the cloud refused. Each is closed by collecting the money or writing it off, with a reason. */
export default function WalletReviews({ hasRefused = false }: { hasRefused?: boolean }) {
  const [items, setItems] = useState<WalletReview[]>([])
  const [loadError, setLoadError] = useState('')
  const [open, setOpen] = useState<{ item: WalletReview; action: Action } | null>(null)
  const [reason, setReason] = useState('')
  const [method, setMethod] = useState('cash')
  const [reference, setReference] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await window.api.walletAdmin.reviews('open')
      if (!res.success) throw new Error(res.error || 'Could not load wallet reviews')
      setItems(res.data as WalletReview[])
      setLoadError('')
    } catch (error) {
      setLoadError((error as Error).message)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), 60_000)
    return () => clearInterval(timer)
  }, [load, hasRefused])

  const choose = (item: WalletReview, action: Action) => {
    setReason(''); setReference(''); setMethod('cash'); setOpen({ item, action })
  }
  const close = useCallback(() => setOpen(null), [])

  const confirm = async () => {
    if (!open) return
    setSaving(true)
    try {
      const res = await window.api.walletAdmin.resolve(open.item.id, {
        action: open.action, reason: reason.trim(),
        ...(open.action === 'collected' ? { method, reference: reference.trim() } : {}),
      })
      if (!res.success) throw new Error(res.error || 'Could not save the decision')
      if (res.data?.status === 'sale_cancelled') toast.success('That sale was cancelled. Nothing is owed.')
      else toast.success(open.action === 'collected' ? 'Recorded as collected' : 'Written off')
      setOpen(null)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSaving(false)
      await load()
    }
  }

  // Nothing to decide (or no cloud to ask and nothing refused on this till): stay out of the way.
  if (!items.length && !(loadError && hasRefused)) return null

  return (
    <section className="card border border-red-400/40" aria-label="Wallet payment reviews">
      <h3 className="font-semibold text-sm text-red-400">Refused wallet payments</h3>
      <p className="text-xs mt-1 mb-3" style={{ color: 'var(--text-3)' }}>
        The cloud refused these because the wallet did not have the money (usually spent on another till while offline).
        Collect the amount from the customer, or write it off.
      </p>
      {loadError && <p role="alert" className="text-xs text-yellow-400 mb-2">{loadError}</p>}
      {items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr>
              <th className="table-header">Date</th>
              <th className="table-header">Customer</th>
              <th className="table-header">Bill</th>
              <th className="table-header">Amount</th>
              <th className="table-header">Wallet had</th>
              <th className="table-header"></th>
            </tr></thead>
            <tbody>{items.map(item => (
              <tr key={item.id} className="table-row">
                <td className="table-cell">{new Date(item.created_at).toLocaleString()}</td>
                <td className="table-cell">{item.customer_name || '-'}{item.customer_phone ? ` · ${item.customer_phone}` : ''}</td>
                <td className="table-cell">{saleName(item)}</td>
                <td className="table-cell font-semibold">{rs(item.amount)}</td>
                <td className="table-cell">{rs(item.ledger_balance)}</td>
                <td className="table-cell text-right whitespace-nowrap">
                  <button className="btn-secondary btn-sm mr-2" onClick={() => choose(item, 'collected')}>Collect from customer</button>
                  <button className="btn-secondary btn-sm text-red-400" onClick={() => choose(item, 'written_off')}>Write off</button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}

      {open && (
        <Modal title={open.action === 'collected' ? 'Collected from the customer' : 'Write off'} onClose={close} size="sm"
          footer={<>
            <button className="btn-secondary btn-sm" onClick={close}>Cancel</button>
            <button className="btn-primary btn-sm" disabled={saving || reason.trim().length < 3} onClick={() => void confirm()}>
              {saving ? 'Saving...' : open.action === 'collected' ? 'Record collection' : 'Write off'}
            </button>
          </>}>
          <div className="space-y-3 text-sm" style={{ color: 'var(--text-2)' }}>
            <p>{open.item.customer_name || 'Customer'} · {saleName(open.item)} · <strong>{rs(open.item.amount)}</strong></p>
            {open.action === 'collected' ? (
              <>
                <p className="text-xs" style={{ color: 'var(--text-3)' }}>
                  Use this only after the money is in hand.
                  {open.item.invoice_id ? ' The wallet payment on the bill becomes a payment of this type, dated now.' : ''}
                </p>
                <label className="block text-xs">Collected by
                  <select className="input mt-1" value={method} onChange={e => setMethod(e.target.value)}>
                    <option value="cash">Cash</option>
                    <option value="card">Card</option>
                    <option value="bank_transfer">Bank transfer</option>
                  </select>
                </label>
                <label className="block text-xs">Reference (optional)
                  <input className="input mt-1" value={reference} maxLength={100} onChange={e => setReference(e.target.value)} />
                </label>
              </>
            ) : (
              <p className="text-xs" style={{ color: 'var(--text-3)' }}>
                The shop bears this amount. The wallet history shows a write-off credit next to the payment; the balance does not change.
                No expense entry is created.
              </p>
            )}
            <label className="block text-xs">Reason (required)
              <textarea className="input mt-1" rows={2} maxLength={300} value={reason} onChange={e => setReason(e.target.value)} />
            </label>
          </div>
        </Modal>
      )}
    </section>
  )
}
