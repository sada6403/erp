// v1.2 cash handover contracts (type-only: the app imports them with `import type`).
export interface CashItemDto {
  source: 'sb' | 'cod'
  source_id: string
  customer_name: string
  /** receipt number (Smart Buy) or order number (COD) */
  reference: string | null
  amount: number
  collected_at: string | null
}
export type HandoverStatus = 'pending' | 'accepted' | 'rejected'
export interface HandoverDto {
  id: string
  agent_id: string
  agent_name: string
  agent_code: string | null
  branch_name: string | null
  amount: number
  sb_amount: number
  cod_amount: number
  items_count: number
  status: HandoverStatus
  requested_at: string | null
  decided_at: string | null
  decided_by_name: string | null
  voucher_no: string | null
  reject_reason: string | null
}
export interface HandoverVoucherDto {
  voucher_no: string
  accepted_at: string | null
  company_name: string
  branch_name: string | null
  agent_name: string
  agent_code: string | null
  manager_name: string | null
  amount: number
  sb_amount: number
  cod_amount: number
  items: CashItemDto[]
}
export interface HandoverDetailDto extends HandoverDto {
  items: CashItemDto[]
  /** present once accepted */
  voucher?: HandoverVoucherDto
}
export interface CashPositionDto {
  /** cash held and not yet in any handover request, split by where it came from */
  sb_cash: number
  cod_cash: number
  /** sb + cod: what the agent can hand over now */
  to_hand_over: number
  /** cash already requested and waiting for the manager */
  pending_handover: number
  pending_handover_id: string | null
  /** to_hand_over + pending_handover: all cash collected and not yet accepted by a manager */
  collected_total: number
  /** the cash that makes up to_hand_over (who paid, how much, when) */
  items: CashItemDto[]
}
export interface AgentCashResponse {
  position: CashPositionDto
  /** newest first */
  history: HandoverDto[]
  /** the newest accepted handover (the app shows "Handover successful" once for it) */
  last_accepted_id: string | null
  /** the manager the request goes to (null when none is set up) */
  manager_name: string | null
}
export interface HandoverRequest { client_event_id: string }
export interface HandoverListResponse { items: HandoverDto[]; pending_count: number; pending_total: number }
export interface HandoverDecisionRequest { action: 'accept' | 'reject'; reason?: string }
