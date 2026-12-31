import { appRoute, need } from '@/lib/app/context'
import { maskPhone, requireAgent } from '@/lib/app/agentLib'
import { intParam, round2 } from '@/lib/app/http'
import { dueFor } from '@/lib/app/collectionsLib'
import type { AgentMembersResponse } from '@/lib/app/contracts/agent'
import type { MemberDueDto } from '@/lib/app/contracts/collections'

/** First payment not made, an earlier period unpaid, or this period overdue (and something is still owed). */
const isUnpaid = (c: MemberDueDto | undefined, firstPending: boolean): boolean =>
  firstPending || (!!c && c.balance_due > 0.009 && (c.is_late || c.arrears > 0 || !c.last_payment_at))

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = appRoute({ auth: 'user', roles: ['agent'] }, async (c): Promise<AgentMembersResponse> => {
  const { company, user, req } = need(c)
  const agentId = requireAgent(user)
  const sp = req.nextUrl.searchParams
  const limit = intParam(sp.get('limit'), 30, 1, 100)
  const offset = intParam(sp.get('cursor'), 0, 0, 100000)
  const { rows } = await company.tp.query<Record<string, unknown>>(
    `SELECT m.id AS member_id, m.id, m.scheme_id, m.contributions_paid, m.credit_balance, m.status, m.won_cycle_no, cu.name AS customer_name, cu.phone, s.name AS scheme_name,
       s.status AS scheme_status, s.contribution_amount, s.start_date, s.late_payment_days, s.late_fee_amount, s.frequency
       FROM chit_members m JOIN chit_schemes s ON s.id = m.scheme_id LEFT JOIN customers cu ON cu.id = m.customer_id
      WHERE m.agent_id = ? ORDER BY cu.name, m.id LIMIT ${limit + 1} OFFSET ${offset}`, [agentId])
  const page = rows.slice(0, limit)
  // customers this agent added before schemes were mandatory: they have no member row, so they would never show. Listed first (first page only) so the agent places them in a scheme.
  const orphans = offset === 0 ? (await company.tp.query<Record<string, unknown>>(
    `SELECT a.customer_id, cu.name, cu.phone FROM agent_added_customers a JOIN customers cu ON cu.id = a.customer_id
      WHERE a.agent_id = ? AND NOT EXISTS (SELECT 1 FROM chit_members m WHERE m.customer_id = a.customer_id AND m.agent_id = a.agent_id AND m.status <> 'withdrawn')
      ORDER BY a.created_at DESC LIMIT 100`, [agentId])).rows : []
  const due = await dueFor(company, page)
  const pendingFirst = new Set<string>()
  if (page.length) for (const r of (await company.tp.query<Record<string, unknown>>(`SELECT member_id FROM smartbuy_registrations WHERE member_id IN (?) AND payment_collected = 0`, [page.map(m => String(m.member_id))])).rows) pendingFirst.add(String(r.member_id))
  const orphanItems: AgentMembersResponse['items'] = orphans.map(o => ({
    member_id: '', customer_id: String(o.customer_id), needs_scheme: true, customer_name: String(o.name || 'Customer'), phone_masked: maskPhone(o.phone ? String(o.phone) : null),
    scheme_id: '', scheme_name: '', contributions_paid: 0, status: 'active', won_cycle_no: null,
  }))
  return {
    items: [...orphanItems, ...page.map(m => ({
      member_id: String(m.member_id), customer_name: String(m.customer_name || 'Member'), phone_masked: maskPhone(m.phone ? String(m.phone) : null),
      scheme_id: String(m.scheme_id), scheme_name: String(m.scheme_name), contributions_paid: round2(Number(m.contributions_paid) || 0),
      status: String(m.status), won_cycle_no: m.won_cycle_no != null ? Number(m.won_cycle_no) : null,
      ...(m.status === 'active' ? { unpaid_due: isUnpaid(due.get(String(m.member_id)), pendingFirst.has(String(m.member_id))), first_payment_pending: pendingFirst.has(String(m.member_id)) } : {}),
      ...(due.get(String(m.member_id)) && m.status === 'active' && m.scheme_status !== 'cancelled' ? { collection: due.get(String(m.member_id)) } : {}),
    }))],
    next_cursor: rows.length > limit ? String(offset + limit) : null,
  }
})
