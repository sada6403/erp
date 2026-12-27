import { pool, tenantPool, type QueryClient } from '../db'
import { ensureTenantCompatibility } from '../auth'
import { allowedBranches, ManagementError, type ManagementContext } from './access'
import { money, validDate } from './calculations'
import { attributionExpression, attributionJoins } from './attribution'

type Row = Record<string, unknown>

export interface MonitoringFilters {
  from?: string
  to?: string
  branchId?: string
  region?: string
  zone?: string
  q?: string
  segment?: string
  page?: number
}

interface ResolvedScope {
  client: QueryClient
  schema: Map<string, Set<string>>
  from: string
  to: string
  branchIds: string[]
  companyWide: boolean
}

const num = (v: unknown) => Number(v || 0)
const str = (v: unknown) => (v == null ? null : String(v))
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null)

function defaultDateRange(filters: MonitoringFilters): { from: string; to: string } {
  const now = new Date()
  const to = filters.to ? validDate(filters.to) : now.toISOString().slice(0, 10)
  const defaultFrom = new Date(now.getTime() - 29 * 86400000).toISOString().slice(0, 10)
  const from = filters.from ? validDate(filters.from) : defaultFrom
  if (to < from) throw new ManagementError('Invalid report dates')
  return { from, to }
}

export function parseMonitoringFilters(q: URLSearchParams): MonitoringFilters {
  const pageRaw = Number(q.get('page') || 1)
  return {
    from: q.get('from') || undefined,
    to: q.get('to') || undefined,
    branchId: q.get('branchId') || q.get('branch') || undefined,
    region: q.get('region') || undefined,
    zone: q.get('zone') || undefined,
    q: q.get('q')?.trim() || undefined,
    segment: q.get('segment')?.trim() || undefined,
    page: Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1,
  }
}

async function withMonitoringClient<T>(
  companyId: string,
  ctx: ManagementContext | undefined,
  fn: (client: QueryClient, activeCtx?: ManagementContext) => Promise<T>
): Promise<T> {
  if (ctx) {
    if (ctx.platform === 'employee' && ctx.role === 'field_officer') {
      throw new ManagementError('Management monitoring access denied', 403)
    }
    return fn(ctx.client, ctx)
  }
  const { rows } = await pool.query<{ id: string; db_schema: string }>(
    "SELECT id, db_schema FROM companies WHERE id = ? AND status IN ('active', 'trial')",
    [companyId]
  )
  if (!rows.length) throw new ManagementError('Account unavailable', 401)
  await ensureTenantCompatibility(rows[0].db_schema)
  const client = await tenantPool(rows[0].db_schema).connect()
  try {
    await client.query("SET time_zone = '+00:00'")
    return await fn(client)
  } finally {
    client.release()
  }
}

async function loadSchemaMap(client: QueryClient): Promise<Map<string, Set<string>>> {
  const { rows } = await client.query<{ TABLE_NAME: string; COLUMN_NAME: string }>(
    'SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()'
  )
  const map = new Map<string, Set<string>>()
  for (const r of rows) {
    const t = String(r.TABLE_NAME).toLowerCase()
    let cols = map.get(t)
    if (!cols) {
      cols = new Set<string>()
      map.set(t, cols)
    }
    cols.add(String(r.COLUMN_NAME).toLowerCase())
  }
  return map
}

const hasTable = (schema: Map<string, Set<string>>, table: string) => schema.has(table.toLowerCase())
const hasCol = (schema: Map<string, Set<string>>, table: string, col: string) =>
  schema.get(table.toLowerCase())?.has(col.toLowerCase()) ?? false

async function safeRows(client: QueryClient, sql: string, params: unknown[] = []): Promise<Row[]> {
  try {
    const { rows } = await client.query<Row>(sql, params)
    return rows
  } catch {
    return []
  }
}

async function safeRow(client: QueryClient, sql: string, params: unknown[] = []): Promise<Row | null> {
  const rows = await safeRows(client, sql, params)
  return rows[0] ?? null
}

async function resolveScope(
  client: QueryClient,
  filters: MonitoringFilters,
  ctx?: ManagementContext
): Promise<ResolvedScope> {
  const schema = await loadSchemaMap(client)
  const { from, to } = defaultDateRange(filters)

  let allowedIds: string[] = []
  if (ctx) {
    allowedIds = await allowedBranches(ctx)
  } else if (hasTable(schema, 'branches')) {
    const rows = await safeRows(client, 'SELECT id FROM branches')
    allowedIds = rows.map(r => String(r.id))
  }

  if (filters.branchId && !allowedIds.includes(filters.branchId)) {
    throw new ManagementError('Branch outside assigned scope', 403)
  }

  let branchIds = allowedIds
  if (hasTable(schema, 'branches')) {
    const hasRegions = hasTable(schema, 'management_branch_regions') && hasTable(schema, 'regions')
    const allBranches = hasRegions
      ? await safeRows(
          client,
          'SELECT b.id, br.region_id, r.zone_id FROM branches b LEFT JOIN management_branch_regions br ON br.branch_id = b.id LEFT JOIN regions r ON r.id = br.region_id'
        )
      : await safeRows(client, 'SELECT id, NULL AS region_id, NULL AS zone_id FROM branches')

    branchIds = allBranches
      .filter(
        b =>
          allowedIds.includes(String(b.id)) &&
          (!filters.branchId || b.id === filters.branchId) &&
          (!filters.region || b.region_id === filters.region) &&
          (!filters.zone || b.zone_id === filters.zone)
      )
      .map(b => String(b.id))
  }

  const companyWide =
    (!ctx || ctx.scopeType === 'company') && !filters.branchId && !filters.region && !filters.zone

  return { client, schema, from, to, branchIds, companyWide }
}

function scopeClause(column: string, ids: string[], companyWide: boolean): { sql: string; params: unknown[] } {
  const inPart = ids.length ? `${column} IN (${ids.map(() => '?').join(',')})` : '1=0'
  return {
    sql: `(${inPart}${companyWide ? ` OR ${column} IS NULL` : ''})`,
    params: ids,
  }
}

function dateClause(column: string, from: string, to: string): { sql: string; params: unknown[] } {
  return {
    sql: `${column} >= CONVERT_TZ(?, '+05:30', '+00:00') AND ${column} < CONVERT_TZ(DATE_ADD(?, INTERVAL 1 DAY), '+05:30', '+00:00')`,
    params: [from, to],
  }
}

// ── 1. getAppOverview ────────────────────────────────────────────────────────

