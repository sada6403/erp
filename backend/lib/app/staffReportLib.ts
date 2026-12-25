// P7: staff & sales dashboard and reports. ONE engine feeds the POS dashboard, the POS reports (and their Excel / PDF export) and the app.
// It reuses the P4 / sales-force rules instead of inventing new ones: sales = invoices net of wallet part and returns, collections = confirmed Smart Buy
// cash (waiting cash is shown apart), overdue = the same test the member profile uses, targets = staff_targets.
// Who may see whom is decided here, on the server, from `ReportScope`:
//   all    -> Super Admin (POS) and office staff (Director / AGM with company scope)
//   branch -> a POS branch admin (scope_branch_id): people whose branch is theirs
//   ids    -> an app user: themself plus everyone below them in staff_assignments (a field officer: only themself)
import type { AppCompany, AppUserCtx } from './context'
import { fail, round2 } from './http'
import { NOT_A_SALE, loadOrg, scopeOf } from './staffLib'
import { DAY_MS, isoDay, parseDay, today, utcRange, weekOf } from './agentActivityLib'
import { dueFor } from './collectionsLib'

type Row = Record<string, unknown>
const MAX_DAYS = 93

export type RangePreset = 'today' | 'week' | 'month' | 'custom'
export type ReportRange = { preset: RangePreset; from_day: string; to_day: string; from: string; to: string; days: number }
export type GroupBy = 'staff' | 'branch' | 'region'
export type ReportScope = { kind: 'all' } | { kind: 'branch'; branchId: string } | { kind: 'ids'; ids: string[] }

/** today / this week (Monday to Sunday) / this month, or a custom Sri Lanka date range of at most 93 days. */
export function resolveRange(q: { range?: string | null; from?: string | null; to?: string | null }, now = today()): ReportRange {
  const preset = (q.range || (q.from && q.to ? 'custom' : 'month')) as RangePreset
  let first: string, last: string
  if (preset === 'today') { first = last = now }
  else if (preset === 'week') { const w = weekOf(now); first = w.start; last = w.end }
  else if (preset === 'month') {
    const ms = parseDay(now, 'month'); const d = new Date(ms)
    first = isoDay(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); last = isoDay(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))
  } else if (preset === 'custom') {
    if (!q.from || !q.to) fail(400, 'VALIDATION', 'from and to are required')
    first = q.from; last = q.to
  } else fail(400, 'VALIDATION', 'range must be today, week, month or custom')
  const a = parseDay(first, 'from'), b = parseDay(last, 'to')
  if (b < a) fail(400, 'VALIDATION', 'from must not be after to')
  const days = Math.round((b - a) / DAY_MS) + 1
  if (days > MAX_DAYS) fail(400, 'VALIDATION', `Choose at most ${MAX_DAYS} days`)
  return { preset, from_day: first, to_day: last, ...utcRange(a, b), days }
}

export function parseGroup(v: string | null | undefined): GroupBy {
  if (!v) return 'staff'
  if (v !== 'staff' && v !== 'branch' && v !== 'region') fail(400, 'VALIDATION', 'group_by must be staff, branch or region')
  return v
}

/** Scope of an app caller. Office staff (company scope) see everyone; others see themself and the people below them. */
export async function appReportScope(company: AppCompany, user: AppUserCtx): Promise<ReportScope> {
  if (!user.agentId) fail(403, 'FORBIDDEN', 'Not part of the sales team')
  const scope = await scopeOf(company, user)
  if (!scope) return { kind: 'ids', ids: [user.agentId] }
  const me = scope.org.byStaff.get(scope.staffId)
  if (me?.scopeType === 'company') {
    const office = await company.tp.query(`SELECT 1 FROM staff_profiles WHERE agent_id = ? AND kind = 'office' LIMIT 1`, [scope.staffId]).catch(() => ({ rows: [] }))
    if (office.rows.length) return { kind: 'all' }
  }
  return { kind: 'ids', ids: [scope.staffId, ...scope.subtree] }
}

