// Notification queue: inbox row (always) + notification_jobs row (push) + Expo Push sender.
import { randomUUID } from 'crypto'
import { pool, tenantPool } from '../db'
import { ensureTenantCompatibility } from '../auth'
import type { NotificationChannel, NotificationType } from './contracts/notifications'
import { parseJson, toIso } from './http'
import { queueEmail, runEmailWorker } from './emailService'
import type { EmailType } from './emailTemplates'

type Q = { query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }

export type NotifyInput = {
  userId: string
  type: NotificationType
  channel: NotificationChannel
  title: string
  body: string
  /** Deep link, e.g. lankahome://orders/<id> */
  url?: string | null
  /** Same key => enqueued once */
  dedupeKey?: string
  /** Also email the user (only if they have an address). One email per (type, entityId). */
  email?: { type: EmailType; entityId: string; data?: Record<string, unknown> }
}

/** Never put passwords / OTPs / NIC / phone numbers in title or body. */
export async function enqueueNotification(db: Q, n: NotifyInput): Promise<void> {
  const data = JSON.stringify({ url: n.url ?? null })
  if (n.dedupeKey) {
    const ins = await db.query(
      `INSERT IGNORE INTO notification_jobs (id, user_id, type, channel, title, body, data, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), n.userId, n.type, n.channel, n.title, n.body, data, n.dedupeKey]
    )
    // INSERT IGNORE on a duplicate affects 0 rows: skip the inbox row too.
    if (Number((ins.rows as unknown as { affectedRows?: number }).affectedRows ?? 1) === 0) return
  } else {
    await db.query(
      `INSERT INTO notification_jobs (id, user_id, type, channel, title, body, data) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), n.userId, n.type, n.channel, n.title, n.body, data]
    )
  }
  await db.query(
    `INSERT INTO app_notifications (id, user_id, type, channel, title, body, data) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [randomUUID(), n.userId, n.type, n.channel, n.title, n.body, data]
  )
  if (n.email) await queueEmail(db, { userId: n.userId, ...n.email })
}

const EXPO_URL = 'https://exp.host/--/api/v2/push/send'
const EXPO_RECEIPTS = 'https://exp.host/--/api/v2/push/getReceipts'
const MAX_ATTEMPTS = 5
/** A phone alert about something a day old is noise: such jobs are closed unsent (the in-app inbox keeps the message). */
export const PUSH_EXPIRY_HOURS = 24
const EXPO_TIMEOUT_MS = 10_000
/** Expo's limit of messages in one send request. */
const BATCH = 100

type Tp = ReturnType<typeof tenantPool>
type JobRow = { id: string; user_id: string; type: string; channel: string; title: string; body: string; data: unknown; attempts: number }
type Message = Record<string, unknown> & { to: string }
type Outgoing = { job: JobRow; messages: Message[] }
type Ticket = { status: string; id?: string; message?: string; details?: { error?: string } }
type Receipt = { status: string; details?: { error?: string } }
export interface PushResult { processed: number; sent: number; failed: number; expired: number; dryRun: boolean; busy?: boolean }

function pushEnabled(): boolean {
  return process.env.APP_PUSH_ENABLED === '1'
}

function inQuietHours(settings: Record<string, unknown>): boolean {
  const s = settings.quiet_hours_start, e = settings.quiet_hours_end
  if (typeof s !== 'string' || typeof e !== 'string') return false
  const now = new Date()
  const cur = now.getUTCHours() * 60 + now.getUTCMinutes() + 330 // Sri Lanka UTC+5:30
  const m = (t: string) => { const [h, mm] = t.split(':').map(Number); return (h * 60 + mm) % 1440 }
  const c = cur % 1440, a = m(s), b = m(e)
  return a <= b ? c >= a && c < b : c >= a || c < b
}

/** POST to Expo with a time limit. Answers with its `data`, or why there is none. */
async function expoPost<T>(url: string, body: unknown): Promise<{ data?: T; error?: string }> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...(process.env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
    })
    const j = await res.json().catch(() => null) as { data?: T; errors?: Array<{ code?: string }> } | null
    if (!res.ok || !j?.data) {
      const code = j?.errors?.[0]?.code
      return { error: `HTTP ${res.status}${code ? ` ${code}` : ''}` }
    }
    return { data: j.data }
  } catch (e) {
    return { error: (e as { name?: string } | null)?.name === 'TimeoutError' ? 'timed out' : 'network error' }
  }
}

/** Process one tenant's queue: emails, then push. Push is a dry-run (log only) unless APP_PUSH_ENABLED=1. */
export async function runNotificationWorker(dbSchema: string): Promise<PushResult> {
  await ensureTenantCompatibility(dbSchema)
  // Emails first, independent of the push dry-run flag; EMAIL_MODE / EMAIL_ALLOWLIST decide who may receive mail.
  await runEmailWorker(dbSchema).catch(e => console.error('[email] worker failed', e instanceof Error ? e.message.replace(/\S+@\S+/g, '[email]') : 'error'))
  // Loaded on demand: the SMS module pulls in the app context (rate-limit timers), which plain push-worker callers do not need.
  await import('../sms/smsService').then(m => m.runSmsWorker(dbSchema)).catch(e => console.error('[sms] worker failed', e instanceof Error ? e.message.slice(0, 120) : 'error'))
  return runPushWorker(dbSchema)
}

/** The push half. One run per tenant at a time (MySQL named lock), so overlapping cron calls cannot send a job twice. */
export async function runPushWorker(dbSchema: string): Promise<PushResult> {
  const tp = tenantPool(dbSchema)
  const dryRun = !pushEnabled()
  const name = `push:${dbSchema}`.slice(0, 64)
  const lock = await tp.connect()
  try {
    const got = await lock.query<{ ok: number }>(`SELECT GET_LOCK(?, 0) AS ok`, [name])
    if (Number(got.rows[0]?.ok) !== 1) return { processed: 0, sent: 0, failed: 0, expired: 0, dryRun, busy: true }
    try { return await drainPush(tp, dryRun) } finally { await lock.query(`SELECT RELEASE_LOCK(?)`, [name]) }
  } finally { lock.release() }
}

async function drainPush(tp: Tp, dryRun: boolean): Promise<PushResult> {
  const old = await tp.query(
    `UPDATE notification_jobs SET status='skipped', last_error='expired' WHERE status='pending' AND created_at < DATE_SUB(NOW(), INTERVAL ? HOUR)`, [PUSH_EXPIRY_HOURS])
  const { rows } = await tp.query<JobRow>(
    `SELECT id, user_id, type, channel, title, body, data, attempts FROM notification_jobs
      WHERE status = 'pending' AND next_attempt_at <= NOW() ORDER BY created_at LIMIT 100`
  )
  const out: PushResult = { processed: rows.length, sent: 0, failed: 0, expired: Number((old.rows as unknown as { affectedRows?: number }).affectedRows ?? 0), dryRun }
  let batch: Outgoing[] = []
  let size = 0

  for (const job of rows) {
    const { rows: users } = await tp.query(`SELECT notification_settings FROM app_users WHERE id = ? AND deleted_at IS NULL`, [job.user_id])
    if (!users[0]) { await tp.query(`UPDATE notification_jobs SET status='skipped', last_error='user gone' WHERE id=?`, [job.id]); continue }
    const settings = parseJson<Record<string, unknown>>((users[0] as Record<string, unknown>).notification_settings, {})
    if (settings[job.channel] === false) { await tp.query(`UPDATE notification_jobs SET status='skipped', last_error='disabled by user' WHERE id=?`, [job.id]); continue }
    if (job.channel === 'offers' && inQuietHours(settings)) {
      await tp.query(`UPDATE notification_jobs SET next_attempt_at = DATE_ADD(NOW(), INTERVAL 1 HOUR) WHERE id=?`, [job.id]); continue
    }
    const { rows: devs } = await tp.query<{ expo_push_token: string }>(
      `SELECT expo_push_token FROM app_devices WHERE user_id = ? ORDER BY last_seen_at DESC LIMIT ${BATCH}`, [job.user_id])
    if (!devs.length) { await tp.query(`UPDATE notification_jobs SET status='skipped', last_error='no device' WHERE id=?`, [job.id]); continue }
    const data = parseJson<Record<string, unknown>>(job.data, {})
    const messages: Message[] = devs.map(d => (
      { to: d.expo_push_token, title: job.title, body: job.body, data: { ...data, type: job.type }, channelId: job.channel, sound: 'default', priority: 'high' }))
    if (dryRun) {
      for (const msg of messages) console.log('[push dry-run]', JSON.stringify({ to: msg.to.slice(0, 24) + '...', title: job.title, channel: job.channel }))
      await tp.query(`UPDATE notification_jobs SET status='sent', sent_at=NOW(), last_error='dry-run' WHERE id=?`, [job.id]); out.sent++
      continue
    }
    if (size + messages.length > BATCH) { await sendBatch(tp, batch, out); batch = []; size = 0 }
    batch.push({ job, messages }); size += messages.length
  }
  if (batch.length) await sendBatch(tp, batch, out)
  if (!dryRun) await checkReceipts(tp)
  return out
}

/** All of a job's phones go in one request, so a job gets one verdict and is never resent once any phone accepted it. */
async function sendBatch(tp: Tp, batch: Outgoing[], out: PushResult) {
  const res = await expoPost<Ticket[]>(EXPO_URL, batch.flatMap(b => b.messages))
  let at = 0
  for (const { job, messages } of batch) {
    const accepted: Array<[ticket: string, token: string]> = []
    const errors: string[] = []
    for (const msg of messages) {
      const t = res.data?.[at++]
      if (!t) errors.push(`expo request failed: ${res.error ?? 'no ticket'}`)
      else if (t.status === 'ok') accepted.push([t.id ?? '', msg.to])
      else if (t.details?.error === 'DeviceNotRegistered') await tp.query(`DELETE FROM app_devices WHERE expo_push_token = ?`, [msg.to])
      else errors.push([t.details?.error, t.message].filter(Boolean).join(': ') || 'push error')
    }
    if (accepted.length) {
      await tp.query(`UPDATE notification_jobs SET status='sent', sent_at=NOW(), last_error=? WHERE id=?`, [`ticket:${JSON.stringify(accepted)}`, job.id]); out.sent++
    } else if (errors.length) { await retryJob(tp, job, errors[0]); out.failed++ }
    else await tp.query(`UPDATE notification_jobs SET status='skipped', last_error='token removed' WHERE id=?`, [job.id])
  }
}

async function retryJob(tp: Tp, job: JobRow, err: string) {
  const attempts = job.attempts + 1
  if (attempts >= MAX_ATTEMPTS) {
    await tp.query(`UPDATE notification_jobs SET status='failed', attempts=?, last_error=? WHERE id=?`, [attempts, err.slice(0, 500), job.id])
  } else {
    const mins = Math.pow(2, attempts) // 2,4,8,16 min
    await tp.query(
      `UPDATE notification_jobs SET attempts=?, last_error=?, next_attempt_at = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id=?`,
      [attempts, err.slice(0, 500), mins, job.id]
    )
  }
}

/**
 * Receipts carry the delivery verdict. Dead tokens are removed and the error code is kept on the job
 * ("receipt:error:InvalidCredentials" means the FCM key at Expo is wrong); "failed" when no phone got it.
 */
async function checkReceipts(tp: Tp) {
  const { rows } = await tp.query<{ id: string; last_error: string }>(
    `SELECT id, last_error FROM notification_jobs
      WHERE status='sent' AND last_error LIKE 'ticket:%' AND sent_at < DATE_SUB(NOW(), INTERVAL 2 MINUTE)
        AND sent_at > DATE_SUB(NOW(), INTERVAL 1 DAY) ORDER BY sent_at LIMIT 300`
  )
  const jobs = rows.map(r => ({ id: r.id, tickets: parseJson<Array<[string, string]>>(r.last_error.slice(7), []) })).filter(j => j.tickets.length)
  const ids = jobs.flatMap(j => j.tickets.map(t => t[0]))
  const receipts: Record<string, Receipt> = {}
  for (let i = 0; i < ids.length; i += 300) {
    const res = await expoPost<Record<string, Receipt>>(EXPO_RECEIPTS, { ids: ids.slice(i, i + 300) })
    if (!res.data) { console.error('[push] receipt check failed:', res.error); break } // the next run asks again
    Object.assign(receipts, res.data)
  }
  for (const job of jobs) {
    if (job.tickets.some(([id]) => !receipts[id])) continue // not all ready yet
    const codes: string[] = []
    for (const [id, token] of job.tickets) {
      if (receipts[id].status !== 'error') continue
      const code = receipts[id].details?.error || 'unknown'
      codes.push(code)
      if (code === 'DeviceNotRegistered') await tp.query(`DELETE FROM app_devices WHERE expo_push_token = ?`, [token])
      else console.error('[push] delivery refused:', code)
    }
    await tp.query(`UPDATE notification_jobs SET status=?, last_error=? WHERE id=?`, [
      codes.length === job.tickets.length ? 'failed' : 'sent', codes.length ? `receipt:error:${[...new Set(codes)].join(',')}` : 'receipt:ok', job.id])
  }
}

export async function runNotificationWorkerAll() {
  const { rows } = await pool.query(
    `SELECT db_schema FROM companies WHERE app_key IS NOT NULL AND status IN ('active','trial')`
  )
  const out: Array<Record<string, unknown>> = []
  for (const r of rows as Array<{ db_schema: string }>) {
    try { out.push({ schema: r.db_schema, ...(await runNotificationWorker(r.db_schema)) }) }
    catch (e) { out.push({ schema: r.db_schema, error: e instanceof Error ? e.message : String(e) }) }
  }
  return out
}

export function notificationToDto(r: Record<string, unknown>) {
  const data = parseJson<{ url?: string | null }>(r.data, {})
  return {
    id: String(r.id), type: r.type, channel: r.channel, title: String(r.title), body: String(r.body),
    url: data.url ?? null, read: !!r.read_at, created_at: toIso(r.created_at) as string,
  }
}
