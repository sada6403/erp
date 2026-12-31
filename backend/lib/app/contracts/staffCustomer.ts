// vc16: the manager's full detail view of one customer inside their scope. Type-only. No NIC, no photos: a manager never sees those in the app.
export interface StaffCustomerMembership {
  member_id: string
  scheme_id: string
  scheme_name: string
  scheme_number: string | null
  frequency: 'weekly' | 'monthly'
  status: string
  join_order: number
  joined_at: string | null
  contributions_paid: number
  contribution_amount: number
  agent_id: string | null
  agent_name: string | null
  agent_code: string | null
  /** the cycle being collected now: its due day, what is still owed and whether it is late (display figures, same rule as the agent's collection screen) */
  due_date: string | null
  balance_due: number
  is_late: boolean
  arrears: number
  first_payment_pending: boolean
}
export interface StaffCustomerPayment {
  id: string
  scheme_name: string
  cycle_no: number | null
  amount: number
  status: string
  paid_at: string | null
  receipt_number: string | null
  collected_by: string | null
}
export interface StaffCustomerVisit {
  id: string
  visited_at: string | null
  outcome: string
  notes: string | null
  staff_name: string
}
export interface StaffCustomerDto {
  id: string
  name: string
  /** masked, like every manager list (0771XXX890) */
  phone_masked: string | null
  address: string | null
  registered_at: string | null
  memberships: StaffCustomerMembership[]
  payments: StaffCustomerPayment[]
  visits: StaffCustomerVisit[]
}
