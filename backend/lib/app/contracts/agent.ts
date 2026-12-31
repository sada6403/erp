import type { OrderItemDto, OrderStatus } from './orders'
import type { MemberDueDto } from './collections'

/** Optional, derived dashboard figures; every field may be absent. */
export interface AgentDashboardExtrasDto {
  on_duty?: boolean
  branch_name?: string | null
  families_served?: number
  smartbuy_members?: number
  cod_to_collect?: number
  on_time_pct?: number | null
  rank_label?: string
  rank_detail?: string | null
  tier?: string
  goal?: { title: string; subtitle: string; target: number; earned: number }
  incentive_banner?: string
  badges?: string[]
}

export interface AgentDashboardResponse {
  extras?: AgentDashboardExtrasDto
  agent: { id: string; code: string; name: string; branch_id: string | null }
  members_count: number
  schemes_count: number
  deliveries_pending: number
  deliveries_completed_today: number
  commission_this_month: number
  commission_pending: number
  commission_paid_total: number
}

export type SchemeAssignmentType = 'open' | 'assigned'
/** A scheme this agent may add customers to (open to all agents, or assigned to them). */
export interface AgentSchemeDto {
  id: string
  scheme_number: string | null
  name: string
  /** how many of THIS agent's customers are in the scheme */
  member_count: number
  status: string
  next_draw_date: string | null
  assignment_type: SchemeAssignmentType
  contribution_amount: number
  frequency: 'weekly' | 'monthly'
  cycle_count: number
  chit_value: number
  /** seats in the scheme, how many are taken (all agents) and how many are still free */
  capacity: number
  joined: number
  slots_remaining: number
  commission_pct: number
  /** Rs this agent earns for each customer added to the scheme */
  commission_per_member: number
  /** false when the registration window is closed or the scheme is full (closed_reason says which) */
  can_add: boolean
  closed_reason: string | null
}
export interface AgentSchemesResponse {
  items: AgentSchemeDto[]
}

export interface AgentMemberDto {
  member_id: string
  customer_name: string
  /** Middle digits masked for list views */
  phone_masked: string | null
  scheme_id: string
  scheme_name: string
  contributions_paid: number
  status: string
  won_cycle_no: number | null
  /** v1.2: this member owes something unpaid (first payment not made, a previous period unpaid, or this period overdue): the app shows the card blinking red */
  unpaid_due?: boolean
  /** v1.2: added with "Add member" and the first payment bill has not been created yet */
  first_payment_pending?: boolean
  /** v1.5: a customer added before schemes were mandatory who is not in any scheme yet (member_id is ''): the agent places them with assign-scheme */
  needs_scheme?: boolean
  customer_id?: string
  /** This cycle's due and arrears; absent for members who owe nothing (redeemed, withdrawn, cancelled scheme) */
  collection?: MemberDueDto
}
export interface AgentMembersResponse {
  items: AgentMemberDto[]
  next_cursor: string | null
}
export interface AgentMemberDetailDto extends AgentMemberDto {
  phone: string | null
  address: string | null
  payments: Array<{ cycle_no: number | null; amount: number; status: string; paid_at: string; receipt_number: string | null }>
}

export interface CommissionRowDto {
  id: string
  source: string
  base_amount: number
  amount: number
  status: string
  created_at: string
}
export interface CommissionResponse {
  /** YYYY-MM */
  month: string
  total: number
  pending: number
  approved: number
  paid: number
  rows: CommissionRowDto[]
}

export interface AgentDeliveryDto {
  id: string
  order_number: string
  status: OrderStatus
  customer_name: string
  customer_phone: string | null
  address: string | null
  amount_due: number
  payment_method: string | null
  /** True when cash must be collected (COD) */
  collect_cash: boolean
  created_at: string
  items?: OrderItemDto[]
}
export interface AgentDeliveriesResponse {
  items: AgentDeliveryDto[]
}
export interface DeliveryStatusRequest {
  status: 'in_transit'
}
export interface DeliveryCompleteRequest {
  otp: string
  /** Event UUID used as idempotency key so offline replays are safe */
  event_id: string
  note?: string
}
export interface DeliveryCompleteResponse {
  order_id: string
  status: 'delivered'
  delivered_at: string
}

/** GET /agent/deliveries/:id/bill. `bill_no` is the POS invoice number of the converted app order. */
export interface AgentBillDto {
  bill_no: string
  order_number: string
  date: string
  company_name: string
  branch_name: string | null
  branch_phone: string | null
  /** From POS company settings; optional so older servers still parse */
  company_tin?: string | null
  company_address?: string | null
  footer_note?: string | null
  agent_name: string
  agent_code: string
  customer_name: string
  address: string | null
  lines: Array<{ name: string; quantity: number; unit: string; unit_price: number; line_total: number }>
  subtotal: number
  discount: number
  delivery_fee: number
  total: number
  payment_label: string
  otp: string | null
  paid_in_full: boolean
}

