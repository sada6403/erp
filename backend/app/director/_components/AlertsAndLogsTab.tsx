'use client'

import { useState, type CSSProperties } from 'react'
import styles from '../director.module.css'
import { StatusBadge, actionButtonStyle } from './StatusBadge'
import {
  formatDateTime,
  formatLkr,
  type AlertPriority,
  type AlertsMonitorData,
  type AppActivityData,
} from './types'

export interface AlertsAndLogsTabProps {
  alertsData: AlertsMonitorData | null
  activityData: AppActivityData | null
  loading?: boolean
  error?: string
  onRefresh?: () => void
}

const PRIORITIES: Array<'All' | AlertPriority> = ['All', 'Critical', 'High', 'Medium', 'Low']

const priorityPillStyle = (active: boolean): CSSProperties => ({
  border: active ? '1px solid rgba(59, 130, 246, 0.5)' : '1px solid var(--border-subtle)',
  background: active ? 'rgba(37, 99, 235, 0.22)' : 'rgba(255, 255, 255, 0.04)',
  color: active ? 'var(--cyan-400)' : 'var(--text-secondary)',
  padding: '6px 14px',
  borderRadius: '9999px',
  fontSize: 12,
  fontWeight: 600,
})

export function AlertsAndLogsTab({
  alertsData,
  activityData,
  loading = false,
  error,
  onRefresh,
}: AlertsAndLogsTabProps) {
  const [priorityFilter, setPriorityFilter] = useState<'All' | AlertPriority>('All')
  const [acknowledgedIds, setAcknowledgedIds] = useState<Record<string, boolean>>({})
  const [showAcknowledged, setShowAcknowledged] = useState(false)
  const [logQuery, setLogQuery] = useState('')

  if (error) {
    return (
      <p role="alert" className={styles.error}>
        {error}
      </p>
    )
  }

  if (loading && !alertsData && !activityData) {
    return <div className={styles.empty}>Loading smart alerts &amp; audit logs…</div>
  }

  const alerts = alertsData?.alerts || []
  const counts = alertsData?.counts || {
    critical: alerts.filter((a) => a.priority === 'Critical').length,
    high: alerts.filter((a) => a.priority === 'High').length,
    medium: alerts.filter((a) => a.priority === 'Medium').length,
    low: alerts.filter((a) => a.priority === 'Low').length,
    total: alerts.length,
  }

  const toggleAck = (id: string) => {
    setAcknowledgedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const acknowledgeAllVisible = () => {
    const next: Record<string, boolean> = { ...acknowledgedIds }
    for (const a of visibleAlerts) next[a.id] = true
    setAcknowledgedIds(next)
  }

  const visibleAlerts = alerts.filter((a) => {
    if (priorityFilter !== 'All' && a.priority !== priorityFilter) return false
    if (!showAcknowledged && acknowledgedIds[a.id]) return false
    return true
  })

  const logs = activityData?.auditLogs || []
  const needle = logQuery.trim().toLowerCase()
  const filteredLogs = needle
    ? logs.filter(
        (l) =>
          l.action.toLowerCase().includes(needle) ||
          String(l.actor_name || '').toLowerCase().includes(needle) ||
          String(l.entity_type || '').toLowerCase().includes(needle) ||
          String(l.details || '').toLowerCase().includes(needle)
      )
    : logs

  return (
    <>
      <section className={styles.metrics}>
        <article>
          <h2>Critical Alerts</h2>
          <strong style={{ color: 'var(--danger)' }}>{counts.critical}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            Immediate attention
          </span>
        </article>
        <article>
          <h2>High Priority</h2>
          <strong style={{ color: 'var(--warning)' }}>{counts.high}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            Operational bottlenecks
          </span>
        </article>
        <article>
          <h2>Medium Priority</h2>
          <strong style={{ color: 'var(--cyan-400)' }}>{counts.medium}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            Review recommended
          </span>
        </article>
        <article>
          <h2>Low / Informational</h2>
          <strong>{counts.low}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            {Object.values(acknowledgedIds).filter(Boolean).length} acknowledged this session
          </span>
        </article>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Smart Alert Center</h2>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              style={actionButtonStyle}
              onClick={() => setShowAcknowledged((v) => !v)}
            >
              {showAcknowledged ? 'Hide Acknowledged' : 'Show Acknowledged'}
            </button>
            <button
              type="button"
              style={actionButtonStyle}
              onClick={acknowledgeAllVisible}
              disabled={!visibleAlerts.length}
            >
              Acknowledge Visible
            </button>
            {onRefresh && (
              <button type="button" style={actionButtonStyle} onClick={onRefresh} disabled={loading}>
                {loading ? 'Refreshing…' : 'Refresh'}
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
          {PRIORITIES.map((p) => (
            <button
              key={p}
              type="button"
              style={priorityPillStyle(priorityFilter === p)}
              onClick={() => setPriorityFilter(p)}
            >
              {p}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {visibleAlerts.map((alert) => {
            const ack = Boolean(acknowledgedIds[alert.id])
            return (
              <div
                key={alert.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 16,
                  flexWrap: 'wrap',
                  padding: '14px 18px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-deep)',
                  border: '1px solid var(--border-subtle)',
                  opacity: ack ? 0.6 : 1,
                }}
              >
                <div style={{ flex: '1 1 320px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                    <StatusBadge label={alert.priority} />
                    <span className={styles.muted} style={{ fontSize: 11, fontWeight: 600 }}>
                      {alert.category}
                      {alert.branch_name ? ` · ${alert.branch_name}` : ''}
                    </span>
                  </div>
                  <div style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: 14 }}>
                    {alert.title}
                  </div>
                  <div className={styles.muted} style={{ fontSize: 12, marginTop: 2 }}>
                    {alert.description}
                    {alert.amount != null && alert.amount > 0
                      ? ` · Value: ${formatLkr(alert.amount)}`
                      : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {alert.count != null && (
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: 'var(--text-primary)',
                        padding: '4px 10px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'rgba(255,255,255,0.04)',
                      }}
                    >
                      {alert.count} items
                    </span>
                  )}
                  <button
                    type="button"
                    style={actionButtonStyle}
                    onClick={() => toggleAck(alert.id)}
                  >
                    {ack ? 'Undo Ack' : 'Acknowledge'}
                  </button>
                </div>
              </div>
            )
          })}
          {!visibleAlerts.length && (
            <div className={styles.muted} style={{ padding: '20px 0' }}>
              No active alerts match the current filter.
            </div>
          )}
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Activity &amp; Audit Logs</h2>
          <input
            type="search"
            aria-label="Filter audit logs"
            placeholder="Filter logs by actor, action, or entity…"
            value={logQuery}
            onChange={(e) => setLogQuery(e.target.value)}
            style={{
              width: 280,
              maxWidth: '100%',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-deep)',
              padding: '8px 12px',
              color: 'var(--text-primary)',
              fontSize: 12,
              borderRadius: 'var(--radius-sm)',
            }}
          />
        </div>

        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Details</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.slice(0, 50).map((log) => (
                <tr key={log.id}>
                  <td>{formatDateTime(log.created_at)}</td>
                  <td>
                    <div>{log.actor_name || 'System'}</div>
                    {log.actor_role && (
                      <div className={styles.muted} style={{ fontSize: 11 }}>
                        {log.actor_role}
                      </div>
                    )}
                  </td>
                  <td>
                    <StatusBadge label={log.action} tone="info" />
                  </td>
                  <td>
                    {log.entity_type || '—'}
                    {log.entity_id != null ? ` #${log.entity_id}` : ''}
                  </td>
                  <td style={{ maxWidth: 340, whiteSpace: 'normal' }}>{log.details || '—'}</td>
                  <td>
                    <StatusBadge label={log.source || 'erp'} />
                  </td>
                </tr>
              ))}
              {!filteredLogs.length && (
                <tr>
                  <td colSpan={6} className={styles.muted}>
                    No activity or audit logs recorded in this scope.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
