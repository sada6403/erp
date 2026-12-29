import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, FileDown, RefreshCw } from 'lucide-react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import PageHeader from '@/components/shared/PageHeader'
import OrderActions from '@/components/orders/OrderActions'
import { parseUtc } from '@/lib/datetime'
import { orderMoney, statusLabel } from '@/lib/orderStatus'
import { useAuthStore } from '@/store/authStore'
import { resolveImageSrc } from '@/lib/imageUrl'

type Order = Record<string, any>

const when = (value: unknown) => value ? parseUtc(value).toLocaleString() : null
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const METHODS: Record<string, string> = { cod: 'Cash on delivery', bank_transfer: 'Bank transfer' }
const day = (value: unknown) => value ? parseUtc(String(value).length === 10 ? `${value}T00:00:00Z` : value).toLocaleDateString() : null

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="card p-4" aria-label={title}>
    <h2 className="text-sm font-semibold mb-2">{title}</h2>{children}
  </section>
}
function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="flex justify-between gap-4 py-1 text-sm">
    <span className="text-slate-500 whitespace-nowrap">{label}</span>
    <span className="text-right break-words min-w-0">{value || '—'}</span>
  </div>
}

function eventTitle(e: Order) {
  if (e.kind === 'agent') return e.detail ? `Delivery agent assigned: ${e.detail}` : 'Delivery agent removed'
  if (e.kind === 'invoice') return e.detail ? `Invoice ${e.detail} created` : 'Invoice created'
  if (e.status === 'cancelled' && e.detail) return `Cancelled: ${e.detail}`
  return e.status === 'pending' ? 'Order placed' : sentence(statusLabel(String(e.status)))
}

