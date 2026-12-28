// The one SMS service every event calls: queue + retry + dedupe, blacklist / opt-out, delivery log, unit counting, balance.
//
//  sendSms()      validates, builds the text in the shop's chosen languages (default English + Tamil), writes ONE row to sms_log (unique dedupe_key => a retry of the same event is
//                 'duplicate', never a second SMS) and arms the background drain.
//  processDue()   claims queued rows one by one ('queued' -> 'sending' is a single conditional UPDATE, so two workers can never send
//                 the same row), calls the provider, and records sent / retry (backoff, 5 tries) / failed.
//  A row left 'sending' by a crash is NOT re-sent (the provider may already have sent it): it is marked failed "outcome unknown".
//
// PRIVACY: the number and text live in sms_log only (AES-GCM encrypted) until the message is final, then they are wiped. The log keeps
// event, masked number, units, provider message id, status, cost. The API token never appears in the log, an error, or an API reply.
import { createHmac, randomUUID, createHash } from 'crypto'
import { pool, tenantPool } from '../db'
import { ensureTenantCompatibility } from '../auth'
import { appSecretFor } from '../app/context'
import { normalizePhone } from '../app/security'
import { fail } from '../app/http'
import { countSms, type SmsCount } from './units'
import { assemble, categoryOf, EVENT_BY_KEY, SAMPLE_VARS, SMS_EVENTS, unknownVars, BROADCAST_EVENT, LANGS, parseLangs, type Lang, type Texts } from './templates'
import { decryptSecret, encryptSecret, maskSecret, scrubSecret } from './tokenVault'
import { getProvider, providerList, type SmsProvider } from './provider'

export type Q = { query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }
type Row = Record<string, unknown>

export const MAX_ATTEMPTS = 5
export const BACKOFF_MINUTES = [1, 5, 15, 60]
/** A queued message older than this is never sent (an old "your order is out" SMS is worse than none). */
export const STALE_AFTER_HOURS = 24
export const BALANCE_MAX_AGE_MIN = 30

const affected = (r: { rows: unknown[] }) => Number((r.rows as unknown as { affectedRows?: number }).affectedRows ?? 1)
const hashKey = () => appSecretFor('sms-phone-v1')
export const phoneHash = (local: string) => createHmac('sha256', hashKey()).update(`phone:${local}`).digest('hex')
export const maskPhone = (local: string) => `${local.slice(0, 3)}****${local.slice(-3)}`

// ── settings ─────────────────────────────────────────────────────────────────────────
export type SmsSettings = {
  provider: string; enabled: boolean; senderId: string; hasToken: boolean; unitCost: number; lowBalanceUnits: number
  lastBalance: number | null; lastBalanceAt: string | null; updatedBy: string | null; languages: Lang[]
}
async function settingsRow(db: Q): Promise<Row | null> { return ((await db.query(`SELECT * FROM sms_settings WHERE id = 'default'`)).rows[0] as Row | undefined) ?? null }

export async function getSettings(db: Q): Promise<SmsSettings> {
  const r = await settingsRow(db)
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)
  return {
    provider: String(r?.provider ?? 'textlk'), enabled: Number(r?.enabled ?? 0) === 1, senderId: String(r?.sender_id ?? ''),
    hasToken: Boolean(r?.token_enc && decryptSecret(String(r.token_enc))), unitCost: Number(r?.unit_cost ?? 0),
    lowBalanceUnits: Number(r?.low_balance_units ?? 100), lastBalance: r?.last_balance == null ? null : Number(r.last_balance),
    lastBalanceAt: iso(r?.last_balance_at), updatedBy: r?.updated_by ? String(r.updated_by) : null, languages: parseLangs(r?.languages),
  }
}
async function tokenOf(db: Q): Promise<string | null> { return decryptSecret(String((await settingsRow(db))?.token_enc ?? '')) }

export const isLowBalance = (s: SmsSettings) => s.lastBalance !== null && s.lastBalance < s.lowBalanceUnits

/** What the admin page may see: the token is only ever a mask. */
export async function publicSettings(db: Q) {
  const s = await getSettings(db)
  const token = await tokenOf(db)
  return {
    provider: s.provider, providers: providerList(), enabled: s.enabled, sender_id: s.senderId, token_set: s.hasToken, token_masked: maskSecret(token),
    unit_cost: s.unitCost, low_balance_units: s.lowBalanceUnits, balance: s.lastBalance, balance_at: s.lastBalanceAt, low_balance: isLowBalance(s),
    updated_by: s.updatedBy, languages: s.languages, usage: await usageSummary(db),
  }
}