export async function getAppOverview(
  companyId: string,
  filters: MonitoringFilters = {},
  ctx?: ManagementContext
) {
  return withMonitoringClient(companyId, ctx, async (client, activeCtx) => {
    const scope = await resolveScope(client, filters, activeCtx)
    const { schema, from, to, branchIds, companyWide } = scope

    // App Users
    let appUsers = { total: 0, active: 0, customers: 0, staff: 0, agents: 0 }
    if (hasTable(schema, 'app_users')) {
      const deletedFilter = hasCol(schema, 'app_users', 'deleted_at') ? 'WHERE deleted_at IS NULL' : ''
      const row = await safeRow(
        client,
        `SELECT COUNT(*) total,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) active,
          SUM(CASE WHEN customer_id IS NOT NULL OR LOWER(COALESCE(roles,'')) LIKE '%customer%' THEN 1 ELSE 0 END) customers,
          SUM(CASE WHEN agent_id IS NOT NULL OR LOWER(COALESCE(roles,'')) LIKE '%agent%' THEN 1 ELSE 0 END) agents,
          SUM(CASE WHEN (LOWER(COALESCE(roles,'')) LIKE '%staff%' OR LOWER(COALESCE(roles,'')) LIKE '%field%' OR LOWER(COALESCE(roles,'')) LIKE '%manager%') THEN 1 ELSE 0 END) staff
         FROM app_users ${deletedFilter}`
      )
      if (row) {
        appUsers = {
          total: num(row.total),
          active: num(row.active),
          customers: num(row.customers),
          staff: num(row.staff),
          agents: num(row.agents),
        }
      }
    }

    // Push Devices (app_devices)
    let pushDevices = { total: 0, android: 0, ios: 0 }
    if (hasTable(schema, 'app_devices')) {
      const row = await safeRow(
        client,
        `SELECT COUNT(*) total,
          SUM(CASE WHEN LOWER(platform) = 'android' THEN 1 ELSE 0 END) android,
          SUM(CASE WHEN LOWER(platform) = 'ios' THEN 1 ELSE 0 END) ios
         FROM app_devices`
      )
      if (row) {
        pushDevices = { total: num(row.total), android: num(row.android), ios: num(row.ios) }
      }
    }

    // App Orders
    let appOrders = {
      count: 0,
      revenue: 0,
      pending: 0,
      confirmed: 0,
      delivered: 0,
      cancelled: 0,
      needsCallConfirmation: 0,
    }
    const orderBranchScope = scopeClause('branch_id', branchIds, companyWide)
    const orderDate = dateClause('created_at', from, to)
    if (hasTable(schema, 'customer_orders') && hasCol(schema, 'customer_orders', 'channel')) {
      const needsCallExpr = hasCol(schema, 'customer_orders', 'needs_call_confirmation')
        ? 'SUM(CASE WHEN needs_call_confirmation = 1 THEN 1 ELSE 0 END)'
        : '0'
      const row = await safeRow(
        client,
        `SELECT COUNT(*) cnt,
          COALESCE(SUM(CASE WHEN LOWER(status) <> 'cancelled' THEN total_amount ELSE 0 END), 0) revenue,
          SUM(CASE WHEN LOWER(status) = 'pending' THEN 1 ELSE 0 END) pending,
          SUM(CASE WHEN LOWER(status) IN ('confirmed','processing','approved','dispatched') THEN 1 ELSE 0 END) confirmed,
          SUM(CASE WHEN LOWER(status) = 'delivered' THEN 1 ELSE 0 END) delivered,
          SUM(CASE WHEN LOWER(status) = 'cancelled' THEN 1 ELSE 0 END) cancelled,
          ${needsCallExpr} needs_call
         FROM customer_orders
         WHERE channel = 'app' AND ${orderBranchScope.sql} AND ${orderDate.sql}`,
        [...orderBranchScope.params, ...orderDate.params]
      )
      if (row) {
        appOrders = {
          count: num(row.cnt),
          revenue: money(num(row.revenue)),
          pending: num(row.pending),
          confirmed: num(row.confirmed),
          delivered: num(row.delivered),
          cancelled: num(row.cancelled),
          needsCallConfirmation: num(row.needs_call),
        }
      }
    }

    // Pending Payment Slips
    let pendingPaymentSlips = 0
    if (hasTable(schema, 'order_payment_slips')) {
      const coJoin = hasTable(schema, 'customer_orders')
        ? `JOIN customer_orders co ON co.id = s.order_id WHERE s.status = 'pending' AND ${scopeClause('co.branch_id', branchIds, companyWide).sql}`
        : `WHERE s.status = 'pending'`
      const params = hasTable(schema, 'customer_orders')
        ? scopeClause('co.branch_id', branchIds, companyWide).params
        : []
      const row = await safeRow(client, `SELECT COUNT(*) cnt FROM order_payment_slips s ${coJoin}`, params)
      pendingPaymentSlips = num(row?.cnt)
    }

    // Pending SmartBuy Join Requests
    let pendingSmartBuyJoinRequests = 0
    if (hasTable(schema, 'smartbuy_join_requests')) {
      const hasBranch = hasCol(schema, 'smartbuy_join_requests', 'branch_id')
      const brScope = hasBranch ? scopeClause('branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      const row = await safeRow(
        client,
        `SELECT COUNT(*) cnt FROM smartbuy_join_requests WHERE status = 'pending' AND ${brScope.sql}`,
        brScope.params
      )
      pendingSmartBuyJoinRequests = num(row?.cnt)
    }

    // App Collections
    let appCollections = { count: 0, sum: 0 }
    if (hasTable(schema, 'app_collections')) {
      const colDate = dateClause('ac.created_at', from, to)
      const hasChitJoin = hasTable(schema, 'chit_members') && hasTable(schema, 'chit_schemes')
      const colScope = hasChitJoin ? scopeClause('cs.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      const chitJoinSql = hasChitJoin
        ? 'LEFT JOIN chit_members cm ON cm.id = ac.member_id LEFT JOIN chit_schemes cs ON cs.id = cm.scheme_id'
        : ''
      if (hasTable(schema, 'chit_contributions')) {
        const row = await safeRow(
          client,
          `SELECT COUNT(*) cnt, COALESCE(SUM(cc.amount), 0) total
           FROM app_collections ac
           LEFT JOIN chit_contributions cc ON cc.id = ac.contribution_id
           ${chitJoinSql}
           WHERE ${colDate.sql} AND ${colScope.sql}`,
          [...colDate.params, ...colScope.params]
        )
        appCollections = { count: num(row?.cnt), sum: money(num(row?.total)) }
      } else {
        const row = await safeRow(
          client,
          `SELECT COUNT(*) cnt FROM app_collections ac ${chitJoinSql} WHERE ${colDate.sql} AND ${colScope.sql}`,
          [...colDate.params, ...colScope.params]
        )
        appCollections = { count: num(row?.cnt), sum: 0 }
      }
    }

    // Field Visits
    let fieldVisits = { count: 0, gpsMissing: 0 }
    if (hasTable(schema, 'field_visits')) {
      const vDate = dateClause('fv.visited_at', from, to)
      const hasUserBranch = hasTable(schema, 'users') && hasCol(schema, 'users', 'branch_id')
      const hasCustBranch = hasTable(schema, 'customers') && hasCol(schema, 'customers', 'branch_id')
      const fvJoin = `${hasUserBranch ? 'LEFT JOIN users u ON u.id = fv.staff_id ' : ''}${hasCustBranch ? 'LEFT JOIN customers c ON c.id = fv.customer_id ' : ''}`
      const branchExpr = hasCustBranch && hasUserBranch
        ? 'COALESCE(c.branch_id, u.branch_id)'
        : hasCustBranch
          ? 'c.branch_id'
          : hasUserBranch
            ? 'u.branch_id'
            : null
      const fvScope = branchExpr ? scopeClause(branchExpr, branchIds, companyWide) : { sql: '1=1', params: [] }
      const row = await safeRow(
        client,
        `SELECT COUNT(*) cnt, SUM(CASE WHEN fv.gps_missing = 1 THEN 1 ELSE 0 END) gps_missing
         FROM field_visits fv ${fvJoin} WHERE ${vDate.sql} AND ${fvScope.sql}`,
        [...vDate.params, ...fvScope.params]
      )
      fieldVisits = { count: num(row?.cnt), gpsMissing: num(row?.gps_missing) }
    }

    // Banner Stats
    let bannerStats = { impressions: 0, taps: 0 }
    if (hasTable(schema, 'app_banner_stats')) {
      const row = await safeRow(
        client,
        'SELECT COALESCE(SUM(impressions), 0) impressions, COALESCE(SUM(taps), 0) taps FROM app_banner_stats WHERE day BETWEEN ? AND ?',
        [from, to]
      )
      bannerStats = { impressions: num(row?.impressions), taps: num(row?.taps) }
    }

    // Password Reset Requests
    let pendingPasswordResets = 0
    if (hasTable(schema, 'app_password_reset_requests')) {
      const row = await safeRow(
        client,
        "SELECT COUNT(*) cnt FROM app_password_reset_requests WHERE status = 'pending'"
      )
      pendingPasswordResets = num(row?.cnt)
    }

    // Daily App Orders & Collections trajectory
    const dailyMap = new Map<
      string,
      { date: string; ordersCount: number; ordersRevenue: number; collectionsCount: number; collectionsSum: number }
    >()
    const ensureDay = (d: string) => {
      let item = dailyMap.get(d)
      if (!item) {
        item = { date: d, ordersCount: 0, ordersRevenue: 0, collectionsCount: 0, collectionsSum: 0 }
        dailyMap.set(d, item)
      }
      return item
    }

    if (hasTable(schema, 'customer_orders') && hasCol(schema, 'customer_orders', 'channel')) {
      const rows = await safeRows(
        client,
        `SELECT DATE_FORMAT(CONVERT_TZ(created_at, '+00:00', '+05:30'), '%Y-%m-%d') day,
          COUNT(*) cnt,
          COALESCE(SUM(CASE WHEN LOWER(status) <> 'cancelled' THEN total_amount ELSE 0 END), 0) revenue
         FROM customer_orders
         WHERE channel = 'app' AND ${orderBranchScope.sql} AND ${orderDate.sql}
         GROUP BY day ORDER BY day`,
        [...orderBranchScope.params, ...orderDate.params]
      )
      for (const r of rows) {
        const d = ensureDay(String(r.day))
        d.ordersCount = num(r.cnt)
        d.ordersRevenue = money(num(r.revenue))
      }
    }

    if (hasTable(schema, 'app_collections')) {
      const colDate = dateClause('ac.created_at', from, to)
      const hasChitJoin = hasTable(schema, 'chit_members') && hasTable(schema, 'chit_schemes')
      const colScope = hasChitJoin ? scopeClause('cs.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      const chitJoinSql = hasChitJoin
        ? 'LEFT JOIN chit_members cm ON cm.id = ac.member_id LEFT JOIN chit_schemes cs ON cs.id = cm.scheme_id'
        : ''
      const rows = hasTable(schema, 'chit_contributions')
        ? await safeRows(
            client,
            `SELECT DATE_FORMAT(CONVERT_TZ(ac.created_at, '+00:00', '+05:30'), '%Y-%m-%d') day,
              COUNT(*) cnt, COALESCE(SUM(cc.amount), 0) total
             FROM app_collections ac
             LEFT JOIN chit_contributions cc ON cc.id = ac.contribution_id
             ${chitJoinSql}
             WHERE ${colDate.sql} AND ${colScope.sql}
             GROUP BY day ORDER BY day`,
            [...colDate.params, ...colScope.params]
          )
        : await safeRows(
            client,
            `SELECT DATE_FORMAT(CONVERT_TZ(ac.created_at, '+00:00', '+05:30'), '%Y-%m-%d') day,
              COUNT(*) cnt, 0 total
             FROM app_collections ac ${chitJoinSql} WHERE ${colDate.sql} AND ${colScope.sql} GROUP BY day ORDER BY day`,
            [...colDate.params, ...colScope.params]
          )
      for (const r of rows) {
        const d = ensureDay(String(r.day))
        d.collectionsCount = num(r.cnt)
        d.collectionsSum = money(num(r.total))
      }
    }

    const trajectory = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date))

    return {
      from,
      to,
      appUsers,
      pushDevices,
      appOrders,
      pendingPaymentSlips,
      pendingSmartBuyJoinRequests,
      appCollections,
      fieldVisits,
      bannerStats,
      pendingPasswordResets,
      trajectory,
    }
  })
}

