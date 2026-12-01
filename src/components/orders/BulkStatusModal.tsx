import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import Modal from '@/components/shared/Modal'
import { statusLabel } from '@/lib/orderStatus'

export type BulkAction = 'confirm' | 'dispatch'
interface Outcome {
  target: string
  eligible: { id: string; order_number: string }[]
  skipped: { id: string; order_number: string; reason: string }[]
  needs_call: number
  /** The server could not be asked whether any of these orders had moved. */
  warning?: string
}

const TITLE: Record<BulkAction, string> = { confirm: 'Confirm orders', dispatch: 'Mark orders dispatched' }
const orders = (n: number) => `${n} order${n === 1 ? '' : 's'}`

/**
 * Shows what a batch action will change (and what it leaves out, with the reason) before anything is written.
 * `statuses` holds the selected orders' statuses as the list showed them.
 */
export default function BulkStatusModal({ action, statuses, onClose, onDone }: { action: BulkAction; statuses: Record<string, string>; onClose: () => void; onDone: () => void }) {
  const [expected] = useState(statuses)
  const ids = Object.keys(expected)
  const [includeCall, setIncludeCall] = useState(false)
  const [preview, setPreview] = useState<Outcome | null>(null)
  const [result, setResult] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (dryRun: boolean): Promise<Outcome | null> => {
    try {
      const res = await window.api.orders.bulkUpdateStatus(ids, action, { preview: dryRun, include_call_flagged: includeCall, expected })
      if (res.success) return res.data
      toast.error(res.error || 'Batch action failed')
    } catch (err) {
      toast.error('Batch action failed: ' + String(err))
    }
    return null
  }
  useEffect(() => {
    let current = true
    setPreview(null)
    run(true).then(r => { if (current) setPreview(r) })
    return () => { current = false }
  }, [includeCall]) // eslint-disable-line react-hooks/exhaustive-deps

  const apply = async () => {
    setBusy(true)
    const done = await run(false)
    setBusy(false)
    if (done) { setResult(done); toast.success(`${orders(done.eligible.length)} marked ${statusLabel(done.target)}`) }
  }
  const shown = result || preview
  const close = result ? onDone : onClose
  return <Modal title={TITLE[action]} size="md" onClose={busy ? () => {} : close}
    footer={result ? <button className="btn-primary" onClick={onDone}>Close</button> : <>
      <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn-primary" onClick={apply} disabled={busy || !preview?.eligible.length}>
        {action === 'confirm' ? 'Confirm' : 'Dispatch'} {orders(preview?.eligible.length ?? 0)}</button>
    </>}>
    {!shown ? <p className="text-sm text-slate-400">Checking the selected orders…</p> : <>
      <p className="text-sm">{result ? `${orders(result.eligible.length)} changed to ${statusLabel(result.target)}.`
        : `${shown.eligible.length} of ${orders(ids.length)} will be marked ${statusLabel(shown.target)}. App customers are notified after sync.`}</p>
      {shown.warning && <p className="text-sm text-yellow-500 mt-2" role="alert">
        {result ? shown.warning : 'Could not check the server for newer changes (offline or unreachable). Changes will be saved on this PC without that check.'}</p>}
      {!result && action === 'confirm' && shown.needs_call > 0 && <label className="flex items-start gap-2 mt-3 text-sm text-yellow-500">
        <input type="checkbox" className="mt-0.5" checked={includeCall} onChange={e => setIncludeCall(e.target.checked)} />
        <span>Include {orders(shown.needs_call)} flagged “Call to confirm”: I have called these customers.</span>
      </label>}
      {shown.skipped.length > 0 && <div className="mt-3">
        <p className="text-xs text-slate-400 mb-1">{result ? 'Not changed' : 'Will be left as they are'} ({shown.skipped.length})</p>
        <ul className="text-sm max-h-52 overflow-auto space-y-1">
          {shown.skipped.map(s => <li key={s.id} className="flex justify-between gap-3">
            <span className="font-mono text-xs">{s.order_number || s.id}</span><span className="text-slate-400 text-right">{s.reason}</span></li>)}
        </ul>
      </div>}
    </>}
  </Modal>
}
