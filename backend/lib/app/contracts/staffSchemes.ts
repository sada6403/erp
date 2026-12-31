import type { SchemeAssignmentType } from './agent'

/** Manager view of a scheme: the numbers an agent sees plus who it is assigned to (only the agents inside the manager's own scope are listed). */
export interface StaffSchemeDto {
  id: string
  scheme_number: string | null
  name: string
  status: string
  assignment_type: SchemeAssignmentType
  contribution_amount: number
  frequency: 'weekly' | 'monthly'
  cycle_count: number
  chit_value: number
  capacity: number
  joined: number
  slots_remaining: number
  commission_pct: number
  /** Rs the agent earns for each customer added */
  commission_per_member: number
  next_draw_date: string | null
  assigned_agents: Array<{ id: string; name: string; code: string | null }>
}
export interface StaffSchemesResponse {
  items: StaffSchemeDto[]
}
