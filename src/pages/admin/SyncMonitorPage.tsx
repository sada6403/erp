import { useState, useEffect, useCallback, useRef } from 'react'
import PageHeader from '@/components/shared/PageHeader'
import WalletReviews from '@/components/admin/WalletReviews'
import { useSyncStatus } from '@/hooks/useSyncStatus'
import { RefreshCw, Wifi, WifiOff, CheckCircle2, AlertCircle, Clock, FlaskConical, Trash2, Activity } from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/store/authStore'

type QueueItem = {
  id: string
  table_name: string
  operation: string
  status: string
  attempts: number
  last_error: string | null
  created_at: string
}

type QuarantineItem = {
  id: string
  table_name: string
  record_id: string
  operation: string
  attempts: number
  last_error: string
  source_updated_at: string | null
  last_attempt_at: string
}

type DiagStep = { step: string; ok: boolean; detail: string }

export default function SyncMonitorPage() {
  const { status, triggerSync, refresh: refreshStatus } = useSyncStatus()
  const { user } = useAuthStore()
  const permissions = (user?.role?.permissions ||
    (user as unknown as Record<string, unknown>)?.permissions) as Record<string, unknown> || {}
  const canManageSync = Boolean(permissions.all)
  const [syncing, setSyncing] = useState(false)
  const [diagnosing, setDiagnosing] = useState(false)
  const [diagSteps, setDiagSteps] = useState<DiagStep[]>([])
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [branchHub, setBranchHub] = useState<any>(null)
  const [hubUrl, setHubUrl] = useState('')
  const [savingHubUrl, setSavingHubUrl] = useState(false)
  useEffect(() => {
    let active=true
    const refresh=async()=>{
      try {
        const result=await window.api.holds.hubStatus()
        if(active&&result.success){setBranchHub(result.data);setHubUrl(current=>current||result.data.server_url||'')}
      } catch { /* Older installations can still use cloud synchronization. */ }
    }
    void refresh();const timer=setInterval(()=>void refresh(),5000)
    return()=>{active=false;clearInterval(timer)}
  },[])
  const saveHubUrl=async()=>{
    setSavingHubUrl(true)
    try {
      const result=await window.api.holds.updateHubUrl(hubUrl)
      if(!result.success)throw new Error(result.error)
      toast.success('Server address saved. Restart POS to reconnect. Pending bills are retained.')
    }catch(err){toast.error((err as Error).message)}finally{setSavingHubUrl(false)}
  }
  const [quarantine, setQuarantine] = useState<QuarantineItem[]>([])
  const queueRefreshRunning = useRef(false)

  const loadQueue = useCallback(async () => {
    if (queueRefreshRunning.current) return
    queueRefreshRunning.current = true
    try {
      const [res, isolatedRes] = await Promise.all([
        window.api.sync.queue(),
        window.api.sync.quarantine(),
      ])
      if (res.success) {
        const next = res.data as QueueItem[]
        setQueue(current => JSON.stringify(current) === JSON.stringify(next) ? current : next)
      }
      else toast.error(res.error || 'Failed to load sync queue')
      if (isolatedRes.success) {
        const next = isolatedRes.data as QuarantineItem[]
        setQuarantine(current => JSON.stringify(current) === JSON.stringify(next) ? current : next)
      }
    } catch (e: any) {
      toast.error(e?.message || 'Failed to load sync queue')
    } finally {
      queueRefreshRunning.current = false
    }
  }, [])

  // Action handlers reload the queue table and status card together so their
  // values stay aligned.
  // The periodic timer below only reloads queue rows because useSyncStatus
  // already owns the summary polling interval.
  const refreshAll = useCallback(async () => {
    await Promise.all([loadQueue(), refreshStatus()])
  }, [loadQueue, refreshStatus])

  useEffect(() => {
    void loadQueue()
    const interval = setInterval(() => { void loadQueue() }, 15_000)
    return () => clearInterval(interval)
  }, [loadQueue])

  const handleSync = async () => {
    setSyncing(true)
    try {
      await triggerSync()
      await refreshAll()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not contact the cloud server')
    } finally {
      setSyncing(false)
    }
  }

  const handleResetFailed = async () => {
    try {
      const res = await window.api.sync.resetFailed()
      if (res.success) {
        toast.success(`Reset ${res.data as number} failed item(s) - click Sync Now`)
        await refreshAll()
      } else {
        toast.error(res.error || 'Failed to reset failed items')
      }
    } catch (e: any) {
      toast.error(e?.message || 'Failed to reset failed items')
    }
  }

  const handleFixAndSync = async () => {
    setSyncing(true)
    try {
      const res = await window.api.sync.fixInvoices()
      if (!res.success) {
        toast.error(res.error || 'Failed to fix invoices')
        return
      }
      const completed = await triggerSync()
      await refreshAll()
      if (completed) toast.success('Fixed and synced')
    } catch (e: any) {
      toast.error(e?.message || 'Failed to fix and sync')
    } finally {
      setSyncing(false)
    }
  }

  // A "Cannot add or update a child row: a foreign key constraint fails"
  // error means the parent row this one points to was never actually
  // created in the cloud — usually because it was written directly to
  // local SQLite by something that skipped the sync queue. Retrying the
  // child alone can never succeed; the parent has to be (re)created first.
  const handleFixOrphans = async () => {
    setSyncing(true)
    try {
      const res = await window.api.sync.fixOrphanedParents()
      if (!res.success) {
        toast.error(res.error || 'Failed to repair orphaned records')
        return
      }
      const { parentsRepaired, childrenRequeued } = res.data as { parentsRepaired: number; childrenRequeued: number }
      const completed = await triggerSync()
      await refreshAll()
      if (!completed) return
      toast.success(childrenRequeued > 0
        ? `Repaired ${parentsRepaired} missing record(s), requeued ${childrenRequeued} item(s) — syncing`
        : 'No orphaned-parent errors found in the failed queue')
    } catch (e: any) {
      toast.error(e?.message || 'Failed to repair orphaned records')
    } finally {
      setSyncing(false)
    }
  }

  const handleDiagnose = async () => {
    setDiagnosing(true)
    setDiagSteps([])
    try {
      const res = await window.api.sync.diagnose()
      if (res.success) {
        const steps = res.data as DiagStep[]
        setDiagSteps(steps)
        if (steps.every(s => s.ok)) toast.success('All checks passed - sync should work')
        else toast.error('Issue found - check diagnosis below')
      } else {
        toast.error('Diagnose failed: ' + (res as { error?: string }).error)
      }
    } catch (e: any) {
      toast.error(e?.message || 'Diagnose failed')
    } finally {
      setDiagnosing(false)
    }
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <PageHeader
        title="Sync Dashboard"
        subtitle="Offline-first queue, conflict, and cloud synchronization status"
        actions={
          <div className="flex gap-2">
            {canManageSync && (status.failed > 0 || status.pending > 0) && (
              <button onClick={handleFixAndSync} disabled={syncing} className="btn-secondary btn-sm gap-1.5 text-yellow-400">
                <AlertCircle size={14} /> Fix & Retry
              </button>
            )}
            {canManageSync && status.failed > 0 && (
              <button onClick={handleFixOrphans} disabled={syncing} className="btn-secondary btn-sm gap-1.5 text-orange-400" title="Repairs 'foreign key constraint fails' errors by recreating the missing parent record in the cloud first">
                <AlertCircle size={14} /> Fix Missing Records
              </button>
            )}
            {canManageSync && status.failed > 0 && (
              <button onClick={handleResetFailed} className="btn-secondary btn-sm gap-1.5 text-slate-400">
                <AlertCircle size={14} /> Reset Failed
              </button>
            )}
            {canManageSync ? (
              <>
                <button onClick={handleDiagnose} disabled={diagnosing} className="btn-secondary btn-sm gap-1.5">
                  <FlaskConical size={14} className={diagnosing ? 'animate-pulse' : ''} />
                  {diagnosing ? 'Diagnosing...' : 'Diagnose'}
                </button>
                <button onClick={handleSync} disabled={syncing || status.running} className="btn-primary btn-sm gap-1.5">
                  <RefreshCw size={14} className={syncing || status.running ? 'animate-spin' : ''} />
                  {syncing || status.running ? 'Syncing...' : 'Sync Now'}
                </button>
              </>
            ) : (
              <span className="badge-blue">Auto sync enabled</span>
            )}
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {canManageSync && <WalletReviews hasRefused={queue.some(item => item.status === 'rejected')} />}
        {branchHub?.configured && (
          <section className="card p-4 space-y-3" aria-label="Branch server">
            <h3 className="font-semibold text-sm">Branch server · {branchHub.terminal_id}</h3>
            <p className="text-sm">LAN: {branchHub.hub_online ? 'Connected' : 'Offline'} · Bills awaiting Hub: {branchHub.billing_pending || 0} · PostgreSQL: {branchHub.postgres?.configured ? branchHub.postgres.connected ? 'Connected' : 'Reconnecting' : 'Not configured'} · Awaiting PostgreSQL: {branchHub.postgres?.pending || 0}</p>
            {(branchHub.error || branchHub.postgres?.error) && <p role="status" className="text-sm text-yellow-400">{branchHub.error || branchHub.postgres.error}</p>}
            {canManageSync && <div className="flex gap-2 items-end">
              <label className="flex-1 text-xs">Branch server address
                <input aria-label="Branch server address" className="input mt-1" value={hubUrl} onChange={e=>setHubUrl(e.target.value)} placeholder="http://BRANCH-SERVER:4781" />
              </label>
              <button className="btn-secondary btn-sm" onClick={()=>void saveHubUrl()} disabled={savingHubUrl || !hubUrl.trim()}>Save address</button>
            </div>}
          </section>
        )}
        {(status.error || Object.keys(status.pull_errors || {}).length > 0) && (
          <div className="card border border-red-400/40 text-sm" role="alert">
            <p className="text-red-400 font-semibold">Synchronization incomplete</p>
            {status.error && <p>{status.error}</p>}
            {Object.entries(status.pull_errors || {}).map(([table, error]) => (
              <p key={table} className="mt-1"><strong>{table}:</strong> {error}</p>
            ))}
          </div>
        )}
        {!status.error && Object.keys(status.pull_errors || {}).length === 0 && status.warning && (
          <div className="card border border-yellow-400/40 text-sm" role="status">
            <p className="text-yellow-400 font-semibold">Synchronization is continuing with background repair</p>
            <p>{status.warning}</p>
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <StatusCard
            icon={status.online ? Wifi : WifiOff}
            tone={status.online ? 'green' : 'red'}
            value={status.online ? 'Online' : 'Offline'}
            label={status.online ? 'Network available' : 'Working locally'}
          />
          <StatusCard icon={Clock} tone={status.pending > 0 ? 'yellow' : 'green'} value={status.pending} label="Pending sync items" />
          <StatusCard
            icon={(status.failed > 0 || (status.quarantined || 0) > 0) ? AlertCircle : CheckCircle2}
            tone={(status.failed > 0 || (status.quarantined || 0) > 0) ? 'yellow' : 'green'}
            value={status.failed + (status.quarantined || 0)}
            label="Items under repair"
          />
          <StatusCard icon={Activity} tone="blue" value={syncing ? 'Syncing' : 'Ready'} label={canManageSync ? 'Manual and background sync' : 'Automatic background sync'} spinning={syncing} />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="card xl:col-span-2">
            <h3 className="font-semibold text-sm mb-4" style={{ color: 'var(--text-1)' }}>Sync Information</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <InfoRow label="Connection Status" value={status.online ? 'Online' : 'Offline'} valueClass={status.online ? 'text-green-400' : 'text-red-400'} />
              <InfoRow label="Last Successful Sync" value={status.last_sync ? (() => {
                const s = status.last_sync.trim()
                const iso = s.includes('T') ? (s.endsWith('Z') ? s : s + 'Z') : s.replace(' ', 'T') + 'Z'
                const d = new Date(iso)
                return isNaN(d.getTime()) ? 'Never' : d.toLocaleString()
              })() : 'Never'} />
              <InfoRow label="Pending Items" value={String(status.pending)} valueClass={status.pending > 0 ? 'text-yellow-400' : 'text-green-400'} />
              <InfoRow label="Failed Items" value={String(status.failed)} valueClass={status.failed > 0 ? 'text-red-400' : 'text-green-400'} />
              <InfoRow label="Isolated Incoming Items" value={String(status.quarantined || 0)} valueClass={(status.quarantined || 0) > 0 ? 'text-yellow-400' : 'text-green-400'} />
            </div>
          </div>

          <div className="card">
            <h3 className="font-semibold text-sm mb-4" style={{ color: 'var(--text-1)' }}>Offline Guarantees</h3>
            <div className="space-y-3 text-sm" style={{ color: 'var(--text-3)' }}>
              <p>POS billing, product search, invoice hold, receipt printing, returns, and credit sales continue locally.</p>
              <p>Each transaction is stored in SQLite first, then queued for cloud sync when connectivity returns.</p>
            </div>
          </div>
        </div>

        {diagSteps.length > 0 && (
          <div className="card">
            <h3 className="font-semibold text-sm mb-3 flex items-center gap-2" style={{ color: 'var(--text-1)' }}>
              <FlaskConical size={14} className="text-brand-400" /> Diagnosis Results
            </h3>
            <div className="space-y-2">
              {diagSteps.map(s => (
                <div key={s.step} className="flex items-start gap-3 text-sm">
                  {s.ok
                    ? <CheckCircle2 size={16} className="text-green-400 mt-0.5 flex-shrink-0" />
                    : <AlertCircle size={16} className="text-red-400 mt-0.5 flex-shrink-0" />
                  }
                  <div>
                    <span className="font-medium" style={{ color: 'var(--text-1)' }}>{s.step}</span>
                    <span className={`ml-2 text-xs ${s.ok ? 'text-slate-400' : 'text-red-400'}`}>{s.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="card">
          <div className="flex items-center justify-between gap-3 mb-4">
            <h3 className="font-semibold text-sm" style={{ color: 'var(--text-1)' }}>Sync Queue</h3>
            <span className="badge-blue">{queue.length} item{queue.length === 1 ? '' : 's'}</span>
          </div>

          {queue.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr>
                    <th className="table-header">Table</th>
                    <th className="table-header">Operation</th>
                    <th className="table-header">Status</th>
                    <th className="table-header">Attempts</th>
                    <th className="table-header">Last Error</th>
                    <th className="table-header"></th>
                  </tr>
                </thead>
                <tbody>
                  {queue.map(item => (
                    <tr key={item.id} className="table-row">
                      <td className="table-cell font-mono">{item.table_name}</td>
                      <td className="table-cell"><span className={operationClass(item.operation)}>{item.operation}</span></td>
                      <td className="table-cell"><span className={item.status === 'failed' || item.status === 'rejected' ? 'badge-red' : 'badge-yellow'}>{item.status === 'rejected' ? 'refused' : item.status}</span></td>
                      <td className="table-cell">{item.attempts}</td>
                      <td className="table-cell text-red-400 max-w-xs truncate" title={item.last_error || ''}>{item.last_error || '-'}</td>
                      <td className="table-cell text-right">
                        {canManageSync && (
                          <button
                            onClick={async () => {
                              try {
                                const res = await window.api.sync.discardItem(item.id)
                                if (res.success) {
                                  toast.success('Item discarded')
                                  await refreshAll()
                                } else {
                                  toast.error(res.error || 'Failed to discard item')
                                }
                              } catch (e: any) {
                                toast.error(e?.message || 'Failed to discard item')
                              }
                            }}
                            className="text-slate-500 hover:text-red-400 transition-colors"
                            title="Discard this stuck item"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-center py-10">
              <CheckCircle2 size={34} className="text-green-400 mx-auto mb-3" />
              <p className="text-sm font-semibold" style={{ color: 'var(--text-1)' }}>Sync queue is clear</p>
              <p className="text-xs mt-1" style={{ color: 'var(--text-3)' }}>Offline transactions will appear here until they are sent to the cloud ERP.</p>
            </div>
          )}
        </div>

        {quarantine.length > 0 && (
          <div className="card border border-yellow-400/30">
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="font-semibold text-sm text-yellow-400">Incoming Records Under Automatic Repair</h3>
                <p className="text-xs mt-1" style={{ color: 'var(--text-3)' }}>
                  These records are isolated and retried in the background. They do not stop other data from syncing.
                </p>
              </div>
              <span className="badge-yellow">{quarantine.length} item{quarantine.length === 1 ? '' : 's'}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr>
                  <th className="table-header">Table</th>
                  <th className="table-header">Record</th>
                  <th className="table-header">Operation</th>
                  <th className="table-header">Attempts</th>
                  <th className="table-header">Last Error</th>
                </tr></thead>
                <tbody>{quarantine.map(item => (
                  <tr key={item.id} className="table-row">
                    <td className="table-cell font-mono">{item.table_name}</td>
                    <td className="table-cell font-mono max-w-48 truncate" title={item.record_id}>{item.record_id}</td>
                    <td className="table-cell"><span className="badge-yellow">{item.operation}</span></td>
                    <td className="table-cell">{item.attempts}</td>
                    <td className="table-cell text-yellow-400 max-w-md truncate" title={item.last_error}>{item.last_error}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        )}

        <div className="card">
          <h3 className="font-semibold text-sm mb-4" style={{ color: 'var(--text-1)' }}>Sync Architecture</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm" style={{ color: 'var(--text-3)' }}>
            {[
              ['Local-First Operations', 'Every transaction is saved instantly to local SQLite for zero data loss during outages.'],
              ['Background Sync Queue', 'Changes are queued automatically and sent to the cloud ERP when online. Branch staff do not need a manual sync button.'],
              ['Conflict Handling', 'Failed syncs retry before being marked failed so staff can diagnose or retry manually.'],
            ].map(([title, detail], i) => (
              <div key={title} className="rounded-lg border p-4" style={{ borderColor: 'var(--border)', background: 'var(--bg-soft)' }}>
                <div className="w-7 h-7 bg-brand-600/20 rounded-full flex items-center justify-center text-xs font-bold text-brand-400">{i + 1}</div>
                <p className="font-medium mt-3" style={{ color: 'var(--text-1)' }}>{title}</p>
                <p className="text-xs mt-1">{detail}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function StatusCard({ icon: Icon, tone, value, label, spinning }: {
  icon: typeof Wifi
  tone: 'green' | 'red' | 'yellow' | 'blue'
  value: string | number
  label: string
  spinning?: boolean
}) {
  const colors = {
    green: 'bg-green-500/20 text-green-400',
    red: 'bg-red-500/20 text-red-400',
    yellow: 'bg-yellow-500/20 text-yellow-400',
    blue: 'bg-blue-500/20 text-blue-400',
  }
  return (
    <div className="card text-center">
      <div className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto mb-3 ${colors[tone]}`}>
        <Icon size={22} className={spinning ? 'animate-spin' : ''} />
      </div>
      <p className="text-xl font-bold" style={{ color: 'var(--text-1)' }}>{value}</p>
      <p className="text-xs mt-0.5" style={{ color: 'var(--text-3)' }}>{label}</p>
    </div>
  )
}

function InfoRow({ label, value, valueClass = '' }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="flex justify-between gap-4 items-center rounded-lg px-3 py-2" style={{ background: 'var(--bg-soft)' }}>
      <span className="text-sm" style={{ color: 'var(--text-3)' }}>{label}</span>
      <span className={`text-sm font-medium text-right ${valueClass}`} style={valueClass ? undefined : { color: 'var(--text-1)' }}>{value}</span>
    </div>
  )
}

function operationClass(operation: string) {
  if (operation === 'INSERT') return 'badge-green'
  if (operation === 'UPDATE') return 'badge-blue'
  return 'badge-red'
}
