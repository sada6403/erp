import type { IpcMain } from 'electron'
import { getDb } from '../database'
import { createCompanyStore } from '../services/companyWorkspace'
import { CloudApi } from '../services/cloudApi'
import { decryptSecret } from './settings'
import { safeHandle } from './ipcHandler'
import { enqueuSync } from '../services/syncQueue'

const store = createCompanyStore()

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    )
  ])
}

export function registerSyncHandlers(ipcMain: IpcMain) {
  safeHandle(ipcMain, 'sync:status', () => {
    const db = getDb()
    const pending = (db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get() as { c: number }).c
    const failed = (db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status='failed'").get() as { c: number }).c
    const quarantined = (db.prepare("SELECT COUNT(*) as c FROM sync_pull_quarantine WHERE status='pending'").get() as { c: number }).c
    const last = db.prepare("SELECT synced_at FROM sync_queue WHERE status='synced' ORDER BY synced_at DESC LIMIT 1").get() as { synced_at: string } | undefined

    const parseToIso = (val?: string | null): string | undefined => {
      if (!val) return undefined
      const trimmed = val.trim()
      if (!trimmed) return undefined
      if (trimmed.includes('T')) {
        const withZ = trimmed.endsWith('Z') ? trimmed : trimmed + 'Z'
        const d = new Date(withZ)
        return isNaN(d.getTime()) ? undefined : d.toISOString()
      }
      // SQLite datetime('now') is UTC string 'YYYY-MM-DD HH:MM:SS'. Appending Z avoids local timezone skew.
      const withZ = trimmed.replace(' ', 'T') + 'Z'
      const d = new Date(withZ)
      return isNaN(d.getTime()) ? undefined : d.toISOString()
    }

    const latestIso = parseToIso(store.get('last_successful_sync_v2_at') as string | undefined)
    const pullErrors = (store.get('sync_pull_errors') || {}) as Record<string, string>
    return { success: true, data: {
      pending, failed, last_sync: latestIso,
      running: Boolean(store.get('sync_running')),
      error: store.get('sync_cycle_error') || null,
      warning: store.get('sync_cycle_warning') || null,
      quarantined,
      pull_errors: pullErrors,
    } }

  })

  safeHandle(ipcMain, 'sync:queueCount', () => {
    {
      const db = getDb()
      const row = db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get() as { c: number }
      return { success: true, data: row.c }
    }
  })

  safeHandle(ipcMain, 'sync:trigger', async () => {
    {
      const { getSyncService } = await import('../services/syncService')
      const service = getSyncService()
      // Clicking the header sync button while the scheduled cycle is active
      // is a harmless duplicate request. Report the existing work as active
      // instead of showing a red failure toast.
      if (service.isBusy()) return { success: true, data: { inProgress: true } }
      const complete = await service.runOnce()
      if (complete || service.isBusy()) return { success: true, data: { inProgress: !complete } }
      return { success: false, error: String(store.get('sync_cycle_error') || 'Synchronization could not start; retry shortly') }
    }
  })

  safeHandle(ipcMain, 'sync:getPendingDeletions', () => {
    const db = getDb()
    const rows = db.prepare(`
      SELECT * FROM pending_sync_deletions
      WHERE status = 'pending'
      ORDER BY detected_at DESC
    `).all()
    return { success: true, data: rows }
  })

  safeHandle(ipcMain, 'sync:dismissPendingDeletion', (_e, id: string) => {
    const db = getDb()
    db.prepare(`
      UPDATE pending_sync_deletions
      SET status = 'dismissed'
      WHERE id = ?
    `).run(id)
    return { success: true }
  })

let isRefreshing = false

  safeHandle(ipcMain, 'sync:refresh', async () => {
    if (isRefreshing) {
      return { success: false, error: 'Synchronization is already in progress.' }
    }
    isRefreshing = true

    try {
      const db = getDb()
      const { getSyncService } = await import('../services/syncService')
      const service = getSyncService()

      // 1. Verify user session
      const caller = store.get('auth_user') as Record<string, unknown> | undefined
      if (!caller) {
        return { success: false, error: 'Authentication required. Please log in.' }
      }

      // 2. Verify server connectivity
      const settings = store.get('app_settings') as Record<string, unknown> | undefined
      const url = String(settings?.cloud_api_url || '').trim()
      const key = decryptSecret(settings?.cloud_api_key).trim()
      if (!url || !key) {
        return { success: false, error: 'Cloud API is not configured.' }
      }

      const deviceId = (store.get('device_id') as string | undefined) ?? null
      const cloud = new CloudApi({ baseUrl: url, apiKey: key, deviceId })
      try {
        const health = await withTimeout(cloud.health(), 5000, 'Cloud health check')
        if (health.status !== 'ok') {
          return { success: false, error: 'Server health check failed. Please check network connectivity.' }
        }
      } catch (err) {
        return { success: false, error: 'Cannot connect to server. Please check your internet connection and try again.' }
      }

      // 3. Trigger full sync cycle to push offline items and pull latest updates
      const complete = await service.runOnce()
      if (!complete) return { success: false, error: String(store.get('sync_cycle_error') || 'Sync is already running or paused; try again shortly') }

      // 4. Apply all pending deletions and deactivations
      const pending = db.prepare(`
        SELECT * FROM pending_sync_deletions WHERE status = 'pending'
      `).all() as { id: string; table_name: string; record_id: string; action: string; deleted_at: string }[]

      let appliedCount = 0
      let latestDeletedAt = store.get('last_deletion_pull_timestamp') as string || '1970-01-01T00:00:00.000Z'

      db.transaction(() => {
        for (const item of pending) {
          if (item.table_name === 'products') {
            const productId = item.record_id

            // Check if product has ANY historical or transactional references that must preserve data integrity
            let hasReferences = item.action === 'deactivate'

            if (!hasReferences) {
              const checkTables = [
                'invoice_items',
                'stock_transfers',
                'branch_transfer_items',
                'purchase_items',
                'damaged_items',
                'stock_adjustments',
                'customer_order_items',
                'inventory_count_items',
                'chit_schemes',
                'chit_members',
                'commission_rules',
                'quotation_items',
              ]

              for (const tbl of checkTables) {
                try {
                  const check = db.prepare(`SELECT 1 FROM ${tbl} WHERE product_id = ? LIMIT 1`).get(productId)
                  if (check) {
                    hasReferences = true
                    break
                  }
                } catch {
                  // Table might not exist in this environment, ignore
                }
              }

              if (!hasReferences) {
                try {
                  const check = db.prepare(`
                    SELECT 1 FROM stock_movements 
                    WHERE product_id = ? 
                      AND (movement_type IN ('SALE', 'TRANSFER', 'RECEIVE') 
                           OR reference_order_id IS NOT NULL 
                           OR reference_transfer_id IS NOT NULL 
                           OR reference_branch_transfer_id IS NOT NULL) 
                    LIMIT 1
                  `).get(productId)
                  if (check) hasReferences = true
                } catch {}
              }
            }

            if (hasReferences) {
              // Soft-deactivate to protect financial and historical integrity
              db.prepare(`
                UPDATE products
                SET is_active = 0, updated_at = datetime('now')
                WHERE id = ?
              `).run(productId)

              // Zero out stock in active branches so no phantom inventory remains
              try {
                db.prepare(`UPDATE stocks SET quantity = 0, updated_at = datetime('now') WHERE product_id = ?`).run(productId)
              } catch {
                // ignore
              }
            } else {
              // No historical references: safe to delete child records and product
              try { db.prepare('DELETE FROM discounts WHERE product_id = ?').run(productId) } catch {}
              try { db.prepare('DELETE FROM product_batches WHERE product_id = ?').run(productId) } catch {}
              try { db.prepare('DELETE FROM product_uom WHERE product_id = ?').run(productId) } catch {}
              try { db.prepare('DELETE FROM stock_movements WHERE product_id = ?').run(productId) } catch {}
              try { db.prepare('DELETE FROM stocks WHERE product_id = ?').run(productId) } catch {}

              try {
                db.prepare('DELETE FROM products WHERE id = ?').run(productId)
              } catch (delErr) {
                // If ANY unforeseen foreign key reference exists, fallback gracefully to soft-deactivate!
                console.warn(`[Sync:Refresh] Foreign key constraint on product delete (${productId}), soft-deactivating:`, delErr)
                db.prepare(`
                  UPDATE products
                  SET is_active = 0, updated_at = datetime('now')
                  WHERE id = ?
                `).run(productId)
                try { db.prepare(`UPDATE stocks SET quantity = 0, updated_at = datetime('now') WHERE product_id = ?`).run(productId) } catch {}
              }
            }

            db.prepare(`
              UPDATE pending_sync_deletions
              SET status = 'applied'
              WHERE id = ?
            `).run(item.id)

            appliedCount++
            if (item.deleted_at > latestDeletedAt) {
              latestDeletedAt = item.deleted_at
            }
          } else {
            // Non-product deletion
            try {
              db.prepare(`DELETE FROM ${item.table_name} WHERE id = ?`).run(item.record_id)
            } catch {
              try {
                db.prepare(`UPDATE ${item.table_name} SET is_active = 0 WHERE id = ?`).run(item.record_id)
              } catch {}
            }
            db.prepare(`
              UPDATE pending_sync_deletions
              SET status = 'applied'
              WHERE id = ?
            `).run(item.id)
            appliedCount++
          }
        }
      })()

      // Applying staged deletions must not skip unrelated failed tombstones.

      try {
        const { BrowserWindow } = await import('electron')
        const wins = BrowserWindow?.getAllWindows ? BrowserWindow.getAllWindows() : []
        for (const win of wins) {
          if (!win.isDestroyed()) {
            win.webContents.send('sync:pendingDeletionsUpdated')
          }
        }
      } catch {
        // test/headless
      }

      return {
        success: true,
        message: 'Synchronization successful. Latest data applied.',
        appliedCount,
      }
    } finally {
      isRefreshing = false
    }
  })

  safeHandle(ipcMain, 'sync:resetFailed', () => {
    {
      const db = getDb()
      const result = db.prepare(`
        UPDATE sync_queue SET status='pending', attempts=0, failure_cycles=0, next_retry_at=NULL, last_error=NULL
        WHERE status IN ('failed','processing')
      `).run()
      return { success: true, data: result.changes }
    }
  })

  safeHandle(ipcMain, 'sync:diagnose', async () => {
    const steps: { step: string; ok: boolean; detail: string }[] = []
    const settings = store.get('app_settings') as Record<string, unknown> | undefined
    const url = String(settings?.cloud_api_url || '').trim()
    const key = decryptSecret(settings?.cloud_api_key).trim()
    const deviceId = (store.get('device_id') as string | undefined) ?? null

    steps.push({
      step: 'Cloud API Config',
      ok: Boolean(url && key),
      detail: url ? `URL: ${url.slice(0, 60)}` : 'Cloud API URL is not configured',
    })

    let networkOk = false
    let networkDetail = ''
    try {
      if (!url || !key) throw new Error('Cloud API URL/key is missing')
      const health = await withTimeout(
        new CloudApi({ baseUrl: url, apiKey: key, deviceId }).health(),
        10000,
        'Cloud API'
      )
      networkOk = health.status === 'ok' && health.database === 'connected'
      networkDetail = `API: ${health.status}, database: ${health.database}`
    } catch (error) {
      networkDetail = (error as Error).message
    }
    steps.push({ step: 'Cloud API + MySQL', ok: networkOk, detail: networkDetail })

    let queryOk = false
    let queryDetail = ''
    try {
      if (!networkOk) throw new Error('Skipped: cloud API is unreachable. Local data remains queued for automatic retry.')
      if (!url || !key) throw new Error('Cloud API URL/key is missing')
      const db = getDb()
      const activeQueue = (db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get() as { c: number }).c
      if (activeQueue > 0) {
        queryOk = true
        queryDetail = `Skipped while ${activeQueue} item(s) are syncing`
      } else {
        const data = await withTimeout(
          new CloudApi({ baseUrl: url, apiKey: key, deviceId }).changes(
            'categories',
            '1970-01-01T00:00:00.000Z'
          ),
          12000,
          'Cloud query'
        )
        queryOk = true
        queryDetail = `OK (${data.length} rows)`
      }
    } catch (error) {
      queryDetail = (error as Error).message
    }
    steps.push({ step: 'Cloud Query (categories)', ok: queryOk, detail: queryDetail })

    let sqliteOk = false
    let sqliteDetail = ''
    try {
      const db = getDb()
      const pending = (db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('pending','processing')").get() as { c: number }).c
      sqliteOk = true
      sqliteDetail = `${pending} pending item(s) in queue`
    } catch (error) {
      sqliteDetail = (error as Error).message
    }
    steps.push({ step: 'SQLite Queue', ok: sqliteOk, detail: sqliteDetail })
    return { success: true, data: steps }
  })

  safeHandle(ipcMain, 'sync:fixInvoices', () => {
    {
      const db = getDb()
      const user = store.get('auth_user') as Record<string, unknown> | undefined
      const cashierId = (user?.id as string) || 'u9999999-9999-4999-8999-999999999999'
      const items = db.prepare(`
        SELECT id, payload FROM sync_queue
        WHERE table_name='invoices' AND status IN ('pending','failed')
      `).all() as { id: string; payload: string }[]

      for (const item of items) {
        try {
          const payload = JSON.parse(item.payload) as Record<string, unknown>
          if (!payload.cashier_id) {
            payload.cashier_id = cashierId
            if (!payload.status) payload.status = 'completed'
            db.prepare(`
              UPDATE sync_queue
              SET payload=?, attempts=0, failure_cycles=0, next_retry_at=NULL, status='pending', last_error=NULL
              WHERE id=?
            `).run(JSON.stringify(payload), item.id)
          }
        } catch {
          // Skip malformed queue records.
        }
      }

      // Also repair edit_requests or items stuck on reason errors
      const editRequestItems = db.prepare(`
        SELECT id FROM sync_queue
        WHERE (table_name='edit_requests' OR last_error LIKE '%reason%') AND status IN ('pending','failed')
      `).all() as { id: string }[]
      for (const item of editRequestItems) {
        db.prepare(`
          UPDATE sync_queue
          SET attempts=0, failure_cycles=0, next_retry_at=NULL, status='pending', last_error=NULL
          WHERE id=?
        `).run(item.id)
      }

      return { success: true, data: items.length + editRequestItems.length }
    }
  })

  // A record created directly in local SQLite (e.g. by a one-off seeding
  // script, or any future code path that writes the table without going
  // through enqueuSync) can end up with sync_queue entries for its later
  // UPDATEs but no INSERT — the row was never actually created in the
  // cloud database. An UPDATE against a nonexistent row is a silent no-op
  // in MySQL (0 rows affected, no error), so those show as "synced" while
  // the row still doesn't exist there. Every child row that references it
  // by foreign key then fails permanently with a constraint error, no
  // matter how many times it's retried, because the parent it points to
  // was never really created.
  //
  // This detects that pattern from the failed items' own error text (MySQL
  // names the exact FK column and referenced table) and repairs it by
  // re-enqueuing a fresh INSERT for the missing parent from its current
  // local row, then resetting the dependent children so they retry after
  // the parent lands. Restricted to an explicit allow-list of tables (not
  // a dynamic `SELECT * FROM ${table}`) so this can never be pointed at an
  // arbitrary table name parsed out of a server-generated error string.
  const ORPHAN_FIX_PARENT_TABLES: Record<string, string> = {
    chit_schemes: 'SELECT * FROM chit_schemes WHERE id=?',
    chit_members: 'SELECT * FROM chit_members WHERE id=?',
    customers: 'SELECT * FROM customers WHERE id=?',
    agents: 'SELECT * FROM agents WHERE id=?',
  }
  safeHandle(ipcMain, 'sync:fixOrphanedParents', async () => {
    const db = getDb()
    const failed = db.prepare(`
      SELECT id, table_name, record_id, payload, last_error FROM sync_queue WHERE status='failed'
    `).all() as { id: string; table_name: string; record_id: string; payload: string; last_error: string | null }[]

    const fixedParents = new Set<string>()
    let parentsRepaired = 0
    let childrenRequeued = 0

    for (const item of failed) {
      const match = /FOREIGN KEY \(`(\w+)`\) REFERENCES `(\w+)`/.exec(item.last_error || '')
      if (!match) continue
      const [, fkColumn, parentTable] = match
      const parentQuery = ORPHAN_FIX_PARENT_TABLES[parentTable]
      if (!parentQuery) continue

      let payload: Record<string, unknown>
      try { payload = JSON.parse(item.payload) } catch { continue }
      const parentId = payload[fkColumn] as string | undefined
      if (!parentId) continue

      const parentKey = `${parentTable}:${parentId}`
      if (!fixedParents.has(parentKey)) {
        fixedParents.add(parentKey)
        const alreadyInsertedToCloud = db.prepare(`
          SELECT 1 FROM sync_queue WHERE table_name=? AND record_id=? AND operation='INSERT' AND status='synced'
        `).get(parentTable, parentId)
        if (!alreadyInsertedToCloud) {
          const parentRow = db.prepare(parentQuery).get(parentId) as Record<string, unknown> | undefined
          if (parentRow) {
            await enqueuSync(parentTable, parentId, 'INSERT', parentRow)
            parentsRepaired++
          }
        }
      }
      // Fresh attempts, regardless of whether this specific parent needed
      // repair — a child can fail on ITS OWN missing parent while sharing
      // the queue with children of an already-fine parent.
      db.prepare(`UPDATE sync_queue SET status='pending', attempts=0, failure_cycles=0, next_retry_at=NULL, last_error=NULL WHERE id=?`).run(item.id)
      childrenRequeued++
    }

    return { success: true, data: { parentsRepaired, childrenRequeued, scanned: failed.length } }
  })

  safeHandle(ipcMain, 'sync:discardItem', (_event, id: string) => {
    {
      getDb().prepare('DELETE FROM sync_queue WHERE id = ?').run(id)
      return { success: true }
    }
  })

  safeHandle(ipcMain, 'sync:queue', () => {
    {
      const rows = getDb().prepare(`
        SELECT id, table_name, operation, status, attempts, last_error, created_at, synced_at
        FROM sync_queue
        WHERE status IN ('pending','failed','processing','rejected')
        ORDER BY created_at DESC
        LIMIT 100
      `).all()
      return { success: true, data: rows }
    }
  })

  safeHandle(ipcMain, 'sync:quarantine', () => {
    const rows = getDb().prepare(`
      SELECT id, table_name, record_id, operation, attempts, last_error,
             source_updated_at, first_seen_at, last_attempt_at
      FROM sync_pull_quarantine
      WHERE status='pending'
      ORDER BY last_attempt_at DESC
      LIMIT 100
    `).all()
    return { success: true, data: rows }
  })
}
