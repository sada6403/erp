// vc16: what the agents entered when they registered a customer, for the POS admin customer view (NIC number, address, notes, scheme, agent, photos).
// POS-only (company sync key); the app never calls this and no agent can read a customer's NIC.
import type { AppCompany } from './context'
import { round2, toIso } from './http'
import { decryptNic } from './nicCrypto'
import type { CustomerRegistrationDto, CustomerRegistrationsResponse } from './contracts/admin'

type Row = Record<string, unknown>

export async function customerRegistrations(company: AppCompany, customerId: string): Promise<CustomerRegistrationsResponse> {
  const { rows } = await company.tp.query<Row>(
    `SELECT g.id, g.created_at, g.full_name, g.phone, g.nic_number, g.address, g.notes, g.fee_amount, g.payment_collected, g.receipt_number,
            (g.nic_front_ref IS NOT NULL) AS has_front, (g.nic_back_ref IS NOT NULL) AS has_back,
            s.name AS scheme_name, s.scheme_number, a.name AS agent_name, a.code AS agent_code, b.name AS branch_name, u.member_no
       FROM smartbuy_registrations g LEFT JOIN chit_schemes s ON s.id = g.scheme_id LEFT JOIN agents a ON a.id = g.agent_id
       LEFT JOIN branches b ON b.id = g.branch_id LEFT JOIN app_users u ON u.id = g.app_user_id
      WHERE g.customer_id = ? ORDER BY g.created_at DESC LIMIT 50`, [customerId])
  const cust = (await company.tp.query<Row>(`SELECT nic, address FROM customers WHERE id = ? LIMIT 1`, [customerId])).rows[0]
  const items: CustomerRegistrationDto[] = rows.map(r => ({
    id: String(r.id), created_at: toIso(r.created_at), full_name: String(r.full_name ?? ''), phone: r.phone ? String(r.phone) : null,
    nic_number: decryptNic(r.nic_number as string | null), address: r.address ? String(r.address) : null, notes: r.notes ? String(r.notes) : null,
    scheme_name: r.scheme_name ? String(r.scheme_name) : null, scheme_number: r.scheme_number ? String(r.scheme_number) : null,
    agent_name: r.agent_name ? String(r.agent_name) : null, agent_code: r.agent_code ? String(r.agent_code) : null, branch_name: r.branch_name ? String(r.branch_name) : null,
    member_no: r.member_no ? String(r.member_no) : null, fee_amount: round2(Number(r.fee_amount) || 0), payment_collected: Number(r.payment_collected) === 1,
    receipt_number: r.receipt_number ? String(r.receipt_number) : null, has_nic_front: Number(r.has_front) === 1, has_nic_back: Number(r.has_back) === 1,
  }))
  return { customer_id: customerId, nic_on_file: decryptNic(cust?.nic as string | null), address_on_file: cust?.address ? String(cust.address) : null, items }
}