export type SettingsPatch = { provider?: string; enabled?: boolean; sender_id?: string; token?: string | null; unit_cost?: number; low_balance_units?: number; languages?: string[] }
export async function saveSettings(db: Q, p: SettingsPatch, by: string | null): Promise<void> {
  const cur = await getSettings(db)
  const provider = p.provider ?? cur.provider
  if (!getProvider(provider)) fail(400, 'VALIDATION', 'Unknown SMS provider')
  const sender = p.sender_id !== undefined ? String(p.sender_id).trim() : cur.senderId
  if (sender && !/^(\+?\d{8,15}|[A-Za-z0-9]{1,11})$/.test(sender)) fail(400, 'VALIDATION', 'Sender ID: up to 11 letters/digits (no spaces), or a phone number with country code')
  const unitCost = p.unit_cost ?? cur.unitCost
  if (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > 1000) fail(400, 'VALIDATION', 'Cost per unit must be 0 or more')
  const low = p.low_balance_units ?? cur.lowBalanceUnits
  if (!Number.isInteger(low) || low < 0 || low > 10_000_000) fail(400, 'VALIDATION', 'Low-balance warning must be a whole number')
  if (p.languages !== undefined) {
    const bad = p.languages.filter(l => !(LANGS as readonly string[]).includes(String(l).toLowerCase()))
    if (bad.length || p.languages.length === 0) fail(400, 'VALIDATION', 'Choose at least one SMS language: English, Tamil or Sinhala')
  }
  const languages = p.languages !== undefined ? parseLangs(p.languages) : cur.languages
  let tokenEnc: string | null | undefined // undefined = keep, null = clear
  if (p.token !== undefined) {
    const t = p.token === null ? '' : String(p.token).trim()
    if (t && (t.length < 8 || t.length > 300 || /\s/.test(t))) fail(400, 'VALIDATION', 'That does not look like an API token')
    tokenEnc = t ? encryptSecret(t) : null
  }
  const willHaveToken = tokenEnc === undefined ? cur.hasToken : tokenEnc !== null
  const enabled = p.enabled ?? cur.enabled
  if (enabled && provider !== 'dryrun' && (!willHaveToken || !sender)) fail(400, 'VALIDATION', 'Add the API token and the sender ID before switching SMS on')
  await db.query(
    `INSERT INTO sms_settings (id, provider, enabled, sender_id, unit_cost, low_balance_units, languages, updated_by${tokenEnc === undefined ? '' : ', token_enc'})
     VALUES ('default', ?, ?, ?, ?, ?, ?, ?${tokenEnc === undefined ? '' : ', ?'})
     ON DUPLICATE KEY UPDATE provider = VALUES(provider), enabled = VALUES(enabled), sender_id = VALUES(sender_id), unit_cost = VALUES(unit_cost),
       low_balance_units = VALUES(low_balance_units), languages = VALUES(languages), updated_by = VALUES(updated_by)${tokenEnc === undefined ? '' : ', token_enc = VALUES(token_enc)'}`,
    [provider, enabled ? 1 : 0, sender || null, unitCost, low, languages.join(','), by, ...(tokenEnc === undefined ? [] : [tokenEnc])])
}

// ── templates ────────────────────────────────────────────────────────────────────────
export type Estimate = SmsCount & { cost: number }
export function estimateTexts(texts: Partial<Texts>, unitCost: number, vars: Record<string, unknown> = SAMPLE_VARS, langs?: readonly Lang[]): Estimate & { text: string } {
  const a = assemble(texts, vars, langs)
  const c = countSms(a.text)
  return { ...c, cost: round4(c.units * unitCost), text: a.text }
}
const round4 = (n: number) => Math.round(n * 10000) / 10000

async function templateRows(db: Q): Promise<Map<string, Row>> {
  const { rows } = await db.query(`SELECT * FROM sms_templates`)
  return new Map((rows as Row[]).map(r => [String(r.event_key), r]))
}
function textsOf(def: { defaults: Texts }, r?: Row): Texts {
  return { en: r?.text_en != null ? String(r.text_en) : def.defaults.en, ta: r?.text_ta != null ? String(r.text_ta) : def.defaults.ta, si: r?.text_si != null ? String(r.text_si) : def.defaults.si }
}

