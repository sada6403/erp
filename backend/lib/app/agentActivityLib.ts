// POS admin (company key): what each agent collected in a week and a month, and what they did. Read only, no phone numbers.
// "Confirmed" money counts exactly like the Sales Team achievement; app cash the branch has not approved yet is "waiting".
import type { AppCompany } from './context'
import { fail, round2, toIso } from './http'
import { NOT_A_SALE, periodRange } from './staffLib'
import type { ActivityDto, ActivityResponse, AgentCollectionsResponse, AgentFiguresDto } from './contracts/agentActivity'

type Row = Record<string, unknown>
export const COLOMBO_MS = 5.5 * 3600 * 1000
export const DAY_MS = 24 * 3600 * 1000
const MAX_DAYS = 93
export const ACTIVITY_LIMIT = 200
const CONFIRMED = `status NOT IN ('rejected','cancelled','pending','pending_verification','failed')`
const WAITING = `status IN ('pending','pending_verification')`

const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** A calendar date as milliseconds at 00:00 UTC; rejects impossible dates such as 2026-02-30. */
export function parseDay(v: string, field: string): number {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN
  if (!Number.isFinite(ms) || isoDay(ms) !== v) fail(400, 'VALIDATION', `${field} must be a date (YYYY-MM-DD)`)
  return ms
}
export const today = () => isoDay(Date.now() + COLOMBO_MS)
/** Sri Lanka days [first, last] as a UTC range [from, to). */
export const utcRange = (first: number, last: number) => ({ from: sqlTime(first - COLOMBO_MS), to: sqlTime(last + DAY_MS - COLOMBO_MS) })

/** The Monday to Sunday week that holds the given day (today when empty). */
export function weekOf(day?: string | null) {
  const ms = parseDay(day || today(), 'week')
  const monday = ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS
  const sunday = monday + 6 * DAY_MS
  return { start: isoDay(monday), end: isoDay(sunday), ...utcRange(monday, sunday) }
}

const emptyFigures = (): AgentFiguresDto => ({ confirmed: 0, confirmed_count: 0, waiting: 0, waiting_count: 0, rejected_count: 0, new_members: 0, visits: 0, deliveries: 0 })

async function figures(company: AppCompany, range: { from: string; to: string }): Promise<Map<string, AgentFiguresDto>> {
  const out = new Map<string, AgentFiguresDto>()
  const of = (id: unknown) => { const k = String(id); let f = out.get(k); if (!f) { f = emptyFigures(); out.set(k, f) } return f }
  const p = [range.from, range.to]
  const money = await company.tp.query<Row>(
    `SELECT collected_by_agent_id AS id,
            SUM(CASE WHEN ${CONFIRMED} THEN amount ELSE 0 END) AS confirmed, SUM(CASE WHEN ${CONFIRMED} THEN 1 ELSE 0 END) AS confirmed_count,
            SUM(CASE WHEN ${WAITING} THEN amount ELSE 0 END) AS waiting, SUM(CASE WHEN ${WAITING} THEN 1 ELSE 0 END) AS waiting_count,
            SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count
       FROM chit_contributions WHERE collected_by_agent_id IS NOT NULL AND paid_at >= ? AND paid_at < ? GROUP BY collected_by_agent_id`, p)
  for (const r of money.rows) {
    Object.assign(of(r.id), {
      confirmed: round2(Number(r.confirmed) || 0), confirmed_count: Number(r.confirmed_count) || 0,
      waiting: round2(Number(r.waiting) || 0), waiting_count: Number(r.waiting_count) || 0, rejected_count: Number(r.rejected_count) || 0,
    })
  }
  const counts: Array<['new_members' | 'visits' | 'deliveries', string]> = [
    ['new_members', `SELECT agent_id AS id, COUNT(*) AS n FROM chit_members WHERE agent_id IS NOT NULL AND created_at >= ? AND created_at < ? GROUP BY agent_id`],
    ['visits', `SELECT staff_id AS id, COUNT(*) AS n FROM field_visits WHERE visited_at >= ? AND visited_at < ? GROUP BY staff_id`],
    ['deliveries', `SELECT assigned_agent_id AS id, COUNT(*) AS n FROM customer_orders WHERE assigned_agent_id IS NOT NULL AND status = 'delivered' AND delivered_at >= ? AND delivered_at < ? GROUP BY assigned_agent_id`],
  ]
  for (const [key, sql] of counts) for (const r of (await company.tp.query<Row>(sql, p)).rows) of(r.id)[key] = Number(r.n) || 0
  return out
}

