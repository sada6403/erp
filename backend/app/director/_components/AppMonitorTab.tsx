'use client'

import { useState } from 'react'
import styles from '../director.module.css'
import { StatusBadge, actionButtonStyle, primaryButtonStyle } from './StatusBadge'
import {
  formatDateTime,
  formatLkr,
  type AppActivityData,
  type AppOverviewData,
  type PasswordResetRequestRow,
  type PasswordResetResult,
} from './types'

export interface AppMonitorTabProps {
  overview: AppOverviewData | null
  activity: AppActivityData | null
  loading?: boolean
  error?: string
  onRefresh?: () => void
  onResetAppPassword?: (
    requestId: string | number,
    appUserId?: string | number | null,
    notes?: string
  ) => Promise<PasswordResetResult | null | void>
}

export function AppMonitorTab({
  overview,
  activity,
  loading = false,
  error,
  onRefresh,
  onResetAppPassword,
}: AppMonitorTabProps) {
  const [resetTarget, setResetTarget] = useState<PasswordResetRequestRow | null>(null)
  const [resetNotes, setResetNotes] = useState('')
  const [resetSubmitting, setResetSubmitting] = useState(false)
  const [resetError, setResetError] = useState('')
  const [resetResult, setResetResult] = useState<PasswordResetResult | null>(null)

  const openResetModal = (row: PasswordResetRequestRow) => {
    setResetTarget(row)
    setResetNotes('')
    setResetError('')
    setResetResult(null)
  }

  const closeResetModal = () => {
    if (resetSubmitting) return
    setResetTarget(null)
    setResetNotes('')
    setResetError('')
    setResetResult(null)
  }

  const handleConfirmReset = async () => {
    if (!resetTarget || !onResetAppPassword) return
    setResetSubmitting(true)
    setResetError('')
    try {
      const res = await onResetAppPassword(
        resetTarget.id,
        resetTarget.app_user_id,
        resetNotes.trim() || undefined
      )
      setResetResult(
        res || {
          message: 'Password reset processed successfully.',
        }
      )
    } catch (err) {
      setResetError((err as Error).message || 'Failed to reset app password')
    } finally {
      setResetSubmitting(false)
    }
  }
  if (error) {
    return (
      <p role="alert" className={styles.error}>
        {error}
      </p>
    )
  }

  if (loading && !overview && !activity) {
    return <div className={styles.empty}>Loading live mobile &amp; app activity…</div>
  }

  const orders = activity?.recentOrders || []
  const pendingSlips = activity?.pendingSlips || []
  const fieldVisits = activity?.fieldVisits || []
  const appUsers = activity?.appUsers || []
  const passwordResets = activity?.passwordResets || []

  const kpis = [
    {
      label: 'App Users',
      value: String(overview?.users.total ?? appUsers.length),
      sub: `${overview?.users.customers ?? 0} customers · ${overview?.users.staff ?? 0} staff · ${overview?.users.agents ?? 0} agents`,
    },
    {
      label: 'Push Devices',
      value: String(overview?.pushDevices ?? 0),
      sub: 'Registered mobile endpoints',
    },
    {
      label: 'App Orders',
      value: String(overview?.orders.total ?? orders.length),
      sub: `Revenue ${formatLkr(overview?.orders.revenue ?? 0)}`,
    },
    {
      label: 'Needs Call Confirm',
      value: String(overview?.orders.needsCallConfirmation ?? 0),
      sub: `${overview?.orders.pending ?? 0} pending · ${overview?.orders.delivered ?? 0} delivered`,
    },
    {
      label: 'Pending Payment Slips',
      value: String(overview?.pendingPaymentSlips ?? pendingSlips.length),
      sub: 'Awaiting verification',
    },
    {
      label: 'App Collections',
      value: formatLkr(overview?.collections.totalAmount ?? 0),
      sub: `${overview?.collections.count ?? 0} receipts collected`,
    },
    {
      label: 'Field Visits',
      value: String(overview?.fieldVisits.count ?? fieldVisits.length),
      sub: `${overview?.fieldVisits.gpsMissing ?? 0} missing GPS`,
    },
    {
      label: 'Password Resets',
      value: String(
        overview?.pendingPasswordResets ??
          passwordResets.filter((r) => r.status.toLowerCase() === 'pending').length
      ),
      sub: `Banner taps: ${overview?.bannerStats.taps ?? 0} / ${overview?.bannerStats.impressions ?? 0}`,
    },
  ]

  return (
    <>
      <div className={styles.summaryLine}>
        <span>
          Order status: <b>{overview?.orders.pending ?? 0}</b> pending ·{' '}
          <b>{overview?.orders.confirmed ?? 0}</b> confirmed ·{' '}
          <b>{overview?.orders.delivered ?? 0}</b> delivered ·{' '}
          <b>{overview?.orders.cancelled ?? 0}</b> cancelled
        </span>
        {onRefresh && (
          <button type="button" style={actionButtonStyle} onClick={onRefresh} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh Live Feed'}
          </button>
        )}
      </div>

      <section className={styles.metrics}>
        {kpis.map((item) => (
          <article key={item.label}>
            <h2>{item.label}</h2>
            <strong>{item.value}</strong>
            <span className={styles.muted} style={{ fontSize: 11 }}>
              {item.sub}
            </span>
          </article>
        ))}
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Live App Orders</h2>
          <span className={styles.muted}>{orders.length} recent orders</span>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Order #</th>
                <th>Customer</th>
                <th>Branch / Agent</th>
                <th>Order Status</th>
                <th>Payment</th>
                <th>Slip</th>
                <th>Call Confirm</th>
                <th>Amount</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td>{o.order_no || `#${o.id}`}</td>
                  <td>
                    <div>{o.customer_name || 'Walk-in / App User'}</div>
                    {o.customer_phone && (
                      <div className={styles.muted} style={{ fontSize: 11 }}>
                        {o.customer_phone}
                      </div>
                    )}
                  </td>
                  <td>
                    <div>{o.branch_name || 'Unassigned'}</div>
                    {o.agent_name && (
                      <div className={styles.muted} style={{ fontSize: 11 }}>
                        Agent: {o.agent_name}
                      </div>
                    )}
                  </td>
                  <td>
                    <StatusBadge label={o.status} />
                  </td>
                  <td>
                    <StatusBadge label={o.payment_status || o.payment_method || 'pending'} />
                  </td>
                  <td>
                    <StatusBadge label={o.slip_status || 'none'} />
                  </td>
                  <td>
                    {o.needs_call_confirmation ? (
                      <StatusBadge label="Call Required" tone="warning" />
                    ) : (
                      <StatusBadge label="Verified" tone="success" />
                    )}
                  </td>
                  <td>{formatLkr(o.total_amount)}</td>
                  <td>{formatDateTime(o.created_at)}</td>
                </tr>
              ))}
              {!orders.length && (
                <tr>
                  <td colSpan={9} className={styles.muted}>
                    No app orders recorded for the selected period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Pending Payment Slips</h2>
          <span className={styles.muted}>{pendingSlips.length} awaiting review</span>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Order #</th>
                <th>Customer</th>
                <th>Bank / Reference</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Submitted</th>
              </tr>
            </thead>
            <tbody>
              {pendingSlips.map((s) => (
                <tr key={s.id}>
                  <td>{s.order_no || (s.order_id ? `#${s.order_id}` : '—')}</td>
                  <td>
                    <div>{s.customer_name || 'Customer'}</div>
                    {s.customer_phone && (
                      <div className={styles.muted} style={{ fontSize: 11 }}>
                        {s.customer_phone}
                      </div>
                    )}
                  </td>
                  <td>
                    <div>{s.bank_name || 'Bank Transfer'}</div>
                    {s.reference_no && (
                      <div className={styles.muted} style={{ fontSize: 11 }}>
                        Ref: {s.reference_no}
                      </div>
                    )}
                  </td>
                  <td>{formatLkr(s.amount)}</td>
                  <td>
                    <StatusBadge label={s.status} />
                  </td>
                  <td>{formatDateTime(s.submitted_at || s.created_at)}</td>
                </tr>
              ))}
              {!pendingSlips.length && (
                <tr>
                  <td colSpan={6} className={styles.muted}>
                    No pending payment slips.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Field Visits &amp; GPS Verification</h2>
          <span className={styles.muted}>{fieldVisits.length} recent visits</span>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Staff / Agent</th>
                <th>Customer</th>
                <th>Branch</th>
                <th>Purpose / Outcome</th>
                <th>GPS Status</th>
                <th>Visited At</th>
              </tr>
            </thead>
            <tbody>
              {fieldVisits.map((v) => {
                const hasGps =
                  !v.gps_missing &&
                  v.latitude !== null &&
                  v.latitude !== undefined &&
                  v.longitude !== null &&
                  v.longitude !== undefined
                return (
                  <tr key={v.id}>
                    <td>{v.staff_name || v.agent_name || 'Field Agent'}</td>
                    <td>{v.customer_name || '—'}</td>
                    <td>{v.branch_name || '—'}</td>
                    <td>
                      <div>{v.visit_type || v.purpose || 'Visit'}</div>
                      {v.outcome && (
                        <div className={styles.muted} style={{ fontSize: 11 }}>
                          {v.outcome}
                        </div>
                      )}
                    </td>
                    <td>
                      {hasGps ? (
                        <StatusBadge
                          label={`GPS OK (${Number(v.latitude).toFixed(3)}, ${Number(v.longitude).toFixed(3)})`}
                          tone="success"
                        />
                      ) : (
                        <StatusBadge label="GPS Missing" tone="danger" />
                      )}
                    </td>
                    <td>{formatDateTime(v.visited_at || v.created_at)}</td>
                  </tr>
                )
              })}
              {!fieldVisits.length && (
                <tr>
                  <td colSpan={6} className={styles.muted}>
                    No field visits recorded in this scope.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
          gap: 20,
        }}
      >
        <section className={styles.panel} style={{ marginBottom: 0 }}>
          <div className={styles.panelHeading}>
            <h2>App Users</h2>
            <span className={styles.muted}>{appUsers.length} listed</span>
          </div>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Name / Login</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Last Login</th>
                </tr>
              </thead>
              <tbody>
                {appUsers.slice(0, 15).map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div>{u.name || u.username || u.phone || `User #${u.id}`}</div>
                      {(u.phone || u.email) && (
                        <div className={styles.muted} style={{ fontSize: 11 }}>
                          {u.phone || u.email}
                        </div>
                      )}
                    </td>
                    <td>
                      <StatusBadge label={u.user_type || u.role || 'customer'} />
                    </td>
                    <td>
                      <StatusBadge label={u.status || 'active'} />
                    </td>
                    <td>{formatDateTime(u.last_login_at || u.created_at)}</td>
                  </tr>
                ))}
                {!appUsers.length && (
                  <tr>
                    <td colSpan={4} className={styles.muted}>
                      No app users found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.panel} style={{ marginBottom: 0 }}>
          <div className={styles.panelHeading}>
            <h2>Password Reset Requests</h2>
            <span className={styles.muted}>{passwordResets.length} requests</span>
          </div>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>User / Phone</th>
                  <th>Status</th>
                  <th>Requested</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {passwordResets.slice(0, 15).map((r) => {
                  const isPending = String(r.status || '').toLowerCase() === 'pending'
                  return (
                    <tr key={r.id}>
                      <td>
                        <div>{r.user_name || r.login_id || `Request #${r.id}`}</div>
                        {r.phone && (
                          <div className={styles.muted} style={{ fontSize: 11 }}>
                            {r.phone}
                          </div>
                        )}
                      </td>
                      <td>
                        <StatusBadge label={r.status} />
                      </td>
                      <td>{formatDateTime(r.requested_at || r.created_at)}</td>
                      <td>
                        {isPending ? (
                          <button
                            type="button"
                            style={actionButtonStyle}
                            disabled={!onResetAppPassword}
                            title={
                              onResetAppPassword
                                ? 'Reset temporary password and resolve request'
                                : 'Reset handler not wired'
                            }
                            onClick={() => openResetModal(r)}
                          >
                            Reset Password
                          </button>
                        ) : (
                          <span className={styles.muted} style={{ fontSize: 11 }}>
                            {r.resolved_at ? `Resolved ${formatDateTime(r.resolved_at)}` : 'Resolved'}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {!passwordResets.length && (
                  <tr>
                    <td colSpan={4} className={styles.muted}>
                      No password reset requests.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {resetTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reset App Password"
          onClick={closeResetModal}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 70,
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
            <div className={styles.eyebrow}>APP PASSWORD RESET</div>
            <h3 style={{ color: 'var(--text-primary)', margin: '6px 0 8px', fontSize: 18 }}>
              {resetTarget.user_name || resetTarget.login_id || `Request #${resetTarget.id}`}
            </h3>
            <p className={styles.muted} style={{ margin: '0 0 16px', fontSize: 13 }}>
              Phone: {resetTarget.phone || '—'} · Requested:{' '}
              {formatDateTime(resetTarget.requested_at || resetTarget.created_at)}
            </p>

            {resetError && (
              <p role="alert" className={styles.error}>
                {resetError}
              </p>
            )}

            {!resetResult ? (
              <>
                <label
                  style={{
                    display: 'block',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    marginBottom: 6,
                  }}
                >
                  Resolution Note (optional)
                </label>
                <input
                  type="text"
                  value={resetNotes}
                  onChange={(e) => setResetNotes(e.target.value)}
                  placeholder="e.g. Verified customer identity via phone"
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
                    onClick={closeResetModal}
                    disabled={resetSubmitting}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    style={primaryButtonStyle}
                    onClick={handleConfirmReset}
                    disabled={resetSubmitting || !onResetAppPassword}
                  >
                    {resetSubmitting ? 'Resetting…' : 'Confirm Password Reset'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div
                  style={{
                    border: '1px solid rgba(52, 211, 153, 0.35)',
                    background: 'rgba(16, 185, 129, 0.1)',
                    borderRadius: 'var(--radius-sm)',
                    padding: 14,
                    marginBottom: 16,
                  }}
                >
                  <div style={{ fontSize: 12, color: '#34D399', fontWeight: 700, marginBottom: 6 }}>
                    {resetResult.message || 'Temporary password generated (shown once)'}
                  </div>
                  {resetResult.tempPassword && (
                    <div style={{ fontSize: 14, color: 'var(--text-primary)', marginTop: 6 }}>
                      Temp Password:{' '}
                      <code
                        style={{
                          background: 'rgba(0,0,0,0.35)',
                          padding: '2px 8px',
                          borderRadius: 4,
                          fontWeight: 700,
                        }}
                      >
                        {resetResult.tempPassword}
                      </code>
                    </div>
                  )}
                  {resetResult.whatsappUrl && (
                    <div style={{ marginTop: 10 }}>
                      <a
                        href={resetResult.whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ ...primaryButtonStyle, display: 'inline-block', textDecoration: 'none' }}
                      >
                        Share via WhatsApp
                      </a>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="button" style={actionButtonStyle} onClick={closeResetModal}>
                    Done
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