// ── 2. getSmartBuyMonitor ────────────────────────────────────────────────────

export async function getSmartBuyMonitor(
  companyId: string,
  filters: MonitoringFilters = {},
  ctx?: ManagementContext
) {
  return withMonitoringClient(companyId, ctx, async (client, activeCtx) => {
    const scope = await resolveScope(client, filters, activeCtx)
    const { schema, from, to, branchIds, companyWide } = scope

    const summary = { total: 0, waiting: 0, active: 0, completed: 0, cancelled: 0 }
    const schemes: Row[] = []

    const hasWinnerCol = hasCol(schema, 'chit_members', 'is_winner')
    const winnerExpr = hasWinnerCol
      ? '(cm.is_winner = 1 OR cm.won_cycle_no IS NOT NULL OR cm.redemption_type IS NOT NULL)'
      : '(cm.won_cycle_no IS NOT NULL OR cm.redemption_type IS NOT NULL)'

    if (hasTable(schema, 'chit_schemes')) {
      const sScope = scopeClause('cs.branch_id', branchIds, companyWide)
      const qFilter = filters.q ? 'AND (cs.name LIKE ? OR cs.scheme_number LIKE ?)' : ''
      const qParams = filters.q ? [`%${filters.q}%`, `%${filters.q}%`] : []

      const schemeRows = await safeRows(
        client,
        `SELECT cs.id, cs.scheme_number, cs.name, cs.branch_id, b.name branch_name,
          cs.status, cs.frequency, cs.member_count, cs.cycle_count,
          cs.contribution_amount, cs.chit_value, cs.start_date, cs.next_draw_date
         FROM chit_schemes cs
         LEFT JOIN branches b ON b.id = cs.branch_id
         WHERE ${sScope.sql} ${qFilter}
         ORDER BY cs.created_at DESC LIMIT 200`,
        [...sScope.params, ...qParams]
      )

      const memberStats = hasTable(schema, 'chit_members')
        ? await safeRows(
            client,
            `SELECT cm.scheme_id, COUNT(*) joined_members,
              COALESCE(SUM(cm.contributions_paid), 0) member_paid,
              SUM(CASE WHEN ${winnerExpr} THEN 1 ELSE 0 END) winners_count
             FROM chit_members cm
             GROUP BY cm.scheme_id`
          )
        : []
      const memberMap = new Map(memberStats.map(m => [String(m.scheme_id), m]))

      const contribStats = hasTable(schema, 'chit_contributions')
        ? await safeRows(
            client,
            `SELECT scheme_id, COALESCE(SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END), 0) collected
             FROM chit_contributions GROUP BY scheme_id`
          )
        : []
      const contribMap = new Map(contribStats.map(c => [String(c.scheme_id), num(c.collected)]))

      for (const s of schemeRows) {
        const st = String(s.status || '').toLowerCase()
        summary.total += 1
        if (st === 'waiting' || st === 'draft' || st === 'open') summary.waiting += 1
        else if (st === 'active') summary.active += 1
        else if (st === 'completed' || st === 'closed') summary.completed += 1
        else if (st === 'cancelled') summary.cancelled += 1

        const ms = memberMap.get(String(s.id))
        const joinedMembers = num(ms?.joined_members)
        const requiredMembers = num(s.member_count)
        const collected = contribMap.has(String(s.id))
          ? contribMap.get(String(s.id))!
          : num(ms?.member_paid)
        const expectedTotal =
          requiredMembers * num(s.cycle_count || 1) * num(s.contribution_amount)
        const pending = Math.max(0, money(expectedTotal - collected))
        const progressPct =
          requiredMembers > 0 ? Math.min(100, Math.round((joinedMembers / requiredMembers) * 1000) / 10) : 0

        schemes.push({
          id: str(s.id),
          schemeNumber: str(s.scheme_number),
          name: str(s.name),
          branchId: str(s.branch_id),
          branchName: str(s.branch_name),
          status: str(s.status),
          frequency: str(s.frequency),
          joinedMembers,
          requiredMembers,
          progressPct,
          contributionAmount: money(num(s.contribution_amount)),
          chitValue: money(num(s.chit_value)),
          collected: money(collected),
          pending,
          winnersCount: num(ms?.winners_count),
          startDate: iso(s.start_date),
          nextDrawDate: iso(s.next_draw_date),
        })
      }
    }

    // Join requests
    let joinRequests: Row[] = []
    if (hasTable(schema, 'smartbuy_join_requests')) {
      const hasBranch = hasCol(schema, 'smartbuy_join_requests', 'branch_id')
      const jrScope = hasBranch ? scopeClause('jr.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      const jrDate = dateClause('jr.created_at', from, to)
      const rows = await safeRows(
        client,
        `SELECT jr.id, jr.source, jr.scheme_id, cs.name scheme_name, jr.branch_id, b.name branch_name,
          jr.full_name, jr.phone, jr.status, jr.created_at, jr.decided_at
         FROM smartbuy_join_requests jr
         LEFT JOIN chit_schemes cs ON cs.id = jr.scheme_id
         LEFT JOIN branches b ON b.id = jr.branch_id
         WHERE ${jrScope.sql} AND ${jrDate.sql}
         ORDER BY jr.created_at DESC LIMIT 100`,
        [...jrScope.params, ...jrDate.params]
      )
      joinRequests = rows.map(r => ({
        id: str(r.id),
        source: str(r.source),
        schemeId: str(r.scheme_id),
        schemeName: str(r.scheme_name),
        branchId: str(r.branch_id),
        branchName: str(r.branch_name),
        fullName: str(r.full_name),
        phone: str(r.phone),
        status: str(r.status),
        createdAt: iso(r.created_at),
        decidedAt: iso(r.decided_at),
      }))
    }

    // Recent App Collections
    let recentCollections: Row[] = []
    if (hasTable(schema, 'app_collections')) {
      const colScope = scopeClause('cs.branch_id', branchIds, companyWide)
      const colDate = dateClause('ac.created_at', from, to)
      const rows = await safeRows(
        client,
        `SELECT ac.contribution_id, ac.receipt_number, ac.agent_id, ac.member_id, ac.created_at,
          cc.amount, cc.method, cc.status,
          cs.id scheme_id, cs.name scheme_name,
          c.id customer_id, c.name customer_name,
          a.name agent_name
         FROM app_collections ac
         LEFT JOIN chit_contributions cc ON cc.id = ac.contribution_id
         LEFT JOIN chit_members cm ON cm.id = ac.member_id
         LEFT JOIN chit_schemes cs ON cs.id = cm.scheme_id
         LEFT JOIN customers c ON c.id = cm.customer_id
         LEFT JOIN agents a ON a.id = ac.agent_id
         WHERE ${colScope.sql} AND ${colDate.sql}
         ORDER BY ac.created_at DESC LIMIT 100`,
        [...colScope.params, ...colDate.params]
      )
      recentCollections = rows.map(r => ({
        contributionId: str(r.contribution_id),
        receiptNumber: str(r.receipt_number),
        amount: money(num(r.amount)),
        method: str(r.method),
        status: str(r.status),
        schemeId: str(r.scheme_id),
        schemeName: str(r.scheme_name),
        customerId: str(r.customer_id),
        customerName: str(r.customer_name),
        agentId: str(r.agent_id),
        agentName: str(r.agent_name),
        createdAt: iso(r.created_at),
      }))
    }

    // Recent Winners
    let recentWinners: Row[] = []
    const winnerCredits = { totalEntitlement: 0, totalRedeemed: 0, totalRemainingBalance: 0 }
    if (hasTable(schema, 'chit_members') && hasTable(schema, 'chit_schemes')) {
      const wScope = scopeClause('cs.branch_id', branchIds, companyWide)
      const wDate = dateClause('COALESCE(cm.product_received_at, cm.updated_at)', from, to)
      const hasEntitlement = hasCol(schema, 'chit_members', 'entitlement_value')
      const hasWalletCredit = hasCol(schema, 'chit_members', 'wallet_credit_created')
      const hasWalletTable = hasTable(schema, 'smartbuy_wallet')
      const rows = await safeRows(
        client,
        `SELECT cm.id member_id, cm.scheme_id, cs.name scheme_name,
          cm.customer_id, c.name customer_name, c.phone customer_phone,
          cm.won_cycle_no, cm.redemption_type, cm.redeemed_product_name, cm.redeemed_value,
          ${hasEntitlement ? 'cm.entitlement_value,' : 'NULL entitlement_value,'}
          ${hasWalletCredit ? 'cm.wallet_credit_created,' : '0 wallet_credit_created,'}
          ${hasWalletTable ? 'sw.balance wallet_balance,' : 'NULL wallet_balance,'}
          cm.product_received_at, cm.updated_at
         FROM chit_members cm
         JOIN chit_schemes cs ON cs.id = cm.scheme_id
         LEFT JOIN customers c ON c.id = cm.customer_id
         ${hasWalletTable ? 'LEFT JOIN smartbuy_wallet sw ON sw.customer_id = cm.customer_id' : ''}
         WHERE ${winnerExpr} AND ${wScope.sql} AND ${wDate.sql}
         ORDER BY COALESCE(cm.product_received_at, cm.updated_at) DESC LIMIT 50`,
        [...wScope.params, ...wDate.params]
      )
      recentWinners = rows.map(r => {
        const entitlementValue = r.entitlement_value == null ? null : money(num(r.entitlement_value))
        const redeemedValue = r.redeemed_value == null ? null : money(num(r.redeemed_value))
        const walletBalance = hasWalletTable && r.wallet_balance != null ? money(num(r.wallet_balance)) : null
        const remainingBalance =
          walletBalance != null
            ? walletBalance
            : entitlementValue != null
              ? Math.max(0, money(entitlementValue - (redeemedValue ?? 0)))
              : null
        if (entitlementValue != null) winnerCredits.totalEntitlement = money(winnerCredits.totalEntitlement + entitlementValue)
        if (redeemedValue != null) winnerCredits.totalRedeemed = money(winnerCredits.totalRedeemed + redeemedValue)
        if (remainingBalance != null) winnerCredits.totalRemainingBalance = money(winnerCredits.totalRemainingBalance + remainingBalance)
        return {
          memberId: str(r.member_id),
          schemeId: str(r.scheme_id),
          schemeName: str(r.scheme_name),
          customerId: str(r.customer_id),
          customerName: str(r.customer_name),
          customerPhone: str(r.customer_phone),
          wonCycleNo: r.won_cycle_no == null ? null : num(r.won_cycle_no),
          redemptionType: str(r.redemption_type),
          redeemedProductName: str(r.redeemed_product_name),
          redeemedValue,
          entitlementValue,
          walletCreditCreated: money(num(r.wallet_credit_created)),
          walletBalance,
          remainingBalance,
          productReceivedAt: iso(r.product_received_at ?? r.updated_at),
        }
      })
    }

    return {
      summary: {
        ...summary,
        totalEntitlementValue: winnerCredits.totalEntitlement,
        totalRedeemedValue: winnerCredits.totalRedeemed,
        totalRemainingBalance: winnerCredits.totalRemainingBalance,
      },
      winnerCredits,
      schemes,
      joinRequests,
      recentCollections,
      recentWinners,
    }
  })
}

// ── 3. getCustomersMonitor ───────────────────────────────────────────────────

export async function getCustomersMonitor(
  companyId: string,
  filters: MonitoringFilters = {},
  ctx?: ManagementContext
) {
  return withMonitoringClient(companyId, ctx, async (client, activeCtx) => {
    const scope = await resolveScope(client, filters, activeCtx)
    const { schema, from, to, branchIds, companyWide } = scope
    const page = Math.max(1, filters.page || 1)
    const pageSize = 25

    const emptySegments = {
      total: 0,
      vip: 0,
      regular: 0,
      new: 0,
      inactive: 0,
      overdue: 0,
      smartBuyWinners: 0,
      neverPurchased: 0,
    }

    if (!hasTable(schema, 'customers')) {
      return { items: [], total: 0, page, pageSize, totalPages: 0, segments: emptySegments }
    }

    const hasBranchCol = hasCol(schema, 'customers', 'branch_id')
    const cScope = hasBranchCol ? scopeClause('c.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
    const qClause = filters.q ? 'AND (c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)' : ''
    const qParams = filters.q ? [`%${filters.q}%`, `%${filters.q}%`, `%${filters.q}%`] : []

    const hasAppUsers = hasTable(schema, 'app_users')
    const hasActivity = hasTable(schema, 'management_customer_activity')
    const hasInvoices = hasTable(schema, 'invoices')
    const hasAllocations = hasInvoices && hasTable(schema, 'sale_batch_allocations')
    const hasChitMembers = hasTable(schema, 'chit_members')
    const hasInstallments = hasTable(schema, 'installments')
    const hasWinnerCol = hasCol(schema, 'chit_members', 'is_winner')
    const winnerExpr = hasWinnerCol
      ? '(is_winner = 1 OR won_cycle_no IS NOT NULL OR redemption_type IS NOT NULL)'
      : '(won_cycle_no IS NOT NULL OR redemption_type IS NOT NULL)'

    const baseFrom = `
      FROM customers c
      ${hasBranchCol ? 'LEFT JOIN branches b ON b.id = c.branch_id' : ''}
      ${hasAppUsers ? 'LEFT JOIN app_users au ON au.customer_id = c.id AND au.deleted_at IS NULL' : ''}
      ${
        hasActivity
          ? 'LEFT JOIN management_customer_activity mca ON mca.customer_id = c.id LEFT JOIN users ru ON ru.id = mca.user_id'
          : ''
      }
      ${
        hasInvoices
          ? `LEFT JOIN (
               SELECT customer_id, COUNT(*) order_count, COALESCE(SUM(total_amount), 0) order_sum, MAX(created_at) last_order_at
               FROM invoices WHERE status NOT IN ('draft','held','cancelled') AND customer_id IS NOT NULL
               GROUP BY customer_id
             ) inv ON inv.customer_id = c.id`
          : ''
      }
      ${
        hasAllocations
          ? `LEFT JOIN (
               SELECT i.customer_id,
                 COALESCE(SUM((s.quantity - s.returned_quantity) * s.unit_selling_price), 0) net_sales,
                 COALESCE(SUM((s.quantity - s.returned_quantity) * s.unit_cost), 0) cogs,
                 COALESCE(SUM(CASE WHEN s.cost_known = 0 THEN s.quantity - s.returned_quantity ELSE 0 END), 0) unknown_cost
               FROM invoices i
               JOIN sale_batch_allocations s ON s.invoice_id = i.id
               WHERE i.status NOT IN ('draft','held','cancelled') AND i.customer_id IS NOT NULL
               GROUP BY i.customer_id
             ) prof ON prof.customer_id = c.id`
          : ''
      }
      ${
        hasChitMembers
          ? `LEFT JOIN (
               SELECT customer_id,
                 SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) active_smartbuy_count,
                 SUM(CASE WHEN ${winnerExpr} THEN 1 ELSE 0 END) winner_count
               FROM chit_members GROUP BY customer_id
             ) cm ON cm.customer_id = c.id`
          : ''
      }
      ${
        hasInstallments
          ? `LEFT JOIN (
               SELECT customer_id,
                 SUM(CASE WHEN status = 'overdue' OR (status = 'active' AND due_amount > 0 AND next_due_date < CURDATE()) THEN 1 ELSE 0 END) overdue_count
               FROM installments GROUP BY customer_id
             ) inst ON inst.customer_id = c.id`
          : ''
      }
    `

    const orderCountExpr = hasInvoices ? 'COALESCE(inv.order_count, 0)' : '0'
    const orderSumExpr = hasInvoices ? 'COALESCE(inv.order_sum, 0)' : '0'
    const lastOrderExpr = hasInvoices ? 'inv.last_order_at' : 'NULL'
    const winnerCountExpr = hasChitMembers ? 'COALESCE(cm.winner_count, 0)' : '0'
    const overdueCountExpr = hasInstallments ? 'COALESCE(inst.overdue_count, 0)' : '0'

    // Segment counts across scoped customers
    const segRow = await safeRow(
      client,
      `SELECT COUNT(*) total,
        SUM(CASE WHEN (${orderCountExpr} >= 5 OR ${orderSumExpr} >= 100000) THEN 1 ELSE 0 END) vip,
        SUM(CASE WHEN ${orderCountExpr} >= 2 THEN 1 ELSE 0 END) regular_cnt,
        SUM(CASE WHEN c.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 ELSE 0 END) new_cnt,
        SUM(CASE WHEN ${orderCountExpr} > 0 AND ${lastOrderExpr} < DATE_SUB(NOW(), INTERVAL 90 DAY) THEN 1 ELSE 0 END) inactive_cnt,
        SUM(CASE WHEN ${overdueCountExpr} > 0 THEN 1 ELSE 0 END) overdue_cnt,
        SUM(CASE WHEN ${winnerCountExpr} > 0 THEN 1 ELSE 0 END) winner_cnt,
        SUM(CASE WHEN ${orderCountExpr} = 0 THEN 1 ELSE 0 END) never_cnt
       ${baseFrom}
       WHERE ${cScope.sql}`,
      cScope.params
    )

    const segments = {
      total: num(segRow?.total),
      vip: num(segRow?.vip),
      regular: num(segRow?.regular_cnt),
      new: num(segRow?.new_cnt),
      inactive: num(segRow?.inactive_cnt),
      overdue: num(segRow?.overdue_cnt),
      smartBuyWinners: num(segRow?.winner_cnt),
      neverPurchased: num(segRow?.never_cnt),
    }

    const segKey = (filters.segment || '').toLowerCase()
    let segmentWhere = ''
    if (segKey === 'vip') segmentWhere = `AND (${orderCountExpr} >= 5 OR ${orderSumExpr} >= 100000)`
    else if (segKey === 'regular') segmentWhere = `AND ${orderCountExpr} >= 2`
    else if (segKey === 'new') segmentWhere = `AND c.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)`
    else if (segKey === 'inactive')
      segmentWhere = `AND ${orderCountExpr} > 0 AND ${lastOrderExpr} < DATE_SUB(NOW(), INTERVAL 90 DAY)`
    else if (segKey === 'overdue') segmentWhere = `AND ${overdueCountExpr} > 0`
    else if (segKey === 'smartbuy winners' || segKey === 'smartbuy_winners' || segKey === 'winners')
      segmentWhere = `AND ${winnerCountExpr} > 0`
    else if (segKey === 'never purchased' || segKey === 'never_purchased')
      segmentWhere = `AND ${orderCountExpr} = 0`

    const countRow = await safeRow(
      client,
      `SELECT COUNT(*) total ${baseFrom} WHERE ${cScope.sql} ${qClause} ${segmentWhere}`,
      [...cScope.params, ...qParams]
    )
    const total = num(countRow?.total)
    const offset = (page - 1) * pageSize

    const rows = await safeRows(
      client,
      `SELECT c.id, c.name, c.phone, c.email, c.is_active, c.created_at,
        ${hasBranchCol ? 'c.branch_id, b.name branch_name,' : 'NULL branch_id, NULL branch_name,'}
        ${hasActivity ? 'mca.user_id registered_by_id, ru.name registered_by_name,' : 'NULL registered_by_id, NULL registered_by_name,'}
        ${hasAppUsers ? 'au.id app_user_id, au.status app_status, au.last_login_at app_last_login_at,' : 'NULL app_user_id, NULL app_status, NULL app_last_login_at,'}
        ${orderCountExpr} order_count,
        ${orderSumExpr} order_sum,
        ${lastOrderExpr} last_order_at,
        ${hasAllocations ? 'COALESCE(prof.net_sales, 0) net_sales, COALESCE(prof.cogs, 0) cogs, COALESCE(prof.unknown_cost, 0) unknown_cost,' : '0 net_sales, 0 cogs, 0 unknown_cost,'}
        ${hasChitMembers ? 'COALESCE(cm.active_smartbuy_count, 0)' : '0'} active_smartbuy_count,
        ${winnerCountExpr} winner_count,
        ${overdueCountExpr} overdue_count
       ${baseFrom}
       WHERE ${cScope.sql} ${qClause} ${segmentWhere}
       ORDER BY c.created_at DESC
       LIMIT ? OFFSET ?`,
      [...cScope.params, ...qParams, pageSize, offset]
    )

    const items = rows.map(r => {
      const netSales = money(num(r.net_sales))
      const cogs = money(num(r.cogs))
      const grossProfit = money(netSales - cogs)
      const marginPct = netSales > 0 ? Math.round((grossProfit / netSales) * 1000) / 10 : null
      return {
        id: str(r.id),
        name: str(r.name),
        phone: str(r.phone),
        email: str(r.email),
        isActive: Boolean(num(r.is_active)),
        branchId: str(r.branch_id),
        branchName: str(r.branch_name),
        registeredById: str(r.registered_by_id),
        registeredByName: str(r.registered_by_name),
        appUserId: str(r.app_user_id),
        appStatus: str(r.app_status),
        appUserStatus: str(r.app_status),
        appLastLoginAt: iso(r.app_last_login_at),
        orderCount: num(r.order_count),
        orderSum: money(num(r.order_sum)),
        netSales,
        cogs,
        grossProfit,
        marginPct,
        unknownCost: num(r.unknown_cost),
        lastOrderAt: iso(r.last_order_at),
        activeSmartBuyCount: num(r.active_smartbuy_count),
        winnerCount: num(r.winner_count),
        overdueCount: num(r.overdue_count),
        createdAt: iso(r.created_at),
      }
    })

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      segments,
    }
  })
}

