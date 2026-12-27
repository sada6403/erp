'use client'

import styles from '../director.module.css'
import { StatusBadge, actionButtonStyle } from './StatusBadge'
import { formatDateTime, formatLkr, type SmartBuyMonitorData } from './types'

export interface SmartBuyTabProps {
  data: SmartBuyMonitorData | null
  loading?: boolean
  error?: string
  onRefresh?: () => void
}

export function SmartBuyTab({ data, loading = false, error, onRefresh }: SmartBuyTabProps) {
  if (error) {
    return (
      <p role="alert" className={styles.error}>
        {error}
      </p>
    )
  }

  if (loading && !data) {
    return <div className={styles.empty}>Loading SmartBuy schemes &amp; collections…</div>
  }

  if (!data) {
    return <div className={styles.empty}>No SmartBuy monitoring data available.</div>
  }

  const { summary, schemes = [], joinRequests = [], recentCollections = [], winners = [] } = data
  const waivedList = data.waivedContributions?.length
    ? data.waivedContributions
    : winners.filter((w) => Boolean(w.is_waived) || Number(w.waived_amount || 0) > 0)

  const totalCollected =
    summary.totalCollected ?? schemes.reduce((acc, s) => acc + Number(s.collected_amount || 0), 0)
  const totalPending =
    summary.totalPending ?? schemes.reduce((acc, s) => acc + Number(s.pending_amount || 0), 0)
  const totalEntitlement =
    summary.totalEntitlementValue ??
    winners.reduce((acc, w) => acc + Number(w.entitlementValue || 0), 0)
  const totalRedeemed =
    summary.totalRedeemedValue ??
    winners.reduce((acc, w) => acc + Number(w.redeemedValue || 0), 0)
  const totalRemaining =
    summary.totalRemainingBalance ??
    winners.reduce(
      (acc, w) =>
        acc +
        Number(
          w.remainingBalance ??
            Math.max(0, Number(w.entitlementValue || 0) - Number(w.redeemedValue || 0))
        ),
      0
    )

  return (
    <>
      <div className={styles.summaryLine}>
        <span>
          <b>{summary.total}</b> total schemes
        </span>
        <span>
          <b>{summary.active}</b> active
        </span>
        <span>
          <b>{summary.waiting}</b> waiting
        </span>
        <span>
          <b>{summary.completed}</b> completed
        </span>
        <span>
          <b>{summary.cancelled}</b> cancelled
        </span>
        {onRefresh && (
          <button type="button" style={actionButtonStyle} onClick={onRefresh} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh SmartBuy'}
          </button>
        )}
      </div>

      <section className={styles.metrics}>
        <article>
          <h2>Active Schemes</h2>
          <strong>{summary.active}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            {summary.waiting} waiting to start
          </span>
        </article>
        <article>
          <h2>Total Collected</h2>
          <strong>{formatLkr(totalCollected)}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            Pending: {formatLkr(totalPending)}
          </span>
        </article>
        <article>
          <h2>Join Requests</h2>
          <strong>{joinRequests.length}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            {joinRequests.filter((j) => j.status.toLowerCase() === 'pending').length} pending
            approval
          </span>
        </article>
        <article>
          <h2>Winners &amp; Waived</h2>
          <strong>{summary.totalWinners ?? winners.length}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            {summary.waivedCount ?? waivedList.length} waived contributions
          </span>
        </article>
        <article>
          <h2>Winner Shopping Credit</h2>
          <strong>{formatLkr(totalEntitlement)}</strong>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            Redeemed: {formatLkr(totalRedeemed)} · Balance: {formatLkr(totalRemaining)}
          </span>
        </article>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>SmartBuy Schemes</h2>
          <span className={styles.muted}>{schemes.length} schemes</span>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Scheme</th>
                <th>Branch</th>
                <th>Status</th>
                <th>Member Fill Progress</th>
                <th>Collected</th>
                <th>Pending</th>
                <th>Winners</th>
              </tr>
            </thead>
            <tbody>
              {schemes.map((s) => {
                const pct = Math.min(100, Math.max(0, Number(s.progress_pct || 0)))
                return (
                  <tr key={s.id}>
                    <td>
                      <div>{s.name}</div>
                      {s.code && (
                        <div className={styles.muted} style={{ fontSize: 11 }}>
                          {s.code}
                        </div>
                      )}
                    </td>
                    <td>{s.branch_name || 'All Branches'}</td>
                    <td>
                      <StatusBadge label={s.status} />
                    </td>
                    <td style={{ minWidth: 190 }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 11,
                          marginBottom: 4,
                        }}
                      >
                        <span>
                          {s.joined_members} / {s.required_members} members
                        </span>
                        <span style={{ color: 'var(--cyan-400)', fontWeight: 700 }}>
                          {pct.toFixed(0)}%
                        </span>
                      </div>
                      <div
                        style={{
                          height: 8,
                          borderRadius: 9999,
                          background: 'rgba(148, 163, 184, 0.14)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${pct}%`,
                            height: '100%',
                            borderRadius: 9999,
                            background:
                              pct >= 100
                                ? 'var(--success)'
                                : pct >= 60
                                  ? 'var(--blue-500)'
                                  : 'var(--cyan-400)',
                          }}
                        />
                      </div>
                    </td>
                    <td>{formatLkr(s.collected_amount)}</td>
                    <td>{formatLkr(s.pending_amount)}</td>
                    <td>{s.winners_count}</td>
                  </tr>
                )
              })}
              {!schemes.length && (
                <tr>
                  <td colSpan={7} className={styles.muted}>
                    No SmartBuy schemes found for this scope.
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
          marginBottom: 24,
        }}
      >
        <section className={styles.panel} style={{ marginBottom: 0 }}>
          <div className={styles.panelHeading}>
            <h2>Join Requests</h2>
            <span className={styles.muted}>{joinRequests.length} requests</span>
          </div>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Scheme</th>
                  <th>Agent</th>
                  <th>Status</th>
                  <th>Requested</th>
                </tr>
              </thead>
              <tbody>
                {joinRequests.slice(0, 20).map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div>{r.customer_name || 'Customer'}</div>
                      {r.customer_phone && (
                        <div className={styles.muted} style={{ fontSize: 11 }}>
                          {r.customer_phone}
                        </div>
                      )}
                    </td>
                    <td>{r.scheme_name || `#${r.scheme_id}`}</td>
                    <td>{r.agent_name || 'Self / App'}</td>
                    <td>
                      <StatusBadge label={r.status} />
                    </td>
                    <td>{formatDateTime(r.requested_at || r.created_at)}</td>
                  </tr>
                ))}
                {!joinRequests.length && (
                  <tr>
                    <td colSpan={5} className={styles.muted}>
                      No SmartBuy join requests.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.panel} style={{ marginBottom: 0 }}>
          <div className={styles.panelHeading}>
            <h2>Recent App Collections</h2>
            <span className={styles.muted}>{recentCollections.length} receipts</span>
          </div>
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Scheme</th>
                  <th>Amount</th>
                  <th>Method</th>
                  <th>Collected</th>
                </tr>
              </thead>
              <tbody>
                {recentCollections.slice(0, 20).map((c) => (
                  <tr key={c.id}>
                    <td>{c.customer_name || 'Customer'}</td>
                    <td>{c.scheme_name || '—'}</td>
                    <td>{formatLkr(c.amount)}</td>
                    <td>
                      <StatusBadge label={c.payment_method || c.status || 'app'} />
                    </td>
                    <td>{formatDateTime(c.collected_at || c.created_at)}</td>
                  </tr>
                ))}
                {!recentCollections.length && (
                  <tr>
                    <td colSpan={5} className={styles.muted}>
                      No recent app collections.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Winners &amp; Waived Contributions</h2>
          <span className={styles.muted}>
            {winners.length} winners · {waivedList.length} waived
          </span>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Scheme</th>
                <th>Redemption Type</th>
                <th>Prize / Value</th>
                <th>Shopping Credit</th>
                <th>Redeemed</th>
                <th>Remaining Balance</th>
                <th>Waived Contribution</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {winners.map((w) => (
                <tr key={w.id}>
                  <td>
                    <div>{w.customer_name || 'Winner'}</div>
                    {w.customer_phone && (
                      <div className={styles.muted} style={{ fontSize: 11 }}>
                        {w.customer_phone}
                      </div>
                    )}
                  </td>
                  <td>{w.scheme_name || `#${w.scheme_id}`}</td>
                  <td>
                    <StatusBadge label={w.redemption_type || 'winner'} tone="success" />
                  </td>
                  <td>{w.prize_value != null ? formatLkr(w.prize_value) : '—'}</td>
                  <td>{w.entitlementValue != null ? formatLkr(w.entitlementValue) : '—'}</td>
                  <td>{w.redeemedValue != null ? formatLkr(w.redeemedValue) : '—'}</td>
                  <td>{w.remainingBalance != null ? formatLkr(w.remainingBalance) : '—'}</td>
                  <td>
                    {w.is_waived || Number(w.waived_amount || 0) > 0 ? (
                      <StatusBadge
                        label={`Waived ${formatLkr(w.waived_amount || 0)}`}
                        tone="warning"
                      />
                    ) : (
                      <span className={styles.muted}>None</span>
                    )}
                  </td>
                  <td>{formatDateTime(w.won_at || w.created_at)}</td>
                </tr>
              ))}
              {!winners.length && (
                <tr>
                  <td colSpan={9} className={styles.muted}>
                    No winners or waived contributions recorded yet.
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
