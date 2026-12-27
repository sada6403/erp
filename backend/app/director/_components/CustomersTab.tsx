'use client'

import { useState, type CSSProperties } from 'react'
import styles from '../director.module.css'
import { StatusBadge, actionButtonStyle, primaryButtonStyle } from './StatusBadge'
import {
  formatDateTime,
  formatLkr,
  type CustomerCredentialsResult,
  type CustomerDetailData,
  type CustomerSegment,
  type CustomerStatementData,
  type CustomersMonitorData,
} from './types'

const SEGMENTS: CustomerSegment[] = [
  'All',
  'VIP',
  'Regular',
  'New',
  'Inactive',
  'Overdue',
  'SmartBuy Winners',
  'Never Purchased',
]

export interface CustomersTabProps {
  data: CustomersMonitorData | null
  loading?: boolean
  error?: string
  search?: string
  segment?: string
  page?: number
  onSearchChange?: (q: string) => void
  onSegmentChange?: (segment: string) => void
  onPageChange?: (page: number) => void
  onSelectCustomer?: (customerId: string | number) => Promise<CustomerDetailData | null> | void
  selectedCustomer?: CustomerDetailData | null
  onCloseCustomer?: () => void
  detailLoading?: boolean
  onToggleCustomerStatus?: (
    customerId: string | number,
    nextActive: boolean,
    reason: string
  ) => Promise<void> | void
  onCreateCustomerCredentials?: (
    customerId: string | number
  ) => Promise<CustomerCredentialsResult | null | void>
  statementData?: CustomerStatementData | null
  statementLoading?: boolean
  onLoadCustomerStatement?: (
    customerId: string | number
  ) => Promise<CustomerStatementData | null> | void
  onExportCustomerStatement?: (
    customerId: string | number,
    format: 'pdf' | 'xlsx'
  ) => Promise<void> | void
}

const pillStyle = (active: boolean): CSSProperties => ({
  border: active ? '1px solid rgba(59, 130, 246, 0.5)' : '1px solid var(--border-subtle)',
  background: active ? 'rgba(37, 99, 235, 0.22)' : 'rgba(255, 255, 255, 0.04)',
  color: active ? 'var(--cyan-400)' : 'var(--text-secondary)',
  padding: '7px 14px',
  borderRadius: '9999px',
  fontSize: 12,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
})

