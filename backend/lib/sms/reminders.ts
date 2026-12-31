// Automatic reminders (P5), sent through the SMS service so they get its queue, dedupe, blacklist and opt-out:
//  - Smart Buy members: contribution due / overdue (per member, per cycle, per step).
//  - Customers with a credit bill: payment due / overdue.
//  - Agents: a weekly and a monthly "what to collect" summary.
// Safe to run as often as you like: every message has an idempotency key (member + cycle + step, invoice + step, agent + week / month),
// so a second run in the same hour, a restart, or two servers at once never sends twice. And one person gets at most ONE reminder SMS per day. Nothing here starts by itself: the cron
// route (or a test) calls runReminders. Everything is Colombo time. Opt-out is honoured for customers (the events are opt-out kind).
import { dueFor } from '../app/collectionsLib'
import type { AppCompany } from '../app/context'
import { normalizePhone } from '../app/security'
import { getSettings, phoneHash, sendSms, type Q } from './smsService'
import { enqueueNotification } from '../app/notify'
import {
  AGENT_HOURS, CONTRIBUTION_STEPS, CUSTOMER_HOURS, INVOICE_STEPS, colomboDay, daysFromDue, inWindow, isAgentMonthlyDay, isAgentWeeklyDay, isoWeek, monthKey, pickStep,
  type Frequency,
} from './reminderRules'

type Row = Record<string, unknown>
const BATCH = 500
const MAX_INVOICES = 2000
const money = (n: unknown) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const niceDay = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10)
const lastOfMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).toISOString().slice(0, 10)

export type ReminderResult = {
  ran: boolean; reason?: string
  contribution: { checked: number; queued: number }; invoices: { checked: number; queued: number }; agents: { checked: number; queued: number }
  /** vc16: in-app notifications queued for customers and for agents (independent of the SMS switches) */
  app?: { customers: number; agents: number }
}
const none = (reason: string): ReminderResult => ({ ran: false, reason, contribution: { checked: 0, queued: 0 }, invoices: { checked: 0, queued: 0 }, agents: { checked: 0, queued: 0 } })

async function enabledEvents(db: Q): Promise<Set<string>> {
  const { rows } = await db.query(`SELECT event_key FROM sms_templates WHERE enabled = 1`)
  return new Set((rows as Row[]).map(r => String(r.event_key)))
}

/** One possible customer reminder. The most overdue one wins the day (see `flush`). */
type Candidate = { phone: string; event: string; vars: Record<string, unknown>; key: string; urgency: number; kind: 'contribution' | 'invoices' }
const REMINDER_EVENTS = ['sb_contribution_due', 'sb_contribution_overdue', 'payment_due', 'payment_overdue']
const sqlTime = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ')

/**
 * At most ONE reminder SMS per person (phone number) per Colombo day, across every scheme, cycle and bill: a member who is overdue on
 * three things hears about the most overdue one today, and about the next one on a later day. Anything already queued or sent today
 * counts. Agent summaries are not reminders and are not limited here.
 */
async function flush(db: Q, cands: Candidate[], today: string, out: ReminderResult) {
  if (!cands.length) return
  const startOfDay = new Date(Date.parse(`${today}T00:00:00+05:30`))
  const byPerson = new Map<string, Candidate[]>()
  for (const c of cands) {
    const local = normalizePhone(c.phone)
    if (!local) continue
    const h = phoneHash(local)
    byPerson.set(h, [...(byPerson.get(h) ?? []), c])
  }
  const hashes = [...byPerson.keys()]
  const already = new Set<string>()
  for (let i = 0; i < hashes.length; i += 500) {
    const { rows } = await db.query(
      `SELECT DISTINCT to_hash FROM sms_log WHERE to_hash IN (?) AND event_key IN (?) AND status IN ('queued','sending','sent') AND created_at >= ? AND created_at < ?`,
      [hashes.slice(i, i + 500), REMINDER_EVENTS, sqlTime(startOfDay), sqlTime(new Date(startOfDay.getTime() + 86_400_000))])
    for (const r of rows as Row[]) already.add(String(r.to_hash))
  }
  const existing = new Set<string>() // steps already sent on an earlier day must not take today's one SMS
  const keys = cands.map(c => `${c.event}:${c.key}`)
  for (let i = 0; i < keys.length; i += 500) {
    const { rows } = await db.query(`SELECT dedupe_key FROM sms_log WHERE dedupe_key IN (?)`, [keys.slice(i, i + 500)])
    for (const r of rows as Row[]) existing.add(String(r.dedupe_key))
  }
  for (const [h, list] of byPerson) {
    if (already.has(h)) continue
    const fresh = list.filter(c => !existing.has(`${c.event}:${c.key}`)).sort((a, b) => b.urgency - a.urgency || a.key.localeCompare(b.key))
    for (const c of fresh) { // normally the first one is queued; a refused one (blacklisted, opted out) lets the next try
      const r = await sendSms(db, { event: c.event, phone: c.phone, vars: c.vars, key: c.key })
      if (r === 'queued') { out[c.kind].queued++; break }
      if (r === 'suppressed') break
    }
  }
}