export async function listTemplates(db: Q) {
  const [rows, s] = await Promise.all([templateRows(db), getSettings(db)])
  return SMS_EVENTS.map(e => {
    const r = rows.get(e.key)
    const texts = textsOf(e, r)
    return {
      key: e.key, group: e.group, label: e.label, category: e.category, vars: e.vars, enabled: Number(r?.enabled ?? 0) === 1,
      texts, defaults: e.defaults, customised: Boolean(r), estimate: estimateTexts(texts, s.unitCost, SAMPLE_VARS, s.languages),
    }
  })
}

export async function saveTemplate(db: Q, key: string, p: { enabled?: boolean; texts?: Partial<Texts> }, by: string | null) {
  const def = EVENT_BY_KEY.get(key)
  if (!def) fail(404, 'NOT_FOUND', 'Unknown SMS event')
  const rows = await templateRows(db)
  const cur = rows.get(key)
  const texts = { ...textsOf(def, cur) }
  if (p.texts) {
    for (const l of LANGS) {
      if (p.texts[l] === undefined) continue
      const t = String(p.texts[l]).replace(/\r/g, '').trim()
      if (t.length > 300) fail(400, 'VALIDATION', `The ${l.toUpperCase()} text is too long (300 characters at most). Short lines keep the SMS cost down.`)
      const bad = unknownVars(t, def.vars)
      if (bad.length) fail(400, 'VALIDATION', `The ${l.toUpperCase()} text uses {${bad.join('}, {')}}, which this event does not provide. Available: ${def.vars.map(v => `{${v}}`).join(' ') || 'none'}`)
      texts[l] = t
    }
    if (!texts.en && !texts.ta && !texts.si) fail(400, 'VALIDATION', 'Write the message in at least one language')
  }
  const enabled = p.enabled ?? Number(cur?.enabled ?? 0) === 1
  await db.query(
    `INSERT INTO sms_templates (event_key, enabled, text_en, text_ta, text_si, updated_by) VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), text_en = VALUES(text_en), text_ta = VALUES(text_ta), text_si = VALUES(text_si), updated_by = VALUES(updated_by)`,
    [key, enabled ? 1 : 0, texts.en, texts.ta, texts.si, by])
}

// ── suppression (blacklist / opt-out) ────────────────────────────────────────────────
export type SuppressionKind = 'blacklist' | 'optout'
export async function suppressionOf(db: Q, hash: string): Promise<SuppressionKind[]> {
  const { rows } = await db.query(`SELECT kind FROM sms_suppressions WHERE phone_hash = ?`, [hash])
  return (rows as Row[]).map(r => String(r.kind) as SuppressionKind)
}
export async function addSuppression(db: Q, phone: string, kind: SuppressionKind, reason: string | null, by: string | null): Promise<void> {
  const local = normalizePhone(phone)
  if (!local) fail(400, 'VALIDATION', 'Enter a Sri Lankan mobile number')
  await db.query(`INSERT INTO sms_suppressions (id, phone_hash, phone_masked, kind, reason, created_by) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE reason = VALUES(reason)`,
    [randomUUID(), phoneHash(local), maskPhone(local), kind, reason, by])
}
export async function removeSuppression(db: Q, id: string): Promise<boolean> { return affected(await db.query(`DELETE FROM sms_suppressions WHERE id = ?`, [id])) > 0 }
export async function listSuppressions(db: Q) {
  const { rows } = await db.query(`SELECT id, phone_masked, kind, reason, created_by, created_at FROM sms_suppressions ORDER BY created_at DESC LIMIT 500`)
  return (rows as Row[]).map(r => ({ id: String(r.id), phone_masked: String(r.phone_masked), kind: String(r.kind), reason: r.reason ? String(r.reason) : null, created_by: r.created_by ? String(r.created_by) : null, created_at: new Date(r.created_at as string).toISOString() }))
}

// ── sending ──────────────────────────────────────────────────────────────────────────
export type SendResult = 'queued' | 'duplicate' | 'gateway_off' | 'event_off' | 'invalid_phone' | 'suppressed' | 'empty'
export type SendOpts = {
  event: string; phone: string | null | undefined; vars?: Record<string, unknown>
  /** Same event + same key => one SMS, however many times it is asked for. */
  key: string
  userId?: string | null
  /** Broadcast / test: the texts to use instead of the event's template. */
  texts?: Partial<Texts>
  /** Admin test send: ignores the on/off switches and opt-out (never the blacklist). */
  force?: boolean
}
const dedupeKey = (event: string, key: string) => { const k = `${event}:${key}`; return k.length <= 190 ? k : `${event}:${createHash('sha256').update(key).digest('hex')}` }

