// vc16: one customer for a manager (full detail view). The server decides who may look: the customer must have at least one Smart Buy membership or
// registration made by someone inside the caller's scope (everyone / one branch / the people below them). Outside the scope the answer is 404, never 403.
import type { AppCompany } from './context'
import { fail, round2, toIso } from './http'
import { maskPhone } from './security'
import { dueFor } from './collectionsLib'
import type { ReportScope } from './staffReportLib'
import type { StaffCustomerDto, StaffCustomerMembership, StaffCustomerPayment, StaffCustomerVisit } from './contracts/staffCustomer'

type Row = Record<string, unknown>
const marks = (n: number) => Array(n).fill('?').join(',')

/** SQL that limits a column holding an agent id to the scope (`1=1` for everyone). `agents a` must be joined as `a`. */
function agentCond(scope: ReportScope, col: string): { sql: string; args: unknown[] } {
  if (scope.kind === 'all') return { sql: '1=1', args: [] }
  if (scope.kind === 'branch') return { sql: 'a.branch_id = ?', args: [scope.branchId] }
  if (!scope.ids.length) return { sql: '1=0', args: [] }
  return { sql: `${col} IN (${marks(scope.ids.length)})`, args: scope.ids }
}

export async function staffCustomerDetail(company: AppCompany, scope: ReportScope, customerId: string, now = new Date()): Promise<StaffCustomerDto> {
  const c = agentCond(scope, 'm.agent_id')
  const { rows: mem } = await company.tp.query<Row>(
    `SELECT m.id, m.scheme_id, m.customer_id, m.agent_id, m.status, m.credit_balance, m.join_order, m.contributions_paid, m.created_at,
            s.name AS scheme_name, s.scheme_number, s.status AS scheme_status, s.contribution_amount, s.start_date, s.late_payment_days, s.late_fee_amount, s.frequency,
            a.name AS agent_name, a.code AS agent_code
       FROM chit_members m JOIN chit_schemes s ON s.id = m.scheme_id LEFT JOIN agents a ON a.id = m.agent_id
      WHERE m.customer_id = ? AND ${c.sql} ORDER BY m.created_at DESC LIMIT 20`, [customerId, ...c.args])
  const c2 = agentCond(scope, 'g.agent_id')
  const reg = (await company.tp.query<Row>(
    `SELECT g.created_at, g.payment_collected, g.member_id FROM smartbuy_registrations g LEFT JOIN agents a ON a.id = g.agent_id
      WHERE g.customer_id = ? AND ${c2.sql} ORDER BY g.created_at LIMIT 20`, [customerId, ...c2.args])).rows
  if (!mem.length && !reg.length) fail(404, 'NOT_FOUND', 'Customer not found')
  const cu = (await company.tp.query<Row>(`SELECT id, name, phone, address, created_at FROM customers WHERE id = ? LIMIT 1`, [customerId])).rows[0]
  if (!cu) fail(404, 'NOT_FOUND', 'Customer not found')

  const due = await dueFor(company, mem, now)
  const unpaidFirst = new Set(reg.filter(r => Number(r.payment_collected) !== 1 && r.member_id).map(r => String(r.member_id)))
  const memberships: StaffCustomerMembership[] = mem.map(m => {
    const d = due.get(String(m.id))
    return {
      member_id: String(m.id), scheme_id: String(m.scheme_id), scheme_name: String(m.scheme_name ?? ''), scheme_number: m.scheme_number ? String(m.scheme_number) : null,
      frequency: String(m.frequency) === 'weekly' ? 'weekly' : 'monthly', status: String(m.status), join_order: Number(m.join_order) || 0, joined_at: toIso(m.created_at),
      contributions_paid: round2(Number(m.contributions_paid) || 0), contribution_amount: round2(Number(m.contribution_amount) || 0),
      agent_id: m.agent_id ? String(m.agent_id) : null, agent_name: m.agent_name ? String(m.agent_name) : null, agent_code: m.agent_code ? String(m.agent_code) : null,
      due_date: d?.due_date ?? null, balance_due: d?.balance_due ?? 0, is_late: d?.is_late ?? false, arrears: d?.arrears ?? 0, first_payment_pending: unpaidFirst.has(String(m.id)),
    }
  })

  const ids = mem.map(m => String(m.id))
  let payments: StaffCustomerPayment[] = []
  if (ids.length) {
    const p = await company.tp.query<Row>(
      `SELECT k.id, k.cycle_no, k.amount, k.status, k.paid_at, k.receipt_number, s.name AS scheme_name, a.name AS agent_name
         FROM chit_contributions k JOIN chit_schemes s ON s.id = k.scheme_id LEFT JOIN agents a ON a.id = k.collected_by_agent_id
        WHERE k.member_id IN (${marks(ids.length)}) ORDER BY k.paid_at DESC LIMIT 20`, ids)
    payments = p.rows.map(r => ({ id: String(r.id), scheme_name: String(r.scheme_name ?? ''), cycle_no: r.cycle_no != null ? Number(r.cycle_no) : null, amount: round2(Number(r.amount) || 0), status: String(r.status), paid_at: toIso(r.paid_at), receipt_number: r.receipt_number ? String(r.receipt_number) : null, collected_by: r.agent_name ? String(r.agent_name) : null }))
  }
  const c3 = agentCond(scope, 'v.staff_id')
  const v = await company.tp.query<Row>(
    `SELECT v.id, v.visited_at, v.outcome, v.notes, a.name AS staff_name FROM field_visits v JOIN agents a ON a.id = v.staff_id
      WHERE v.customer_id = ? AND ${c3.sql} ORDER BY v.visited_at DESC LIMIT 5`, [customerId, ...c3.args]).catch(() => ({ rows: [] as Row[] }))
  const visits: StaffCustomerVisit[] = v.rows.map(r => ({ id: String(r.id), visited_at: toIso(r.visited_at), outcome: String(r.outcome), notes: r.notes ? String(r.notes) : null, staff_name: String(r.staff_name ?? '') }))

  return {
    id: String(cu.id), name: String(cu.name ?? ''), phone_masked: cu.phone ? maskPhone(String(cu.phone)) : null, address: cu.address ? String(cu.address) : null,
    registered_at: toIso(reg[0]?.created_at ?? cu.created_at), memberships, payments, visits,
  }
}
