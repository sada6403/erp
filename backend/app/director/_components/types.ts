export interface LocationItem {
  id: string
  name: string
  code?: string
  region_id?: string | null
  zone_id?: string | null
}

export interface FinanceBranchRow {
  id: string
  name: string
  netSales: number
  cogs: number
  grossProfit: number
  expenses: number
  netProfit: number
}

export interface FinanceEmployeeRow {
  id: string
  name: string
  email?: string | null
  login_id?: string | null
  phone?: string | null
  branch_name?: string | null
  role_name?: string | null
  last_login_at?: string | null
  is_active?: number | boolean
  role_code: string
  status: string
  target: number
  achieved: number
  achievement: number | null
  cogs?: number
  grossProfit?: number
  marginPct?: number | null
  unknownCost?: number
}

export interface ManagerPerformanceRow {
  id: string
  name: string
  role_code: string
  status: string
  scope_type?: string | null
  scope_id?: string | null
  scope_name?: string | null
  teamCount?: number
  directSales: number
  scopeSales: number
  cogs: number
  grossProfit: number
  netProfit?: number
  marginPct: number | null
  unknownCost?: number
  target: number
  achievement: number | null
}

export interface FinanceCapitalRow {
  branch_id?: string | null
  transaction_type: string
  classification?: string | null
  amount: number
}

export interface FinanceData {
  investment: number
  totalSales: number
  netSales: number
  purchaseCost: number
  cogs: number
  grossProfit: number
  operatingExpenses: number
  salaryExpenses: number
  commissionExpenses: number
  otherExpenses: number
  netProfit: number
  principalReturned: number
  outstandingInvestment: number
  roi: number | null
  complete: boolean
  warnings: {
    unknownCostQuantity: number
    unclassifiedExpenses: number
    unclassifiedWithdrawals: number
    unallocatedPayroll: number
  }
  totalBranches: number
  branches: FinanceBranchRow[]
  employeeCount: number
  activeEmployees: number
  employees: FinanceEmployeeRow[]
  managerPerformance?: ManagerPerformanceRow[]
  capitalByBranch: FinanceCapitalRow[]
  basis: string
  freshness: string
  generatedAt: string
}

export interface AppOverviewDailyPoint {
  date: string
  ordersCount: number
  ordersRevenue: number
  collectionsCount: number
  collectionsAmount: number
}

export interface AppOverviewData {
  users: {
    total: number
    customers: number
    staff: number
    agents: number
    active?: number
  }
  pushDevices: number
  orders: {
    total: number
    revenue: number
    pending: number
    confirmed: number
    delivered: number
    cancelled: number
    needsCallConfirmation: number
  }
  pendingPaymentSlips: number
  pendingJoinRequests: number
  collections: {
    count: number
    totalAmount: number
  }
  fieldVisits: {
    count: number
    gpsMissing: number
  }
  bannerStats: {
    impressions: number
    taps: number
  }
  pendingPasswordResets: number
  dailyTrajectory: AppOverviewDailyPoint[]
  generatedAt?: string
}

export interface AppOrderRow {
  id: string | number
  order_no?: string
  customer_id?: string | number | null
  customer_name?: string | null
  customer_phone?: string | null
  branch_name?: string | null
  agent_name?: string | null
  status: string
  payment_status?: string | null
  payment_method?: string | null
  slip_status?: string | null
  needs_call_confirmation?: boolean | number
  total_amount: number
  created_at: string
}

export interface PaymentSlipRow {
  id: string | number
  order_id?: string | number | null
  order_no?: string | null
  customer_name?: string | null
  customer_phone?: string | null
  amount: number
  bank_name?: string | null
  reference_no?: string | null
  status: string
  submitted_at?: string
  created_at?: string
}

export interface FieldVisitRow {
  id: string | number
  staff_name?: string | null
  agent_name?: string | null
  customer_name?: string | null
  branch_name?: string | null
  visit_type?: string | null
  purpose?: string | null
  outcome?: string | null
  notes?: string | null
  latitude?: number | null
  longitude?: number | null
  gps_missing?: boolean
  visited_at?: string
  created_at?: string
}

export interface AppUserRow {
  id: string | number
  name?: string | null
  username?: string | null
  email?: string | null
  phone?: string | null
  role?: string | null
  user_type?: string | null
  status?: string | null
  branch_name?: string | null
  last_login_at?: string | null
  created_at?: string | null
}

export interface PasswordResetRequestRow {
  id: string | number
  app_user_id?: string | number | null
  user_name?: string | null
  phone?: string | null
  login_id?: string | null
  status: string
  requested_at?: string
  created_at?: string
  resolved_at?: string | null
}

export interface AuditLogRow {
  id: string | number
  actor_name?: string | null
  actor_role?: string | null
  action: string
  entity_type?: string | null
  entity_id?: string | number | null
  details?: string | null
  source?: string | null
  created_at: string
}

export interface AppActivityData {
  recentOrders: AppOrderRow[]
  pendingSlips?: PaymentSlipRow[]
  fieldVisits: FieldVisitRow[]
  appUsers: AppUserRow[]
  passwordResets: PasswordResetRequestRow[]
  auditLogs: AuditLogRow[]
  generatedAt?: string
}

export interface SmartBuySchemeRow {
  id: string | number
  name: string
  code?: string | null
  branch_name?: string | null
  status: string
  required_members: number
  joined_members: number
  progress_pct: number
  contribution_amount?: number
  collected_amount: number
  pending_amount: number
  winners_count: number
  waived_count?: number
  start_date?: string | null
  end_date?: string | null
}

