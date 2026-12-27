import { useCallback, useEffect, useRef, useState } from 'react'
import { Plus, RefreshCw, Search } from 'lucide-react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import PageHeader from '@/components/shared/PageHeader'
import Modal from '@/components/shared/Modal'
import ProductSearchSelect from '@/components/shared/ProductSearchSelect'
import OrderActions from '@/components/orders/OrderActions'
import BulkStatusModal, { type BulkAction } from '@/components/orders/BulkStatusModal'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/store/authStore'
import { parseUtc } from '@/lib/datetime'
import { ALL_STATUSES, orderMoney, statusLabel } from '@/lib/orderStatus'

const PAGE_SIZES = [25, 50, 100, 200]
const FILTERS = ['status', 'channel', 'branch', 'from', 'to', 'q'] as const
type Row = Record<string, unknown>

export default function OrdersPage() {
  const navigate = useNavigate()
  const { user } = useAuthStore()
  const allBranches = Boolean((user as { role?: { permissions?: Record<string, unknown> } } | null)?.role?.permissions?.all)
  // Filters live in the address, so coming back from an order keeps them.
  const [params, setParams] = useSearchParams()
  const [status, channel, branch, from, to, search] = FILTERS.map(k => params.get(k) || '')
  const page = Number(params.get('page')) || 1
  const size = Number(params.get('size')) || 50
  const setParam = useCallback((changes: Record<string, string>) => setParams(prev => {
    const next = new URLSearchParams(prev)
    if (!('page' in changes)) next.delete('page') // a new filter starts at the first page
    for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k) }
    return next
  }, { replace: true }), [setParams])

  const [orders, setOrders] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([])
  const [term, setTerm] = useState(search)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<BulkAction | null>(null)
  const [showForm, setShowForm] = useState(false)

  const request = useRef(0)
  const load = useCallback(async () => {
    const mine = ++request.current
    try {
      const res = await window.api.orders.list({ status, channel, branch_id: branch, date_from: from, date_to: to, search, page, page_size: size })
      if (mine !== request.current) return // a newer search has replaced this one
      if (!res.success) { toast.error(res.error || 'Failed to load orders'); return }
      setOrders(res.data)
      setTotal(res.total ?? res.data.length)
      if (res.page && res.page !== page) setParam({ page: String(res.page) })
    } catch (err) {
      toast.error('Failed to load orders: ' + String(err))
    }
  }, [status, channel, branch, from, to, search, page, size, setParam])
  useEffect(() => { load() }, [load])
  // Only orders that are on screen can be selected.
  useEffect(() => { setSelected(new Set()) }, [status, channel, branch, from, to, search, page, size])
  useEffect(() => {
    if (term.trim() === search) return
    const t = setTimeout(() => setParam({ q: term.trim() }), 300)
    return () => clearTimeout(t)
  }, [term, search, setParam])
  useEffect(() => {
    if (!allBranches) return
    window.api.admin.branches.list()
      .then((r: { success: boolean; data?: { id: string; name: string }[] }) => { if (r.success) setBranches(r.data || []) })
      .catch(() => undefined) // the list still works without the branch filter
  }, [allBranches])

  const pages = Math.max(1, Math.ceil(total / size))
  const ids = orders.map(o => String(o.id))
  const chosen = ids.filter(id => selected.has(id))
  const toggle = (id: string) => setSelected(prev => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next })
  const open = (id: string) => navigate(`/admin/orders/${id}`, { state: { list: params.toString() ? `?${params}` : '' } })
  const filtered = FILTERS.some(k => params.get(k))
  const chip = (active: boolean) => `px-3 py-1.5 rounded-lg text-xs capitalize whitespace-nowrap ${active ? 'bg-brand-600 text-white' : 'bg-surface-800 text-slate-400'}`

  return <div className="flex flex-col h-full overflow-hidden">
    <PageHeader title="Customer Orders" subtitle={`${total} ${filtered ? 'matching' : 'tracked'} order${total === 1 ? '' : 's'}`}
      actions={<><button className="btn-ghost btn-sm" aria-label="Refresh" onClick={load}><RefreshCw size={14} /></button>
        <button className="btn-primary btn-sm" onClick={() => setShowForm(true)}><Plus size={14} /> New Order</button></>} />
    <div className="flex flex-wrap items-center gap-2 px-6 pt-3">
      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
        <input className="input pl-9 w-72" aria-label="Search orders" placeholder="Order, customer, phone, invoice…" value={term} onChange={e => setTerm(e.target.value)} />
      </div>
      <label className="text-xs text-slate-500">From <input type="date" className="input w-40 ml-1" value={from} max={to || undefined} onChange={e => setParam({ from: e.target.value })} /></label>
      <label className="text-xs text-slate-500">To <input type="date" className="input w-40 ml-1" value={to} min={from || undefined} onChange={e => setParam({ to: e.target.value })} /></label>
      {allBranches && <select className="input w-48" aria-label="Branch" value={branch} onChange={e => setParam({ branch: e.target.value })}>
        <option value="">All branches</option>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>}
      <span className="text-xs text-slate-500 ml-2">Channel</span>
      {[['', 'All'], ['app', 'Mobile app'], ['pos', 'POS']].map(([v, l]) => <button key={v} onClick={() => setParam({ channel: v })} className={chip(channel === v)}>{l}</button>)}
      {filtered && <button className="btn-ghost btn-sm" onClick={() => { setTerm(''); setParam(Object.fromEntries(FILTERS.map(k => [k, '']))) }}>Clear filters</button>}
    </div>
    <div className="flex gap-2 px-6 py-3 border-b border-slate-800 overflow-x-auto">
      {['', ...ALL_STATUSES].map(s => <button key={s} onClick={() => setParam({ status: s })} className={chip(status === s)}>{s ? statusLabel(s) : 'All'}</button>)}
    </div>
    {chosen.length > 0 && <div className="flex items-center gap-3 px-6 py-2 border-b border-slate-800" role="toolbar" aria-label="Batch actions">
      <span className="text-sm font-medium">{chosen.length} selected</span>
      <button className="btn-primary btn-sm" onClick={() => setBulk('confirm')}>Confirm</button>
      <button className="btn-secondary btn-sm" onClick={() => setBulk('dispatch')}>Mark dispatched</button>
      <button className="btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear selection</button>
    </div>}
    <div className="flex-1 overflow-auto"><table className="w-full"><thead className="sticky top-0 bg-surface-900 z-10">
      <tr><th className="table-header px-4 py-3 text-left w-8"><input type="checkbox" aria-label="Select all orders on this page"
        checked={ids.length > 0 && chosen.length === ids.length} onChange={() => setSelected(chosen.length === ids.length ? new Set() : new Set(ids))} /></th>
        {['Order','Customer','Branch','Items','Total','Payment','Delivery','Agent','Status',''].map(h => <th className="table-header px-4 py-3 text-left" key={h}>{h}</th>)}</tr>
    </thead><tbody>{orders.map(o => <tr className="table-row cursor-pointer" key={String(o.id)} onClick={() => open(String(o.id))}>
      <td className="table-cell" onClick={e => e.stopPropagation()}><input type="checkbox" aria-label={`Select order ${String(o.order_number)}`}
        checked={selected.has(String(o.id))} onChange={() => toggle(String(o.id))} /></td>
      <td className="table-cell font-mono text-xs text-brand-400">
        <Link to={`/admin/orders/${String(o.id)}`} className="hover:underline" onClick={e => { e.preventDefault(); e.stopPropagation(); open(String(o.id)) }}>{String(o.order_number)}</Link>
        {o.channel === 'app' && <span className="badge-blue ml-2">App</span>}
        <p className="text-slate-500 font-sans mt-1">{parseUtc(o.created_at).toLocaleString()}</p>
        {Number(o.needs_call_confirmation) === 1 && <p className="text-yellow-400 font-sans mt-1">Call to confirm</p>}</td>
      <td className="table-cell"><p className="font-medium">{String(o.customer_name)}</p><p className="text-xs text-slate-500">{String(o.customer_phone || '')}</p></td>
      <td className="table-cell text-slate-400">{String(o.branch_name || '')}</td><td className="table-cell">{Number(o.item_count)}</td>
      <td className="table-cell font-semibold">{orderMoney(o.total_amount)}</td>
      <td className="table-cell"><span className={o.payment_status === 'paid' ? 'badge-green' : 'badge-yellow'}>{String(o.payment_status)}</span>
        {o.payment_method ? <p className="text-xs text-slate-500 mt-1 capitalize">{statusLabel(String(o.payment_method))}</p> : null}
        {o.payment_reference ? <p className="text-xs text-slate-400 mt-1">Ref: {String(o.payment_reference)}</p> : null}</td>
      <td className="table-cell text-xs text-slate-400">{o.delivery_date ? new Date(String(o.delivery_date)).toLocaleDateString() : '—'}</td>
      <td className="table-cell text-xs text-slate-400">{o.assigned_agent_name ? String(o.assigned_agent_name) : '—'}</td>
      <td className="table-cell"><span className="badge-blue capitalize">{statusLabel(String(o.status))}</span></td>
      <td className="table-cell"><OrderActions order={o} onChanged={load} /></td>
    </tr>)}</tbody></table>
      {orders.length === 0 && <p className="p-8 text-center text-sm text-slate-500">{filtered ? 'No orders match these filters.' : 'No orders yet.'}</p>}
    </div>
    <div className="flex items-center justify-between gap-3 px-6 py-2 border-t border-slate-800 text-sm">
      <span className="text-slate-500">{total ? `${(page - 1) * size + 1}–${Math.min(page * size, total)} of ${total}` : '0 orders'}</span>
      <div className="flex items-center gap-2">
        <select className="input w-32" aria-label="Orders per page" value={size} onChange={e => setParam({ size: e.target.value })}>
          {PAGE_SIZES.map(n => <option key={n} value={n}>{n} per page</option>)}
        </select>
        <button className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setParam({ page: String(page - 1) })}>Previous</button>
        <span className="text-slate-400">Page {page} of {pages}</span>
        <button className="btn-secondary btn-sm" disabled={page >= pages} onClick={() => setParam({ page: String(page + 1) })}>Next</button>
      </div>
    </div>
    {bulk && <BulkStatusModal action={bulk} statuses={Object.fromEntries(orders.filter(o => selected.has(String(o.id))).map(o => [String(o.id), String(o.status)]))}
      onClose={() => { setBulk(null); load() }} onDone={() => { setBulk(null); setSelected(new Set()); load() }} />}
    {showForm && <OrderForm onClose={() => setShowForm(false)} onDone={() => { setShowForm(false); load() }} />}
  </div>
}

function OrderForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [products, setProducts] = useState<any[]>([])
  const [form, setForm] = useState({ customer_name:'', customer_phone:'', customer_address:'', delivery_date:'', notes:'', items:[{ product_id:'', quantity:1, unit_price:0 }] })
  useEffect(() => {
    window.api.products.list({ is_active:true })
      .then((r: any) => { if (r.success) setProducts(r.data); else toast.error(r.error || 'Failed to load products') })
      .catch((err: unknown) => toast.error('Failed to load products: ' + String(err)))
  }, [])
  const setItem = (index: number, key: string, value: any) => setForm(p => ({ ...p, items: p.items.map((i, n) => {
    if (n !== index) return i
    if (key === 'product_id') return { ...i, product_id:value, unit_price:Number(products.find(x => x.id === value)?.selling_price || 0) }
    return { ...i, [key]:value }
  }) }))
  const save = async () => {
    try {
      const res = await window.api.orders.create(form)
      if (res.success) { toast.success(`Order ${res.data.order_number} created`); onDone() } else toast.error(res.error)
    } catch (err) {
      toast.error('Failed to create order: ' + String(err))
    }
  }
  return <Modal title="New Customer Order" size="lg" onClose={onClose}
    footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save}>Create Order</button></>}>
    <div className="grid grid-cols-2 gap-3">
      <div><label className="text-xs text-slate-400">Customer name *</label><input className="input mt-1" value={form.customer_name} onChange={e => setForm({...form,customer_name:e.target.value})} /></div>
      <div><label className="text-xs text-slate-400">Phone</label><input className="input mt-1" value={form.customer_phone} onChange={e => setForm({...form,customer_phone:e.target.value})} /></div>
      <div className="col-span-2"><label className="text-xs text-slate-400">Delivery address</label><input className="input mt-1" value={form.customer_address} onChange={e => setForm({...form,customer_address:e.target.value})} /></div>
      <div><label className="text-xs text-slate-400">Delivery date</label><input type="date" className="input mt-1" value={form.delivery_date} onChange={e => setForm({...form,delivery_date:e.target.value})} /></div>
      <div className="col-span-2 space-y-2"><label className="text-xs text-slate-400">Products *</label>
        {form.items.map((item, index) => <div className="grid grid-cols-[1fr_90px_130px] gap-2" key={index}>
          <ProductSearchSelect products={products} value={item.product_id} onChange={id => setItem(index,'product_id',id)} />
          <input className="input" type="number" min={1} value={item.quantity} onChange={e => setItem(index,'quantity',Number(e.target.value))} />
          <input className="input" type="number" value={item.unit_price} onChange={e => setItem(index,'unit_price',Number(e.target.value))} />
        </div>)}
        <button className="btn-ghost btn-sm" onClick={() => setForm(p => ({...p,items:[...p.items,{product_id:'',quantity:1,unit_price:0}]}))}>+ Add product</button>
      </div>
      <div className="col-span-2"><label className="text-xs text-slate-400">Notes</label><textarea className="input mt-1" value={form.notes} onChange={e => setForm({...form,notes:e.target.value})} /></div>
    </div>
  </Modal>
}
