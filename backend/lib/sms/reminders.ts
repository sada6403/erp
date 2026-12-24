// Automatic reminders (P5), sent through the SMS service so they get its queue, dedupe, blacklist and opt-out:
//  - Smart Buy members: contribution due / overdue (per member, per cycle, per step).
//  - Customers with a credit bill: payment due / overdue.
//  - Agents: a weekly and a monthly "what to collect" summary.
// Safe to run as often as you like: every message has an idempotency key (member + cycle + step, invoice + step, agent + week / month),
// so a second run in the same hour, a restart, or two servers at once never sends twice. Nothing here starts by itself: the cron
// route (or a test) calls runReminders. Everything is Colombo time. Opt-out is honoured for customers (the events are opt-out kind).
import { dueFor } from '../app/collectionsLib'
import type { AppCompany } from '../app/context'
import { getSettings, sendSms, type Q } from './smsService'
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
}
const none = (reason: string): ReminderResult => ({ ran: false, reason, contribution: { checked: 0, queued: 0 }, invoices: { checked: 0, queued: 0 }, agents: { checked: 0, queued: 0 } })

async function enabledEvents(db: Q): Promise<Set<string>> {
  const { rows } = await db.query(`SELECT event_key FROM sms_templates WHERE enabled = 1`)
  return new Set((rows as Row[]).map(r => String(r.event_key)))
}

export async function runReminders(db: Q, now: Date = new Date()): Promise<ReminderResult> {
  if (!(await getSettings(db)).enabled) return none('SMS is switched off')
  const on = await enabledEvents(db)
  const today = colomboDay(now)
  const out: ReminderResult = { ran: true, contribution: { checked: 0, queued: 0 }, invoices: { checked: 0, queued: 0 }, agents: { checked: 0, queued: 0 } }
  const customerTime = inWindow(now, CUSTOMER_HOURS), agentTime = inWindow(now, AGENT_HOURS)
  const wantContribution = customerTime && (on.has('sb_contribution_due') || on.has('sb_contribution_overdue'))
  const wantInvoices = customerTime && (on.has('payment_due') || on.has('payment_overdue'))
  const wantWeekly = agentTime && isAgentWeeklyDay(today) && on.has('agent_collections_weekly')
  const wantMonthly = agentTime && isAgentMonthlyDay(today) && on.has('agent_collections_monthly')
  if (!wantContribution && !wantInvoices && !wantWeekly && !wantMonthly) return none('nothing to do at this hour / day')
  if (wantContribution || wantWeekly || wantMonthly) await memberPass(db, now, today, on, { wantContribution, wantWeekly, wantMonthly }, out)
  if (wantInvoices) await invoicePass(db, today, on, out)
  return out
}

type AgentSum = { count: number; amount: number; overdue: number }
const sum = (m: Map<string, AgentSum>, id: string) => { let s = m.get(id); if (!s) m.set(id, (s = { count: 0, amount: 0, overdue: 0 })); return s }

async function memberPass(db: Q, now: Date, today: string, on: Set<string>, want: { wantContribution: boolean; wantWeekly: boolean; wantMonthly: boolean }, out: ReminderResult) {
  const company = { tp: db } as unknown as AppCompany
  const weekly = new Map<string, AgentSum>(), monthly = new Map<string, AgentSum>()
  const weekEnd = addDays(today, 6), monthEnd = lastOfMonth(today)
  for (let offset = 0; ; offset += BATCH) {
    const { rows } = await db.query(
      `SELECT m.id, m.scheme_id, m.customer_id, m.agent_id, m.status, m.credit_balance, s.name AS scheme_name, s.status AS scheme_status,
              s.contribution_amount, s.start_date, s.late_payment_days, s.late_fee_amount, s.frequency, cu.phone AS customer_phone
         FROM chit_members m JOIN chit_schemes s ON s.id = m.scheme_id LEFT JOIN customers cu ON cu.id = m.customer_id
        WHERE m.status = 'active' AND s.status = 'active' AND s.start_date <= ? ORDER BY m.id LIMIT ${BATCH} OFFSET ${offset}`, [today])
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
      if (!want.wantContribution || !m.customer_phone) continue
      out.contribution.checked++
      const step = pickStep(CONTRIBUTION_STEPS[freq], daysFromDue(d.due_date, today))
      if (!step) continue
      const event = step.kind === 'due' ? 'sb_contribution_due' : 'sb_contribution_overdue'
      if (!on.has(event)) continue
      const r = await sendSms(db, { event, phone: String(m.customer_phone), vars: { scheme: m.scheme_name, amount: money(d.balance_due), due: niceDay(d.due_date) }, key: `${m.id}:${d.cycle_no}:${step.key}` })
      if (r === 'queued') out.contribution.queued++
    }
    if (members.length < BATCH) break
  }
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

async function invoicePass(db: Q, today: string, on: Set<string>, out: ReminderResult) {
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
    const res = await sendSms(db, { event, phone: String(r.phone), vars: { amount: money(r.due_amount), due: niceDay(String(r.due_day)) }, key: `${r.id}:${step.key}` })
    if (res === 'queued') out.invoices.queued++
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