/** Every active agent, plus anyone else with something to show in either range. */
export async function collectionSummary(company: AppCompany, weekDay: string | null, month: string): Promise<AgentCollectionsResponse> {
  const week = weekOf(weekDay)
  const [byWeek, byMonth] = [await figures(company, week), await figures(company, periodRange(month))]
  const members = new Map((await company.tp.query<Row>(
    `SELECT agent_id AS id, COUNT(*) AS n FROM chit_members WHERE agent_id IS NOT NULL AND COALESCE(status,'active') <> 'withdrawn' GROUP BY agent_id`)).rows
    .map(r => [String(r.id), Number(r.n) || 0]))
  const agents = new Map((await company.tp.query<Row>(
    `SELECT a.id, a.code, a.name, a.status, b.name AS branch_name FROM agents a LEFT JOIN branches b ON b.id = a.branch_id`)).rows
    .map(r => [String(r.id), r]))
  const ids = new Set<string>([...byWeek.keys(), ...byMonth.keys(), ...members.keys()])
  for (const [id, a] of agents) if (String(a.status ?? 'active') === 'active') ids.add(id)
  const items = [...ids].map(id => {
    const a = agents.get(id)
    return {
      agent_id: id, name: a ? String(a.name) : 'Unknown agent', code: a?.code ? String(a.code) : null,
      branch_name: a?.branch_name ? String(a.branch_name) : null, active: !!a && String(a.status ?? 'active') === 'active',
      members: members.get(id) ?? 0, week: byWeek.get(id) ?? emptyFigures(), month: byMonth.get(id) ?? emptyFigures(),
    }
  }).sort((x, y) => (y.month.confirmed + y.month.waiting) - (x.month.confirmed + x.month.waiting) || x.name.localeCompare(y.name))
  return { month, week: { start: week.start, end: week.end }, items }
}

/** One agent's log between two Sri Lanka days, newest first. Orders placed for a customer are not recorded anywhere yet. */
export async function agentActivity(company: AppCompany, staffId: string, fromDay: string, toDay: string): Promise<ActivityResponse> {
  const first = parseDay(fromDay, 'from')
  const last = parseDay(toDay, 'to')
  if (last < first) fail(400, 'VALIDATION', 'from must not be after to')
  if ((last - first) / DAY_MS >= MAX_DAYS) fail(400, 'VALIDATION', `Choose at most ${MAX_DAYS} days`)
  const agent = (await company.tp.query<Row>(`SELECT id, code, name FROM agents WHERE id = ? LIMIT 1`, [staffId])).rows[0]
  if (!agent) fail(404, 'NOT_FOUND', 'Not found')
  const code = agent.code ? String(agent.code) : null
  const { from, to } = utcRange(first, last)
  const items: ActivityDto[] = []
  let truncated = false
  const text = (v: unknown) => (v ? String(v) : null)
  const add = async (type: ActivityDto['type'], sql: string, p: unknown[]) => {
    const { rows } = await company.tp.query<Row>(`${sql} ORDER BY at DESC LIMIT ${ACTIVITY_LIMIT + 1}`, p)
    if (rows.length > ACTIVITY_LIMIT) truncated = true
    for (const r of rows.slice(0, ACTIVITY_LIMIT)) {
      items.push({ type, id: String(r.id), at: toIso(r.at) as string, who: text(r.who), ref: text(r.ref), amount: r.amount == null ? null : round2(Number(r.amount) || 0), status: text(r.status), note: text(r.note) })
    }
  }
  await add('collection',
    `SELECT k.id, k.paid_at AS at, cu.name AS who, k.receipt_number AS ref, k.amount, k.status, s.name AS note
       FROM chit_contributions k LEFT JOIN chit_members m ON m.id = k.member_id LEFT JOIN customers cu ON cu.id = m.customer_id LEFT JOIN chit_schemes s ON s.id = k.scheme_id
      WHERE k.collected_by_agent_id = ? AND k.paid_at >= ? AND k.paid_at < ?`, [staffId, from, to])
  await add('visit',
    `SELECT v.id, v.visited_at AS at, COALESCE(cu.name, v.prospect_name) AS who, NULL AS ref, NULL AS amount, v.outcome AS status,
            NULLIF(CONCAT_WS(' · ', IF(v.gps_missing = 1, 'No GPS', NULL), v.reason, v.notes), '') AS note
       FROM field_visits v LEFT JOIN customers cu ON cu.id = v.customer_id
      WHERE v.staff_id = ? AND v.visited_at >= ? AND v.visited_at < ?`, [staffId, from, to])
  await add('member',
    `SELECT m.id, m.created_at AS at, cu.name AS who, NULL AS ref, NULL AS amount, m.status, s.name AS note
       FROM chit_members m LEFT JOIN customers cu ON cu.id = m.customer_id LEFT JOIN chit_schemes s ON s.id = m.scheme_id
      WHERE m.agent_id = ? AND m.created_at >= ? AND m.created_at < ?`, [staffId, from, to])
  await add('delivery',
    `SELECT o.id, o.delivered_at AS at, o.customer_name AS who, o.order_number AS ref, o.total_amount AS amount, o.status, NULL AS note
       FROM customer_orders o WHERE o.assigned_agent_id = ? AND o.status = 'delivered' AND o.delivered_at >= ? AND o.delivered_at < ?`, [staffId, from, to])
  await add('sale',
    `SELECT i.id, i.created_at AS at, c.name AS who, i.invoice_number AS ref, i.total_amount AS amount, i.status, NULL AS note
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
      WHERE (i.agent_id = ? OR (i.agent_id IS NULL AND ? IS NOT NULL AND i.agent_code = ?)) AND i.status NOT IN ${NOT_A_SALE} AND i.created_at >= ? AND i.created_at < ?`,
    [staffId, code, code, from, to])
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  return { agent_id: staffId, name: String(agent.name), code, from: fromDay, to: toDay, items, truncated }
}