export async function runReminders(db: Q, now: Date = new Date()): Promise<ReminderResult> {
  const smsOn = (await getSettings(db)).enabled
  const on = smsOn ? await enabledEvents(db) : new Set<string>()
  const today = colomboDay(now)
  const cands: Candidate[] = []
  const out: ReminderResult = { ran: true, contribution: { checked: 0, queued: 0 }, invoices: { checked: 0, queued: 0 }, agents: { checked: 0, queued: 0 }, app: { customers: 0, agents: 0 } }
  const customerTime = inWindow(now, CUSTOMER_HOURS), agentTime = inWindow(now, AGENT_HOURS)
  // the in-app reminders (customers + agents) go out in the customer hours whether or not SMS is on; the SMS ones need the gateway and the event switched on
  const wantApp = customerTime
  const wantContribution = customerTime && (on.has('sb_contribution_due') || on.has('sb_contribution_overdue'))
  const wantInvoices = customerTime && (on.has('payment_due') || on.has('payment_overdue'))
  const wantWeekly = agentTime && isAgentWeeklyDay(today) && on.has('agent_collections_weekly')
  const wantMonthly = agentTime && isAgentMonthlyDay(today) && on.has('agent_collections_monthly')
  if (!wantApp && !wantContribution && !wantInvoices && !wantWeekly && !wantMonthly) return none(smsOn ? 'nothing to do at this hour / day' : 'SMS is switched off')
  if (wantApp || wantContribution || wantWeekly || wantMonthly) await memberPass(db, now, today, on, { wantApp, wantContribution, wantWeekly, wantMonthly }, out, cands)
  if (wantInvoices) await invoicePass(db, today, on, out, cands)
  await flush(db, cands, today, out)
  return out
}

type AgentSum = { count: number; amount: number; overdue: number }
const sum = (m: Map<string, AgentSum>, id: string) => { let s = m.get(id); if (!s) m.set(id, (s = { count: 0, amount: 0, overdue: 0 })); return s }

