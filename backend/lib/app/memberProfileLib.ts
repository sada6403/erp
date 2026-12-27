// Agent -> Members -> one member (M5). Read-only. Every query starts from a chit_members row that belongs to the calling agent
// (an id outside that scope is a 404), then reads that member's own customer, cycles, bills, draws and wallet.
// The full NIC is never returned and is never stored in the customers table (see nicMasked).
import type { AppCompany, AppUserCtx } from './context'
import { fail, intParam, round2, toIso } from './http'
import { getModules } from './settings'
import { requireAgent } from './agentLib'
import { currentCycles, dueFor, empty, loadCycles, termsOf } from './collectionsLib'
import { cycleDueDate } from './collectionMath'
import type {
  MemberBillsResponse, MemberCycleDto, MemberCyclesResponse, MemberDrawsResponse, MemberProfileDto, MemberWalletResponse,
} from './contracts/agent'

type Row = Record<string, unknown>

// Money coming back into the wallet because a sale was undone is not a "credit" in the member's story (a win), and money going
// out because of a clawback is not a purchase.
const REFUND_SOURCES = ['invoice_reversal', 'wallet_write_off', 'app_order_refund']
const NOT_PURCHASE_SOURCES = ['redemption_reversed']

export type ProfileMember = {
  id: string; scheme_id: string; customer_id: string; status: string; credit_balance: number
  join_order: number; created_at: unknown; redemption_type: string | null; won_cycle_no: number | null
  redeemed_value: number | null; redeemed_product_name: string | null; claim_status: string | null; wallet_credit_created: number
  customer_name: string; phone: string | null; address: string | null
  scheme_name: string; scheme_number: string | null; scheme_status: string; cycle_count: number; frequency: string
  contribution_amount: number; start_date: unknown; late_payment_days: number; late_fee_amount: number; branch_name: string | null
}

/** Last 4 characters only: 123456789V -> ******789V. Anything shorter than 5 characters is hidden entirely. */
export function nicMasked(nic: string): string {
  const n = nic.trim()
  if (n.length < 5) return '*'.repeat(n.length)
  return '*'.repeat(n.length - 4) + n.slice(-4)
}