export interface SmartBuyJoinRequestRow {
  id: string | number
  scheme_id?: string | number | null
  scheme_name?: string | null
  customer_name?: string | null
  customer_phone?: string | null
  agent_name?: string | null
  status: string
  requested_at?: string
  created_at?: string
}

export interface AppCollectionRow {
  id: string | number
  receipt_no?: string | null
  customer_name?: string | null
  scheme_name?: string | null
  agent_name?: string | null
  payment_method?: string | null
  amount: number
  status?: string | null
  collected_at?: string
  created_at?: string
}

export interface SmartBuyWinnerRow {
  id: string | number
  scheme_id?: string | number | null
  scheme_name?: string | null
  customer_name?: string | null
  customer_phone?: string | null
  redemption_type?: string | null
  prize_value?: number | null
  entitlementValue?: number | null
  redeemedValue?: number | null
  remainingBalance?: number | null
  waived_amount?: number | null
  is_waived?: boolean | number
  won_at?: string | null
  created_at?: string | null
}

export interface SmartBuyMonitorData {
  summary: {
    total: number
    waiting: number
    active: number
    completed: number
    cancelled: number
    totalCollected?: number
    totalPending?: number
    totalWinners?: number
    waivedCount?: number
    totalEntitlementValue?: number
    totalRedeemedValue?: number
    totalRemainingBalance?: number
  }
  schemes: SmartBuySchemeRow[]
  joinRequests: SmartBuyJoinRequestRow[]
  recentCollections: AppCollectionRow[]
  winners: SmartBuyWinnerRow[]
  waivedContributions?: SmartBuyWinnerRow[]
  generatedAt?: string
}

export type CustomerSegment =
  | 'All'
  | 'VIP'
  | 'Regular'
  | 'New'
  | 'Inactive'
  | 'Overdue'
  | 'SmartBuy Winners'
  | 'Never Purchased'

export interface CustomerListRow {
  id: string | number
  name: string
  phone?: string | null
  email?: string | null
  branch_name?: string | null
  registered_by?: string | null
  isActive?: boolean | number | null
  appUserStatus?: string | null
  app_status?: string | null
  segment?: string | null
  order_count: number
  total_spent: number
  netSales?: number | null
  cogs?: number | null
  grossProfit?: number | null
  marginPct?: number | null
  unknownCost?: number | boolean | null
  active_smartbuy_count: number
  overdue_count: number
  last_order_at?: string | null
  created_at?: string | null
}

export interface CustomerStatementEntry {
  id: string | number
  date: string
  type: string
  reference?: string | null
  description: string
  debit: number
  credit: number
  runningBalance: number
}

export interface CustomerStatementData {
  customerId: string | number
  customerName?: string | null
  customerPhone?: string | null
  branchName?: string | null
  from?: string | null
  to?: string | null
  openingBalance?: number
  entries: CustomerStatementEntry[]
  totals: {
    totalDebits: number
    totalCredits: number
    closingBalance: number
  }
  generatedAt?: string
}

export interface CustomerCredentialsResult {
  username?: string
  phone?: string | null
  tempPassword?: string
  paperReferenceCode?: string | null
  whatsappUrl?: string | null
  message?: string
}

export interface PasswordResetResult {
  tempPassword?: string
  whatsappUrl?: string | null
  message?: string
}

export interface CustomersMonitorData {
  total: number
  page: number
  pageSize: number
  segments: Record<string, number>
  customers: CustomerListRow[]
  generatedAt?: string
}

export interface CustomerDetailData {
  customer: CustomerListRow & {
    address?: string | null
    nic?: string | null
    credit_limit?: number | null
    outstanding_balance?: number | null
  }
  orders: AppOrderRow[]
  smartBuyMemberships: Array<{
    id: string | number
    scheme_name: string
    status: string
    paid_amount: number
    pending_amount: number
    is_winner?: boolean | number
    redemption_type?: string | null
    entitlementValue?: number | null
    redeemedValue?: number | null
    remainingBalance?: number | null
    joined_at?: string | null
  }>
  payments: Array<{
    id: string | number
    reference?: string | null
    method?: string | null
    amount: number
    status?: string | null
    paid_at?: string | null
    created_at?: string | null
  }>
  fieldVisits: FieldVisitRow[]
  statement?: CustomerStatementData | null
}

export type AlertPriority = 'Critical' | 'High' | 'Medium' | 'Low'

export interface MonitorAlertItem {
  id: string
  priority: AlertPriority
  category: string
  title: string
  description: string
  count?: number
  amount?: number
  branch_name?: string | null
  created_at?: string | null
}

export interface AlertsMonitorData {
  counts: {
    critical: number
    high: number
    medium: number
    low: number
    total: number
  }
  alerts: MonitorAlertItem[]
  generatedAt?: string
}

export function formatLkr(value: unknown): string {
  const num = Number(value || 0)
  return new Intl.NumberFormat('en-LK', {
    style: 'currency',
    currency: 'LKR',
    maximumFractionDigits: 2,
  }).format(Number.isFinite(num) ? num : 0)
}

export function formatDateTime(value: unknown): string {
  if (!value) return '—'
  const d = new Date(String(value))
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toLocaleString('en-LK', {
    timeZone: 'Asia/Colombo',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
