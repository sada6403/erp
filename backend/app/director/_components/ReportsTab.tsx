'use client'

import { useState, type CSSProperties } from 'react'
import styles from '../director.module.css'
import { StatusBadge, actionButtonStyle, primaryButtonStyle } from './StatusBadge'
import {
  formatDateTime,
  formatLkr,
  type AppActivityData,
  type AppOverviewData,
  type CustomersMonitorData,
  type FinanceData,
  type LocationItem,
  type SmartBuyMonitorData,
} from './types'

type ReportKey =
  | 'Executive Summary'
  | 'App Activity'
  | 'SmartBuy'
  | 'Branch'
  | 'Staff'
  | 'Customer'

const REPORT_KEYS: ReportKey[] = [
  'Executive Summary',
  'App Activity',
  'SmartBuy',
  'Branch',
  'Staff',
  'Customer',
]

const REPORT_EXPORT_SLUGS: Record<ReportKey, string> = {
  'Executive Summary': 'executive_summary',
  'App Activity': 'app_activity',
  SmartBuy: 'smartbuy',
  Branch: 'branch',
  Staff: 'staff',
  Customer: 'customer',
}

export interface ReportsTabProps {
  finance: FinanceData | null
  appOverview: AppOverviewData | null
  smartBuy: SmartBuyMonitorData | null
  customers: CustomersMonitorData | null
  appActivity: AppActivityData | null
  locations?: {
    branches: LocationItem[]
    regions: LocationItem[]
    zones: LocationItem[]
  }
  filters?: {
    from: string
    to: string
    branch?: string
    region?: string
    zone?: string
  }
  onExportReport?: (report: string, format: 'xlsx' | 'pdf') => Promise<void> | void
}

function escapeCsvCell(val: unknown): string {
  let s = val == null ? '' : String(val)
  if (/^\s*[=+\-@\t\r]/.test(s)) {
    s = `'${s}`
  }
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<unknown>>) {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ]
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

const tabPillStyle = (active: boolean): CSSProperties => ({
  ...(active ? primaryButtonStyle : actionButtonStyle),
  borderRadius: '9999px',
})