// ── Member profile (M5): read-only, one member of the calling agent ──────────────────────────────────────────────────────
export interface MemberCycleDto {
  cycle_no: number
  due_date: string
  /** The instalment for the cycle */
  amount: number
  /** Approved cash + credit */
  paid: number
  /** Collected by an agent, waiting for the branch to verify */
  pending: number
  /** Still owed after paid and pending */
  balance: number
  status: 'paid' | 'pending_verification' | 'partial' | 'overdue' | 'due' | 'upcoming'
}
export interface MemberProfileDto {
  member_id: string
  personal: {
    name: string
    phone: string | null
    address: string | null
    /** Only while the join request that carried it is inside its retention window (30 days after the decision). The full NIC is never returned. */
    nic_masked: string | null
    branch_name: string | null
    scheme_id: string
    scheme_name: string
    scheme_number: string | null
    member_status: string
    member_no: number
    member_since: string
  }
  contributions: {
    frequency: 'weekly' | 'monthly'
    installment_amount: number
    paid_total: number
    /** Cycles settled in full / cycles the scheme runs */
    cycles_paid: number
    cycles_total: number
    /** The cycle being collected now (absent when the member owes nothing: redeemed, withdrawn, scheme closed) */
    current?: { cycle_no: number; due_date: string; settled: number; pending: number; balance_due: number; late_fee: number; is_late: boolean }
    next_due: { cycle_no: number; due_date: string; amount: number } | null
    overdue: { is_overdue: boolean; arrears: number; late_fee: number }
    last_payment: { at: string; amount: number } | null
  }
  bills: { count: number; billed: number; paid: number; due: number }
  draws: {
    draws_held: number
    won: boolean
    won_cycle_no: number | null
    /** 'draw' | 'final_batch' | 'early' once the member has received their product */
    win_type: string | null
    prize_value: number | null
    prize_product: string | null
    /** Value credited to the Smart Buy wallet because of the win */
    credited_to_wallet: number
    claim_status: string | null
  }
  wallet: { balance: number; credited_total: number; used_total: number; products_bought: number }
}
export interface MemberCyclesResponse { member_id: string; items: MemberCycleDto[] }

export interface MemberWalletTxnDto { id: string; type: string; amount: number; balance_after: number; source: string | null; created_at: string }
export interface MemberWalletPurchaseDto {
  invoice_id: string
  invoice_number: string
  date: string
  /** The part of the bill paid from the wallet */
  wallet_amount: number
  items: Array<{ name: string; quantity: number }>
}
export interface MemberWalletResponse {
  member_id: string
  balance: number
  credited_total: number
  used_total: number
  transactions: MemberWalletTxnDto[]
  purchases: MemberWalletPurchaseDto[]
}

export interface MemberBillDto {
  id: string
  invoice_number: string
  date: string
  status: string
  total: number
  paid: number
  due: number
  paid_by_wallet: number
}
export interface MemberBillsResponse {
  member_id: string
  totals: { count: number; billed: number; paid: number; due: number }
  items: MemberBillDto[]
  next_cursor: string | null
}

export interface MemberDrawDto {
  cycle_no: number
  draw_date: string
  method: string
  /** This member won this draw */
  is_member: boolean
  /** Other winners are masked (first initial, member number) */
  winner_label: string | null
}
export interface MemberDrawsResponse {
  member_id: string
  scheme_id: string
  scheme_name: string
  items: MemberDrawDto[]
  win: MemberProfileDto['draws']
}

// -- Agent buys for a customer (v1.1 M6) -----------------------------------------
/** NIC and the registered mobile must both match. A wrong pair never says which one was wrong. */
export interface ProxyVerifyRequest { nic: string; phone: string }
export interface ProxySessionDto {
  session_id: string
  member_id: string
  customer_name: string
  /** ISO time; after this the agent verifies again. */
  expires_at: string
  wallet: { balance: number; reserved: number; available: number }
  address: { recipient_name: string; phone: string | null; line1: string | null }
}
/** Same items as /checkout/quote, plus the wallet amount the agent wants to apply. Cash on delivery pays the rest. */
export interface ProxyOrderRequest {
  items: Array<{ product_id: string; variant_id?: string | null; quantity: number }>
  branch_id?: string
  wallet_amount?: number
  /** The 6-digit code sent to the MEMBER's mobile (POST /agent/proxy/:session/wallet-otp); the customer reads it out. Required when wallet_amount > 0. */
  wallet_otp?: string
  notes?: string
  expected_total?: number
  /** Delivery address when it differs from the one on the customer's record. */
  address?: { recipient_name: string; phone: string; line1: string; line2?: string | null; city: string; district?: string | null; postal_code?: string | null }
}
export interface ProxyOrderDto {
  id: string
  order_number: string
  status: string
  total_amount: number
  wallet_amount: number
  cod_amount: number
  created_at: string
  customer_name: string
}
export interface ProxyOrdersResponse { items: ProxyOrderDto[] }