/** True when `event` would actually be queued right now: the gateway is on AND the event's template is enabled. Sends and logs nothing. */
export async function smsEventReady(db: Q, event: string): Promise<boolean> {
  const s = await getSettings(db)
  if (!s.enabled) return false
  const r = (await templateRows(db)).get(event)
  return Number(r?.enabled ?? 0) === 1
}

export async function sendSms(db: Q, o: SendOpts): Promise<SendResult> {
  const s = await getSettings(db)
  if (!s.enabled && !o.force) return 'gateway_off'
  let texts = o.texts
  if (!texts) {
    const def = EVENT_BY_KEY.get(o.event)
    if (!def) fail(400, 'VALIDATION', 'Unknown SMS event')
    const r = (await templateRows(db)).get(o.event)
    if (!o.force && Number(r?.enabled ?? 0) !== 1) return 'event_off'
    texts = textsOf(def, r)
  }
  const local = o.phone ? normalizePhone(o.phone) : null
  if (!local) return 'invalid_phone'
  const hash = phoneHash(local)
  const { text, missing } = assemble(texts, o.vars ?? {}, s.languages)
  if (!text) return 'empty'
  if (missing.length) console.warn(`[sms] ${o.event}: no value for {${missing.join('}, {')}}`)
  const c = countSms(text)
  const dk = dedupeKey(o.event, o.key)

  const sup = await suppressionOf(db, hash)
  const reason = sup.includes('blacklist') ? 'blacklisted' : !o.force && categoryOf(o.event) === 'optout_honoured' && sup.includes('optout') ? 'opted_out' : null
  if (reason) {
    const ins = await db.query(`INSERT IGNORE INTO sms_log (id, event_key, dedupe_key, to_masked, to_hash, units, encoding, status, skip_reason, user_id) VALUES (?,?,?,?,?,?,?,'skipped',?,?)`,
      [randomUUID(), o.event, dk, maskPhone(local), hash, c.units, c.encoding, reason, o.userId ?? null])
    return affected(ins) === 0 ? 'duplicate' : 'suppressed'
  }
  const ins = await db.query(
    `INSERT IGNORE INTO sms_log (id, event_key, dedupe_key, to_masked, to_hash, to_enc, body_enc, units, encoding, status, provider, user_id)
     VALUES (?,?,?,?,?,?,?,?,?,'queued',?,?)`,
    [randomUUID(), o.event, dk, maskPhone(local), hash, encryptSecret(local), encryptSecret(text), c.units, c.encoding, s.provider, o.userId ?? null])
  if (affected(ins) === 0) return 'duplicate'
  scheduleSmsDrain()
  return 'queued'
}

/** For event hooks: an SMS problem must never break the order / payment / sync it hangs off. */
export async function trySms(db: Q, o: SendOpts): Promise<SendResult | 'error'> {
  try { return await sendSms(db, o) } catch (e) { console.error('[sms] enqueue failed', o.event, scrubSecret(e instanceof Error ? e.message : String(e))); return 'error' }
}
export async function smsToCustomer(db: Q, customerId: string | null | undefined, o: Omit<SendOpts, 'phone'>): Promise<SendResult | 'error' | 'no_customer'> {
  if (!customerId) return 'no_customer'
  try {
    const { rows } = await db.query(`SELECT phone FROM customers WHERE id = ?`, [customerId])
    const phone = (rows[0] as Row | undefined)?.phone
    return phone ? await trySms(db, { ...o, phone: String(phone) }) : 'invalid_phone'
  } catch (e) { console.error('[sms] customer lookup failed', scrubSecret(e instanceof Error ? e.message : String(e))); return 'error' }
}

// ── the worker ───────────────────────────────────────────────────────────────────────
export type WorkerOptions = { provider?: SmsProvider; limit?: number }
export type WorkerResult = { processed: number; sent: number; retry: number; failed: number; skipped: number; pending: number }

