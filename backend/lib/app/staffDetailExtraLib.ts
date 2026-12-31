// v1.2: the rest of one agent's month for their manager: deliveries (with COD cash), members they added, and their cash handovers.
// Used by /staff/[id]/detail after the scope check; nothing here decides who may look.
import type { AppCompany } from './context'
import { round2, toIso } from './http'
import { periodRange } from './staffLib'
import { handoverDto } from './handoverLib'
import type { HandoverDto } from './contracts/cash'

type Row = Record<string, unknown>
export type DetailDelivery = { id: string; order_number: string; customer_name: string | null; status: string; delivered_at: string | null; total: number; cod_cash: number }
export type DetailMember = { id: string; customer_id: string | null; full_name: string; created_at: string | null; payment_collected: boolean; fee_amount: number }

export async function staffDetailExtras(company: AppCompany, id: string, period: string): Promise<{ deliveries: DetailDelivery[]; members_added: DetailMember[]; handovers: HandoverDto[] }> {
  const { from, to } = periodRange(period)
  const del = await company.tp.query<Row>(
    `SELECT id, order_number, customer_name, status, delivered_at, total_amount, cod_cash_collected FROM customer_orders
      WHERE assigned_agent_id = ? AND delivered_at >= ? AND delivered_at < ? ORDER BY delivered_at DESC LIMIT 30`, [id, from, to]).catch(() => ({ rows: [] as Row[] }))
  const mem = await company.tp.query<Row>(
    `SELECT id, customer_id, full_name, created_at, payment_collected, fee_amount FROM smartbuy_registrations WHERE agent_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT 30`, [id, from, to]).catch(() => ({ rows: [] as Row[] }))
  const ho = await company.tp.query<Row>(
    `SELECT h.*, a.name AS agent_name, a.code AS agent_code, b.name AS branch_name FROM cash_handovers h LEFT JOIN agents a ON a.id = h.agent_id LEFT JOIN branches b ON b.id = h.branch_id
      WHERE h.agent_id = ? AND h.requested_at >= ? AND h.requested_at < ? ORDER BY h.requested_at DESC LIMIT 30`, [id, from, to]).catch(() => ({ rows: [] as Row[] }))
  return {
    deliveries: del.rows.map(r => ({ id: String(r.id), order_number: String(r.order_number), customer_name: r.customer_name ? String(r.customer_name) : null, status: String(r.status), delivered_at: toIso(r.delivered_at), total: round2(Number(r.total_amount) || 0), cod_cash: round2(Number(r.cod_cash_collected) || 0) })),
    members_added: mem.rows.map(r => ({ id: String(r.id), customer_id: r.customer_id ? String(r.customer_id) : null, full_name: String(r.full_name), created_at: toIso(r.created_at), payment_collected: Number(r.payment_collected) === 1, fee_amount: round2(Number(r.fee_amount) || 0) })),
    handovers: ho.rows.map(handoverDto),
  }
}
