// v1.5: which Smart Buy schemes an agent may add customers to, and what that earns them.
//   open     -> every agent (every branch) can add customers to it and sees it.
//   assigned -> only the agents listed in scheme_agent_assignments (set in the POS) can add customers to it and see it.
// The rule lives here, on the server: the app never decides it. Existing schemes are 'open' (the column default).
import { randomUUID } from 'crypto'
import type { AppCompany } from './context'
import { fail, round2, toIso } from './http'
import { registrationError } from './joinLib'
import type { AgentSchemeDto, SchemeAssignmentType } from './contracts/agent'
import type { StaffSchemeDto } from './contracts/staffSchemes'

type Row = Record<string, unknown>
type Q = { query: <T = Row>(sql: string, args?: unknown[]) => Promise<{ rows: T[] }> }

export const assignmentOf = (s: Row): SchemeAssignmentType => (String(s.assignment_type ?? 'open') === 'assigned' ? 'assigned' : 'open')
const freq = (v: unknown): 'weekly' | 'monthly' => (String(v) === 'weekly' ? 'weekly' : 'monthly')
export const capacity = (s: Row) => Number(s.max_customers || s.member_count) || 0

/** What the agent earns when they add one customer to the scheme: the scheme's Agent Commission % of its product value (same basis the POS viability calculator uses). */
export function joinCommission(s: Row): number {
  const pct = Number(s.agent_commission_pct) || 0
  const value = Number(s.chit_value) || 0
  return pct > 0 && value > 0 ? round2(value * pct / 100) : 0
}

const COUNTS = `(SELECT COUNT(*) FROM chit_members m WHERE m.scheme_id = s.id AND m.status <> 'withdrawn') AS joined`

/** True when this agent may add customers to the scheme (open, or assigned to them). `q` is a pool or an open transaction connection. */
export async function agentMayUseScheme(q: Q, scheme: Row, agentId: string): Promise<boolean> {
  if (assignmentOf(scheme) === 'open') return true
  const r = await q.query(`SELECT 1 FROM scheme_agent_assignments WHERE scheme_id = ? AND agent_id = ? LIMIT 1`, [String(scheme.id), agentId])
  return r.rows.length > 0
}
export async function assertAgentMayUseScheme(q: Q, scheme: Row, agentId: string): Promise<void> {
  if (!(await agentMayUseScheme(q, scheme, agentId))) fail(403, 'SCHEME_NOT_ASSIGNED', 'This scheme is not assigned to you.')
}

function agentDto(s: Row, mine: number): AgentSchemeDto {
  const joined = Number(s.joined) || 0
  const cap = capacity(s)
  const closed = registrationError(s)
  const full = cap > 0 && joined >= cap
  return {
    id: String(s.id), scheme_number: s.scheme_number ? String(s.scheme_number) : null, name: String(s.name), status: String(s.status),
    next_draw_date: toIso(s.next_draw_date), member_count: mine, assignment_type: assignmentOf(s),
    contribution_amount: round2(Number(s.contribution_amount) || 0), frequency: freq(s.frequency), cycle_count: Number(s.cycle_count) || 0,
    chit_value: round2(Number(s.chit_value) || 0), capacity: cap, joined, slots_remaining: Math.max(0, cap - joined),
    commission_pct: Number(s.agent_commission_pct) || 0, commission_per_member: joinCommission(s),
    can_add: !closed && !full, closed_reason: closed ?? (full ? 'This scheme is full.' : null),
  }
}

/** The schemes this agent sees: every open scheme plus the ones assigned to them (active or still gathering members), with slots left. */
export async function agentSchemes(company: AppCompany, agentId: string): Promise<AgentSchemeDto[]> {
  const { rows } = await company.tp.query<Row>(
    `SELECT s.*, ${COUNTS}, (SELECT COUNT(*) FROM chit_members m WHERE m.scheme_id = s.id AND m.agent_id = ? AND m.status <> 'withdrawn') AS mine
       FROM chit_schemes s
      WHERE s.status IN ('active','pending')
        AND (COALESCE(s.assignment_type,'open') <> 'assigned' OR EXISTS (SELECT 1 FROM scheme_agent_assignments a WHERE a.scheme_id = s.id AND a.agent_id = ?))
      ORDER BY s.name LIMIT 200`, [agentId, agentId])
  return rows.map(s => agentDto(s, Number(s.mine) || 0))
}

