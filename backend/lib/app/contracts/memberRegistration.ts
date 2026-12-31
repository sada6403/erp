// M7: agent registers a Smart Buy customer and collects the scheme's first-period contribution. Type-only.
export interface RegisterMemberRequest {
  /** UUID made once per registration attempt: a retry returns the same registration and sends no second text */
  client_event_id: string
  scheme_id: string
  full_name: string
  phone: string
  nic_number?: string | null
  address?: string | null
  /** meeting notes about the customer (stored per customer, shown to the agent's managers) */
  notes?: string | null
  /** sent true only by the "First payment" bill when the agent completes it (the cash is received there). Without true nothing is created. */
  payment_collected: boolean
  /** the scheme's first-period contribution the agent was shown; the server refuses (409 FEE_CHANGED) if the scheme amount changed meanwhile */
  fee_amount: number
  /** set true only after the agent confirmed "this number already has an account - add Smart Buy to it".
   *  Without it a number that has an app account is refused with 409 ACCOUNT_EXISTS (nothing created or changed). */
  confirm_existing_account?: boolean
}
/** POST /agent/registrations/check: the same body as the registration (payment_collected not needed). Creates nothing; answers with the bill to show. */
export interface RegistrationBillPreview {
  preview: true
  scheme_id: string
  scheme_name: string
  frequency: string
  cycle_no: number
  /** the scheme's first-period contribution (Rs): the one bill line */
  amount: number
  customer_name: string
  phone: string
  company_name: string
  branch_name: string | null
  agent_name: string
  agent_code: string
  /** a retry of an attempt that was already completed: the bill exists */
  already_completed: boolean
}
export interface RegistrationReceipt {
  receipt_number: string
  issued_at: string
  company_name: string
  branch_name: string | null
  customer_name: string
  member_no: string | null
  scheme_name: string
  /** the first-period contribution collected (Rs) */
  fee_amount: number
  cycle_no: number
  frequency: string
  agent_name: string
  agent_code: string
  collected_by: string
}
export interface RegisterMemberResponse {
  id: string
  created: boolean
  /** '' when the customer was added without a Smart Buy scheme */
  member_id: string
  customer_name?: string
  customer_id: string
  member_no: string | null
  login_created: boolean
  invite_sms: string
  receipt_sms: string
  /**
   * Only when a new login was created but its SMS was NOT queued (gateway/event off, bad number, error): the one-time credentials so the agent can hand them
   * over (WhatsApp fallback). Never present when the SMS was queued, never on a replay, never stored or logged.
   */
  login_fallback?: { user_id: string; temp_password: string } | null
  /** v1.2 "Add member": false (no money is taken when a member is added; the first payment is a separate action) */
  payment_collected?: boolean
  /** null when the customer was added without a Smart Buy scheme (nothing was collected, no receipt) */
  receipt: RegistrationReceipt | null
  /** v1.5: Rs commission added to the agent's commission for this customer (the scheme's commission), 0 when the scheme pays none */
  commission_added?: number
}
/** POST /agent/members/:id/first-payment (the first payment of a member added without paying; idempotent) */
export interface FirstPaymentRequest { client_event_id: string; fee_amount: number }
export interface FirstPaymentResponse { id: string; created: boolean; member_id: string; payment_collected: true; receipt_sms: string; receipt: RegistrationReceipt }
export interface RegistrationListItem {
  id: string; created_at: string | null; agent_id: string; agent_name: string; agent_code: string | null; branch_id: string | null; branch_name: string | null
  /** vc16: lets a manager open the customer's detail view */
  customer_id?: string | null
  customer_name: string; phone_masked: string | null; scheme_name: string; fee_amount: number; receipt_number: string; notes: string | null
}
export interface StaffRegistrationsResponse { items: RegistrationListItem[] }