export async function processDue(db: Q, opt: WorkerOptions = {}): Promise<WorkerResult> {
  const out: WorkerResult = { processed: 0, sent: 0, retry: 0, failed: 0, skipped: 0, pending: 0 }
  // A message that was mid-send when the process died may or may not have gone out: never send it again.
  await db.query(`UPDATE sms_log SET status = 'failed', to_enc = NULL, body_enc = NULL, last_error = 'interrupted: the outcome is unknown, so it was not sent again' WHERE status = 'sending' AND updated_at < DATE_SUB(NOW(), INTERVAL 10 MINUTE)`)
  // Old waiting messages are dropped rather than sent days late.
  await db.query(`UPDATE sms_log SET status = 'skipped', skip_reason = 'expired', to_enc = NULL, body_enc = NULL WHERE status = 'queued' AND created_at < DATE_SUB(NOW(), INTERVAL ${STALE_AFTER_HOURS} HOUR)`)

  const s = await getSettings(db)
  if (!s.enabled) { out.pending = await pendingCount(db); return out }
  const token = await tokenOf(db)
  const provider = opt.provider ?? getProvider(s.provider)
  const { rows } = await db.query(`SELECT * FROM sms_log WHERE status = 'queued' AND next_attempt_at <= NOW() ORDER BY created_at, (event_key = 'membership_receipt') LIMIT ${Math.min(opt.limit ?? 25, 100)}`)
  for (const r of rows as Row[]) {
    const id = String(r.id)
    // The claim: only one worker can move this row from queued to sending.
    if (affected(await db.query(`UPDATE sms_log SET status = 'sending', attempts = attempts + 1 WHERE id = ? AND status = 'queued'`, [id])) === 0) continue
    out.processed++
    const attempts = Number(r.attempts) + 1
    const final = (status: 'sent' | 'failed' | 'skipped', extra: string, vals: unknown[]) =>
      db.query(`UPDATE sms_log SET status = '${status}', to_enc = NULL, body_enc = NULL, ${extra} WHERE id = ?`, [...vals, id])

    const sup = await suppressionOf(db, String(r.to_hash))
    const reason = sup.includes('blacklist') ? 'blacklisted' : categoryOf(String(r.event_key)) === 'optout_honoured' && sup.includes('optout') ? 'opted_out' : null
    if (reason) { await final('skipped', 'skip_reason = ?', [reason]); out.skipped++; continue }
    const to = decryptSecret(String(r.to_enc ?? '')), body = decryptSecret(String(r.body_enc ?? ''))
    if (!provider || !to || !body || (provider.id !== 'dryrun' && (!token || !s.senderId))) {
      await final('failed', 'last_error = ?', [!provider ? 'unknown provider' : !to || !body ? 'the message could not be read' : 'the gateway has no token or sender ID']); out.failed++; continue
    }
    const res = await provider.send({ to: provider.recipient(to), senderId: s.senderId, message: body, token: token ?? '' })
    if (res.ok) {
      const units = res.units && res.units > 0 ? res.units : Number(r.units)
      await final('sent', 'provider = ?, provider_message_id = ?, units = ?, cost = ?, last_error = NULL, sent_at = NOW()', [provider.id, res.providerMessageId, units, res.cost ?? round4(units * s.unitCost)])
      out.sent++
    } else if (res.retryable && attempts < MAX_ATTEMPTS) {
      const wait = BACKOFF_MINUTES[Math.min(attempts, BACKOFF_MINUTES.length) - 1]
      await db.query(`UPDATE sms_log SET status = 'queued', last_error = ?, next_attempt_at = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ?`, [scrubSecret(res.error, token), wait, id])
      out.retry++
    } else {
      await final('failed', 'last_error = ?', [scrubSecret(res.error, token)]); out.failed++
    }
  }
  out.pending = await pendingCount(db)
  if (out.sent > 0) await refreshBalance(db, { onlyIfOlderThanMin: BALANCE_MAX_AGE_MIN, provider: opt.provider }).catch(() => undefined)
  return out
}
const pendingCount = async (db: Q) => Number(((await db.query(`SELECT COUNT(*) AS n FROM sms_log WHERE status IN ('queued','sending')`)).rows[0] as Row)?.n) || 0

// ── balance ──────────────────────────────────────────────────────────────────────────
export async function refreshBalance(db: Q, o: { onlyIfOlderThanMin?: number; provider?: SmsProvider } = {}) {
  const s = await getSettings(db)
  if (o.onlyIfOlderThanMin && s.lastBalanceAt && Date.now() - new Date(s.lastBalanceAt).getTime() < o.onlyIfOlderThanMin * 60_000) return { ok: true as const, units: s.lastBalance ?? 0, cached: true }
  const provider = o.provider ?? getProvider(s.provider)
  const token = await tokenOf(db)
  if (!provider || !token) return { ok: false as const, error: 'Add the API token first', supported: true }
  const r = await provider.balance(token)
  if (r.ok) {
    await db.query(`UPDATE sms_settings SET last_balance = ?, last_balance_at = NOW() WHERE id = 'default'`, [r.units])
    if (r.units < s.lowBalanceUnits) console.warn(`[sms] LOW BALANCE: ${r.units} units left (warning at ${s.lowBalanceUnits})`)
    return { ok: true as const, units: r.units, cached: false }
  }
  return { ok: false as const, error: scrubSecret(r.error, token), supported: r.supported }
}