export default function OrderDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const listSearch = (useLocation().state as { list?: string } | null)?.list || ''
  const [order, setOrder] = useState<Order | null>(null)
  const [error, setError] = useState('')
  const authUser = useAuthStore(s => s.user) as Record<string, any> | null
  const perms = (authUser?.role?.permissions ?? authUser?.permissions ?? {}) as Record<string, unknown>
  const canPdf = Boolean(perms.all || (perms.employees && authUser?.branch_id)) // Super Admin, or a branch manager (own branch)

  const load = useCallback(async () => {
    try {
      const res = await window.api.orders.get(id)
      if (res.success) { setOrder(res.data); setError('') } else { setOrder(null); setError(res.error || 'Failed to load order') }
    } catch (err) {
      setError('Failed to load order: ' + String(err))
      toast.error('Failed to load order')
    }
  }, [id])
  useEffect(() => { load() }, [load])

  const downloadPdf = async () => {
    try {
      const res = await window.api.orders.exportPdf(id)
      if (res.success) toast.success('Order details saved as PDF')
      else if (!res.cancelled) toast.error(res.error || 'Could not save the PDF')
    } catch (err) { toast.error('Could not save the PDF: ' + String(err)) }
  }
  const back = <button className="btn-secondary btn-sm" onClick={() => navigate(`/admin/orders${listSearch}`)}><ArrowLeft size={14} /> Back to orders</button>
  if (!order) return <div className="flex flex-col h-full">
    <PageHeader title="Order" actions={back} />
    <p className="p-6 text-sm text-slate-400" role="status">{error || 'Loading…'}</p>
  </div>

  const app = order.channel === 'app'
  const items: Order[] = order.items || []
  const subtotal = items.reduce((sum, i) => sum + Number(i.line_total || 0), 0)
  const invoice: Order | null = order.invoice
  const placedBy = order.placed_by?.type === 'agent'
    ? `${order.placed_by.name || 'Field agent'} (agent, mobile app, after checking the customer's NIC and mobile)`
    : order.placed_by?.type === 'customer_app'
    ? `${order.placed_by.name || 'Customer'} (customer, mobile app)`
    : order.placed_by?.name ? `${order.placed_by.name} (POS staff)` : 'POS staff (name not recorded)'

  return <div className="flex flex-col h-full overflow-hidden">
    <PageHeader title={`Order ${order.order_number}`}
      subtitle={[app ? 'Mobile app' : 'POS', order.branch_name, when(order.created_at)].filter(Boolean).join(' · ')}
      actions={<>{back}{canPdf && <button className="btn-secondary btn-sm" onClick={downloadPdf}><FileDown size={14} /> Download PDF</button>}<button className="btn-ghost btn-sm" aria-label="Refresh" onClick={load}><RefreshCw size={14} /></button></>} />
    <div className="flex-1 overflow-auto p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="badge-blue capitalize">{statusLabel(order.status)}</span>
          <span className={order.payment_status === 'paid' ? 'badge-green' : 'badge-yellow'}>{order.payment_status}</span>
          {Number(order.needs_call_confirmation) === 1 && <span className="badge-yellow">Call to confirm</span>}
        </div>
        <OrderActions order={order} onChanged={load} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[2fr_1fr] items-start">
        <div className="space-y-4 min-w-0">
          <Card title="Items">
            <div className="overflow-x-auto"><table className="w-full">
              <thead><tr>{['Item', 'Quantity', 'Unit price', 'Total'].map((h, i) => <th key={h} className={`table-header px-3 py-2 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
              <tbody>{items.map(i => <tr key={i.id} className="table-row">
                <td className="table-cell">
                  <div className="flex items-center gap-2">
                    <div className="w-10 h-10 rounded-md overflow-hidden shrink-0 flex items-center justify-center bg-slate-100 dark:bg-slate-800 text-slate-400 text-xs" aria-hidden="true">
                      {i.product_image
                        ? <img src={resolveImageSrc(i.product_image)} alt="" className="w-full h-full object-cover" onError={e => { e.currentTarget.style.visibility = 'hidden' }} />
                        : '📦'}
                    </div>
                    <div className="min-w-0">
                      <span className={Number(i.product_missing) === 1 ? 'italic text-slate-500' : ''}>{i.product_name}{i.variant_name ? ` (${i.variant_name})` : ''}</span>
                      {i.sku && <p className="text-xs text-slate-500 font-mono">{i.sku}</p>}
                      {Number(i.product_missing) === 1 && <p className="text-xs text-slate-500">Removed from the catalog. Quantity and price are as ordered.</p>}
                    </div>
                  </div>
                </td>
                <td className="table-cell text-right whitespace-nowrap">{Number(i.quantity)} {i.unit}</td>
                <td className="table-cell text-right whitespace-nowrap">{orderMoney(i.unit_price)} / {i.unit}</td>
                <td className="table-cell text-right font-semibold whitespace-nowrap">{orderMoney(i.line_total)}</td>
              </tr>)}</tbody>
            </table></div>
            <div className="mt-3 ml-auto max-w-xs">
              <Field label="Items" value={orderMoney(subtotal)} />
              <Field label="Delivery fee" value={orderMoney(order.delivery_fee)} />
              <div className="font-semibold border-t border-slate-700 mt-1 pt-1"><Field label="Order total" value={orderMoney(order.total_amount)} /></div>
            </div>
          </Card>

          <Card title="Status history">
            <ol className="space-y-2">{(order.history || []).map((e: Order, i: number) => <li key={i} className="flex justify-between gap-4 text-sm">
              <span>{eventTitle(e)}
                {e.by && <span className="text-slate-500"> · {e.by}</span>}</span>
              <span className="text-slate-500 text-xs whitespace-nowrap">{when(e.at) || 'time not recorded'}</span>
            </li>)}</ol>
            <p className="text-xs text-slate-500 mt-3">A staff name appears where this PC has a record of who made the change.</p>
          </Card>
        </div>

        <div className="space-y-4 min-w-0">
          <Card title="Customer">
            <Field label="Name" value={order.customer_name} />
            <Field label="Phone" value={order.customer_phone} />
            {order.account_name && order.account_name !== order.customer_name && <Field label="Customer account" value={order.account_name} />}
            {order.account_phone && order.account_phone !== order.customer_phone && <Field label="Account phone" value={order.account_phone} />}
            {order.account_email && <Field label="Email" value={order.account_email} />}
          </Card>
          <Card title="Placed by">
            <Field label="Placed by" value={placedBy} />
            <Field label="On behalf of" value={order.on_behalf_of || 'No one: the customer’s own order'} />
          </Card>
          <Card title="Payment">
            <Field label="Status" value={<span className="capitalize">{order.payment_status}</span>} />
            <Field label="Method" value={order.payment_method && (METHODS[order.payment_method] || sentence(statusLabel(order.payment_method)))} />
            <Field label="Reference" value={order.payment_reference} />
            {Number(order.paid_amount) > 0 && <Field label="Paid on order" value={orderMoney(order.paid_amount)} />}
            {Number(order.wallet_amount) > 0 && <Field label="From wallet" value={orderMoney(order.wallet_amount)} />}
            <Field label="Invoice" value={invoice ? `${invoice.invoice_number}${invoice.status === 'cancelled' ? ' (cancelled)' : ''}` : 'Not invoiced'} />
            {invoice && <><Field label="Invoice paid" value={orderMoney(invoice.paid_amount)} />
              <Field label="Invoice due" value={orderMoney(invoice.due_amount)} /></>}
          </Card>
          <Card title="Delivery">
            <Field label="Address" value={order.customer_address} />
            <Field label="Requested date" value={day(order.delivery_date)} />
            <Field label="Estimated date" value={day(order.estimated_delivery_date)} />
            <Field label="Delivery agent" value={order.assigned_agent_name && [order.assigned_agent_name, order.assigned_agent_code && `(${order.assigned_agent_code})`, order.assigned_agent_phone].filter(Boolean).join(' ')} />
            {(order.driver_name || order.vehicle_number) && <Field label="Driver" value={[order.driver_name, order.driver_phone, order.vehicle_number].filter(Boolean).join(' · ')} />}
            <Field label="Dispatched" value={when(order.dispatch_at)} />
            <Field label="Delivered" value={when(order.delivered_at)} />
            {order.delivery_confirmed_by_name && <Field label="Delivery confirmed by" value={order.delivery_confirmed_by_name} />}
          </Card>
          {order.notes && <Card title="Notes"><p className="text-sm whitespace-pre-wrap break-words">{order.notes}</p></Card>}
        </div>
      </div>
    </div>
  </div>
}
