// "Has this order moved on the server since this PC last heard?" Asked just before the POS changes an order's status, so
// a stale screen cannot overwrite e.g. a customer's cancellation or the delivery agent's progress.
import type Database from 'better-sqlite3'
import { CloudApi } from './cloudApi'
import { createCompanyStore } from './companyWorkspace'
import { isTestingMode } from './testingMode'
import { decryptSecret } from '../ipc/settings'
import { label } from './orderBook'

type Local = { id: string; status: string; invoice_id: string | null }

export interface ServerCheck {
  /** Order id → why it must be left alone. */
  changed: Map<string, string>
  /** Set when the server could not be asked: the change is saved on this PC without that check. */
  warning?: string
}

export const UNCHECKED_WARNING = 'Could not check the server for newer changes (offline or unreachable). Saved on this PC.'
const FLOW = ['pending', 'confirmed', 'processing', 'preparing', 'ready_for_delivery', 'dispatched', 'in_transit', 'delivered']
// Short, because someone is waiting at the counter.
const TIMEOUT_MS = 6_000

const store = createCompanyStore()

/** Null when this PC is not connected to a cloud: there is no server copy to differ from. */
function cloudApi(): CloudApi | null {
  if (isTestingMode()) return null
  const settings = (store.get('app_settings') as Record<string, unknown> | undefined) || {}
  const baseUrl = String(settings.cloud_api_url || '').trim()
  const apiKey = decryptSecret(settings.cloud_api_key).trim()
  if (!baseUrl || !apiKey) return null
  return new CloudApi({ baseUrl, apiKey, deviceId: (store.get('device_id') as string | undefined) ?? null })
}

function difference(local: Local, server: Record<string, unknown> | undefined, unsent: boolean): string | null {
  if (!server) return unsent ? null : 'Not found on the server. Sync and try again'
  if (server.invoice_id && !local.invoice_id) return 'Invoiced on another device. Sync and try again'
  const status = String(server.status)
  if (status === local.status) return null
  // A change this PC has not sent yet leaves the server a step behind, which is not someone else's change.
  const behind = FLOW.indexOf(status)
  if (unsent && behind >= 0 && behind < FLOW.indexOf(local.status)) return null
  return `Changed to ${label(status)} on the server. It updates here after the next sync`
}

export async function checkServer(db: Database.Database, orders: Local[]): Promise<ServerCheck> {
  const changed = new Map<string, string>()
  const cloud = orders.length ? cloudApi() : null
  if (!cloud) return { changed }
  let rows: Record<string, unknown>[]
  try {
    rows = await cloud.related('customer_orders', 'id', orders.map(o => o.id), TIMEOUT_MS)
  } catch (err) {
    console.warn('[Orders] Server status check failed:', (err as Error).message)
    return { changed, warning: UNCHECKED_WARNING }
  }
  const byId = new Map(rows.map(r => [String(r.id), r]))
  const unsent = db.prepare("SELECT 1 FROM sync_queue WHERE table_name='customer_orders' AND record_id=? AND status IN ('pending','processing','failed') LIMIT 1")
  for (const order of orders) {
    const reason = difference(order, byId.get(order.id), Boolean(unsent.get(order.id)))
    if (reason) changed.set(order.id, reason)
  }
  return { changed }
}