// ── reading the log ──────────────────────────────────────────────────────────────────
export async function listLog(db: Q, f: { status?: string; event?: string; limit?: number }) {
  const where: string[] = [], vals: unknown[] = []
  if (f.status) { where.push('status = ?'); vals.push(f.status) }
  if (f.event) { where.push('event_key = ?'); vals.push(f.event) }
  const { rows } = await db.query(
    `SELECT id, event_key, to_masked, units, encoding, status, skip_reason, attempts, provider, provider_message_id, cost, last_error, created_at, sent_at
       FROM sms_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ${Math.min(f.limit ?? 100, 500)}`, vals)
  return (rows as Row[]).map(r => ({
    id: String(r.id), event: String(r.event_key), to: String(r.to_masked), units: Number(r.units), encoding: r.encoding ? String(r.encoding) : null, status: String(r.status),
    skip_reason: r.skip_reason ? String(r.skip_reason) : null, attempts: Number(r.attempts), provider: r.provider ? String(r.provider) : null,
    provider_message_id: r.provider_message_id ? String(r.provider_message_id) : null, cost: r.cost == null ? null : Number(r.cost),
    error: r.last_error ? String(r.last_error) : null, created_at: new Date(r.created_at as string).toISOString(), sent_at: r.sent_at ? new Date(r.sent_at as string).toISOString() : null,
  }))
}
export async function usageSummary(db: Q) {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN status='sent' AND sent_at >= DATE_FORMAT(NOW(), '%Y-%m-01') THEN units END),0) AS units_month,
            COALESCE(SUM(CASE WHEN status='sent' AND sent_at >= DATE_FORMAT(NOW(), '%Y-%m-01') THEN cost END),0) AS cost_month,
            SUM(status IN ('queued','sending')) AS queued, SUM(status='failed' AND created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)) AS failed_week FROM sms_log`)
  const r = (rows[0] ?? {}) as Row
  return { units_month: Number(r.units_month) || 0, cost_month: Number(r.cost_month) || 0, queued: Number(r.queued) || 0, failed_week: Number(r.failed_week) || 0 }
}

// ── running it for every company (cron route + the self-arming drain, like email) ─────────
const ready = new Set<string>()
export async function runSmsWorker(dbSchema: string, opt: WorkerOptions = {}): Promise<WorkerResult> {
  if (!ready.has(dbSchema)) { await ensureTenantCompatibility(dbSchema); ready.add(dbSchema) }
  return processDue(tenantPool(dbSchema), opt)
}
export async function runSmsWorkerAll(): Promise<number> {
  const { rows } = await pool.query(`SELECT db_schema FROM companies WHERE app_key IS NOT NULL AND status IN ('active','trial')`)
  let pending = 0
  for (const r of rows as Array<{ db_schema: string }>) {
    try { pending += (await runSmsWorker(r.db_schema)).pending } catch (e) { console.error('[sms] worker failed', scrubSecret(e instanceof Error ? e.message : String(e))) }
  }
  return pending
}
let timer: ReturnType<typeof setTimeout> | null = null
/** No scheduler needed: queueing arms a drain ~2 s later, then every minute while messages wait for a retry. */
export function scheduleSmsDrain(delayMs = 2000, pass = 0): void {
  if (timer || process.env.SMS_DISABLE_DRAIN === '1') return
  timer = setTimeout(async () => {
    timer = null
    let pending = 0
    try { pending = await runSmsWorkerAll() } catch (e) { console.error('[sms] drain failed', scrubSecret(e instanceof Error ? e.message : String(e))) }
    // A second look 30 s later catches rows that were committed just after the first pass.
    if (pass === 0) scheduleSmsDrain(30_000, 1)
    else if (pending > 0) scheduleSmsDrain(60_000, 1)
  }, delayMs)
  timer.unref?.()
}

export { SMS_EVENTS, BROADCAST_EVENT, SAMPLE_VARS }