async function memberPass(db: Q, now: Date, today: string, on: Set<string>, want: { wantApp: boolean; wantContribution: boolean; wantWeekly: boolean; wantMonthly: boolean }, out: ReminderResult, cands: Candidate[]) {
  const company = { tp: db } as unknown as AppCompany
  const weekly = new Map<string, AgentSum>(), monthly = new Map<string, AgentSum>()
  const appCustomer: AppReminder[] = []
  const appAgent = new Map<string, AppAgentDigest>()
  const weekEnd = addDays(today, 6), monthEnd = lastOfMonth(today)
  for (let offset = 0; ; offset += BATCH) {
    const { rows } = await db.query(
      `SELECT m.id, m.scheme_id, m.customer_id, m.agent_id, m.status, m.credit_balance, cu.name AS customer_name, s.name AS scheme_name, s.status AS scheme_status,
              s.contribution_amount, s.start_date, s.late_payment_days, s.late_fee_amount, s.frequency, cu.phone AS customer_phone
         FROM chit_members m JOIN chit_schemes s ON s.id = m.scheme_id LEFT JOIN customers cu ON cu.id = m.customer_id
        WHERE m.status = 'active' AND s.status IN ('active','pending') ORDER BY m.id LIMIT ${BATCH} OFFSET ${offset}`)
    const members = rows as Row[]
    if (!members.length) break
    const due = await dueFor(company, members, now)
    for (const m of members) {
      const d = due.get(String(m.id))
      if (!d || d.collectable <= 0.01 || d.balance_due <= 0.01) continue // paid, or waiting for the office to verify
      const freq: Frequency = String(m.frequency) === 'weekly' ? 'weekly' : 'monthly'
      if (m.agent_id) {
        const aid = String(m.agent_id)
        if (want.wantWeekly && freq === 'weekly' && d.due_date <= weekEnd) { const s = sum(weekly, aid); s.count++; s.amount += d.collectable; if (d.is_late) s.overdue++ }
        if (want.wantMonthly && freq === 'monthly' && d.due_date <= monthEnd) { const s = sum(monthly, aid); s.count++; s.amount += d.collectable; if (d.is_late) s.overdue++ }
      }
      const step = pickStep(CONTRIBUTION_STEPS[freq], daysFromDue(d.due_date, today))
      if (step && want.wantApp) {
        appCustomer.push({ customerId: m.customer_id ? String(m.customer_id) : null, memberId: String(m.id), cycle: d.cycle_no, stepKey: step.key, kind: step.kind, scheme: String(m.scheme_name ?? ''), amount: d.balance_due, due: d.due_date })
        // agents hear about one day before and the due day (not the overdue chasers: those are on their collections screen)
        if (m.agent_id && step.kind === 'due') {
          const key = `${String(m.agent_id)}:${step.offset}`
          const g = appAgent.get(key) ?? { agentId: String(m.agent_id), offset: step.offset, names: [], count: 0, amount: 0 }
          g.count++; g.amount += d.balance_due; if (g.names.length < 4) g.names.push(String(m.customer_name ?? 'Member')); appAgent.set(key, g)
        }
      }
      if (!want.wantContribution || !m.customer_phone) continue
      out.contribution.checked++
      if (!step) continue
      const event = step.kind === 'due' ? 'sb_contribution_due' : 'sb_contribution_overdue'
      if (!on.has(event)) continue
      cands.push({ phone: String(m.customer_phone), event, vars: { scheme: m.scheme_name, amount: money(d.balance_due), due: niceDay(d.due_date) }, key: `${m.id}:${d.cycle_no}:${step.key}`, urgency: daysFromDue(d.due_date, today), kind: 'contribution' })
    }
    if (members.length < BATCH) break
  }
  if (want.wantApp) await queueAppReminders(db, today, appCustomer, [...appAgent.values()], out)
  if (want.wantWeekly || want.wantMonthly) {
    const { rows } = await db.query(`SELECT id, phone FROM agents WHERE status = 'active' AND phone IS NOT NULL AND phone <> ''`)
    for (const a of rows as Row[]) {
      const id = String(a.id)
      for (const [map, event, key, wanted] of [
        [weekly, 'agent_collections_weekly', `wk:${isoWeek(today)}`, want.wantWeekly],
        [monthly, 'agent_collections_monthly', `mo:${monthKey(today)}`, want.wantMonthly],
      ] as const) {
        const s = map.get(id)
        if (!wanted || !s || s.count === 0) continue
        out.agents.checked++
        const r = await sendSms(db, { event, phone: String(a.phone), vars: { count: s.count, amount: money(s.amount), overdue: s.overdue }, key: `${id}:${key}` })
        if (r === 'queued') out.agents.queued++
      }
    }
  }
}

type AppReminder = { customerId: string | null; memberId: string; cycle: number; stepKey: string; kind: 'due' | 'overdue'; scheme: string; amount: number; due: string }
type AppAgentDigest = { agentId: string; offset: number; names: string[]; count: number; amount: number }

/**
 * vc16: the in-app side of the reminders. Every unpaid member gets a notification on the steps (one day before, the due day, then overdue); the agent who
 * registered them gets ONE digest per day and step ("3 payments due tomorrow: A, B, C"). Dedupe keys make a re-run (or two servers) harmless. Never throws.
 */