/** Manager view: every scheme in reach with the same numbers. `agentIds` = the agents in the caller's scope (null = the whole company). */
export async function staffSchemes(company: AppCompany, agentIds: string[] | null, branchId: string | null): Promise<StaffSchemeDto[]> {
  const { rows } = await company.tp.query<Row>(`SELECT s.*, ${COUNTS} FROM chit_schemes s WHERE s.status IN ('active','pending') ORDER BY s.name LIMIT 300`)
  const asg = (await company.tp.query<Row>(
    `SELECT a.scheme_id, a.agent_id, g.name, g.code, g.branch_id FROM scheme_agent_assignments a JOIN agents g ON g.id = a.agent_id`)).rows
  const byScheme = new Map<string, Row[]>()
  for (const a of asg) { const k = String(a.scheme_id); byScheme.set(k, [...(byScheme.get(k) ?? []), a]) }
  const inScope = (a: Row) => agentIds ? agentIds.includes(String(a.agent_id)) : branchId ? String(a.branch_id ?? '') === branchId : true
  const out: StaffSchemeDto[] = []
  for (const s of rows) {
    const type = assignmentOf(s)
    const assigned = byScheme.get(String(s.id)) ?? []
    const visible = type === 'open' || assigned.some(inScope)
    if (!visible) continue
    const cap = capacity(s), joined = Number(s.joined) || 0
    out.push({
      id: String(s.id), scheme_number: s.scheme_number ? String(s.scheme_number) : null, name: String(s.name), status: String(s.status), assignment_type: type,
      contribution_amount: round2(Number(s.contribution_amount) || 0), frequency: freq(s.frequency), cycle_count: Number(s.cycle_count) || 0,
      chit_value: round2(Number(s.chit_value) || 0), capacity: cap, joined, slots_remaining: Math.max(0, cap - joined),
      commission_pct: Number(s.agent_commission_pct) || 0, commission_per_member: joinCommission(s), next_draw_date: toIso(s.next_draw_date),
      assigned_agents: type === 'assigned' ? assigned.filter(inScope).slice(0, 30).map(a => ({ id: String(a.agent_id), name: String(a.name ?? ''), code: a.code ? String(a.code) : null })) : [],
    })
  }
  return out
}

/**
 * Writes the agent's commission for adding one customer to a scheme, inside the registration's own transaction (so it exists exactly when the member does).
 * One row per member (source_id = member id): a retry can never add it twice. It enters the normal approval flow (pending manager approval) and shows in
 * the agent's Commission screen. The POS skips its redemption-time commission for a member that already has this row (see commissionEngine).
 */
export async function recordJoinCommission(conn: Q, scheme: Row, memberId: string, agentId: string, branchId: string | null): Promise<number> {
  const amount = joinCommission(scheme)
  if (amount <= 0) return 0
  const dup = await conn.query(`SELECT 1 FROM commission_ledger WHERE source_table = 'chit_members' AND source_id = ? AND notes = 'scheme_join' LIMIT 1`, [memberId])
  if (dup.rows.length) return 0
  const id = randomUUID()
  await conn.query(
    `INSERT INTO commission_ledger (id, source_table, source_id, scheme_id, member_id, rule_id, is_bonus, registration_agent_id, sales_agent_id, base_amount,
        registration_commission, sales_commission, total_commission, status, branch_id, notes)
     VALUES (?, 'chit_members', ?, ?, ?, NULL, 0, ?, NULL, ?, ?, 0, ?, 'pending_manager_approval', ?, 'scheme_join')`,
    [id, memberId, String(scheme.id), memberId, agentId, round2(Number(scheme.chit_value) || 0), amount, amount, branchId])
  await conn.query(
    `INSERT INTO commission_approval_logs (id, commission_id, agent_id, branch_id, action, previous_status, new_status, changed_by, remarks)
     VALUES (?, ?, ?, ?, 'GENERATED', NULL, 'pending_manager_approval', NULL, 'Scheme join commission')`, [randomUUID(), id, agentId, branchId])
  return amount
}
