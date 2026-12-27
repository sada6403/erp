import { useState, useEffect, useCallback, useRef } from 'react'
import NumberInput from '@/components/shared/NumberInput'
import { Search, Filter, Download, FileText, Eye, RefreshCw, X, ChevronLeft, ChevronRight, Printer, Lock, Clock, Pencil } from 'lucide-react'
import PageHeader from '@/components/shared/PageHeader'
import { useAuthStore } from '@/store/authStore'
import toast from 'react-hot-toast'
import { buildInvoicePrintPayload } from '@/lib/invoicePrint'

interface TxRow {
  id: string
  invoice_number: string
  status: string
  bill_type: string
  branch_name: string
  customer_name: string | null
  customer_phone: string | null
  cashier_name: string
  subtotal: number
  discount_amount: number
  tax_amount: number
  delivery_fee?: number
  total_amount: number
  paid_amount: number
  due_amount: number
  agent_code?: string | null
  agent_name?: string | null
  agent_commission_pct?: number
  agent_commission_amount?: number
  payment_methods: string
  notes: string | null
  created_at: string
  updated_at: string
}

interface TxDetail {
  id: string
  invoice_number: string
  status: string
  bill_type: string
  branch_name: string
  customer_name: string | null
  customer_phone: string | null
  cashier_name: string
  subtotal: number
  discount_amount: number
  tax_amount: number
  total_amount: number
  paid_amount: number
  due_amount: number
  agent_code?: string | null
  agent_name?: string | null
  agent_commission_pct?: number
  agent_commission_amount?: number
  notes: string | null
  created_at: string
  items: Array<{
    id: string
    product_name: string
    sku: string
    barcode: string
    unit: string
    quantity: number
    unit_price: number
    discount: number
    tax: number
    total: number
    discount_amount?: number
    tax_amount?: number
    line_total?: number
  }>
  payments: Array<{
    id: string
    method: string
    amount: number
    reference: string | null
    paid_at: string
  }>
}

interface Filters {
  search: string
  dateFrom: string
  dateTo: string
  branchId: string
  cashierId: string
  paymentMethod: string
  status: string
  billType: string
  agentCode: string
}

interface AgentCommissionRow {
  agent_code: string
  agent_name: string
  invoice_count: number
  sales_total: number
  avg_commission_pct: number
  commission_total: number
  first_sale_at: string
  last_sale_at: string
}

const PAGE_SIZE = 50

const fmt = (n: number) => n?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? '0.00'
const fmtDate = (s: string) => s ? new Date(s).toLocaleString() : '-'

const STATUS_COLORS: Record<string, string> = {
  paid: 'bg-green-500/10 text-green-400 border border-green-500/20',
  partial: 'bg-yellow-500/10 text-yellow-400 border border-yellow-500/20',
  pending: 'bg-blue-500/10 text-blue-400 border border-blue-500/20',
  credit: 'bg-orange-500/10 text-orange-400 border border-orange-500/20',
  cancelled: 'bg-red-500/10 text-red-400 border border-red-500/20',
  returned: 'bg-purple-500/10 text-purple-400 border border-purple-500/20',
  held: 'bg-slate-500/10 text-slate-400 border border-slate-500/20',
}

