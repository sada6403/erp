// POS admin: GET /admin/staff/collections and /admin/staff/activity (company key).
export interface AgentFiguresDto {
  confirmed: number
  confirmed_count: number
  /** Cash the agent reported that the branch has not approved or rejected yet */
  waiting: number
  waiting_count: number
  rejected_count: number
  new_members: number
  visits: number
  deliveries: number
}

export interface AgentCollectionDto {
  agent_id: string
  name: string
  code: string | null
  branch_name: string | null
  active: boolean
  /** Smart Buy members assigned to the agent now (withdrawn excluded) */
  members: number
  week: AgentFiguresDto
  month: AgentFiguresDto
}

export interface AgentCollectionsResponse {
  month: string
  /** Monday and Sunday, Sri Lanka dates */
  week: { start: string; end: string }
  items: AgentCollectionDto[]
}

export interface ActivityDto {
  type: 'collection' | 'visit' | 'member' | 'delivery' | 'sale'
  id: string
  at: string
  /** Customer, member or prospect name */
  who: string | null
  /** Receipt, order or invoice number */
  ref: string | null
  amount: number | null
  /** Record status; the outcome for a visit */
  status: string | null
  note: string | null
}

export interface ActivityResponse {
  agent_id: string
  name: string
  code: string | null
  from: string
  to: string
  items: ActivityDto[]
  /** True when one of the kinds had more rows than are listed */
  truncated: boolean
}