export type StaffRow = {
  staff_id: string; code: string | null; name: string; status: string
  branch_id: string | null; branch_name: string | null; region_id: string | null; region_name: string | null
  level: string | null; reports_to: string | null
  sales_amount: number; invoices: number
  orders: number; on_behalf_orders: number; orders_amount: number
  members: number; new_members: number
  /** M7: Smart Buy customers this person registered in the range, and the membership fees they collected (kept apart from sales / achieved) */
  sb_registered: number; sb_fees: number
  collections: number; collections_waiting: number
  achieved: number; target: number; achievement_pct: number | null
  overdue: number
}
export type Totals = Omit<StaffRow, 'staff_id' | 'code' | 'name' | 'status' | 'branch_id' | 'branch_name' | 'region_id' | 'region_name' | 'level' | 'reports_to'> & { people: number }
export type GroupRow = Totals & { key: string; name: string }

const marks = (ids: string[]) => ids.map(() => '?').join(',')
const SUM_KEYS = ['sales_amount', 'invoices', 'orders', 'on_behalf_orders', 'orders_amount', 'members', 'new_members', 'sb_registered', 'sb_fees', 'collections', 'collections_waiting', 'achieved', 'target', 'overdue'] as const

/** Target for a day range: each month's own active target, prorated by the days of that month that fall inside the range. */
export function proratedTarget(monthly: Map<string, number>, firstDay: string, lastDay: string): number {
  let total = 0
  for (let ms = parseDay(firstDay, 'from'); ms <= parseDay(lastDay, 'to'); ms += DAY_MS) {
    const d = new Date(ms); const period = d.toISOString().slice(0, 7)
    const amount = monthly.get(period)
    if (amount) total += amount / new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  }
  return round2(total)
}

async function scopedAgentIds(company: AppCompany, scope: ReportScope): Promise<Row[]> {
  const base = `SELECT a.id, a.code, a.name, a.status, a.branch_id, b.name AS branch_name, a.region_id, r.name AS region_name
                  FROM agents a LEFT JOIN branches b ON b.id = a.branch_id LEFT JOIN regions r ON r.id = a.region_id`
  if (scope.kind === 'all') return (await company.tp.query<Row>(`${base} ORDER BY a.name`)).rows
  if (scope.kind === 'branch') return (await company.tp.query<Row>(`${base} WHERE a.branch_id = ? ORDER BY a.name`, [scope.branchId])).rows
  if (!scope.ids.length) return []
  return (await company.tp.query<Row>(`${base} WHERE a.id IN (${marks(scope.ids)}) ORDER BY a.name`, scope.ids)).rows
}

