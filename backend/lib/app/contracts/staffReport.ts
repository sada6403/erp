// GET /staff/report (app) and GET /admin/staff/report (POS, company key): staff & sales dashboard / report. Type-only.
export type ReportPreset = 'today' | 'week' | 'month' | 'custom'
export type ReportGroupBy = 'staff' | 'branch' | 'region'

export interface ReportFiguresDto {
  /** Invoiced sales net of the Smart Buy wallet part and returns (sales-force rule 6) */
  sales_amount: number
  invoices: number
  /** App orders placed by the person (cancelled / returned ones are not counted) */
  orders: number
  /** Of those, orders placed for a customer */
  on_behalf_orders: number
  orders_amount: number
  /** Smart Buy members assigned now (as of the report), and the ones added inside the range */
  members: number
  new_members: number
  /** Smart Buy customers the person registered in the range, and the membership fees they collected (not part of sales or achieved) */
  sb_registered: number
  sb_fees: number
  /** Confirmed Smart Buy cash; cash the branch has not approved yet is shown apart */
  collections: number
  collections_waiting: number
  /** sales_amount + collections */
  achieved: number
  /** Monthly target prorated by the days inside the range */
  target: number
  achievement_pct: number | null
  /** Members overdue now (arrears, or late with a balance) */
  overdue: number
}
export interface ReportStaffDto extends ReportFiguresDto {
  staff_id: string
  code: string | null
  name: string
  status: string
  branch_id: string | null
  branch_name: string | null
  region_id: string | null
  region_name: string | null
  level: string | null
  reports_to: string | null
}
export interface ReportGroupDto extends ReportFiguresDto { key: string; name: string; people: number }
export interface StaffReportResponse {
  range: { preset: ReportPreset; from_day: string; to_day: string; from: string; to: string; days: number }
  group_by: ReportGroupBy
  /** all = everyone, branch = one branch, ids = the caller and their team */
  scope: 'all' | 'branch' | 'ids'
  totals: ReportFiguresDto & { people: number }
  staff: ReportStaffDto[]
  groups: ReportGroupDto[]
}