export function ReportsTab({
  finance,
  appOverview,
  smartBuy,
  customers,
  appActivity,
  filters,
  onExportReport,
}: ReportsTabProps) {
  const [activeReport, setActiveReport] = useState<ReportKey>('Executive Summary')
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'pdf' | null>(null)
  const [exportError, setExportError] = useState('')

  const periodSlug = filters ? `${filters.from}_to_${filters.to}` : 'current'

  const handleExportFormat = async (format: 'xlsx' | 'pdf') => {
    const slug = REPORT_EXPORT_SLUGS[activeReport]
    setExportError('')
    setExportingFormat(format)
    try {
      if (onExportReport) {
        await onExportReport(slug, format)
        return
      }
      const params = new URLSearchParams({ report: slug, format })
      if (filters?.from) params.set('from', filters.from)
      if (filters?.to) params.set('to', filters.to)
      if (filters?.branch) params.set('branch', filters.branch)
      if (filters?.region) params.set('region', filters.region)
      if (filters?.zone) params.set('zone', filters.zone)

      const res = await fetch(`/api/management/export?${params.toString()}`, {
        credentials: 'same-origin',
      })
      if (!res.ok) {
        let errMsg = `Export failed (${res.status})`
        try {
          const json = await res.json()
          if (json?.error) errMsg = json.error
        } catch {
          // ignore non-json error response
        }
        throw new Error(errMsg)
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `director-${slug}-${periodSlug}.${format}`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
    } catch (err) {
      setExportError((err as Error).message || `Failed to export ${format.toUpperCase()}`)
    } finally {
      setExportingFormat(null)
    }
  }

  const handleExportCsv = () => {
    if (activeReport === 'Executive Summary') {
      const rows: Array<Array<unknown>> = [
        ['Total Investment', finance?.investment ?? 0],
        ['Total Sales (incl. tax)', finance?.totalSales ?? 0],
        ['Net Sales (excl. tax)', finance?.netSales ?? 0],
        ['Gross Profit', finance?.grossProfit ?? 0],
        ['Net Profit', finance?.netProfit ?? 0],
        ['Cumulative ROI (%)', finance?.roi ?? 'Unavailable'],
        ['App Orders Count', appOverview?.orders.total ?? 0],
        ['App Orders Revenue', appOverview?.orders.revenue ?? 0],
        ['App Collections Amount', appOverview?.collections.totalAmount ?? 0],
        ['SmartBuy Active Schemes', smartBuy?.summary.active ?? 0],
        ['Total Customers', customers?.total ?? 0],
      ]
      downloadCsv(`director-executive-summary-${periodSlug}.csv`, ['Metric', 'Value'], rows)
      return
    }

    if (activeReport === 'App Activity') {
      const rows = (appActivity?.recentOrders || []).map((o) => [
        o.order_no || o.id,
        o.customer_name || '',
        o.branch_name || '',
        o.status,
        o.payment_status || '',
        o.slip_status || '',
        o.total_amount,
        o.created_at,
      ])
      downloadCsv(
        `director-app-activity-${periodSlug}.csv`,
        ['Order #', 'Customer', 'Branch', 'Status', 'Payment', 'Slip', 'Amount', 'Created At'],
        rows
      )
      return
    }

    if (activeReport === 'SmartBuy') {
      const rows = (smartBuy?.schemes || []).map((s) => [
        s.name,
        s.branch_name || 'All',
        s.status,
        s.joined_members,
        s.required_members,
        s.progress_pct,
        s.collected_amount,
        s.pending_amount,
        s.winners_count,
      ])
      downloadCsv(
        `director-smartbuy-${periodSlug}.csv`,
        [
          'Scheme',
          'Branch',
          'Status',
          'Joined',
          'Required',
          'Progress %',
          'Collected',
          'Pending',
          'Winners',
        ],
        rows
      )
      return
    }

    if (activeReport === 'Branch') {
      const rows = (finance?.branches || []).map((b) => [
        b.name,
        b.netSales,
        b.cogs,
        b.grossProfit,
        b.expenses,
        b.netProfit,
      ])
      downloadCsv(
        `director-branch-report-${periodSlug}.csv`,
        ['Branch', 'Net Sales', 'COGS', 'Gross Profit', 'Expenses', 'Net Profit'],
        rows
      )
      return
    }

    if (activeReport === 'Staff') {
      const rows = (finance?.employees || []).map((e) => [
        e.name,
        e.role_code,
        e.status,
        e.target,
        e.achieved,
        e.achievement ?? '',
      ])
      downloadCsv(
        `director-staff-report-${periodSlug}.csv`,
        ['Employee', 'Role', 'Status', 'Target', 'Achieved', 'Achievement %'],
        rows
      )
      return
    }

    const rows = (customers?.customers || []).map((c) => [
      c.name,
      c.phone || '',
      c.branch_name || '',
      c.segment || '',
      c.order_count,
      c.total_spent,
      c.active_smartbuy_count,
      c.overdue_count,
    ])
    downloadCsv(
      `director-customer-report-${periodSlug}.csv`,
      [
        'Customer',
        'Phone',
        'Branch',
        'Segment',
        'Orders',
        'Total Spent',
        'Active SmartBuy',
        'Overdue',
      ],
      rows
    )
  }

  return (
    <>
      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <div>
            <h2>Executive Report Center</h2>
            <p className={styles.muted} style={{ margin: '4px 0 0' }}>
              Period: {filters ? `${filters.from} — ${filters.to}` : 'Current selection'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" style={actionButtonStyle} onClick={handleExportCsv}>
              Export CSV
            </button>
            <button
              type="button"
              style={actionButtonStyle}
              disabled={exportingFormat !== null}
              onClick={() => handleExportFormat('xlsx')}
            >
              {exportingFormat === 'xlsx' ? 'Exporting Excel…' : 'Export Excel (.xlsx)'}
            </button>
            <button
              type="button"
              style={actionButtonStyle}
              disabled={exportingFormat !== null}
              onClick={() => handleExportFormat('pdf')}
            >
              {exportingFormat === 'pdf' ? 'Exporting PDF…' : 'Export PDF (.pdf)'}
            </button>
            <button type="button" style={primaryButtonStyle} onClick={() => window.print()}>
              Print A4 Report
            </button>
          </div>
        </div>

        {exportError && (
          <p role="alert" className={styles.error} style={{ marginBottom: 12 }}>
            {exportError}
          </p>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {REPORT_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              style={tabPillStyle(activeReport === key)}
              onClick={() => setActiveReport(key)}
            >
              {key}
            </button>
          ))}
        </div>
      </section>

      {activeReport === 'Executive Summary' && (
        <section className={styles.panel}>
          <h2>Executive Summary</h2>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Domain</th>
                  <th>Key Metric</th>
                  <th>Value</th>
                  <th>Context</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Finance</td>
                  <td>Net Sales (excl. tax)</td>
                  <td>{formatLkr(finance?.netSales ?? 0)}</td>
                  <td>Gross Profit: {formatLkr(finance?.grossProfit ?? 0)}</td>
                </tr>
                <tr>
                  <td>Finance</td>
                  <td>Net Profit</td>
                  <td>{formatLkr(finance?.netProfit ?? 0)}</td>
                  <td>
                    ROI: {finance?.roi == null ? 'Unavailable' : `${Number(finance.roi).toFixed(2)}%`}
                  </td>
                </tr>
                <tr>
                  <td>Mobile App</td>
                  <td>App Orders</td>
                  <td>{appOverview?.orders.total ?? 0}</td>
                  <td>Revenue: {formatLkr(appOverview?.orders.revenue ?? 0)}</td>
                </tr>
                <tr>
                  <td>Mobile App</td>
                  <td>App Collections</td>
                  <td>{formatLkr(appOverview?.collections.totalAmount ?? 0)}</td>
                  <td>{appOverview?.collections.count ?? 0} receipts</td>
                </tr>
                <tr>
                  <td>SmartBuy</td>
                  <td>Active Schemes</td>
                  <td>{smartBuy?.summary.active ?? 0}</td>
                  <td>
                    {smartBuy?.summary.total ?? 0} total · {smartBuy?.summary.completed ?? 0} completed
                  </td>
                </tr>
                <tr>
                  <td>Customers</td>
                  <td>Total Customers</td>
                  <td>{customers?.total ?? 0}</td>
                  <td>{appOverview?.users.customers ?? 0} app-enabled</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeReport === 'App Activity' && (
        <section className={styles.panel}>
          <h2>App Activity Report</h2>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Order #</th>
                  <th>Customer</th>
                  <th>Branch</th>
                  <th>Status</th>
                  <th>Payment</th>
                  <th>Amount</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {(appActivity?.recentOrders || []).map((o) => (
                  <tr key={o.id}>
                    <td>{o.order_no || `#${o.id}`}</td>
                    <td>{o.customer_name || 'Customer'}</td>
                    <td>{o.branch_name || '—'}</td>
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
                {!(appActivity?.recentOrders || []).length && (
                  <tr>
                    <td colSpan={7} className={styles.muted}>
                      No app activity records available.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeReport === 'SmartBuy' && (
        <section className={styles.panel}>
          <h2>SmartBuy Scheme Report</h2>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Scheme</th>
                  <th>Branch</th>
                  <th>Status</th>
                  <th>Members</th>
                  <th>Progress</th>
                  <th>Collected</th>
                  <th>Pending</th>
                </tr>
              </thead>
              <tbody>
                {(smartBuy?.schemes || []).map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    <td>{s.branch_name || 'All'}</td>
                    <td>
                      <StatusBadge label={s.status} />
                    </td>
                    <td>
                      {s.joined_members} / {s.required_members}
                    </td>
                    <td>{Number(s.progress_pct || 0).toFixed(0)}%</td>
                    <td>{formatLkr(s.collected_amount)}</td>
                    <td>{formatLkr(s.pending_amount)}</td>
                  </tr>
                ))}
                {!(smartBuy?.schemes || []).length && (
                  <tr>
                    <td colSpan={7} className={styles.muted}>
                      No SmartBuy schemes available.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeReport === 'Branch' && (
        <section className={styles.panel}>
          <h2>Branch Financial Report</h2>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Branch</th>
                  <th>Net Sales</th>
                  <th>COGS</th>
                  <th>Gross Profit</th>
                  <th>Expenses</th>
                  <th>Net Profit</th>
                </tr>
              </thead>
              <tbody>
                {(finance?.branches || []).map((b) => (
                  <tr key={b.id}>
                    <td>{b.name}</td>
                    <td>{formatLkr(b.netSales)}</td>
                    <td>{formatLkr(b.cogs)}</td>
                    <td>{formatLkr(b.grossProfit)}</td>
                    <td>{formatLkr(b.expenses)}</td>
                    <td>{formatLkr(b.netProfit)}</td>
                  </tr>
                ))}
                {!(finance?.branches || []).length && (
                  <tr>
                    <td colSpan={6} className={styles.muted}>
                      No branch records available.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeReport === 'Staff' && (
        <section className={styles.panel}>
          <h2>Staff Performance Report</h2>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Target</th>
                  <th>Eligible Sales</th>
                  <th>COGS</th>
                  <th>Gross Profit</th>
                  <th>Margin %</th>
                  <th>Achievement</th>
                </tr>
              </thead>
              <tbody>
                {(finance?.employees || []).map((e) => (
                  <tr key={e.id}>
                    <td>{e.name}</td>
                    <td>{String(e.role_code).replace(/_/g, ' ')}</td>
                    <td>
                      <StatusBadge label={e.status} />
                    </td>
                    <td>{e.target > 0 ? formatLkr(e.target) : 'Not configured'}</td>
                    <td>{formatLkr(e.achieved)}</td>
                    <td>{e.cogs != null ? formatLkr(e.cogs) : '—'}</td>
                    <td>{e.grossProfit != null ? formatLkr(e.grossProfit) : '—'}</td>
                    <td>{e.marginPct != null ? `${Number(e.marginPct).toFixed(1)}%` : '—'}</td>
                    <td>{e.achievement == null ? '—' : `${Number(e.achievement).toFixed(2)}%`}</td>
                  </tr>
                ))}
                {!(finance?.employees || []).length && (
                  <tr>
                    <td colSpan={9} className={styles.muted}>
                      No staff performance records available.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeReport === 'Customer' && (
        <section className={styles.panel}>
          <h2>Customer Report</h2>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Phone</th>
                  <th>Branch</th>
                  <th>Segment</th>
                  <th>Orders</th>
                  <th>Net Sales</th>
                  <th>COGS</th>
                  <th>Gross Profit</th>
                  <th>Margin %</th>
                  <th>Overdue</th>
                </tr>
              </thead>
              <tbody>
                {(customers?.customers || []).map((c) => (
                  <tr key={c.id}>
                    <td>{c.name}</td>
                    <td>{c.phone || '—'}</td>
                    <td>{c.branch_name || '—'}</td>
                    <td>
                      <StatusBadge label={c.segment || 'Regular'} />
                    </td>
                    <td>{c.order_count}</td>
                    <td>{formatLkr(c.netSales ?? c.total_spent)}</td>
                    <td>{c.cogs != null ? formatLkr(c.cogs) : '—'}</td>
                    <td>{c.grossProfit != null ? formatLkr(c.grossProfit) : '—'}</td>
                    <td>{c.marginPct != null ? `${Number(c.marginPct).toFixed(1)}%` : '—'}</td>
                    <td>{c.overdue_count}</td>
                  </tr>
                ))}
                {!(customers?.customers || []).length && (
                  <tr>
                    <td colSpan={10} className={styles.muted}>
                      No customer records available.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  )
}