/** Everyone in scope with their activity in the range. `overdue` and `members` are "as of now" (a snapshot), the rest is inside the range. */
export async function staffRows(company: AppCompany, scope: ReportScope, range: ReportRange): Promise<StaffRow[]> {
  const people = await scopedAgentIds(company, scope)
  if (!people.length) return []
  const ids = people.map(p => String(p.id))
  const tp = company.tp
  const m = marks(ids)
  const num = (v: unknown) => Number(v) || 0
  const by = (rows: Row[], key = 'id') => new Map(rows.map(r => [String(r[key]), r]))
  const join = `agents a JOIN invoices i ON (i.agent_id = a.id OR (i.agent_id IS NULL AND i.agent_code IS NOT NULL AND i.agent_code = a.code))`
  const w = `a.id IN (${m}) AND i.status NOT IN ${NOT_A_SALE}`

  const sales = by((await tp.query<Row>(`SELECT a.id, COALESCE(SUM(i.total_amount),0) v, COUNT(i.id) n FROM ${join} WHERE ${w} AND i.created_at >= ? AND i.created_at < ? GROUP BY a.id`, [...ids, range.from, range.to])).rows)
  const wallet = by((await tp.query<Row>(`SELECT a.id, COALESCE(SUM(p.amount),0) v FROM ${join} JOIN payments p ON p.invoice_id = i.id AND p.method = 'smartbuy_wallet' WHERE ${w} AND i.created_at >= ? AND i.created_at < ? GROUP BY a.id`, [...ids, range.from, range.to])).rows)
  const returns = by((await tp.query<Row>(`SELECT a.id, COALESCE(SUM(r.total_refund),0) v FROM ${join} JOIN returns r ON r.invoice_id = i.id WHERE ${w} AND r.status <> 'cancelled' AND r.return_date >= ? AND r.return_date < ? GROUP BY a.id`, [...ids, range.from, range.to])).rows)
  const orders = by((await tp.query<Row>(
    `SELECT placed_by_agent_id AS id, COUNT(*) n, SUM(on_behalf_of_customer_id IS NOT NULL) behalf, COALESCE(SUM(total_amount),0) v FROM customer_orders
      WHERE placed_by_agent_id IN (${m}) AND status NOT IN ('cancelled','returned') AND created_at >= ? AND created_at < ? GROUP BY placed_by_agent_id`, [...ids, range.from, range.to])).rows)
  const coll = by((await tp.query<Row>(
    `SELECT collected_by_agent_id AS id,
            SUM(CASE WHEN status NOT IN ('rejected','cancelled','pending','pending_verification','failed') THEN amount ELSE 0 END) ok,
            SUM(CASE WHEN status IN ('pending','pending_verification') THEN amount ELSE 0 END) waiting
       FROM chit_contributions WHERE collected_by_agent_id IN (${m}) AND paid_at >= ? AND paid_at < ? GROUP BY collected_by_agent_id`, [...ids, range.from, range.to])).rows)
  const newMembers = by((await tp.query<Row>(`SELECT agent_id AS id, COUNT(*) n FROM chit_members WHERE agent_id IN (${m}) AND created_at >= ? AND created_at < ? GROUP BY agent_id`, [...ids, range.from, range.to])).rows)
  const regs = by((await tp.query<Row>(`SELECT agent_id AS id, COUNT(*) n, COALESCE(SUM(fee_amount),0) v FROM smartbuy_registrations WHERE agent_id IN (${m}) AND created_at >= ? AND created_at < ? GROUP BY agent_id`, [...ids, range.from, range.to])).rows)
  const members = by((await tp.query<Row>(`SELECT agent_id AS id, COUNT(*) n FROM chit_members WHERE agent_id IN (${m}) AND COALESCE(status,'active') <> 'withdrawn' GROUP BY agent_id`, ids)).rows)

  // overdue members (now): the member-profile test, on active members of schemes that are not cancelled
  const overdue = new Map<string, number>()
  const mem = (await tp.query<Row>(
    `SELECT m.id, m.scheme_id, m.agent_id, m.credit_balance, m.status, s.contribution_amount, s.start_date, s.late_payment_days, s.late_fee_amount, s.frequency
       FROM chit_members m JOIN chit_schemes s ON s.id = m.scheme_id WHERE m.agent_id IN (${m}) AND m.status = 'active' AND s.status <> 'cancelled'`, ids)).rows
  for (let i = 0; i < mem.length; i += 500) {
    const part = mem.slice(i, i + 500)
    const due = await dueFor(company, part)
    for (const row of part) { const d = due.get(String(row.id)); if (d && (d.arrears > 0 || (d.is_late && d.balance_due > 0))) overdue.set(String(row.agent_id), (overdue.get(String(row.agent_id)) ?? 0) + 1) }
  }

  // targets
  const months = new Set<string>()
  for (let ms = parseDay(range.from_day, 'from'); ms <= parseDay(range.to_day, 'to'); ms += DAY_MS) months.add(new Date(ms).toISOString().slice(0, 7))
  const tgt = (await tp.query<Row>(`SELECT staff_id, period, amount FROM staff_targets WHERE deactivated_at IS NULL AND period IN (${marks([...months])}) AND staff_id IN (${m})`, [...months, ...ids])).rows
  const tMap = new Map<string, Map<string, number>>()
  for (const t of tgt) { const k = String(t.staff_id); const mm = tMap.get(k) ?? new Map<string, number>(); mm.set(String(t.period), num(t.amount)); tMap.set(k, mm) }

  const org = await loadOrg(company)
  return people.map(p => {
    const id = String(p.id)
    const sold = num(sales.get(id)?.v), net = round2(Math.max(0, sold - num(wallet.get(id)?.v) - num(returns.get(id)?.v)))
    const col = round2(num(coll.get(id)?.ok))
    const achieved = round2(net + col)
    const target = proratedTarget(tMap.get(id) ?? new Map(), range.from_day, range.to_day)
    const a = org.byStaff.get(id)
    return {
      staff_id: id, code: p.code ? String(p.code) : null, name: String(p.name), status: String(p.status ?? 'active'),
      branch_id: p.branch_id ? String(p.branch_id) : null, branch_name: p.branch_name ? String(p.branch_name) : null,
      region_id: p.region_id ? String(p.region_id) : null, region_name: p.region_name ? String(p.region_name) : null,
      level: a?.level ?? null, reports_to: a?.reportsTo ?? null,
      sales_amount: net, invoices: num(sales.get(id)?.n),
      orders: num(orders.get(id)?.n), on_behalf_orders: num(orders.get(id)?.behalf), orders_amount: round2(num(orders.get(id)?.v)),
      members: num(members.get(id)?.n), new_members: num(newMembers.get(id)?.n),
      sb_registered: num(regs.get(id)?.n), sb_fees: round2(num(regs.get(id)?.v)),
      collections: col, collections_waiting: round2(num(coll.get(id)?.waiting)),
      achieved, target, achievement_pct: target > 0 ? round2((achieved / target) * 100) : null,
      overdue: overdue.get(id) ?? 0,
    }
  })
}