/** Smart Buy must be on for the company, and the member must be this agent's. */
export async function loadProfileMember(company: AppCompany, user: AppUserCtx, memberId: string): Promise<ProfileMember> {
  const agentId = requireAgent(user)
  if (!(await getModules(company)).smartbuy) fail(403, 'MODULE_DISABLED', 'Smart Buy is not available.')
  const { rows } = await company.tp.query<Row>(
    `SELECT m.id, m.scheme_id, m.customer_id, m.status, m.credit_balance, m.join_order, m.created_at, m.redemption_type, m.won_cycle_no,
            m.redeemed_value, m.redeemed_product_name, m.claim_status, m.wallet_credit_created,
            cu.name AS customer_name, cu.phone, cu.address,
            s.name AS scheme_name, s.scheme_number, s.status AS scheme_status, s.cycle_count, s.frequency, s.contribution_amount, s.start_date,
            s.late_payment_days, s.late_fee_amount, b.name AS branch_name
       FROM chit_members m JOIN chit_schemes s ON s.id = m.scheme_id LEFT JOIN customers cu ON cu.id = m.customer_id LEFT JOIN branches b ON b.id = s.branch_id
      WHERE m.id = ? AND m.agent_id = ? LIMIT 1`, [memberId, agentId])
  const r = rows[0]
  if (!r) fail(404, 'NOT_FOUND', 'Member not found')
  const num = (v: unknown) => (v == null ? null : Number(v))
  return {
    id: String(r.id), scheme_id: String(r.scheme_id), customer_id: String(r.customer_id), status: String(r.status), credit_balance: Number(r.credit_balance) || 0,
    join_order: Number(r.join_order) || 0, created_at: r.created_at, redemption_type: r.redemption_type ? String(r.redemption_type) : null,
    won_cycle_no: num(r.won_cycle_no), redeemed_value: num(r.redeemed_value), redeemed_product_name: r.redeemed_product_name ? String(r.redeemed_product_name) : null,
    claim_status: r.claim_status ? String(r.claim_status) : null, wallet_credit_created: Number(r.wallet_credit_created) || 0,
    customer_name: String(r.customer_name || 'Member'), phone: r.phone ? String(r.phone) : null, address: r.address ? String(r.address) : null,
    scheme_name: String(r.scheme_name), scheme_number: r.scheme_number ? String(r.scheme_number) : null, scheme_status: String(r.scheme_status),
    cycle_count: Number(r.cycle_count) || 0, frequency: String(r.frequency || 'monthly'), contribution_amount: Number(r.contribution_amount) || 0,
    start_date: r.start_date, late_payment_days: Number(r.late_payment_days) || 0, late_fee_amount: Number(r.late_fee_amount) || 0,
    branch_name: r.branch_name ? String(r.branch_name) : null,
  }
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/** Weekly / monthly cycles from the first to the one being collected, newest first. */
export async function memberCycles(company: AppCompany, m: ProfileMember, now = new Date(), limit = 520): Promise<MemberCycleDto[]> {
  const drawn = (await currentCycles(company, [m.scheme_id])).get(m.scheme_id) ?? 0
  const through = Math.min(drawn + 1, m.cycle_count || drawn + 1)
  const cyc = (await loadCycles(company, [m.id])).byMember.get(m.id)
  const terms = termsOf({ ...m } as Row)
  const today = isoDay(now)
  const out: MemberCycleDto[] = []
  for (let n = through; n >= 1 && out.length < limit; n--) {
    const a = cyc?.get(n) ?? empty()
    const amount = terms.contribution_amount
    const paid = round2(a.approvedPaid + a.creditUsed)
    const pending = round2(a.pendingPrincipal)
    const balance = round2(Math.max(0, amount - paid - pending))
    const due = cycleDueDate(terms.start_date, n, terms.late_payment_days, terms.frequency)
    const late = due < today
    const status: MemberCycleDto['status'] =
      balance > 0 && late ? 'overdue'
        : balance > 0 ? (paid + pending > 0 ? 'partial' : 'due')
          : pending > 0 ? 'pending_verification' : 'paid'
    out.push({ cycle_no: n, due_date: due, amount: round2(amount), paid, pending, balance, status })
  }
  return out
}

async function billTotals(company: AppCompany, customerId: string) {
  const { rows } = await company.tp.query<Row>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(total_amount),0) AS billed, COALESCE(SUM(paid_amount),0) AS paid, COALESCE(SUM(due_amount),0) AS due
       FROM invoices WHERE customer_id = ? AND status NOT IN ('draft','cancelled') AND (bill_type IS NULL OR bill_type <> 'QUOTATION')`, [customerId])
  const r = rows[0] ?? {}
  return { count: Number(r.n) || 0, billed: round2(Number(r.billed) || 0), paid: round2(Number(r.paid) || 0), due: round2(Number(r.due) || 0) }
}

async function walletTotals(company: AppCompany, customerId: string) {
  const bal = await company.tp.query<Row>(`SELECT balance FROM smartbuy_wallet WHERE customer_id = ? LIMIT 1`, [customerId])
  const { rows } = await company.tp.query<Row>(
    `SELECT transaction_type AS t, source, COALESCE(SUM(amount),0) AS total FROM smartbuy_wallet_transactions WHERE customer_id = ? GROUP BY transaction_type, source`, [customerId])
  let credited = 0, used = 0
  for (const r of rows) {
    const total = Number(r.total) || 0
    const source = r.source ? String(r.source) : ''
    if (r.t === 'credit') { if (REFUND_SOURCES.includes(source)) used -= total; else credited += total }
    else if (r.t === 'debit' && !NOT_PURCHASE_SOURCES.includes(source)) used += total
  }
  const bought = await company.tp.query<Row>(
    `SELECT COUNT(DISTINCT p.invoice_id) AS n FROM payments p JOIN invoices i ON i.id = p.invoice_id
      WHERE i.customer_id = ? AND p.method = 'smartbuy_wallet' AND i.status NOT IN ('draft','cancelled')`, [customerId])
  return {
    balance: round2(Number(bal.rows[0]?.balance) || 0), credited_total: round2(credited), used_total: round2(Math.max(0, used)),
    products_bought: Number(bought.rows[0]?.n) || 0,
  }
}

async function drawSummary(company: AppCompany, m: ProfileMember): Promise<MemberProfileDto['draws']> {
  const held = await company.tp.query<Row>(`SELECT COUNT(*) AS n FROM chit_draws WHERE scheme_id = ?`, [m.scheme_id])
  const won = m.redemption_type != null || m.won_cycle_no != null
  return {
    draws_held: Number(held.rows[0]?.n) || 0, won, won_cycle_no: m.won_cycle_no, win_type: m.redemption_type,
    prize_value: won && m.redeemed_value != null ? round2(m.redeemed_value) : null, prize_product: won ? m.redeemed_product_name : null,
    credited_to_wallet: round2(m.wallet_credit_created), claim_status: won ? m.claim_status : null,
  }
}

export async function memberProfile(company: AppCompany, user: AppUserCtx, memberId: string, now = new Date()): Promise<MemberProfileDto> {
  const m = await loadProfileMember(company, user, memberId)
  const owes = m.status === 'active' && m.scheme_status !== 'cancelled'
  const due = owes
    ? (await dueFor(company, [{ id: m.id, scheme_id: m.scheme_id, credit_balance: m.credit_balance, status: m.status, ...termsOf({ ...m } as Row) }], now)).get(m.id)
    : undefined
  const cycles = await memberCycles(company, m, now)
  const terms = termsOf({ ...m } as Row)
  const paidCycles = cycles.filter(c => c.status === 'paid').length

  // NIC: only from the join request that created this member, and only until its 30-day retention wipe.
  const nic = await company.tp.query<Row>(
    `SELECT nic_number FROM smartbuy_join_requests WHERE member_id = ? AND purged_at IS NULL AND nic_number <> '' ORDER BY created_at DESC LIMIT 1`, [m.id])
    .catch(() => ({ rows: [] as Row[] }))
  const nicValue = nic.rows[0]?.nic_number ? String(nic.rows[0].nic_number) : null

  let nextDue: MemberProfileDto['contributions']['next_due'] = null
  if (due) {
    if (due.balance_due > 0) nextDue = { cycle_no: due.cycle_no, due_date: due.due_date, amount: due.balance_due }
    else if (!m.cycle_count || due.cycle_no + 1 <= m.cycle_count) {
      nextDue = { cycle_no: due.cycle_no + 1, due_date: cycleDueDate(terms.start_date, due.cycle_no + 1, terms.late_payment_days, terms.frequency), amount: due.installment_amount }
    }
  }
  const wallet = await walletTotals(company, m.customer_id)
  return {
    member_id: m.id,
    personal: {
      name: m.customer_name, phone: m.phone, address: m.address, nic_masked: nicValue ? nicMasked(nicValue) : null, branch_name: m.branch_name,
      scheme_id: m.scheme_id, scheme_name: m.scheme_name, scheme_number: m.scheme_number, member_status: m.status, member_no: m.join_order,
      member_since: toIso(m.created_at) as string,
    },
    contributions: {
      frequency: terms.frequency === 'weekly' ? 'weekly' : 'monthly', installment_amount: round2(terms.contribution_amount),
      paid_total: round2(cycles.reduce((s, c) => s + c.paid, 0)), cycles_paid: paidCycles, cycles_total: m.cycle_count,
      ...(due ? { current: { cycle_no: due.cycle_no, due_date: due.due_date, settled: due.settled, pending: due.pending_amount, balance_due: due.balance_due, late_fee: due.late_fee, is_late: due.is_late } } : {}),
      next_due: nextDue,
      overdue: { is_overdue: !!due && (due.arrears > 0 || (due.is_late && due.balance_due > 0)), arrears: due?.arrears ?? 0, late_fee: due?.late_fee ?? 0 },
      last_payment: due?.last_payment_at ? { at: due.last_payment_at, amount: due.last_payment_amount ?? 0 } : null,
    },
    bills: await billTotals(company, m.customer_id),
    draws: await drawSummary(company, m),
    wallet: { balance: wallet.balance, credited_total: wallet.credited_total, used_total: wallet.used_total, products_bought: wallet.products_bought },
  }
}

export async function memberCyclesResponse(company: AppCompany, user: AppUserCtx, memberId: string): Promise<MemberCyclesResponse> {
  const m = await loadProfileMember(company, user, memberId)
  return { member_id: m.id, items: await memberCycles(company, m, new Date(), 36) }
}

export async function memberWallet(company: AppCompany, user: AppUserCtx, memberId: string): Promise<MemberWalletResponse> {
  const m = await loadProfileMember(company, user, memberId)
  const totals = await walletTotals(company, m.customer_id)
  const tx = await company.tp.query<Row>(
    `SELECT id, transaction_type, amount, balance_after, source, created_at FROM smartbuy_wallet_transactions WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100`, [m.customer_id])
  const pay = await company.tp.query<Row>(
    `SELECT i.id AS invoice_id, i.invoice_number, i.created_at, SUM(p.amount) AS wallet_amount
       FROM payments p JOIN invoices i ON i.id = p.invoice_id
      WHERE i.customer_id = ? AND p.method = 'smartbuy_wallet' AND i.status NOT IN ('draft','cancelled')
      GROUP BY i.id, i.invoice_number, i.created_at ORDER BY i.created_at DESC LIMIT 50`, [m.customer_id])
  const ids = pay.rows.map(r => String(r.invoice_id))
  const items = ids.length
    ? (await company.tp.query<Row>(
      `SELECT ii.invoice_id, COALESCE(pr.name, 'Item') AS name, ii.quantity FROM invoice_items ii LEFT JOIN products pr ON pr.id = ii.product_id WHERE ii.invoice_id IN (?) ORDER BY ii.created_at`, [ids])).rows
    : []
  return {
    member_id: m.id, balance: totals.balance, credited_total: totals.credited_total, used_total: totals.used_total,
    transactions: tx.rows.map(t => ({
      id: String(t.id), type: String(t.transaction_type), amount: Number(t.amount), balance_after: Number(t.balance_after),
      source: t.source ? String(t.source) : null, created_at: toIso(t.created_at) as string,
    })),
    purchases: pay.rows.map(r => ({
      invoice_id: String(r.invoice_id), invoice_number: String(r.invoice_number), date: toIso(r.created_at) as string, wallet_amount: round2(Number(r.wallet_amount) || 0),
      items: items.filter(i => String(i.invoice_id) === String(r.invoice_id)).map(i => ({ name: String(i.name), quantity: Number(i.quantity) || 0 })),
    })),
  }
}

export async function memberBills(company: AppCompany, user: AppUserCtx, memberId: string, query: { limit?: string | null; cursor?: string | null }): Promise<MemberBillsResponse> {
  const m = await loadProfileMember(company, user, memberId)
  const limit = intParam(query.limit ?? null, 30, 1, 100)
  const offset = intParam(query.cursor ?? null, 0, 0, 100000)
  const totals = await billTotals(company, m.customer_id)
  const { rows } = await company.tp.query<Row>(
    `SELECT i.id, i.invoice_number, i.created_at, i.status, i.total_amount, i.paid_amount, i.due_amount,
            COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.method = 'smartbuy_wallet'), 0) AS wallet_paid
       FROM invoices i WHERE i.customer_id = ? AND i.status NOT IN ('draft','cancelled') AND (i.bill_type IS NULL OR i.bill_type <> 'QUOTATION')
      ORDER BY i.created_at DESC, i.id LIMIT ${limit + 1} OFFSET ${offset}`, [m.customer_id])
  return {
    member_id: m.id, totals,
    items: rows.slice(0, limit).map(r => ({
      id: String(r.id), invoice_number: String(r.invoice_number), date: toIso(r.created_at) as string, status: String(r.status),
      total: round2(Number(r.total_amount) || 0), paid: round2(Number(r.paid_amount) || 0), due: round2(Number(r.due_amount) || 0), paid_by_wallet: round2(Number(r.wallet_paid) || 0),
    })),
    next_cursor: rows.length > limit ? String(offset + limit) : null,
  }
}

const initialsOf = (name: string, order: number) => {
  const parts = name.trim().split(/\s+/)
  return `${(parts[0] || '').charAt(0).toUpperCase()}. - Member #${order}`
}

export async function memberDraws(company: AppCompany, user: AppUserCtx, memberId: string): Promise<MemberDrawsResponse> {
  const m = await loadProfileMember(company, user, memberId)
  const { rows } = await company.tp.query<Row>(
    `SELECT d.cycle_no, d.draw_date, d.method, d.winner_member_id, w.join_order, cu.name AS winner_name
       FROM chit_draws d LEFT JOIN chit_members w ON w.id = d.winner_member_id LEFT JOIN customers cu ON cu.id = w.customer_id
      WHERE d.scheme_id = ? ORDER BY d.cycle_no DESC LIMIT 200`, [m.scheme_id])
  return {
    member_id: m.id, scheme_id: m.scheme_id, scheme_name: m.scheme_name,
    items: rows.map(d => ({
      cycle_no: Number(d.cycle_no), draw_date: toIso(d.draw_date) as string, method: String(d.method),
      is_member: String(d.winner_member_id) === m.id,
      winner_label: d.winner_member_id ? (String(d.winner_member_id) === m.id ? m.customer_name : initialsOf(String(d.winner_name || ''), Number(d.join_order) || 0)) : null,
    })),
    win: await drawSummary(company, m),
  }
}