async function queueAppReminders(db: Q, today: string, customers: AppReminder[], digests: AppAgentDigest[], out: ReminderResult) {
  const counts = out.app ?? (out.app = { customers: 0, agents: 0 })
  try {
    const cids = [...new Set(customers.map(c => c.customerId).filter((x): x is string => !!x))]
    const userOf = new Map<string, string>()
    for (let i = 0; i < cids.length; i += 500) {
      const { rows } = await db.query(`SELECT id, customer_id FROM app_users WHERE customer_id IN (?) AND deleted_at IS NULL AND status = 'active'`, [cids.slice(i, i + 500)])
      for (const r of rows as Row[]) if (!userOf.has(String(r.customer_id))) userOf.set(String(r.customer_id), String(r.id))
    }
    for (const c of customers) {
      const uid = c.customerId ? userOf.get(c.customerId) : undefined
      if (!uid) continue
      const when = c.kind === 'overdue' ? `was due on ${niceDay(c.due)}` : c.stepKey === 'd-1' ? `is due tomorrow (${niceDay(c.due)})` : `is due today`
      await enqueueNotification(db, {
        userId: uid, type: 'payment_due', channel: 'smartbuy', url: 'lankahome://schemes', dedupeKey: `payrem:${c.memberId}:${c.cycle}:${c.stepKey}`,
        title: c.kind === 'overdue' ? 'Smart Buy payment overdue' : c.stepKey === 'd-1' ? 'Smart Buy payment due tomorrow' : 'Smart Buy payment due today',
        body: `${c.scheme}: your payment of Rs ${money(c.amount)} ${when}.` })
      counts.customers++
    }
    const aids = [...new Set(digests.map(d => d.agentId))]
    const agentUser = new Map<string, string[]>()
    for (let i = 0; i < aids.length; i += 500) {
      const { rows } = await db.query(`SELECT id, agent_id FROM app_users WHERE agent_id IN (?) AND deleted_at IS NULL AND status = 'active'`, [aids.slice(i, i + 500)])
      for (const r of rows as Row[]) agentUser.set(String(r.agent_id), [...(agentUser.get(String(r.agent_id)) ?? []), String(r.id)])
    }
    for (const d of digests) {
      const when = d.offset === -1 ? 'tomorrow' : 'today'
      const more = d.count > d.names.length ? ` and ${d.count - d.names.length} more` : ''
      for (const uid of agentUser.get(d.agentId) ?? []) {
        await enqueueNotification(db, {
          userId: uid, type: 'payment_due', channel: 'smartbuy', url: 'lankahome://members', dedupeKey: `payrem-agent:${d.agentId}:${today}:${d.offset}`,
          title: d.offset === -1 ? 'Payments due tomorrow' : 'Payments due today',
          body: `${d.count} member payment${d.count === 1 ? '' : 's'} (Rs ${money(d.amount)}) due ${when}: ${d.names.join(', ')}${more}.` })
        counts.agents++
      }
    }
  } catch (e) { console.error('[reminders] in-app reminders failed', e) }
}

async function invoicePass(db: Q, today: string, on: Set<string>, out: ReminderResult, cands: Candidate[]) {
  const { rows } = await db.query(
    `SELECT i.id, i.due_amount, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS due_day, cu.phone
       FROM invoices i JOIN customers cu ON cu.id = i.customer_id
      WHERE i.due_amount > 0.01 AND i.due_date IS NOT NULL AND i.status NOT IN ('draft','cancelled') AND (i.bill_type IS NULL OR i.bill_type <> 'QUOTATION')
        AND cu.phone IS NOT NULL AND cu.phone <> '' AND DATE(i.due_date) BETWEEN ? AND ? ORDER BY i.due_date LIMIT ${MAX_INVOICES}`, [addDays(today, -45), addDays(today, 3)])
  for (const r of rows as Row[]) {
    out.invoices.checked++
    const step = pickStep(INVOICE_STEPS, daysFromDue(String(r.due_day), today))
    if (!step) continue
    const event = step.kind === 'due' ? 'payment_due' : 'payment_overdue'
    if (!on.has(event)) continue
    cands.push({ phone: String(r.phone), event, vars: { amount: money(r.due_amount), due: niceDay(String(r.due_day)) }, key: `${r.id}:${step.key}`, urgency: daysFromDue(String(r.due_day), today), kind: 'invoices' })
  }
}

/** Every company that has the app switched on (same list the SMS worker walks). One failing company never stops the others. */
export async function runRemindersAll(now: Date = new Date()): Promise<Array<{ db_schema: string } & Partial<ReminderResult> & { error?: string }>> {
  const { pool, tenantPool } = await import('../db')
  const { ensureTenantCompatibility } = await import('../auth')
  const { rows } = await pool.query(`SELECT db_schema FROM companies WHERE app_key IS NOT NULL AND status IN ('active','trial')`)
  const results: Array<{ db_schema: string } & Partial<ReminderResult> & { error?: string }> = []
  for (const r of rows as Array<{ db_schema: string }>) {
    try { await ensureTenantCompatibility(r.db_schema); results.push({ db_schema: r.db_schema, ...(await runReminders(tenantPool(r.db_schema), now)) }) }
    catch (e) { results.push({ db_schema: r.db_schema, error: e instanceof Error ? e.message.slice(0, 120) : 'error' }) }
  }
  return results
}