const zero = (): Totals => ({ people: 0, sales_amount: 0, invoices: 0, orders: 0, on_behalf_orders: 0, orders_amount: 0, members: 0, new_members: 0, sb_registered: 0, sb_fees: 0, collections: 0, collections_waiting: 0, achieved: 0, target: 0, achievement_pct: null, overdue: 0 })
export function addUp(rows: StaffRow[]): Totals {
  const t = zero()
  for (const r of rows) { t.people++; for (const k of SUM_KEYS) t[k] = round2(t[k] + r[k]) }
  t.achievement_pct = t.target > 0 ? round2((t.achieved / t.target) * 100) : null
  return t
}
/** Group the per-person rows by branch or region (a person counts under their own branch / region). */
export function groupRows(rows: StaffRow[], by: GroupBy): GroupRow[] {
  if (by === 'staff') return []
  const buckets = new Map<string, { name: string; rows: StaffRow[] }>()
  for (const r of rows) {
    const key = (by === 'branch' ? r.branch_id : r.region_id) ?? ''
    const name = (by === 'branch' ? r.branch_name : r.region_name) ?? (by === 'branch' ? 'No branch' : 'No region')
    const b = buckets.get(key) ?? { name, rows: [] }
    b.rows.push(r); buckets.set(key, b)
  }
  return [...buckets.entries()].map(([key, b]) => ({ key, name: b.name, ...addUp(b.rows) })).sort((x, y) => y.achieved - x.achieved || x.name.localeCompare(y.name))
}

export type StaffReport = { range: ReportRange; group_by: GroupBy; scope: ReportScope['kind']; totals: Totals; staff: StaffRow[]; groups: GroupRow[] }
export async function buildReport(company: AppCompany, scope: ReportScope, range: ReportRange, groupBy: GroupBy): Promise<StaffReport> {
  const staff = (await staffRows(company, scope, range)).sort((a, b) => b.achieved - a.achieved || a.name.localeCompare(b.name))
  return { range, group_by: groupBy, scope: scope.kind, totals: addUp(staff), staff, groups: groupRows(staff, groupBy) }
}