export default function TransactionReportPage() {
  const { user } = useAuthStore()
  const isAdmin = Boolean(((user?.role as unknown as Record<string, unknown>)?.permissions as Record<string, unknown> || {})?.all)
  const [filters, setFilters] = useState<Filters>({
    search: '', dateFrom: '', dateTo: '', branchId: '', cashierId: '',
    paymentMethod: '', status: '', billType: '', agentCode: '',
  })
  const [rows, setRows] = useState<TxRow[]>([])
  const [agentCommissions, setAgentCommissions] = useState<AgentCommissionRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [loading, setLoading] = useState(false)
  const [detail, setDetail] = useState<TxDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([])
  const [cashiers, setCashiers] = useState<Array<{ id: string; name: string }>>([])
  const [showFilters, setShowFilters] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  // Load branch / cashier dropdowns
  useEffect(() => {
    window.api?.admin.branches.list().then((r: { success: boolean; data: Array<{ id: string; name: string }>; error?: string }) => {
      if (r?.success) setBranches(r.data)
      else toast.error(r?.error || 'Failed to load branches')
    }).catch((e: any) => toast.error(e?.message || 'Failed to load branches'))
    window.api?.admin.users.list().then((r: { success: boolean; data: Array<{ id: string; name: string }>; error?: string }) => {
      if (r?.success) setCashiers(r.data)
      else toast.error(r?.error || 'Failed to load cashiers')
    }).catch((e: any) => toast.error(e?.message || 'Failed to load cashiers'))
  }, [])

  const load = useCallback(async (pg = page) => {
    setLoading(true)
    try {
      const res = await window.api?.reports.transactions({
        ...filters,
        search: filters.search || undefined,
        dateFrom: filters.dateFrom || undefined,
        dateTo: filters.dateTo || undefined,
        branchId: filters.branchId || undefined,
        cashierId: filters.cashierId || undefined,
        paymentMethod: filters.paymentMethod || undefined,
        status: filters.status || undefined,
        billType: filters.billType || undefined,
        agentCode: filters.agentCode || undefined,
        limit: PAGE_SIZE,
        offset: pg * PAGE_SIZE,
      })
      if (res?.success) {
        setRows(res.data)
        setTotal(res.total)
      } else {
        toast.error(res?.error || 'Failed to load transactions')
      }
      const agentRes = await window.api?.reports.agentCommissions({
        ...filters,
        search: filters.search || undefined,
        dateFrom: filters.dateFrom || undefined,
        dateTo: filters.dateTo || undefined,
        branchId: filters.branchId || undefined,
        status: filters.status || undefined,
        billType: filters.billType || undefined,
        agentCode: filters.agentCode || undefined,
      })
      if (agentRes?.success) setAgentCommissions(agentRes.data)
      else toast.error(agentRes?.error || 'Failed to load agent commissions')
    } catch (e: any) {
      toast.error(e?.message || 'Failed to load transactions')
    } finally {
      setLoading(false)
    }
  }, [filters, page])

  useEffect(() => { load(page) }, [page]) // eslint-disable-line react-hooks/exhaustive-deps

  const applyFilters = () => { setPage(0); load(0) }

  const clearFilters = () => {
    const empty: Filters = { search: '', dateFrom: '', dateTo: '', branchId: '', cashierId: '', paymentMethod: '', status: '', billType: '', agentCode: '' }
    setFilters(empty)
    setPage(0)
  }

  const openDetail = async (id: string) => {
    setDetailLoading(true)
    setDetail(null)
    try {
      const res = await window.api?.reports.transactionDetail(id)
      if (res?.success) setDetail(res.data)
      else toast.error(res?.error || 'Failed to load transaction detail')
    } catch (e: any) {
      toast.error(e?.message || 'Failed to load transaction detail')
    } finally {
      setDetailLoading(false)
    }
  }

  const [reprinting, setReprinting] = useState(false)
  const printFromDetail = async (d: TxDetail) => {
    const payload = buildInvoicePrintPayload(d)
    const res = await window.api.printer.printInvoice(payload)
    if (res.success) toast.success('Sent to printer')
    else toast.error(res.error || 'Failed to print')
  }

  const reprintInvoice = async () => {
    if (!detail) return
    setReprinting(true)
    try {
      await printFromDetail(detail)
    } catch (e: any) {
      toast.error(e?.message || 'Failed to print')
    } finally {
      setReprinting(false)
    }
  }

  const [rowPrintingId, setRowPrintingId] = useState<string | null>(null)
  const quickReprint = async (id: string) => {
    setRowPrintingId(id)
    try {
      const res = await window.api?.reports.transactionDetail(id)
      if (!res?.success) { toast.error(res?.error || 'Failed to load invoice'); return }
      await printFromDetail(res.data as TxDetail)
    } catch (e: any) {
      toast.error(e?.message || 'Failed to print')
    } finally {
      setRowPrintingId(null)
    }
  }

  const exportCsv = async () => {
    setExporting(true)
    try {
      const res = await window.api?.reports.exportTransactionsCsv({
        ...filters,
        search: filters.search || undefined,
        dateFrom: filters.dateFrom || undefined,
        dateTo: filters.dateTo || undefined,
        branchId: filters.branchId || undefined,
        cashierId: filters.cashierId || undefined,
        status: filters.status || undefined,
      })
      if (!res?.success) toast.error(res?.error || 'CSV export failed')
    } catch (e: any) {
      toast.error(e?.message || 'CSV export failed')
    } finally {
      setExporting(false)
    }
  }

  const fetchAllTransactionRows = async () => {
    try {
      const res = await window.api?.reports.transactions({
        ...filters,
        search: filters.search || undefined,
        dateFrom: filters.dateFrom || undefined,
        dateTo: filters.dateTo || undefined,
        branchId: filters.branchId || undefined,
        cashierId: filters.cashierId || undefined,
        paymentMethod: filters.paymentMethod || undefined,
        status: filters.status || undefined,
        billType: filters.billType || undefined,
        agentCode: filters.agentCode || undefined,
        limit: 50000,
        offset: 0,
      })
      if (!res?.success) { toast.error(res?.error || 'Failed to fetch transactions for export'); return null }
      return (res.data as TxRow[]).map(r => ({
        'Bill No': r.invoice_number,
        'Date & Time': fmtDate(r.created_at),
        'Type': r.bill_type,
        'Status': r.status,
        'Branch': r.branch_name ?? '',
        'Cashier': r.cashier_name ?? '',
        'Customer': r.customer_name ?? '',
        'Phone': r.customer_phone ?? '',
        'Payment Method': r.payment_methods ?? '',
        'Agent Code': r.agent_code ?? '',
        'Agent Name': r.agent_name ?? '',
        'Commission %': r.agent_commission_pct ?? 0,
        'Commission Amount': r.agent_commission_amount ?? 0,
        'Subtotal': r.subtotal,
        'Discount': r.discount_amount,
        'Tax': r.tax_amount,
        'Total': r.total_amount,
        'Paid': r.paid_amount,
        'Balance': r.due_amount,
      }))
    } catch (e: any) {
      toast.error(e?.message || 'Failed to fetch transactions for export')
      return null
    }
  }

  const exportExcel = async () => {
    setExporting(true)
    try {
      const xlsRows = await fetchAllTransactionRows()
      if (xlsRows) {
        const res = await window.api?.reports.exportExcel({
          filename: `transactions-${new Date().toISOString().slice(0, 10)}`,
          sheets: [{ name: 'Transactions', rows: xlsRows }],
        })
        if (!res?.success) toast.error(res?.error || 'Excel export failed')
      }
    } catch (e: any) {
      toast.error(e?.message || 'Excel export failed')
    } finally {
      setExporting(false)
    }
  }

  const exportPdf = async () => {
    setExporting(true)
    try {
      const pdfRows = await fetchAllTransactionRows()
      const res = await window.api?.reports.exportPdf({
        filename: `transactions-${new Date().toISOString().slice(0, 10)}`,
        title: 'Transaction Report',
        metadata: {
          'Date Range': `${filters.dateFrom || 'Start'} to ${filters.dateTo || 'Today'}`,
          'Status': filters.status || 'All',
          'Generated Time': new Date().toLocaleString(),
        },
        summary: [
          ['Bills', total],
          ['Total Sales', (pdfRows || []).reduce((sum, r) => sum + Number(r['Total'] || 0), 0)],
          ['Total Paid', (pdfRows || []).reduce((sum, r) => sum + Number(r['Paid'] || 0), 0)],
          ['Balance', (pdfRows || []).reduce((sum, r) => sum + Number(r['Balance'] || 0), 0)],
        ],
        rows: pdfRows || [],
      })
      if (!res?.success) toast.error(res?.error || 'PDF export failed')
    } catch (e: any) {
      toast.error(e?.message || 'PDF export failed')
    } finally {
      setExporting(false)
    }
  }

  const printAgentCommissions = () => {
    const title = `Agent Commission Report - ${new Date().toLocaleString()}`
    const html = `
      <html>
        <head>
          <title>${title}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 24px; color: #111827; }
            h1 { font-size: 20px; margin: 0 0 4px; }
            .meta { color: #6b7280; font-size: 12px; margin-bottom: 18px; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th, td { border: 1px solid #d1d5db; padding: 7px; text-align: left; }
            th { background: #f3f4f6; }
            td.num, th.num { text-align: right; }
            tfoot td { font-weight: 700; background: #f9fafb; }
          </style>
        </head>
        <body>
          <h1>Agent Commission Report</h1>
          <div class="meta">
            ${filters.dateFrom || 'Start'} to ${filters.dateTo || 'Today'}
            ${filters.branchId ? ` | Branch filtered` : ''}
          </div>
          <table>
            <thead>
              <tr>
                <th>Agent Code</th><th>Agent Name</th><th class="num">Bills</th>
                <th class="num">Sales</th><th class="num">Avg %</th><th class="num">Commission</th>
              </tr>
            </thead>
            <tbody>
              ${agentCommissions.map(r => `
                <tr>
                  <td>${r.agent_code || ''}</td>
                  <td>${r.agent_name || ''}</td>
                  <td class="num">${r.invoice_count}</td>
                  <td class="num">${fmt(r.sales_total)}</td>
                  <td class="num">${fmt(r.avg_commission_pct)}</td>
                  <td class="num">${fmt(r.commission_total)}</td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="2">Total</td>
                <td class="num">${agentCommissions.reduce((a, r) => a + Number(r.invoice_count || 0), 0)}</td>
                <td class="num">${fmt(agentCommissions.reduce((a, r) => a + Number(r.sales_total || 0), 0))}</td>
                <td></td>
                <td class="num">${fmt(agentCommissions.reduce((a, r) => a + Number(r.commission_total || 0), 0))}</td>
              </tr>
            </tfoot>
          </table>
          <script>window.print(); setTimeout(() => window.close(), 500)</script>
        </body>
      </html>
    `
    const win = window.open('', '_blank', 'width=900,height=700')
    if (!win) return
    win.document.write(html)
    win.document.close()
  }

  const totalPages = Math.ceil(total / PAGE_SIZE)
  const activeFilterCount = Object.values(filters).filter(v => v !== '').length

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        title="Transaction Report"
        subtitle={`${total.toLocaleString()} total transaction${total !== 1 ? 's' : ''}`}
      />

      {/* Toolbar */}
      <div className="px-6 py-3 flex flex-wrap gap-2 items-center border-b border-surface-700">
        {/* Search */}
        <div className="relative flex-1 min-w-48 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            ref={searchRef}
            value={filters.search}
            onChange={e => setFilters(p => ({ ...p, search: e.target.value }))}
            onKeyDown={e => e.key === 'Enter' && applyFilters()}
            placeholder="Bill no, customer, phone…"
            className="w-full pl-9 pr-3 py-2 bg-surface-800 border border-surface-600 rounded-lg text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-brand-500"
          />
        </div>

        {/* Quick date shortcuts */}
        <div className="flex gap-1">
          {[
            { label: 'Today', from: new Date().toISOString().slice(0,10), to: new Date().toISOString().slice(0,10) },
            { label: 'This Week', from: (() => { const d = new Date(); d.setDate(d.getDate() - d.getDay()); return d.toISOString().slice(0,10) })(), to: new Date().toISOString().slice(0,10) },
            { label: 'This Month', from: new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0,10), to: new Date().toISOString().slice(0,10) },
          ].map(s => (
            <button
              key={s.label}
              onClick={() => { setFilters(p => ({ ...p, dateFrom: s.from, dateTo: s.to })); setTimeout(applyFilters, 0) }}
              className="px-2 py-1 text-xs rounded bg-surface-700 hover:bg-surface-600 text-slate-300 whitespace-nowrap"
            >{s.label}</button>
          ))}
        </div>

        <button
          onClick={() => setShowFilters(p => !p)}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm border transition-colors ${showFilters || activeFilterCount > 0 ? 'bg-brand-600 border-brand-500 text-white' : 'bg-surface-800 border-surface-600 text-slate-300 hover:border-brand-500'}`}
        >
          <Filter className="w-4 h-4" />
          Filters {activeFilterCount > 0 && <span className="bg-white/20 rounded-full px-1.5 text-xs">{activeFilterCount}</span>}
        </button>

        {activeFilterCount > 0 && (
          <button onClick={clearFilters} className="flex items-center gap-1 px-3 py-2 text-sm text-slate-400 hover:text-slate-200 rounded-lg hover:bg-surface-700">
            <X className="w-3.5 h-3.5" /> Clear
          </button>
        )}

        <button onClick={() => load(page)} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-surface-800 border border-surface-600 text-slate-300 hover:border-brand-500">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>

        {/* Export buttons */}
        <div className="flex gap-1 ml-auto">
          <button
            onClick={exportCsv}
            disabled={exporting}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-surface-800 border border-surface-600 text-slate-300 hover:border-green-500 hover:text-green-400 disabled:opacity-50"
          >
            <Download className="w-4 h-4" /> CSV
          </button>
          <button
            onClick={exportExcel}
            disabled={exporting}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-surface-800 border border-surface-600 text-slate-300 hover:border-green-500 hover:text-green-400 disabled:opacity-50"
          >
            <Download className="w-4 h-4" /> Excel
          </button>
          <button
            onClick={exportPdf}
            disabled={exporting}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-surface-800 border border-surface-600 text-slate-300 hover:border-red-500 hover:text-red-400 disabled:opacity-50"
          >
            <FileText className="w-4 h-4" /> PDF
          </button>
          <button
            onClick={printAgentCommissions}
            disabled={agentCommissions.length === 0}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-surface-800 border border-surface-600 text-slate-300 hover:border-emerald-500 hover:text-emerald-400 disabled:opacity-50"
          >
            <Printer className="w-4 h-4" /> Agent Print
          </button>
        </div>
      </div>

      {/* Advanced Filters Panel */}
      {showFilters && (
        <div className="px-6 py-3 bg-surface-800/50 border-b border-surface-700 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">From Date</label>
            <input type="date" value={filters.dateFrom} onChange={e => setFilters(p => ({ ...p, dateFrom: e.target.value }))}
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">To Date</label>
            <input type="date" value={filters.dateTo} onChange={e => setFilters(p => ({ ...p, dateTo: e.target.value }))}
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Branch</label>
            <select value={filters.branchId} onChange={e => setFilters(p => ({ ...p, branchId: e.target.value }))}
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500">
              <option value="">All Branches</option>
              {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Cashier</label>
            <select value={filters.cashierId} onChange={e => setFilters(p => ({ ...p, cashierId: e.target.value }))}
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500">
              <option value="">All Cashiers</option>
              {cashiers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Payment Method</label>
            <select value={filters.paymentMethod} onChange={e => setFilters(p => ({ ...p, paymentMethod: e.target.value }))}
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500">
              <option value="">All Methods</option>
              {['CASH','CARD','BANK_TRANSFER','CHEQUE','ONLINE','CREDIT','LOYALTY','SPLIT'].map(m =>
                <option key={m} value={m}>{m.replace('_', ' ')}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Status</label>
            <select value={filters.status} onChange={e => setFilters(p => ({ ...p, status: e.target.value }))}
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500">
              <option value="">All Statuses</option>
              {['paid','partial','pending','credit','cancelled','returned','held'].map(s =>
                <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Bill Type</label>
            <select value={filters.billType} onChange={e => setFilters(p => ({ ...p, billType: e.target.value }))}
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500">
              <option value="">All Types</option>
              {['RETAIL','WHOLESALE','CREDIT','QUOTATION'].map(t =>
                <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Agent Code / Name</label>
            <input
              type="text"
              value={filters.agentCode}
              onChange={e => setFilters(p => ({ ...p, agentCode: e.target.value }))}
              placeholder="AG-001"
              className="w-full px-2 py-1.5 bg-surface-700 border border-surface-600 rounded text-sm text-slate-200 focus:outline-none focus:border-brand-500"
            />
          </div>
          <div className="flex items-end">
            <button onClick={applyFilters}
              className="w-full px-3 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded text-sm font-medium">
              Apply
            </button>
          </div>
        </div>
      )}

      {/* Summary Cards */}
      {rows.length > 0 && (
        <div className="px-6 py-2 flex gap-4 text-xs border-b border-surface-700 bg-surface-800/30 flex-wrap">
          {[
            { label: 'Subtotal', value: rows.reduce((a, r) => a + (r.subtotal || 0), 0) },
            { label: 'Discount', value: rows.reduce((a, r) => a + (r.discount_amount || 0), 0) },
            { label: 'Tax', value: rows.reduce((a, r) => a + (r.tax_amount || 0), 0) },
            { label: 'Delivery income', value: rows.reduce((a, r) => a + (r.delivery_fee || 0), 0) },
            { label: 'Revenue (Page)', value: rows.reduce((a, r) => a + (r.total_amount || 0), 0) },
            { label: 'Collected', value: rows.reduce((a, r) => a + (r.paid_amount || 0), 0) },
            { label: 'Outstanding', value: rows.reduce((a, r) => a + (r.due_amount || 0), 0) },
            { label: 'Agent Commission', value: rows.reduce((a, r) => a + (r.agent_commission_amount || 0), 0) },
          ].map(s => (
            <div key={s.label} className="flex gap-1.5 items-baseline">
              <span className="text-slate-500">{s.label}:</span>
              <span className={`font-semibold ${s.label === 'Outstanding' && s.value > 0 ? 'text-yellow-400' : 'text-slate-200'}`}>
                {fmt(s.value)}
              </span>
            </div>
          ))}
        </div>
      )}

      {agentCommissions.length > 0 && (
        <div className="px-6 py-3 border-b border-surface-700 bg-emerald-500/5">
          <div className="flex items-center justify-between mb-2">
            <div>
              <p className="text-sm font-semibold text-emerald-300">Agent Commission Summary</p>
              <p className="text-xs text-slate-500">Grouped by agent for manager review and printing.</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-slate-500">Total Commission</p>
              <p className="text-lg font-bold text-emerald-300">
                Rs.{fmt(agentCommissions.reduce((a, r) => a + Number(r.commission_total || 0), 0))}
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[720px]">
              <thead>
                <tr className="text-slate-400">
                  {['Agent Code','Agent Name','Bills','Sales','Avg %','Commission'].map((h, idx) => (
                    <th key={h} className={`py-1.5 pr-3 ${idx >= 2 ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {agentCommissions.map(r => (
                  <tr key={`${r.agent_code}-${r.agent_name}`} className="border-t border-surface-700/50">
                    <td className="py-1.5 pr-3 font-mono text-emerald-300">{r.agent_code}</td>
                    <td className="py-1.5 pr-3 text-slate-200">{r.agent_name || '-'}</td>
                    <td className="py-1.5 pr-3 text-right text-slate-300">{r.invoice_count}</td>
                    <td className="py-1.5 pr-3 text-right text-slate-300">{fmt(r.sales_total)}</td>
                    <td className="py-1.5 pr-3 text-right text-slate-300">{fmt(r.avg_commission_pct)}</td>
                    <td className="py-1.5 pr-3 text-right font-semibold text-emerald-300">{fmt(r.commission_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="flex items-center justify-center h-48 text-slate-400">
            <RefreshCw className="w-6 h-6 animate-spin mr-2" /> Loading transactions…
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-slate-500">
            <FileText className="w-10 h-10 mb-3 opacity-30" />
            <p>No transactions found</p>
            {activeFilterCount > 0 && (
              <button onClick={clearFilters} className="mt-2 text-brand-400 hover:underline text-sm">Clear filters</button>
            )}
          </div>
        ) : (
          <table className="w-full text-sm min-w-[1200px]">
            <thead className="sticky top-0 bg-surface-800 border-b border-surface-700 z-10">
              <tr>
                {['Bill No','Date & Time','Type','Branch','Cashier','Customer','Agent','Payment','Subtotal','Discount','Tax','Total','Paid','Balance','Commission','Status',''].map(h => (
                  <th key={h} className="px-3 py-2 text-left text-xs font-medium text-slate-400 whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-700/50">
              {rows.map(r => (
                <tr key={r.id} className="hover:bg-surface-700/30 transition-colors group">
                  <td className="px-3 py-2 font-mono text-brand-400 font-medium whitespace-nowrap">{r.invoice_number}</td>
                  <td className="px-3 py-2 text-slate-300 whitespace-nowrap text-xs">{fmtDate(r.created_at)}</td>
                  <td className="px-3 py-2 text-slate-400 text-xs">{r.bill_type || 'RETAIL'}</td>
                  <td className="px-3 py-2 text-slate-300 whitespace-nowrap max-w-[120px] truncate">{r.branch_name || '-'}</td>
                  <td className="px-3 py-2 text-slate-300 whitespace-nowrap">{r.cashier_name || '-'}</td>
                  <td className="px-3 py-2">
                    {r.customer_name ? (
                      <div>
                        <p className="text-slate-200 text-xs whitespace-nowrap">{r.customer_name}</p>
                        {r.customer_phone && <p className="text-slate-500 text-xs">{r.customer_phone}</p>}
                      </div>
                    ) : <span className="text-slate-500 text-xs">Walk-in</span>}
                  </td>
                  <td className="px-3 py-2 text-xs whitespace-nowrap">
                    {r.agent_code ? (
                      <div>
                        <p className="font-mono text-emerald-300">{r.agent_code}</p>
                        <p className="text-slate-500">{r.agent_name || '-'}</p>
                      </div>
                    ) : <span className="text-slate-600">-</span>}
                  </td>
                  <td className="px-3 py-2 text-slate-300 text-xs whitespace-nowrap">{r.payment_methods || '-'}</td>
                  <td className="px-3 py-2 text-right text-slate-300 whitespace-nowrap">{fmt(r.subtotal)}</td>
                  <td className="px-3 py-2 text-right text-orange-400 whitespace-nowrap">{r.discount_amount > 0 ? `-${fmt(r.discount_amount)}` : '-'}</td>
                  <td className="px-3 py-2 text-right text-slate-400 whitespace-nowrap">{r.tax_amount > 0 ? fmt(r.tax_amount) : '-'}</td>
                  <td className="px-3 py-2 text-right font-semibold text-slate-100 whitespace-nowrap">{fmt(r.total_amount)}</td>
                  <td className="px-3 py-2 text-right text-green-400 whitespace-nowrap">{fmt(r.paid_amount)}</td>
                  <td className={`px-3 py-2 text-right whitespace-nowrap font-medium ${r.due_amount > 0 ? 'text-yellow-400' : 'text-slate-500'}`}>{r.due_amount > 0 ? fmt(r.due_amount) : '-'}</td>
                  <td className="px-3 py-2 text-right text-emerald-300 whitespace-nowrap">
                    {r.agent_commission_amount ? fmt(r.agent_commission_amount) : '-'}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[r.status] || 'bg-slate-500/10 text-slate-400'}`}>
                      {r.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => openDetail(r.id)}
                        className="flex items-center gap-1 px-2 py-1 rounded bg-surface-600 hover:bg-surface-500 text-slate-300 text-xs"
                      >
                        <Eye className="w-3 h-3" /> View
                      </button>
                      {r.status === 'completed' && (
                        <button
                          onClick={() => quickReprint(r.id)}
                          disabled={rowPrintingId === r.id}
                          title="Reprint this bill"
                          className="flex items-center gap-1 px-2 py-1 rounded bg-surface-600 hover:bg-surface-500 text-slate-300 text-xs disabled:opacity-50"
                        >
                          <Printer className="w-3 h-3" /> {rowPrintingId === r.id ? '…' : 'Print'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="px-6 py-3 border-t border-surface-700 flex items-center justify-between text-sm">
          <span className="text-slate-400">
            Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total.toLocaleString()}
          </span>
          <div className="flex items-center gap-2">
            <button onClick={() => setPage(p => p - 1)} disabled={page === 0}
              className="p-1.5 rounded hover:bg-surface-700 disabled:opacity-30 text-slate-300">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-slate-300 min-w-[80px] text-center">Page {page + 1} / {totalPages}</span>
            <button onClick={() => setPage(p => p + 1)} disabled={page >= totalPages - 1}
              className="p-1.5 rounded hover:bg-surface-700 disabled:opacity-30 text-slate-300">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {(detail || detailLoading) && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={e => e.target === e.currentTarget && setDetail(null)}>
          <div className="bg-surface-800 rounded-xl border border-surface-600 w-full max-w-3xl max-h-[90vh] flex flex-col shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-surface-700">
              <div>
                <h2 className="text-lg font-semibold text-slate-100">
                  {detailLoading ? 'Loading…' : detail?.invoice_number}
                </h2>
                {detail && (
                  <p className="text-xs text-slate-400 mt-0.5">{fmtDate(detail.created_at)} · {detail.branch_name} · {detail.cashier_name}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {detail && (
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${STATUS_COLORS[detail.status] || ''}`}>{detail.status}</span>
                )}
                {detail && (
                  <button onClick={reprintInvoice} disabled={reprinting}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-600 hover:bg-surface-500 text-slate-200 text-xs font-medium disabled:opacity-50">
                    <Printer className="w-3.5 h-3.5" /> {reprinting ? 'Printing…' : 'Reprint'}
                  </button>
                )}
                <button onClick={() => setDetail(null)} className="p-1.5 rounded-lg hover:bg-surface-700 text-slate-400 hover:text-slate-200">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {detailLoading ? (
              <div className="flex items-center justify-center h-48 text-slate-400">
                <RefreshCw className="w-5 h-5 animate-spin mr-2" /> Loading…
              </div>
            ) : detail ? (
              <div className="overflow-y-auto flex-1 px-6 py-4 space-y-5">
                {/* Customer + Payment Summary */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                  <div className="bg-surface-700/50 rounded-lg p-3">
                    <p className="text-xs text-slate-400 mb-1">Customer</p>
                    <p className="text-slate-200 font-medium">{detail.customer_name || 'Walk-in Customer'}</p>
                    {detail.customer_phone && <p className="text-slate-400 text-xs mt-0.5">{detail.customer_phone}</p>}
                  </div>
                  <div className="bg-surface-700/50 rounded-lg p-3">
                    <p className="text-xs text-slate-400 mb-1">Agent Commission</p>
                    {detail.agent_code ? (
                      <>
                        <p className="text-emerald-300 font-mono text-xs">{detail.agent_code}</p>
                        <p className="text-slate-200 text-sm">{detail.agent_name || '-'}</p>
                        <p className="text-emerald-300 text-xs mt-1">
                          {fmt(detail.agent_commission_pct || 0)}% - Rs.{fmt(detail.agent_commission_amount || 0)}
                        </p>
                      </>
                    ) : (
                      <p className="text-slate-500 text-xs">No agent recorded</p>
                    )}
                  </div>
                  <div className="bg-surface-700/50 rounded-lg p-3">
                    <p className="text-xs text-slate-400 mb-1">Payments</p>
                    <div className="space-y-1">
                      {detail.payments.map(p => (
                        <div key={p.id} className="flex justify-between text-xs">
                          <span className="text-slate-300">{p.method}{p.reference ? ` (${p.reference})` : ''}</span>
                          <span className="text-green-400 font-medium">{fmt(p.amount)}</span>
                        </div>
                      ))}
                      {detail.payments.length === 0 && <p className="text-slate-500 text-xs">No payment records</p>}
                    </div>
                  </div>
                </div>

                {/* Items Table */}
                <div>
                  <p className="text-xs font-medium text-slate-400 mb-2">Items ({detail.items.length})</p>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-surface-600">
                        {['Product','SKU','Qty','Unit Price','Discount','Tax','Total', ''].map(h => (
                          <th key={h} className="py-1 pr-3 text-left text-slate-500 font-medium">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-surface-700/50">
                      {detail.items.map(item => (
                        <tr key={item.id}>
                          <td className="py-1.5 pr-3 text-slate-200">{item.product_name}</td>
                          <td className="py-1.5 pr-3 text-slate-400 font-mono">{item.sku || '-'}</td>
                          <td className="py-1.5 pr-3 text-slate-300">{item.quantity} {item.unit || ''}</td>
                          <td className="py-1.5 pr-3 text-slate-300">{fmt(item.unit_price)}</td>
                          <td className="py-1.5 pr-3 text-orange-400">{Number(item.discount ?? item.discount_amount ?? 0) > 0 ? `-${fmt(item.discount ?? item.discount_amount)}` : '-'}</td>
                          <td className="py-1.5 pr-3 text-slate-400">{Number(item.tax ?? item.tax_amount ?? 0) > 0 ? fmt(item.tax ?? item.tax_amount) : '-'}</td>
                          <td className="py-1.5 pr-3 text-slate-100 font-medium">{fmt(item.total ?? item.line_total)}</td>
                          <td className="py-1.5 pr-3">
                            {detail.status === 'completed' && (
                              <InvoiceItemEditCell
                                invoiceId={detail.id}
                                item={item}
                                isAdmin={isAdmin}
                                onDone={() => openDetail(detail.id)}
                              />
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Totals */}
                <div className="border-t border-surface-600 pt-3 space-y-1.5 text-sm">
                  {[
                    { label: 'Subtotal', value: detail.subtotal, cls: 'text-slate-300' },
                    { label: 'Discount', value: -detail.discount_amount, cls: 'text-orange-400' },
                    { label: 'Tax', value: detail.tax_amount, cls: 'text-slate-400' },
                    { label: 'Total', value: detail.total_amount, cls: 'text-slate-100 font-bold text-base' },
                    { label: 'Paid', value: detail.paid_amount, cls: 'text-green-400' },
                    { label: 'Balance Due', value: detail.due_amount, cls: detail.due_amount > 0 ? 'text-yellow-400 font-semibold' : 'text-slate-500' },
                  ].map(t => t.value !== 0 || t.label === 'Balance Due' ? (
                    <div key={t.label} className="flex justify-between">
                      <span className="text-slate-400 text-xs">{t.label}</span>
                      <span className={t.cls}>{fmt(Math.abs(t.value))}{t.value < 0 ? ' off' : ''}</span>
                    </div>
                  ) : null)}
                </div>

                {detail.notes && (
                  <div className="bg-surface-700/40 rounded-lg p-3">
                    <p className="text-xs text-slate-400 mb-1">Notes</p>
                    <p className="text-sm text-slate-300">{detail.notes}</p>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

// Correct a single line item's quantity/price on a completed invoice.
// Admins edit directly; everyone else must request approval first (the
// request unlocks a one-time, 48h edit window for that exact line item).
function InvoiceItemEditCell({ invoiceId, item, isAdmin, onDone }: {
  invoiceId: string
  item: { id: string; quantity: number; unit_price: number }
  isAdmin: boolean
  onDone: () => void
}) {
  const [open, setOpen] = useState(false)
  const [qty, setQty] = useState(item.quantity)
  const [price, setPrice] = useState(item.unit_price)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [unlock, setUnlock] = useState<{ unlocked: boolean; pending: boolean; request_id: string | null } | null>(null)

  const checkUnlock = async () => {
    if (isAdmin) return
    try {
      const res = await window.api.editRequests.checkUnlocked('invoices', invoiceId)
      if (res.success) setUnlock(res.data)
      else toast.error(res.error || 'Failed to check edit-unlock status')
    } catch (e: any) {
      toast.error(e?.message || 'Failed to check edit-unlock status')
    }
  }

  const openEditor = async () => {
    await checkUnlock()
    setOpen(true)
  }

  const save = async () => {
    setSaving(true)
    try {
      const res = await window.api.invoices.applyEdit(invoiceId, {
        item_id: item.id, new_quantity: qty, new_unit_price: price,
        edit_request_id: unlock?.request_id || undefined,
      })
      if (!res.success) { toast.error(res.error || 'Correction failed'); return }
      setOpen(false)
      setUnlock(null)
      toast.success('Invoice item corrected')
      onDone()
    } catch (e: any) {
      toast.error(e?.message || 'Correction failed')
    } finally {
      setSaving(false)
    }
  }

  const requestEdit = async () => {
    if (!reason.trim()) { toast.error('Enter a reason for the request'); return }
    setSaving(true)
    try {
      const res = await window.api.editRequests.create({
        target_table: 'invoices', target_record_id: invoiceId, reason,
        requested_changes: { item_id: item.id, new_quantity: qty, new_unit_price: price },
      })
      if (!res.success) { toast.error(res.error || 'Could not submit request'); return }
      toast.success('Edit request submitted — waiting for admin approval')
      await checkUnlock()
    } catch (e: any) {
      toast.error(e?.message || 'Could not submit request')
    } finally {
      setSaving(false)
    }
  }

  if (!open) {
    return <button onClick={openEditor} className="btn-ghost btn-sm p-1" title="Correct this line item"><Pencil size={12} /></button>
  }

  const canEditDirectly = isAdmin || unlock?.unlocked

  if (!canEditDirectly && unlock?.pending) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-slate-400">
        <Clock size={12} /> Pending
        <button onClick={() => setOpen(false)} className="btn-ghost btn-sm p-1"><X size={12} /></button>
      </div>
    )
  }

  if (!canEditDirectly) {
    return (
      <div className="flex items-center gap-1">
        <input value={reason} onChange={e => setReason(e.target.value)} placeholder="reason" className="input py-1 text-xs w-24" />
        <button onClick={requestEdit} disabled={saving} className="btn-secondary btn-sm gap-1 px-2"><Lock size={11} /> Request</button>
        <button onClick={() => setOpen(false)} className="btn-ghost btn-sm p-1"><X size={12} /></button>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-1">
      <NumberInput value={qty} onChange={e => setQty(parseFloat(e.target.value) || 0)} className="input py-1 text-xs w-14" />
      <NumberInput value={price} onChange={e => setPrice(parseFloat(e.target.value) || 0)} className="input py-1 text-xs w-16" />
      <button onClick={save} disabled={saving} className="btn-success btn-sm px-2">OK</button>
      <button onClick={() => setOpen(false)} className="btn-ghost btn-sm p-1"><X size={12} /></button>
    </div>
  )
}