export function CustomersTab({
  data,
  loading = false,
  error,
  search,
  segment,
  page,
  onSearchChange,
  onSegmentChange,
  onPageChange,
  onSelectCustomer,
  selectedCustomer,
  onCloseCustomer,
  detailLoading = false,
  onToggleCustomerStatus,
  onCreateCustomerCredentials,
  statementData,
  statementLoading = false,
  onLoadCustomerStatement,
  onExportCustomerStatement,
}: CustomersTabProps) {
  const [localSearch, setLocalSearch] = useState('')
  const [localSegment, setLocalSegment] = useState<string>('All')
  const [localDetail, setLocalDetail] = useState<CustomerDetailData | null>(null)
  const [localDetailLoading, setLocalDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [drawerTab, setDrawerTab] = useState<
    'orders' | 'smartbuy' | 'payments' | 'visits' | 'statement'
  >('orders')

  // Status toggle modal state
  const [statusModalOpen, setStatusModalOpen] = useState(false)
  const [statusReason, setStatusReason] = useState('')
  const [statusSubmitting, setStatusSubmitting] = useState(false)
  const [statusError, setStatusError] = useState('')

  // App credentials modal state
  const [credModalOpen, setCredModalOpen] = useState(false)
  const [credSubmitting, setCredSubmitting] = useState(false)
  const [credError, setCredError] = useState('')
  const [credResult, setCredResult] = useState<CustomerCredentialsResult | null>(null)
  const [credCopied, setCredCopied] = useState(false)

  // Statement state
  const [localStatement, setLocalStatement] = useState<CustomerStatementData | null>(null)
  const [localStatementLoading, setLocalStatementLoading] = useState(false)
  const [statementError, setStatementError] = useState('')
  const [exportingFormat, setExportingFormat] = useState<'pdf' | 'xlsx' | null>(null)

  const activeSearch = search !== undefined ? search : localSearch
  const activeSegment = segment !== undefined ? segment : localSegment
  const activeDetail = selectedCustomer !== undefined ? selectedCustomer : localDetail
  const isDetailLoading = detailLoading || localDetailLoading
  const activeStatement =
    statementData !== undefined
      ? statementData
      : (localStatement ?? activeDetail?.statement ?? null)
  const isStatementLoading = statementLoading || localStatementLoading

  const handleSearch = (val: string) => {
    setLocalSearch(val)
    onSearchChange?.(val)
  }

  const handleSegment = (seg: string) => {
    setLocalSegment(seg)
    onSegmentChange?.(seg)
  }

  const openCustomer = async (customerId: string | number) => {
    setDetailError('')
    setDrawerTab('orders')
    setLocalStatement(null)
    setStatementError('')
    if (onSelectCustomer) {
      const res = await onSelectCustomer(customerId)
      if (res && selectedCustomer === undefined) {
        setLocalDetail(res)
      }
      return
    }
    setLocalDetailLoading(true)
    try {
      const response = await fetch(
        `/api/management/customers?customerId=${encodeURIComponent(String(customerId))}`,
        { credentials: 'same-origin', cache: 'no-store' }
      )
      const json = await response.json()
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Could not load customer 360 profile')
      }
      setLocalDetail(json.data)
    } catch (err) {
      setDetailError((err as Error).message)
    } finally {
      setLocalDetailLoading(false)
    }
  }

  const closeDrawer = () => {
    setLocalDetail(null)
    setDetailError('')
    setLocalStatement(null)
    setStatementError('')
    setStatusModalOpen(false)
    setCredModalOpen(false)
    onCloseCustomer?.()
  }

  const handleOpenStatusModal = () => {
    setStatusReason('')
    setStatusError('')
    setStatusModalOpen(true)
  }

  const handleConfirmStatusToggle = async () => {
    if (!activeDetail || !onToggleCustomerStatus) return
    const isCurrentlyActive =
      activeDetail.customer.isActive !== false && activeDetail.customer.isActive !== 0
    const nextActive = !isCurrentlyActive
    if (!nextActive && !statusReason.trim()) {
      setStatusError('Please provide a reason for deactivating this customer.')
      return
    }
    setStatusSubmitting(true)
    setStatusError('')
    try {
      await onToggleCustomerStatus(activeDetail.customer.id, nextActive, statusReason.trim())
      if (localDetail && selectedCustomer === undefined) {
        setLocalDetail({
          ...localDetail,
          customer: { ...localDetail.customer, isActive: nextActive },
        })
      }
      setStatusModalOpen(false)
    } catch (err) {
      setStatusError((err as Error).message || 'Failed to update customer status')
    } finally {
      setStatusSubmitting(false)
    }
  }

  const handleOpenCredentialsModal = async () => {
    if (!activeDetail || !onCreateCustomerCredentials) return
    setCredModalOpen(true)
    setCredError('')
    setCredResult(null)
    setCredCopied(false)
    setCredSubmitting(true)
    try {
      const res = await onCreateCustomerCredentials(activeDetail.customer.id)
      setCredResult(
        res || {
          message: 'App login credentials created / resent successfully.',
        }
      )
    } catch (err) {
      setCredError((err as Error).message || 'Failed to create or resend app login')
    } finally {
      setCredSubmitting(false)
    }
  }

  const handleSelectStatementTab = async () => {
    setDrawerTab('statement')
    if (!activeDetail) return
    setStatementError('')
    if (onLoadCustomerStatement) {
      try {
        const res = await onLoadCustomerStatement(activeDetail.customer.id)
        if (res && statementData === undefined) {
          setLocalStatement(res)
        }
      } catch (err) {
        setStatementError((err as Error).message || 'Could not load customer statement')
      }
      return
    }
    if (activeDetail.statement || localStatement) return
    setLocalStatementLoading(true)
    try {
      const response = await fetch(
        `/api/management/customers?customerId=${encodeURIComponent(String(activeDetail.customer.id))}&include=statement`,
        { credentials: 'same-origin', cache: 'no-store' }
      )
      const json = await response.json()
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Could not load customer statement')
      }
      if (json.data?.statement) {
        setLocalStatement(json.data.statement)
      }
    } catch (err) {
      setStatementError((err as Error).message || 'Could not load customer statement')
    } finally {
      setLocalStatementLoading(false)
    }
  }

  const handleExportStatement = async (format: 'pdf' | 'xlsx') => {
    if (!activeDetail) return
    setStatementError('')
    setExportingFormat(format)
    try {
      if (onExportCustomerStatement) {
        await onExportCustomerStatement(activeDetail.customer.id, format)
        return
      }
      const params = new URLSearchParams({
        report: 'customer_statement',
        customerId: String(activeDetail.customer.id),
        format,
      })
      const res = await fetch(`/api/management/export?${params.toString()}`, {
        credentials: 'same-origin',
      })
      if (!res.ok) {
        let msg = `Export failed (${res.status})`
        try {
          const json = await res.json()
          if (json?.error) msg = json.error
        } catch {
          // ignore
        }
        throw new Error(msg)
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `customer-statement-${activeDetail.customer.id}.${format}`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
    } catch (err) {
      setStatementError((err as Error).message || `Failed to export ${format.toUpperCase()}`)
    } finally {
      setExportingFormat(null)
    }
  }

  if (error) {
    return (
      <p role="alert" className={styles.error}>
        {error}
      </p>
    )
  }

  if (loading && !data) {
    return <div className={styles.empty}>Loading customer intelligence &amp; segments…</div>
  }

  const segmentsMap = data?.segments || {}
  const rawCustomers = data?.customers || []
  const needle = activeSearch.trim().toLowerCase()

  const filteredCustomers = rawCustomers.filter((c) => {
    if (
      activeSegment &&
      activeSegment !== 'All' &&
      c.segment &&
      c.segment.toLowerCase() !== activeSegment.toLowerCase() &&
      onSegmentChange === undefined
    ) {
      return false
    }
    if (!needle || onSearchChange !== undefined) return true
    return (
      c.name.toLowerCase().includes(needle) ||
      String(c.phone || '').toLowerCase().includes(needle) ||
      String(c.branch_name || '').toLowerCase().includes(needle) ||
      String(c.registered_by || '').toLowerCase().includes(needle)
    )
  })

  const currentPage = page ?? data?.page ?? 1
  const pageSize = data?.pageSize ?? 25
  const totalCount = data?.total ?? filteredCustomers.length
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))

  return (
    <>
      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Customer Segmentation</h2>
          <span className={styles.muted}>{totalCount} total customers in scope</span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 18 }}>
          {SEGMENTS.map((seg) => {
            const count =
              seg === 'All'
                ? totalCount
                : (segmentsMap[seg] ?? segmentsMap[seg.toLowerCase()] ?? 0)
            const isActive = activeSegment === seg
            return (
              <button
                key={seg}
                type="button"
                style={pillStyle(isActive)}
                onClick={() => handleSegment(seg)}
              >
                <span>{seg}</span>
                <span
                  style={{
                    fontSize: 11,
                    opacity: 0.85,
                    background: 'rgba(0,0,0,0.25)',
                    padding: '1px 7px',
                    borderRadius: 9999,
                  }}
                >
                  {count}
                </span>
              </button>
            )
          })}
        </div>

        <div
          style={{
            display: 'flex',
            gap: 12,
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <input
            type="search"
            aria-label="Search customers"
            placeholder="Search by customer name, phone, branch, or staff…"
            value={activeSearch}
            onChange={(e) => handleSearch(e.target.value)}
            style={{
              flex: '1 1 280px',
              maxWidth: 460,
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-deep)',
              padding: '10px 14px',
              color: 'var(--text-primary)',
              fontSize: 13,
              borderRadius: 'var(--radius-sm)',
            }}
          />
          <span className={styles.muted}>Click any customer row to open 360° profile</span>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Customer Directory</h2>
          <span className={styles.muted}>
            Page {currentPage} of {totalPages}
          </span>
        </div>

        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Branch / Registered By</th>
                <th>Segment</th>
                <th>App Status</th>
                <th>Orders</th>
                <th>Net Sales</th>
                <th>COGS</th>
                <th>Gross Profit</th>
                <th>Margin %</th>
                <th>Active SmartBuy</th>
                <th>Overdue</th>
                <th>Last Order</th>
              </tr>
            </thead>
            <tbody>
              {filteredCustomers.map((c) => {
                const isInactive = c.isActive === false || c.isActive === 0
                const appStatusLabel = c.appUserStatus || c.app_status || 'not registered'
                return (
                  <tr
                    key={c.id}
                    onClick={() => openCustomer(c.id)}
                    style={{ cursor: 'pointer', opacity: isInactive ? 0.72 : 1 }}
                    title="Click to view Customer 360°"
                  >
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                          {c.name}
                        </span>
                        {isInactive && <StatusBadge label="Inactive" tone="danger" />}
                      </div>
                      {c.phone && (
                        <div className={styles.muted} style={{ fontSize: 11 }}>
                          {c.phone}
                        </div>
                      )}
                    </td>
                    <td>
                      <div>{c.branch_name || 'Unassigned'}</div>
                      {c.registered_by && (
                        <div className={styles.muted} style={{ fontSize: 11 }}>
                          By: {c.registered_by}
                        </div>
                      )}
                    </td>
                    <td>
                      <StatusBadge label={c.segment || 'Regular'} />
                    </td>
                    <td>
                      <StatusBadge label={appStatusLabel} />
                    </td>
                    <td>{c.order_count}</td>
                    <td>{formatLkr(c.netSales ?? c.total_spent)}</td>
                    <td>
                      {c.cogs != null ? formatLkr(c.cogs) : '—'}
                      {Number(c.unknownCost || 0) > 0 && (
                        <span
                          title="Some items have unknown cost"
                          style={{ color: '#FBBF24', marginLeft: 4, fontSize: 11 }}
                        >
                          *
                        </span>
                      )}
                    </td>
                    <td>{c.grossProfit != null ? formatLkr(c.grossProfit) : '—'}</td>
                    <td>{c.marginPct != null ? `${Number(c.marginPct).toFixed(1)}%` : '—'}</td>
                    <td>{c.active_smartbuy_count}</td>
                    <td>
                      {c.overdue_count > 0 ? (
                        <StatusBadge label={`${c.overdue_count} overdue`} tone="danger" />
                      ) : (
                        <span className={styles.muted}>0</span>
                      )}
                    </td>
                    <td>{formatDateTime(c.last_order_at || c.created_at)}</td>
                  </tr>
                )
              })}
              {!filteredCustomers.length && (
                <tr>
                  <td colSpan={12} className={styles.muted}>
                    No customers match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {onPageChange && totalPages > 1 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 10,
              marginTop: 18,
              alignItems: 'center',
            }}
          >
            <button
              type="button"
              style={actionButtonStyle}
              disabled={currentPage <= 1 || loading}
              onClick={() => onPageChange(currentPage - 1)}
            >
              Previous
            </button>
            <span className={styles.muted}>
              {currentPage} / {totalPages}
            </span>
            <button
              type="button"
              style={actionButtonStyle}
              disabled={currentPage >= totalPages || loading}
              onClick={() => onPageChange(currentPage + 1)}
            >
              Next
            </button>
          </div>
        )}
      </section>

      {(activeDetail || isDetailLoading || detailError) && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Customer 360 profile"
          onClick={closeDrawer}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: 'rgba(6, 11, 26, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            justifyContent: 'flex-end',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(760px, 100vw)',
              height: '100vh',
              overflowY: 'auto',
              background: 'var(--bg-deep)',
              borderLeft: '1px solid var(--border-strong)',
              padding: '28px 28px 40px',
              boxShadow: '-12px 0 40px rgba(0, 0, 0, 0.5)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 16,
                marginBottom: 20,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div className={styles.eyebrow}>CUSTOMER 360° VIEW</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <h2 style={{ color: 'var(--text-primary)', margin: '6px 0 4px', fontSize: 22 }}>
                    {activeDetail?.customer.name || 'Loading customer…'}
                  </h2>
                  {activeDetail && (
                    <StatusBadge
                      label={
                        activeDetail.customer.isActive === false ||
                        activeDetail.customer.isActive === 0
                          ? 'Inactive'
                          : 'Active'
                      }
                      tone={
                        activeDetail.customer.isActive === false ||
                        activeDetail.customer.isActive === 0
                          ? 'danger'
                          : 'success'
                      }
                    />
                  )}
                </div>
                <p className={styles.muted} style={{ margin: 0 }}>
                  {activeDetail?.customer.phone || '—'} ·{' '}
                  {activeDetail?.customer.branch_name || 'Unassigned Branch'} · App:{' '}
                  {activeDetail?.customer.appUserStatus ||
                    activeDetail?.customer.app_status ||
                    'not registered'}
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {activeDetail && (
                  <>
                    <button
                      type="button"
                      style={primaryButtonStyle}
                      disabled={!onCreateCustomerCredentials}
                      title={
                        onCreateCustomerCredentials
                          ? 'Create or resend mobile app login credentials'
                          : 'Credentials handler not wired'
                      }
                      onClick={handleOpenCredentialsModal}
                    >
                      Create / Resend App Login
                    </button>
                    <button
                      type="button"
                      style={actionButtonStyle}
                      disabled={!onToggleCustomerStatus}
                      title={
                        onToggleCustomerStatus
                          ? 'Activate or deactivate customer account'
                          : 'Status toggle handler not wired'
                      }
                      onClick={handleOpenStatusModal}
                    >
                      {activeDetail.customer.isActive === false ||
                      activeDetail.customer.isActive === 0
                        ? 'Activate Customer'
                        : 'Deactivate Customer'}
                    </button>
                  </>
                )}
                <button type="button" style={actionButtonStyle} onClick={closeDrawer}>
                  Close
                </button>
              </div>
            </div>

            {detailError && (
              <p role="alert" className={styles.error}>
                {detailError}
              </p>
            )}

            {isDetailLoading && !activeDetail && (
              <div className={styles.empty}>Loading customer 360° records…</div>
            )}

            {activeDetail && (
              <>
                <section
                  className={styles.metrics}
                  style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
                >
                  <article>
                    <h2>Net Sales</h2>
                    <strong>
                      {formatLkr(
                        activeDetail.customer.netSales ?? activeDetail.customer.total_spent
                      )}
                    </strong>
                    <span className={styles.muted} style={{ fontSize: 11 }}>
                      {activeDetail.customer.order_count} orders · Spent{' '}
                      {formatLkr(activeDetail.customer.total_spent)}
                    </span>
                  </article>
                  <article>
                    <h2>COGS</h2>
                    <strong>
                      {activeDetail.customer.cogs != null
                        ? formatLkr(activeDetail.customer.cogs)
                        : '—'}
                    </strong>
                    <span className={styles.muted} style={{ fontSize: 11 }}>
                      {Number(activeDetail.customer.unknownCost || 0) > 0
                        ? `${activeDetail.customer.unknownCost} unknown cost`
                        : 'Costed from batches'}
                    </span>
                  </article>
                  <article>
                    <h2>Gross Profit</h2>
                    <strong>
                      {activeDetail.customer.grossProfit != null
                        ? formatLkr(activeDetail.customer.grossProfit)
                        : '—'}
                    </strong>
                    <span className={styles.muted} style={{ fontSize: 11 }}>
                      Margin:{' '}
                      {activeDetail.customer.marginPct != null
                        ? `${Number(activeDetail.customer.marginPct).toFixed(1)}%`
                        : '—'}
                    </span>
                  </article>
                  <article>
                    <h2>SmartBuy Schemes</h2>
                    <strong>{activeDetail.smartBuyMemberships.length}</strong>
                    <span className={styles.muted} style={{ fontSize: 11 }}>
                      {activeDetail.customer.active_smartbuy_count} active
                    </span>
                  </article>
                  <article>
                    <h2>Field Visits</h2>
                    <strong>{activeDetail.fieldVisits.length}</strong>
                    <span className={styles.muted} style={{ fontSize: 11 }}>
                      {activeDetail.customer.overdue_count} overdue items
                    </span>
                  </article>
                </section>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
                  {(
                    [
                      ['orders', `Orders (${activeDetail.orders.length})`],
                      ['smartbuy', `SmartBuy (${activeDetail.smartBuyMemberships.length})`],
                      ['payments', `Payments (${activeDetail.payments.length})`],
                      ['visits', `Field Visits (${activeDetail.fieldVisits.length})`],
                      ['statement', 'Statement'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      style={drawerTab === key ? primaryButtonStyle : actionButtonStyle}
                      onClick={() =>
                        key === 'statement' ? handleSelectStatementTab() : setDrawerTab(key)
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {drawerTab === 'orders' && (
                  <div className={styles.panel}>
                    <div className={styles.tableWrap}>
                      <table>
                        <thead>
                          <tr>
                            <th>Order #</th>
                            <th>Status</th>
                            <th>Payment</th>
                            <th>Amount</th>
                            <th>Date</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeDetail.orders.map((o) => (
                            <tr key={o.id}>
                              <td>{o.order_no || `#${o.id}`}</td>
                              <td>
                                <StatusBadge label={o.status} />
                              </td>
                              <td>
                                <StatusBadge label={o.payment_status || 'pending'} />
                              </td>
                              <td>{formatLkr(o.total_amount)}</td>
                              <td>{formatDateTime(o.created_at)}</td>
                            </tr>
                          ))}
                          {!activeDetail.orders.length && (
                            <tr>
                              <td colSpan={5} className={styles.muted}>
                                No orders for this customer.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drawerTab === 'smartbuy' && (
                  <div className={styles.panel}>
                    <div className={styles.tableWrap}>
                      <table>
                        <thead>
                          <tr>
                            <th>Scheme</th>
                            <th>Status</th>
                            <th>Paid</th>
                            <th>Pending</th>
                            <th>Winner</th>
                            <th>Shopping Credit</th>
                            <th>Redeemed</th>
                            <th>Remaining Balance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeDetail.smartBuyMemberships.map((m) => (
                            <tr key={m.id}>
                              <td>{m.scheme_name}</td>
                              <td>
                                <StatusBadge label={m.status} />
                              </td>
                              <td>{formatLkr(m.paid_amount)}</td>
                              <td>{formatLkr(m.pending_amount)}</td>
                              <td>
                                {m.is_winner ? (
                                  <StatusBadge label={m.redemption_type || 'Winner'} tone="success" />
                                ) : (
                                  <span className={styles.muted}>—</span>
                                )}
                              </td>
                              <td>
                                {m.entitlementValue != null ? formatLkr(m.entitlementValue) : '—'}
                              </td>
                              <td>{m.redeemedValue != null ? formatLkr(m.redeemedValue) : '—'}</td>
                              <td>
                                {m.remainingBalance != null ? formatLkr(m.remainingBalance) : '—'}
                              </td>
                            </tr>
                          ))}
                          {!activeDetail.smartBuyMemberships.length && (
                            <tr>
                              <td colSpan={8} className={styles.muted}>
                                No SmartBuy memberships.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drawerTab === 'payments' && (
                  <div className={styles.panel}>
                    <div className={styles.tableWrap}>
                      <table>
                        <thead>
                          <tr>
                            <th>Reference</th>
                            <th>Method</th>
                            <th>Status</th>
                            <th>Amount</th>
                            <th>Date</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeDetail.payments.map((p) => (
                            <tr key={p.id}>
                              <td>{p.reference || `#${p.id}`}</td>
                              <td>{p.method || '—'}</td>
                              <td>
                                <StatusBadge label={p.status || 'completed'} />
                              </td>
                              <td>{formatLkr(p.amount)}</td>
                              <td>{formatDateTime(p.paid_at || p.created_at)}</td>
                            </tr>
                          ))}
                          {!activeDetail.payments.length && (
                            <tr>
                              <td colSpan={5} className={styles.muted}>
                                No payment records.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drawerTab === 'visits' && (
                  <div className={styles.panel}>
                    <div className={styles.tableWrap}>
                      <table>
                        <thead>
                          <tr>
                            <th>Staff / Agent</th>
                            <th>Purpose</th>
                            <th>Outcome</th>
                            <th>Date</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeDetail.fieldVisits.map((v) => (
                            <tr key={v.id}>
                              <td>{v.staff_name || v.agent_name || 'Agent'}</td>
                              <td>{v.visit_type || v.purpose || 'Visit'}</td>
                              <td>{v.outcome || v.notes || '—'}</td>
                              <td>{formatDateTime(v.visited_at || v.created_at)}</td>
                            </tr>
                          ))}
                          {!activeDetail.fieldVisits.length && (
                            <tr>
                              <td colSpan={4} className={styles.muted}>
                                No field visits recorded.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {drawerTab === 'statement' && (
                  <div className={styles.panel}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        flexWrap: 'wrap',
                        marginBottom: 16,
                      }}
                    >
                      <div>
                        <h3 style={{ margin: 0, fontSize: 16, color: 'var(--text-primary)' }}>
                          Customer Account Statement
                        </h3>
                        <span className={styles.muted} style={{ fontSize: 12 }}>
                          Chronological ledger with running balance
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          style={primaryButtonStyle}
                          onClick={() => window.print()}
                        >
                          Print Statement
                        </button>
                        <button
                          type="button"
                          style={actionButtonStyle}
                          disabled={exportingFormat !== null}
                          onClick={() => handleExportStatement('pdf')}
                        >
                          {exportingFormat === 'pdf' ? 'Exporting PDF…' : 'Export PDF'}
                        </button>
                        <button
                          type="button"
                          style={actionButtonStyle}
                          disabled={exportingFormat !== null}
                          onClick={() => handleExportStatement('xlsx')}
                        >
                          {exportingFormat === 'xlsx' ? 'Exporting Excel…' : 'Export Excel'}
                        </button>
                      </div>
                    </div>

                    {statementError && (
                      <p role="alert" className={styles.error}>
                        {statementError}
                      </p>
                    )}

                    {isStatementLoading && !activeStatement && (
                      <div className={styles.empty}>Loading customer statement…</div>
                    )}

                    {activeStatement && (
                      <>
                        <div className={styles.summaryLine} style={{ marginBottom: 14 }}>
                          <span>
                            Opening: <b>{formatLkr(activeStatement.openingBalance ?? 0)}</b>
                          </span>
                          <span>
                            Total Debits: <b>{formatLkr(activeStatement.totals.totalDebits)}</b>
                          </span>
                          <span>
                            Total Credits: <b>{formatLkr(activeStatement.totals.totalCredits)}</b>
                          </span>
                          <span>
                            Closing Balance:{' '}
                            <b>{formatLkr(activeStatement.totals.closingBalance)}</b>
                          </span>
                        </div>

                        <div className={styles.tableWrap}>
                          <table>
                            <thead>
                              <tr>
                                <th>Date</th>
                                <th>Type</th>
                                <th>Reference</th>
                                <th>Description</th>
                                <th>Debit</th>
                                <th>Credit</th>
                                <th>Running Balance</th>
                              </tr>
                            </thead>
                            <tbody>
                              {activeStatement.entries.map((entry) => (
                                <tr key={entry.id}>
                                  <td>{formatDateTime(entry.date)}</td>
                                  <td>
                                    <StatusBadge label={entry.type} />
                                  </td>
                                  <td>{entry.reference || '—'}</td>
                                  <td>{entry.description}</td>
                                  <td>{entry.debit > 0 ? formatLkr(entry.debit) : '—'}</td>
                                  <td>{entry.credit > 0 ? formatLkr(entry.credit) : '—'}</td>
                                  <td style={{ fontWeight: 600 }}>
                                    {formatLkr(entry.runningBalance)}
                                  </td>
                                </tr>
                              ))}
                              {!activeStatement.entries.length && (
                                <tr>
                                  <td colSpan={7} className={styles.muted}>
                                    No statement ledger entries found for this customer.
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}

                    {!isStatementLoading && !activeStatement && !statementError && (
                      <div className={styles.empty}>
                        No statement data available for this customer.
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {statusModalOpen && activeDetail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Toggle Customer Status"
          onClick={() => !statusSubmitting && setStatusModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 75,
            background: 'rgba(6, 11, 26, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(460px, 100%)',
              background: 'var(--bg-deep)',
              border: '1px solid var(--border-strong)',
              borderRadius: 'var(--radius-md)',
              padding: 24,
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.5)',
            }}
          >
            <div className={styles.eyebrow}>CUSTOMER ACCOUNT STATUS</div>
            <h3 style={{ color: 'var(--text-primary)', margin: '6px 0 8px', fontSize: 18 }}>
              {activeDetail.customer.isActive === false || activeDetail.customer.isActive === 0
                ? `Activate ${activeDetail.customer.name}?`
                : `Deactivate ${activeDetail.customer.name}?`}
            </h3>
            <p className={styles.muted} style={{ margin: '0 0 14px', fontSize: 13 }}>
              {activeDetail.customer.isActive === false || activeDetail.customer.isActive === 0
                ? 'Restores customer active status and app access.'
                : 'Deactivating revokes active mobile app tokens and blocks new app logins.'}
            </p>
            {statusError && (
              <p role="alert" className={styles.error}>
                {statusError}
              </p>
            )}
            <label
              style={{
                display: 'block',
                fontSize: 12,
                color: 'var(--text-secondary)',
                marginBottom: 6,
              }}
            >
              Reason{' '}
              {activeDetail.customer.isActive === false || activeDetail.customer.isActive === 0
                ? '(optional)'
                : '(required)'}
            </label>
            <input
              type="text"
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="Enter reason for audit log…"
              style={{
                width: '100%',
                border: '1px solid var(--border-subtle)',
                background: 'rgba(255, 255, 255, 0.04)',
                padding: '10px 12px',
                color: 'var(--text-primary)',
                fontSize: 13,
                borderRadius: 'var(--radius-sm)',
                marginBottom: 18,
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                style={actionButtonStyle}
                disabled={statusSubmitting}
                onClick={() => setStatusModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                style={primaryButtonStyle}
                disabled={statusSubmitting}
                onClick={handleConfirmStatusToggle}
              >
                {statusSubmitting ? 'Updating…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}

      {credModalOpen && activeDetail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Customer App Login Credentials"
          onClick={() => !credSubmitting && setCredModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 75,
            background: 'rgba(6, 11, 26, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(480px, 100%)',
              background: 'var(--bg-deep)',
              border: '1px solid var(--border-strong)',
              borderRadius: 'var(--radius-md)',
              padding: 24,
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.5)',
            }}
          >
            <div className={styles.eyebrow}>MOBILE APP CREDENTIALS</div>
            <h3 style={{ color: 'var(--text-primary)', margin: '6px 0 8px', fontSize: 18 }}>
              {activeDetail.customer.name}
            </h3>

            {credSubmitting && (
              <div className={styles.empty}>Generating temporary app login credentials…</div>
            )}

            {credError && (
              <p role="alert" className={styles.error}>
                {credError}
              </p>
            )}

            {credResult && !credSubmitting && (
              <div
                style={{
                  border: '1px solid rgba(52, 211, 153, 0.35)',
                  background: 'rgba(16, 185, 129, 0.1)',
                  borderRadius: 'var(--radius-sm)',
                  padding: 14,
                  marginBottom: 16,
                }}
              >
                <div style={{ fontSize: 12, color: '#34D399', fontWeight: 700, marginBottom: 8 }}>
                  {credResult.message || 'Credentials ready (temporary password shown once)'}
                </div>
                {credResult.username && (
                  <div style={{ fontSize: 13, color: 'var(--text-primary)', marginBottom: 4 }}>
                    Login ID / Username: <strong>{credResult.username}</strong>
                  </div>
                )}
                {credResult.paperReferenceCode && (
                  <div style={{ fontSize: 13, color: 'var(--text-primary)', marginBottom: 4 }}>
                    Reference Code: <strong>{credResult.paperReferenceCode}</strong>
                  </div>
                )}
                {credResult.tempPassword && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      marginTop: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                      Temp Password:{' '}
                      <code
                        style={{
                          background: 'rgba(0,0,0,0.35)',
                          padding: '2px 8px',
                          borderRadius: 4,
                          fontWeight: 700,
                        }}
                      >
                        {credResult.tempPassword}
                      </code>
                    </span>
                    <button
                      type="button"
                      style={actionButtonStyle}
                      onClick={() => {
                        navigator.clipboard?.writeText(credResult.tempPassword || '')
                        setCredCopied(true)
                      }}
                    >
                      {credCopied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
                {credResult.whatsappUrl && (
                  <div style={{ marginTop: 12 }}>
                    <a
                      href={credResult.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ ...primaryButtonStyle, display: 'inline-block', textDecoration: 'none' }}
                    >
                      Share via WhatsApp (wa.me)
                    </a>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                style={actionButtonStyle}
                disabled={credSubmitting}
                onClick={() => setCredModalOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