// ── 4. getCustomerDetail ─────────────────────────────────────────────────────

export async function getCustomerDetail(
  companyId: string,
  customerId: string,
  ctx?: ManagementContext
) {
  if (!customerId || customerId.length > 64) throw new ManagementError('Invalid customer ID')
  return withMonitoringClient(companyId, ctx, async (client, activeCtx) => {
    const scope = await resolveScope(client, {}, activeCtx)
    const { schema, branchIds, companyWide } = scope

    if (!hasTable(schema, 'customers')) throw new ManagementError('Customer not found', 404)

    const hasBranchCol = hasCol(schema, 'customers', 'branch_id')
    const cScope = hasBranchCol ? scopeClause('c.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }

    const profile = await safeRow(
      client,
      `SELECT c.*,
        ${hasBranchCol ? 'b.name branch_name,' : 'NULL branch_name,'}
        ${hasTable(schema, 'app_users') ? 'au.id app_user_id, au.status app_status, au.last_login_at app_last_login_at' : 'NULL app_user_id, NULL app_status, NULL app_last_login_at'}
       FROM customers c
       ${hasBranchCol ? 'LEFT JOIN branches b ON b.id = c.branch_id' : ''}
       ${hasTable(schema, 'app_users') ? 'LEFT JOIN app_users au ON au.customer_id = c.id AND au.deleted_at IS NULL' : ''}
       WHERE c.id = ? AND ${cScope.sql}`,
      [customerId, ...cScope.params]
    )
    if (!profile) throw new ManagementError('Customer not found', 404)

    const orders = hasTable(schema, 'customer_orders')
      ? await safeRows(
          client,
          `SELECT id, order_number, status, payment_status, total_amount, paid_amount,
            ${hasCol(schema, 'customer_orders', 'channel') ? 'channel,' : "'pos' channel,"}
            created_at
           FROM customer_orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50`,
          [customerId]
        )
      : []

    const hasEntitlement = hasCol(schema, 'chit_members', 'entitlement_value')
    const hasWalletCredit = hasCol(schema, 'chit_members', 'wallet_credit_created')
    const hasWalletTable = hasTable(schema, 'smartbuy_wallet')
    const walletRow = hasWalletTable
      ? await safeRow(client, 'SELECT balance FROM smartbuy_wallet WHERE customer_id = ?', [customerId])
      : null
    const walletBalance = walletRow != null ? money(num(walletRow.balance)) : null

    const smartBuyMemberships =
      hasTable(schema, 'chit_members') && hasTable(schema, 'chit_schemes')
        ? (
            await safeRows(
              client,
              `SELECT cm.id, cm.scheme_id, cs.name scheme_name, cs.scheme_number, cm.join_order,
                cm.status, cm.contributions_paid, cm.won_cycle_no, cm.redemption_type, cm.redeemed_product_name,
                cm.redeemed_value,
                ${hasEntitlement ? 'cm.entitlement_value,' : 'NULL entitlement_value,'}
                ${hasWalletCredit ? 'cm.wallet_credit_created,' : '0 wallet_credit_created,'}
                cm.created_at
               FROM chit_members cm
               JOIN chit_schemes cs ON cs.id = cm.scheme_id
               WHERE cm.customer_id = ? ORDER BY cm.created_at DESC LIMIT 50`,
              [customerId]
            )
          ).map(m => {
            const entitlementValue = m.entitlement_value == null ? null : money(num(m.entitlement_value))
            const redeemedValue = m.redeemed_value == null ? null : money(num(m.redeemed_value))
            const remainingBalance =
              walletBalance != null
                ? walletBalance
                : entitlementValue != null
                  ? Math.max(0, money(entitlementValue - (redeemedValue ?? 0)))
                  : null
            return {
              ...m,
              entitlementValue,
              redeemedValue,
              walletCreditCreated: money(num(m.wallet_credit_created)),
              remainingBalance,
            }
          })
        : []

    let profit = { netSales: 0, cogs: 0, grossProfit: 0, marginPct: null as number | null, unknownCost: 0 }
    if (hasTable(schema, 'invoices') && hasTable(schema, 'sale_batch_allocations')) {
      const pRow = await safeRow(
        client,
        `SELECT
           COALESCE(SUM((s.quantity - s.returned_quantity) * s.unit_selling_price), 0) net_sales,
           COALESCE(SUM((s.quantity - s.returned_quantity) * s.unit_cost), 0) cogs,
           COALESCE(SUM(CASE WHEN s.cost_known = 0 THEN s.quantity - s.returned_quantity ELSE 0 END), 0) unknown_cost
         FROM invoices i
         JOIN sale_batch_allocations s ON s.invoice_id = i.id
         WHERE i.customer_id = ? AND i.status NOT IN ('draft','held','cancelled')`,
        [customerId]
      )
      const netSales = money(num(pRow?.net_sales))
      const cogs = money(num(pRow?.cogs))
      const grossProfit = money(netSales - cogs)
      profit = {
        netSales,
        cogs,
        grossProfit,
        marginPct: netSales > 0 ? Math.round((grossProfit / netSales) * 1000) / 10 : null,
        unknownCost: num(pRow?.unknown_cost),
      }
    }

    const invoicePayments =
      hasTable(schema, 'payments') && hasTable(schema, 'invoices')
        ? await safeRows(
            client,
            `SELECT p.id, 'invoice' source, p.method, p.amount, p.reference, p.paid_at created_at
             FROM payments p JOIN invoices i ON i.id = p.invoice_id
             WHERE i.customer_id = ? ORDER BY p.paid_at DESC LIMIT 50`,
            [customerId]
          )
        : []

    const instPayments =
      hasTable(schema, 'installment_payments') && hasTable(schema, 'installments')
        ? await safeRows(
            client,
            `SELECT ip.id, 'installment' source, ip.payment_method method, ip.amount, ip.receipt_number reference, ip.created_at
             FROM installment_payments ip JOIN installments inst ON inst.id = ip.installment_id
             WHERE inst.customer_id = ? ORDER BY ip.created_at DESC LIMIT 50`,
            [customerId]
          )
        : []

    const fieldVisits = hasTable(schema, 'field_visits')
      ? await safeRows(
          client,
          `SELECT fv.id, fv.staff_id, u.name staff_name, fv.visited_at, fv.outcome, fv.reason, fv.notes, fv.gps_missing
           FROM field_visits fv
           LEFT JOIN users u ON u.id = fv.staff_id
           WHERE fv.customer_id = ? ORDER BY fv.visited_at DESC LIMIT 50`,
          [customerId]
        )
      : []

    return {
      customer: {
        id: str(profile.id),
        name: str(profile.name),
        phone: str(profile.phone),
        email: str(profile.email),
        address: str(profile.address),
        branchId: str(profile.branch_id),
        branchName: str(profile.branch_name),
        loyaltyPts: num(profile.loyalty_pts),
        creditLimit: money(num(profile.credit_limit)),
        outstanding: money(num(profile.outstanding)),
        isActive: Boolean(num(profile.is_active)),
        appUserId: str(profile.app_user_id),
        appStatus: str(profile.app_status),
        appLastLoginAt: iso(profile.app_last_login_at),
        ...profit,
        createdAt: iso(profile.created_at),
      },
      profit,
      smartBuyWallet: hasWalletTable ? { balance: walletBalance ?? 0 } : null,
      orders,
      smartBuyMemberships,
      payments: [...invoicePayments, ...instPayments],
      fieldVisits,
    }
  })
}

// ── 5. getAppActivityMonitor ─────────────────────────────────────────────────

export async function getAppActivityMonitor(
  companyId: string,
  filters: MonitoringFilters = {},
  ctx?: ManagementContext
) {
  return withMonitoringClient(companyId, ctx, async (client, activeCtx) => {
    const scope = await resolveScope(client, filters, activeCtx)
    const { schema, from, to, branchIds, companyWide } = scope

    // Recent App Orders
    let recentAppOrders: Row[] = []
    if (hasTable(schema, 'customer_orders') && hasCol(schema, 'customer_orders', 'channel')) {
      const oScope = scopeClause('co.branch_id', branchIds, companyWide)
      const oDate = dateClause('co.created_at', from, to)
      const hasSlips = hasTable(schema, 'order_payment_slips')
      const hasAgents = hasTable(schema, 'agents')
      recentAppOrders = await safeRows(
        client,
        `SELECT co.id, co.order_number, co.branch_id, b.name branch_name,
          co.customer_id, co.customer_name, co.customer_phone, co.status, co.payment_status,
          co.total_amount, co.payment_method, co.needs_call_confirmation, co.created_at,
          ${hasSlips ? 's.status slip_status,' : 'NULL slip_status,'}
          ${hasAgents ? 'a.name agent_name' : 'NULL agent_name'}
         FROM customer_orders co
         LEFT JOIN branches b ON b.id = co.branch_id
         ${hasSlips ? 'LEFT JOIN order_payment_slips s ON s.order_id = co.id' : ''}
         ${hasAgents ? 'LEFT JOIN agents a ON a.id = co.assigned_agent_id' : ''}
         WHERE co.channel = 'app' AND ${oScope.sql} AND ${oDate.sql}
         ORDER BY co.created_at DESC LIMIT 100`,
        [...oScope.params, ...oDate.params]
      )
    }

    // Field Visits
    let fieldVisits: Row[] = []
    if (hasTable(schema, 'field_visits')) {
      const vDate = dateClause('fv.visited_at', from, to)
      const hasUserBranch = hasTable(schema, 'users') && hasCol(schema, 'users', 'branch_id')
      const hasCustBranch = hasTable(schema, 'customers') && hasCol(schema, 'customers', 'branch_id')
      const branchExpr = hasCustBranch && hasUserBranch
        ? 'COALESCE(c.branch_id, u.branch_id)'
        : hasCustBranch
          ? 'c.branch_id'
          : hasUserBranch
            ? 'u.branch_id'
            : null
      const fvScope = branchExpr ? scopeClause(branchExpr, branchIds, companyWide) : { sql: '1=1', params: [] }
      fieldVisits = await safeRows(
        client,
        `SELECT fv.id, fv.staff_id, u.name staff_name, fv.customer_id, c.name customer_name,
          fv.prospect_name, fv.prospect_phone, fv.lat, fv.lng, fv.gps_missing,
          fv.visited_at, fv.outcome, fv.reason, fv.follow_up_at, fv.notes
         FROM field_visits fv
         LEFT JOIN users u ON u.id = fv.staff_id
         LEFT JOIN customers c ON c.id = fv.customer_id
         WHERE ${vDate.sql} AND ${fvScope.sql}
         ORDER BY fv.visited_at DESC LIMIT 100`,
        [...vDate.params, ...fvScope.params]
      )
    }

    // App Users & Password Reset Requests
    const hasCustBranch = hasTable(schema, 'customers') && hasCol(schema, 'customers', 'branch_id')
    let appUsers: Row[] = []
    if (hasTable(schema, 'app_users')) {
      const deletedSql = hasCol(schema, 'app_users', 'deleted_at') ? 'au.deleted_at IS NULL' : '1=1'
      const auScope = !companyWide && hasCustBranch ? scopeClause('c.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      appUsers = await safeRows(
        client,
        `SELECT au.id, au.name, au.phone, au.email, au.roles, au.status, au.last_login_at, au.created_at
         FROM app_users au
         ${hasCustBranch ? 'LEFT JOIN customers c ON c.id = au.customer_id' : ''}
         WHERE ${deletedSql} AND ${auScope.sql}
         ORDER BY au.created_at DESC LIMIT 100`,
        auScope.params
      )
    }

    let passwordResetRequests: Row[] = []
    if (hasTable(schema, 'app_password_reset_requests')) {
      const prDate = dateClause('pr.requested_at', from, to)
      const hasAu = hasTable(schema, 'app_users') && hasCustBranch
      const prScope = !companyWide && hasAu ? scopeClause('c.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      passwordResetRequests = await safeRows(
        client,
        `SELECT pr.id, pr.user_id, pr.name, pr.phone, pr.status, pr.requested_at, pr.resolved_at, pr.resolved_by
         FROM app_password_reset_requests pr
         ${hasAu ? 'LEFT JOIN app_users au ON au.id = pr.user_id LEFT JOIN customers c ON c.id = au.customer_id' : ''}
         WHERE ${prDate.sql} AND ${prScope.sql}
         ORDER BY pr.requested_at DESC LIMIT 100`,
        [...prDate.params, ...prScope.params]
      )
    }

    // Audit Logs + Credential Dispatches
    let auditLogs: Row[] = []
    if (hasTable(schema, 'audit_logs')) {
      const alDate = dateClause('al.created_at', from, to)
      const alScope = hasCol(schema, 'audit_logs', 'branch_id')
        ? scopeClause('al.branch_id', branchIds, companyWide)
        : { sql: '1=1', params: [] }
      auditLogs = await safeRows(
        client,
        `SELECT al.id, al.user_id, u.name user_name, al.branch_id, al.action, al.table_name, al.record_id, al.created_at
         FROM audit_logs al
         LEFT JOIN users u ON u.id = al.user_id
         WHERE ${alDate.sql} AND ${alScope.sql}
         ORDER BY al.created_at DESC LIMIT 100`,
        [...alDate.params, ...alScope.params]
      )
    }

    let credentialDispatches: Row[] = []
    if (hasTable(schema, 'app_credential_dispatches')) {
      const cdDate = dateClause('cd.created_at', from, to)
      const cdScope = !companyWide && hasCustBranch ? scopeClause('c.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      credentialDispatches = await safeRows(
        client,
        `SELECT cd.id, cd.user_id, au.name user_name, cd.channel, cd.status, cd.error, cd.sent_by, cd.sent_at, cd.created_at
         FROM app_credential_dispatches cd
         LEFT JOIN app_users au ON au.id = cd.user_id
         ${hasCustBranch ? 'LEFT JOIN customers c ON c.id = au.customer_id' : ''}
         WHERE ${cdDate.sql} AND ${cdScope.sql}
         ORDER BY cd.created_at DESC LIMIT 100`,
        [...cdDate.params, ...cdScope.params]
      )
    }

    return {
      recentAppOrders,
      fieldVisits,
      appUsers,
      passwordResetRequests,
      auditLogs,
      credentialDispatches,
    }
  })
}

// ── 6. getAlertsMonitor ──────────────────────────────────────────────────────

export interface PriorityAlert {
  id: string
  type: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  title: string
  count: number
  message: string
  actionPath: string
}

export async function getAlertsMonitor(
  companyId: string,
  filters: MonitoringFilters = {},
  ctx?: ManagementContext
) {
  return withMonitoringClient(companyId, ctx, async (client, activeCtx) => {
    const scope = await resolveScope(client, filters, activeCtx)
    const { schema, from, to, branchIds, companyWide } = scope
    const alerts: PriorityAlert[] = []

    // 1. Pending payment slips
    if (hasTable(schema, 'order_payment_slips')) {
      const row = hasTable(schema, 'customer_orders')
        ? await safeRow(
            client,
            `SELECT COUNT(*) cnt FROM order_payment_slips s
             JOIN customer_orders co ON co.id = s.order_id
             WHERE s.status = 'pending' AND ${scopeClause('co.branch_id', branchIds, companyWide).sql}`,
            scopeClause('co.branch_id', branchIds, companyWide).params
          )
        : await safeRow(client, "SELECT COUNT(*) cnt FROM order_payment_slips WHERE status = 'pending'")
      const cnt = num(row?.cnt)
      if (cnt > 0) {
        alerts.push({
          id: 'pending_payment_slips',
          type: 'payment_slips',
          severity: 'critical',
          title: 'Pending Payment Slips',
          count: cnt,
          message: `${cnt} bank transfer slip(s) awaiting verification`,
          actionPath: '/director/app-monitor',
        })
      }
    }

    // 2. Pending SmartBuy join requests
    if (hasTable(schema, 'smartbuy_join_requests')) {
      const jrScope = hasCol(schema, 'smartbuy_join_requests', 'branch_id')
        ? scopeClause('branch_id', branchIds, companyWide)
        : { sql: '1=1', params: [] }
      const row = await safeRow(
        client,
        `SELECT COUNT(*) cnt FROM smartbuy_join_requests WHERE status = 'pending' AND ${jrScope.sql}`,
        jrScope.params
      )
      const cnt = num(row?.cnt)
      if (cnt > 0) {
        alerts.push({
          id: 'pending_smartbuy_joins',
          type: 'smartbuy_joins',
          severity: 'high',
          title: 'Pending SmartBuy Join Requests',
          count: cnt,
          message: `${cnt} SmartBuy membership application(s) awaiting approval`,
          actionPath: '/director/smartbuy',
        })
      }
    }

    // 3. Pending password resets
    if (hasTable(schema, 'app_password_reset_requests')) {
      const hasCustBranch =
        !companyWide &&
        hasTable(schema, 'app_users') &&
        hasTable(schema, 'customers') &&
        hasCol(schema, 'customers', 'branch_id')
      const prScope = hasCustBranch ? scopeClause('c.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
      const row = await safeRow(
        client,
        `SELECT COUNT(*) cnt
         FROM app_password_reset_requests pr
         ${hasCustBranch ? 'LEFT JOIN app_users au ON au.id = pr.user_id LEFT JOIN customers c ON c.id = au.customer_id' : ''}
         WHERE pr.status = 'pending' AND ${prScope.sql}`,
        prScope.params
      )
      const cnt = num(row?.cnt)
      if (cnt > 0) {
        alerts.push({
          id: 'pending_password_resets',
          type: 'password_resets',
          severity: 'high',
          title: 'Pending Password Resets',
          count: cnt,
          message: `${cnt} app user password reset request(s) pending`,
          actionPath: '/director/app-monitor',
        })
      }
    }

    // 4. Orders needing call confirmation
    if (
      hasTable(schema, 'customer_orders') &&
      hasCol(schema, 'customer_orders', 'channel') &&
      hasCol(schema, 'customer_orders', 'needs_call_confirmation')
    ) {
      const oScope = scopeClause('branch_id', branchIds, companyWide)
      const row = await safeRow(
        client,
        `SELECT COUNT(*) cnt FROM customer_orders
         WHERE channel = 'app' AND needs_call_confirmation = 1 AND LOWER(status) NOT IN ('cancelled', 'delivered') AND ${oScope.sql}`,
        oScope.params
      )
      const cnt = num(row?.cnt)
      if (cnt > 0) {
        alerts.push({
          id: 'orders_needing_call_confirmation',
          type: 'call_confirmation',
          severity: 'high',
          title: 'Orders Needing Call Confirmation',
          count: cnt,
          message: `${cnt} app order(s) require customer call confirmation`,
          actionPath: '/director/app-monitor',
        })
      }
    }

    // 5. Overdue SmartBuy / Installments
    let overdueCount = 0
    if (hasTable(schema, 'installments')) {
      const iScope = scopeClause('branch_id', branchIds, companyWide)
      const row = await safeRow(
        client,
        `SELECT COUNT(*) cnt FROM installments
         WHERE (status = 'overdue' OR (status = 'active' AND due_amount > 0 AND next_due_date < CURDATE()))
         AND ${iScope.sql}`,
        iScope.params
      )
      overdueCount += num(row?.cnt)
    }
    if (overdueCount > 0) {
      alerts.push({
        id: 'overdue_installments',
        type: 'overdue_accounts',
        severity: 'critical',
        title: 'Overdue Installments',
        count: overdueCount,
        message: `${overdueCount} installment account(s) have overdue payments`,
        actionPath: '/director/customers?segment=Overdue',
      })
    }

    // 6. Staff below target (current month)
    if (
      activeCtx &&
      hasTable(schema, 'management_targets') &&
      hasTable(schema, 'management_access') &&
      hasTable(schema, 'invoices') &&
      hasTable(schema, 'sale_batch_allocations')
    ) {
      try {
        const monthStart = `${scope.to.slice(0, 7)}-01`
        const creditedUser = await attributionExpression(activeCtx)
        const joins = await attributionJoins(activeCtx)
        const iScope = scopeClause('i.branch_id', branchIds, companyWide)
        const accessScope = branchIds.length
          ? `(a.scope_id IN (${branchIds.map(() => '?').join(',')})${companyWide ? " OR a.scope_type = 'company'" : ''})`
          : companyWide
            ? "a.scope_type = 'company'"
            : '1=0'
        const rows = await safeRows(
          client,
          `SELECT t.user_id, t.amount target_amount, COALESCE(s.sales, 0) achieved
           FROM management_targets t
           JOIN management_access a ON a.user_id = t.user_id
           LEFT JOIN (
             SELECT ${creditedUser} emp_id, SUM((sba.quantity - sba.returned_quantity) * sba.unit_selling_price) sales
             FROM invoices i ${joins} JOIN sale_batch_allocations sba ON sba.invoice_id = i.id
             WHERE i.status NOT IN ('draft','held','cancelled') AND ${iScope.sql}
               AND i.created_at >= CONVERT_TZ(?, '+05:30', '+00:00')
               AND i.created_at < CONVERT_TZ(DATE_ADD(?, INTERVAL 1 DAY), '+05:30', '+00:00')
             GROUP BY emp_id
           ) s ON s.emp_id = t.user_id
           WHERE t.status = 'active' AND a.status = 'active' AND ${accessScope}
             AND t.period_start <= ? AND t.period_end >= ? AND t.amount > 0`,
          [...iScope.params, monthStart, scope.to, ...branchIds, scope.to, monthStart]
        )
        const belowCount = rows.filter(r => num(r.achieved) < num(r.target_amount)).length
        if (belowCount > 0) {
          alerts.push({
            id: 'staff_below_target',
            type: 'staff_targets',
            severity: 'medium',
            title: 'Staff Below Monthly Target',
            count: belowCount,
            message: `${belowCount} staff member(s) are currently below their active target`,
            actionPath: '/director',
          })
        }
      } catch {
        // Ignore if attribution tables are absent
      }
    }

    return {
      alerts,
      summary: {
        totalAlerts: alerts.length,
        critical: alerts.filter(a => a.severity === 'critical').length,
        high: alerts.filter(a => a.severity === 'high').length,
        medium: alerts.filter(a => a.severity === 'medium').length,
        totalActionItems: alerts.reduce((sum, a) => sum + a.count, 0),
      },
    }
  })
}

// ── 7. getCustomerStatement ──────────────────────────────────────────────────

export interface CustomerStatementEntry {
  id: string
  date: string
  type: 'invoice' | 'payment' | 'installment_payment' | 'smartbuy_contribution' | 'smartbuy_wallet'
  reference: string | null
  description: string
  debit: number
  credit: number
  runningBalance: number
}

export async function getCustomerStatement(
  companyId: string,
  customerId: string,
  filters: MonitoringFilters = {},
  ctx?: ManagementContext
) {
  if (!customerId || customerId.length > 64) throw new ManagementError('Invalid customer ID')
  return withMonitoringClient(companyId, ctx, async (client, activeCtx) => {
    const scope = await resolveScope(client, filters, activeCtx)
    const { schema, branchIds, companyWide } = scope
    const hasDateRange = Boolean(filters.from || filters.to)
    const fromDate = filters.from ? validDate(filters.from) : null
    const toDate = filters.to ? validDate(filters.to) : null
    if (fromDate && toDate && toDate < fromDate) throw new ManagementError('Invalid report dates')

    if (!hasTable(schema, 'customers')) throw new ManagementError('Customer not found', 404)
    const hasBranchCol = hasCol(schema, 'customers', 'branch_id')
    const cScope = hasBranchCol ? scopeClause('c.branch_id', branchIds, companyWide) : { sql: '1=1', params: [] }
    const customer = await safeRow(
      client,
      `SELECT c.id, c.name, c.phone, c.email, c.address, c.outstanding, c.credit_limit,
        ${hasBranchCol ? 'c.branch_id, b.name branch_name' : 'NULL branch_id, NULL branch_name'}
       FROM customers c
       ${hasBranchCol ? 'LEFT JOIN branches b ON b.id = c.branch_id' : ''}
       WHERE c.id = ? AND ${cScope.sql}`,
      [customerId, ...cScope.params]
    )
    if (!customer) throw new ManagementError('Customer not found', 404)

    const rawEntries: Omit<CustomerStatementEntry, 'runningBalance'>[] = []

    const pushDateFilter = (col: string) => {
      const clauses: string[] = []
      const params: unknown[] = []
      if (fromDate) {
        clauses.push(`${col} >= CONVERT_TZ(?, '+05:30', '+00:00')`)
        params.push(fromDate)
      }
      if (toDate) {
        clauses.push(`${col} < CONVERT_TZ(DATE_ADD(?, INTERVAL 1 DAY), '+05:30', '+00:00')`)
        params.push(toDate)
      }
      return { sql: clauses.length ? `AND ${clauses.join(' AND ')}` : '', params }
    }

    if (hasTable(schema, 'invoices')) {
      const df = pushDateFilter('created_at')
      const rows = await safeRows(
        client,
        `SELECT id, invoice_number, total_amount, status, created_at
         FROM invoices
         WHERE customer_id = ? AND status NOT IN ('draft','held','cancelled') ${df.sql}
         ORDER BY created_at ASC LIMIT 500`,
        [customerId, ...df.params]
      )
      for (const r of rows) {
        rawEntries.push({
          id: String(r.id),
          date: iso(r.created_at) || '',
          type: 'invoice',
          reference: str(r.invoice_number),
          description: `Invoice ${r.invoice_number ?? r.id} (${r.status ?? 'completed'})`,
          debit: money(num(r.total_amount)),
          credit: 0,
        })
      }
    }

    if (hasTable(schema, 'payments') && hasTable(schema, 'invoices')) {
      const df = pushDateFilter('p.paid_at')
      const rows = await safeRows(
        client,
        `SELECT p.id, p.method, p.amount, p.reference, i.invoice_number, p.paid_at
         FROM payments p JOIN invoices i ON i.id = p.invoice_id
         WHERE i.customer_id = ? ${df.sql}
         ORDER BY p.paid_at ASC LIMIT 500`,
        [customerId, ...df.params]
      )
      for (const r of rows) {
        rawEntries.push({
          id: String(r.id),
          date: iso(r.paid_at) || '',
          type: 'payment',
          reference: str(r.reference ?? r.invoice_number),
          description: `Payment (${r.method ?? 'cash'})${r.invoice_number ? ` for ${r.invoice_number}` : ''}`,
          debit: 0,
          credit: money(num(r.amount)),
        })
      }
    }

    if (hasTable(schema, 'installment_payments') && hasTable(schema, 'installments')) {
      const df = pushDateFilter('ip.created_at')
      const rows = await safeRows(
        client,
        `SELECT ip.id, ip.payment_method, ip.amount, ip.receipt_number, ip.created_at
         FROM installment_payments ip JOIN installments inst ON inst.id = ip.installment_id
         WHERE inst.customer_id = ? ${df.sql}
         ORDER BY ip.created_at ASC LIMIT 500`,
        [customerId, ...df.params]
      )
      for (const r of rows) {
        rawEntries.push({
          id: String(r.id),
          date: iso(r.created_at) || '',
          type: 'installment_payment',
          reference: str(r.receipt_number),
          description: `Installment Payment (${r.payment_method ?? 'cash'})`,
          debit: 0,
          credit: money(num(r.amount)),
        })
      }
    }

    let smartBuyContributions = 0
    if (hasTable(schema, 'chit_contributions') && hasTable(schema, 'chit_members')) {
      const df = pushDateFilter('cc.created_at')
      const rows = await safeRows(
        client,
        `SELECT cc.id, cc.amount, cc.method, cc.receipt_number, cs.name scheme_name, cc.created_at
         FROM chit_contributions cc
         JOIN chit_members cm ON cm.id = cc.member_id
         LEFT JOIN chit_schemes cs ON cs.id = cm.scheme_id
         WHERE cm.customer_id = ? AND cc.status = 'approved' ${df.sql}
         ORDER BY cc.created_at ASC LIMIT 500`,
        [customerId, ...df.params]
      )
      for (const r of rows) {
        const amt = money(num(r.amount))
        smartBuyContributions = money(smartBuyContributions + amt)
        rawEntries.push({
          id: String(r.id),
          date: iso(r.created_at) || '',
          type: 'smartbuy_contribution',
          reference: str(r.receipt_number),
          description: `SmartBuy Contribution${r.scheme_name ? ` - ${r.scheme_name}` : ''}`,
          debit: 0,
          credit: amt,
        })
      }
    }

    if (hasTable(schema, 'smartbuy_wallet_transactions')) {
      const df = pushDateFilter('created_at')
      const rows = await safeRows(
        client,
        `SELECT id, transaction_type, amount, source, notes, created_at
         FROM smartbuy_wallet_transactions
         WHERE customer_id = ? ${df.sql}
         ORDER BY created_at ASC LIMIT 500`,
        [customerId, ...df.params]
      )
      for (const r of rows) {
        const amt = money(num(r.amount))
        const isCredit = String(r.transaction_type || '').toLowerCase() === 'credit'
        rawEntries.push({
          id: String(r.id),
          date: iso(r.created_at) || '',
          type: 'smartbuy_wallet',
          reference: str(r.source),
          description: `SmartBuy Wallet ${isCredit ? 'Credit' : 'Redemption'}${r.notes ? `: ${r.notes}` : ''}`,
          debit: isCredit ? 0 : amt,
          credit: isCredit ? amt : 0,
        })
      }
    }

    rawEntries.sort((a, b) => a.date.localeCompare(b.date))

    let running = 0
    let totalDebits = 0
    let totalCredits = 0
    const entries: CustomerStatementEntry[] = rawEntries.map(e => {
      totalDebits = money(totalDebits + e.debit)
      totalCredits = money(totalCredits + e.credit)
      running = money(running + e.debit - e.credit)
      return { ...e, runningBalance: running }
    })

    const walletRow = hasTable(schema, 'smartbuy_wallet')
      ? await safeRow(client, 'SELECT balance FROM smartbuy_wallet WHERE customer_id = ?', [customerId])
      : null

    return {
      customerId: str(customer.id) ?? customerId,
      customerName: str(customer.name),
      customerPhone: str(customer.phone),
      branchName: str(customer.branch_name),
      customer: {
        id: str(customer.id),
        name: str(customer.name),
        phone: str(customer.phone),
        email: str(customer.email),
        address: str(customer.address),
        branchId: str(customer.branch_id),
        branchName: str(customer.branch_name),
        outstanding: money(num(customer.outstanding)),
        creditLimit: money(num(customer.credit_limit)),
      },
      from: hasDateRange ? fromDate : null,
      to: hasDateRange ? toDate : null,
      openingBalance: 0,
      entries,
      totals: {
        totalDebits,
        totalCredits,
        closingBalance: running,
      },
      summary: {
        totalDebits,
        totalCredits,
        closingBalance: running,
        smartBuyContributions,
        smartBuyWalletBalance: walletRow ? money(num(walletRow.balance)) : null,
      },
      generatedAt: new Date().toISOString(),
    }
  })
}
