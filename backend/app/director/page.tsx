'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import styles from './director.module.css'
import { AlertsAndLogsTab } from './_components/AlertsAndLogsTab'
import { AppMonitorTab } from './_components/AppMonitorTab'
import { CustomersTab } from './_components/CustomersTab'
import { ErrorBoundary } from './_components/ErrorBoundary'
import { ReportsTab } from './_components/ReportsTab'
import { SmartBuyTab } from './_components/SmartBuyTab'
import { StatusBadge } from './_components/StatusBadge'
import {
  formatDateTime,
  formatLkr,
  type AlertPriority,
  type AlertsMonitorData,
  type AppActivityData,
  type AppOverviewData,
  type CustomerCredentialsResult,
  type CustomerDetailData,
  type CustomerStatementData,
  type CustomersMonitorData,
  type FinanceData,
  type LocationItem,
  type PasswordResetResult,
  type SmartBuyMonitorData,
} from './_components/types'

interface ManagerPerfItem {
  id: string
  name: string
  is_active: boolean
  status: string
  role_code: string
  scope_type: string
  scope_id: string | null
  manager_user_id: string | null
  branchCount: number
  scopeSales: number
  scopeCogs: number
  scopeGrossProfit: number
  scopeExpenses: number
  scopeNetProfit: number
  scopeMarginPct: number | null
  directTarget: number
  directAchieved: number
  directAchievement: number | null
  teamSize: number
  teamTarget: number
  teamSales: number
  teamCogs: number
  teamGrossProfit: number
  teamAchievement: number | null
}

function normalizeManagerRow(m: any): ManagerPerfItem {
  return {
    id: String(m.id),
    name: String(m.name || ''),
    is_active: m.is_active === undefined ? String(m.status || '').toLowerCase() === 'active' : Boolean(Number(m.is_active)),
    status: String(m.status || 'active'),
    role_code: String(m.role_code || ''),
    scope_type: String(m.scope_type || 'branch'),
    scope_id: m.scope_id ? String(m.scope_id) : null,
    manager_user_id: m.manager_user_id ? String(m.manager_user_id) : null,
    branchCount: Number(m.branchCount ?? 0),
    scopeSales: Number(m.scopeSales ?? 0),
    scopeCogs: Number(m.scopeCogs ?? m.cogs ?? 0),
    scopeGrossProfit: Number(m.scopeGrossProfit ?? m.grossProfit ?? 0),
    scopeExpenses: Number(m.scopeExpenses ?? 0),
    scopeNetProfit: Number(m.scopeNetProfit ?? m.netProfit ?? 0),
    scopeMarginPct: m.scopeMarginPct ?? m.marginPct ?? null,
    directTarget: Number(m.directTarget ?? 0),
    directAchieved: Number(m.directAchieved ?? m.directSales ?? 0),
    directAchievement: m.directAchievement ?? null,
    teamSize: Number(m.teamSize ?? m.teamCount ?? 0),
    teamTarget: Number(m.teamTarget ?? m.target ?? 0),
    teamSales: Number(m.teamSales ?? 0),
    teamCogs: Number(m.teamCogs ?? 0),
    teamGrossProfit: Number(m.teamGrossProfit ?? 0),
    teamAchievement: m.teamAchievement ?? m.achievement ?? null,
  }
}

type Row = Record<string, any>

type SectionId =
  | 'executive'
  | 'app-monitor'
  | 'branches'
  | 'staff'
  | 'customers'
  | 'smartbuy'
  | 'alerts'
  | 'reports'

interface NavItem {
  id: SectionId
  label: string
  short: string
  subtitle: string
}

interface NavGroup {
  caption: string
  items: NavItem[]
}

const NAV_GROUPS: NavGroup[] = [
  {
    caption: 'OVERVIEW',
    items: [
      {
        id: 'executive',
        label: 'Executive Overview',
        short: 'EX',
        subtitle: 'Actual POS records and connected mobile app performance.',
      },
      {
        id: 'app-monitor',
        label: 'Live App Monitor',
        short: 'AM',
        subtitle: 'Real-time orders, payment slips, field visits, and app users.',
      },
    ],
  },
  {
    caption: 'ORGANIZATION',
    items: [
      {
        id: 'branches',
        label: 'Branch Performance',
        short: 'BR',
        subtitle: 'Branch-level sales, COGS, gross profit, and net profit.',
      },
      {
        id: 'staff',
        label: 'Staff & Field Team',
        short: 'ST',
        subtitle: 'Management targets, achievements, and field team visits.',
      },
      {
        id: 'customers',
        label: 'Customers 360°',
        short: 'CU',
        subtitle: 'Customer segmentation, purchase history, and SmartBuy profiles.',
      },
    ],
  },
  {
    caption: 'SMARTBUY',
    items: [
      {
        id: 'smartbuy',
        label: 'SmartBuy Monitor',
        short: 'SB',
        subtitle: 'Schemes, member fill progress, collections, and winners.',
      },
    ],
  },
  {
    caption: 'MONITORING & REPORTS',
    items: [
      {
        id: 'alerts',
        label: 'Alert Center & Activity Logs',
        short: 'AL',
        subtitle: 'Priority operational alerts and system audit trail.',
      },
      {
        id: 'reports',
        label: 'Reports & Print',
        short: 'RP',
        subtitle: 'Executive CSV exports and A4 printable management reports.',
      },
    ],
  },
]

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items)

function today(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Colombo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  return ['year', 'month', 'day'].map((k) => parts.find((v) => v.type === k)!.value).join('-')
}

function sanitizeApiError(err: unknown, fallback = 'Unable to load data. Please try again.'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const firstLine = raw.split(/\r?\n/)[0]?.trim() || ''
  if (!firstLine) return fallback
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(firstLine)) {
    return 'Network error: unable to reach the server. Please check your connection and retry.'
  }
  if (/unexpected token|json|<!doctype|<html/i.test(firstLine)) {
    return 'Unexpected server response. Please try again.'
  }
  if (/\bat\s+\S+\s*\(/.test(firstLine)) {
    return fallback
  }
  return firstLine.length > 220 ? firstLine.slice(0, 217) + '...' : firstLine
}

async function api<T = any>(path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch('/api/management/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      cache: 'no-store',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch {
    throw new Error('Network error: unable to reach the server. Please check your connection and retry.')
  }

  let result: any = null
  try {
    const text = await response.text()
    result = text ? JSON.parse(text) : {}
  } catch {
    throw Object.assign(
      new Error(
        response.status >= 500
          ? `Server error (${response.status}). Please try again.`
          : `Unexpected server response (${response.status}).`
      ),
      { status: response.status }
    )
  }

  if (!response.ok || !result?.success) {
    const msg = sanitizeApiError(result?.error, 'Could not load report')
    throw Object.assign(new Error(msg), {
      status: response.status,
    })
  }
  return result.data as T
}

function buildFilterParams(
  filters: { from: string; to: string; branch: string; region: string; zone: string },
  extra?: Record<string, string | number | undefined>
): string {
  const params = new URLSearchParams()
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  if (filters.branch) params.set('branch', filters.branch)
  if (filters.region) params.set('region', filters.region)
  if (filters.zone) params.set('zone', filters.zone)
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
  }
  return params.toString()
}

function normalizeAppOverview(raw: any): AppOverviewData {
  return {
    users: {
      total: Number(raw?.appUsers?.total ?? raw?.users?.total ?? 0),
      customers: Number(raw?.appUsers?.customers ?? raw?.users?.customers ?? 0),
      staff: Number(raw?.appUsers?.staff ?? raw?.users?.staff ?? 0),
      agents: Number(raw?.appUsers?.agents ?? raw?.users?.agents ?? 0),
      active: Number(raw?.appUsers?.active ?? raw?.users?.active ?? 0),
    },
    pushDevices:
      typeof raw?.pushDevices === 'number'
        ? raw.pushDevices
        : Number(raw?.pushDevices?.total ?? 0),
    orders: {
      total: Number(raw?.appOrders?.count ?? raw?.orders?.total ?? 0),
      revenue: Number(raw?.appOrders?.revenue ?? raw?.orders?.revenue ?? 0),
      pending: Number(raw?.appOrders?.pending ?? raw?.orders?.pending ?? 0),
      confirmed: Number(raw?.appOrders?.confirmed ?? raw?.orders?.confirmed ?? 0),
      delivered: Number(raw?.appOrders?.delivered ?? raw?.orders?.delivered ?? 0),
      cancelled: Number(raw?.appOrders?.cancelled ?? raw?.orders?.cancelled ?? 0),
      needsCallConfirmation: Number(
        raw?.appOrders?.needsCallConfirmation ?? raw?.orders?.needsCallConfirmation ?? 0
      ),
    },
    pendingPaymentSlips: Number(raw?.pendingPaymentSlips ?? 0),
    pendingJoinRequests: Number(
      raw?.pendingSmartBuyJoinRequests ?? raw?.pendingJoinRequests ?? 0
    ),
    collections: {
      count: Number(raw?.appCollections?.count ?? raw?.collections?.count ?? 0),
      totalAmount: Number(raw?.appCollections?.sum ?? raw?.collections?.totalAmount ?? 0),
    },
    fieldVisits: {
      count: Number(raw?.fieldVisits?.count ?? 0),
      gpsMissing: Number(raw?.fieldVisits?.gpsMissing ?? 0),
    },
    bannerStats: {
      impressions: Number(raw?.bannerStats?.impressions ?? 0),
      taps: Number(raw?.bannerStats?.taps ?? 0),
    },
    pendingPasswordResets: Number(raw?.pendingPasswordResets ?? 0),
    dailyTrajectory: Array.isArray(raw?.trajectory)
      ? raw.trajectory.map((t: any) => ({
          date: String(t.date ?? ''),
          ordersCount: Number(t.ordersCount ?? 0),
          ordersRevenue: Number(t.ordersRevenue ?? 0),
          collectionsCount: Number(t.collectionsCount ?? 0),
          collectionsAmount: Number(t.collectionsSum ?? t.collectionsAmount ?? 0),
        }))
      : Array.isArray(raw?.dailyTrajectory)
        ? raw.dailyTrajectory
        : [],
    generatedAt: raw?.generatedAt,
  }
}

function normalizeAppActivity(raw: any): AppActivityData {
  const recentOrders = (raw?.recentAppOrders ?? raw?.recentOrders ?? []).map((r: any) => ({
    id: r.id,
    order_no: r.orderNumber ?? r.order_no,
    customer_id: r.customerId ?? r.customer_id,
    customer_name: r.customerName ?? r.customer_name,
    customer_phone: r.customerPhone ?? r.customer_phone,
    branch_name: r.branchName ?? r.branch_name,
    agent_name: r.agentName ?? r.agent_name,
    status: String(r.status || 'pending'),
    payment_status: r.paymentStatus ?? r.payment_status,
    payment_method: r.paymentMethod ?? r.payment_method,
    slip_status: r.slipStatus ?? r.slip_status,
    needs_call_confirmation: r.needsCallConfirmation ?? r.needs_call_confirmation,
    total_amount: Number(r.totalAmount ?? r.total_amount ?? 0),
    created_at: String(r.createdAt ?? r.created_at ?? ''),
  }))

  const fieldVisits = (raw?.fieldVisits ?? []).map((v: any) => ({
    id: v.id,
    staff_name: v.staffName ?? v.staff_name,
    agent_name: v.agentName ?? v.agent_name,
    customer_name: v.customerName ?? v.customer_name,
    branch_name: v.branchName ?? v.branch_name,
    visit_type: v.visitType ?? v.visit_type,
    purpose: v.purpose,
    outcome: v.outcome,
    notes: v.notes,
    latitude: v.latitude ?? null,
    longitude: v.longitude ?? null,
    gps_missing: Boolean(v.gpsMissing ?? v.gps_missing ?? (v.latitude == null || v.longitude == null)),
    visited_at: v.visitedAt ?? v.visited_at,
    created_at: v.createdAt ?? v.created_at,
  }))

  const appUsers = (raw?.appUsers ?? []).map((u: any) => ({
    id: u.id,
    name: u.name,
    username: u.username ?? u.loginId ?? u.login_id,
    email: u.email,
    phone: u.phone,
    role: u.role,
    user_type: u.userType ?? u.user_type,
    status: u.status,
    branch_name: u.branchName ?? u.branch_name,
    last_login_at: u.lastLoginAt ?? u.last_login_at,
    created_at: u.createdAt ?? u.created_at,
  }))

  const passwordResets = (raw?.passwordResetRequests ?? raw?.passwordResets ?? []).map((p: any) => ({
    id: p.id,
    app_user_id: p.appUserId ?? p.app_user_id,
    user_name: p.userName ?? p.user_name,
    phone: p.phone,
    login_id: p.loginId ?? p.login_id,
    status: String(p.status || 'pending'),
    requested_at: p.requestedAt ?? p.requested_at,
    created_at: p.createdAt ?? p.created_at,
    resolved_at: p.resolvedAt ?? p.resolved_at,
  }))

  const auditLogs = (raw?.auditLogs ?? []).map((l: any) => ({
    id: l.id,
    actor_name: l.actorName ?? l.actor_name,
    actor_role: l.actorRole ?? l.actor_role,
    action: String(l.action || ''),
    entity_type: l.entityType ?? l.entity_type,
    entity_id: l.entityId ?? l.entity_id,
    details: l.details,
    source: l.source,
    created_at: String(l.createdAt ?? l.created_at ?? ''),
  }))

  return {
    recentOrders,
    pendingSlips: raw?.pendingSlips ?? [],
    fieldVisits,
    appUsers,
    passwordResets,
    auditLogs,
    generatedAt: raw?.generatedAt,
  }
}

function normalizeSmartBuy(raw: any): SmartBuyMonitorData {
  const schemes = (raw?.schemes ?? []).map((s: any) => ({
    id: s.id,
    name: String(s.name || ''),
    code: s.schemeNumber ?? s.code ?? null,
    branch_name: s.branchName ?? s.branch_name ?? null,
    status: String(s.status || ''),
    required_members: Number(s.requiredMembers ?? s.required_members ?? 0),
    joined_members: Number(s.joinedMembers ?? s.joined_members ?? 0),
    progress_pct: Number(s.progressPct ?? s.progress_pct ?? 0),
    contribution_amount: Number(s.contributionAmount ?? s.contribution_amount ?? 0),
    collected_amount: Number(s.collected ?? s.collected_amount ?? 0),
    pending_amount: Number(s.pending ?? s.pending_amount ?? 0),
    winners_count: Number(s.winnersCount ?? s.winners_count ?? 0),
    waived_count: Number(s.waivedCount ?? s.waived_count ?? 0),
    start_date: s.startDate ?? s.start_date ?? null,
    end_date: s.nextDrawDate ?? s.end_date ?? null,
  }))

  const joinRequests = (raw?.joinRequests ?? []).map((j: any) => ({
    id: j.id,
    scheme_id: j.schemeId ?? j.scheme_id,
    scheme_name: j.schemeName ?? j.scheme_name,
    customer_name: j.customerName ?? j.customer_name,
    customer_phone: j.customerPhone ?? j.customer_phone,
    agent_name: j.agentName ?? j.agent_name,
    status: String(j.status || 'pending'),
    requested_at: j.requestedAt ?? j.requested_at,
    created_at: j.createdAt ?? j.created_at,
  }))

  const recentCollections = (raw?.recentCollections ?? []).map((c: any) => ({
    id: c.id,
    receipt_no: c.receiptNo ?? c.receipt_no,
    customer_name: c.customerName ?? c.customer_name,
    scheme_name: c.schemeName ?? c.scheme_name,
    agent_name: c.agentName ?? c.agent_name,
    payment_method: c.paymentMethod ?? c.payment_method,
    amount: Number(c.amount ?? 0),
    status: c.status,
    collected_at: c.collectedAt ?? c.collected_at,
    created_at: c.createdAt ?? c.created_at,
  }))

  const winners = (raw?.recentWinners ?? raw?.winners ?? []).map((w: any) => ({
    id: w.id,
    scheme_id: w.schemeId ?? w.scheme_id,
    scheme_name: w.schemeName ?? w.scheme_name,
    customer_name: w.customerName ?? w.customer_name,
    customer_phone: w.customerPhone ?? w.customer_phone,
    redemption_type: w.redemptionType ?? w.redemption_type,
    prize_value: w.redeemedValue ?? w.prize_value ?? null,
    waived_amount: w.waivedAmount ?? w.waived_amount ?? null,
    is_waived: w.isWaived ?? w.is_waived,
    won_at: w.productReceivedAt ?? w.won_at ?? null,
    created_at: w.createdAt ?? w.created_at ?? null,
  }))

  const sum = raw?.summary || {}
  return {
    summary: {
      total: Number(sum.total ?? schemes.length),
      waiting: Number(sum.waiting ?? 0),
      active: Number(sum.active ?? 0),
      completed: Number(sum.completed ?? 0),
      cancelled: Number(sum.cancelled ?? 0),
      totalCollected:
        sum.totalCollected ??
        schemes.reduce((acc: number, s: { collected_amount: number }) => acc + s.collected_amount, 0),
      totalPending:
        sum.totalPending ??
        schemes.reduce((acc: number, s: { pending_amount: number }) => acc + s.pending_amount, 0),
      totalWinners: sum.totalWinners ?? winners.length,
      waivedCount:
        sum.waivedCount ??
        winners.filter((w: { is_waived?: boolean | number; waived_amount?: number | null }) =>
          Boolean(w.is_waived) || Number(w.waived_amount || 0) > 0
        ).length,
    },
    schemes,
    joinRequests,
    recentCollections,
    winners,
    waivedContributions: raw?.waivedContributions,
    generatedAt: raw?.generatedAt,
  }
}

function normalizeCustomers(raw: any): CustomersMonitorData {
  const seg = raw?.segments || {}
  const customers = (raw?.items ?? raw?.customers ?? []).map((c: any) => {
    const orderCount = Number(c.orderCount ?? c.order_count ?? 0)
    const totalSpent = Number(c.orderSum ?? c.total_spent ?? 0)
    const winnerCount = Number(c.winnerCount ?? c.winner_count ?? 0)
    const overdueCount = Number(c.overdueCount ?? c.overdue_count ?? 0)
    let derivedSegment = c.segment
    if (!derivedSegment) {
      if (overdueCount > 0) derivedSegment = 'Overdue'
      else if (winnerCount > 0) derivedSegment = 'SmartBuy Winners'
      else if (orderCount >= 5 || totalSpent >= 100000) derivedSegment = 'VIP'
      else if (orderCount >= 2) derivedSegment = 'Regular'
      else if (orderCount === 0) derivedSegment = 'Never Purchased'
      else derivedSegment = 'New'
    }
    return {
      id: c.id,
      name: String(c.name || ''),
      phone: c.phone ?? null,
      email: c.email ?? null,
      branch_name: c.branchName ?? c.branch_name ?? null,
      registered_by: c.registeredByName ?? c.registered_by ?? null,
      isActive: c.isActive ?? c.is_active ?? true,
      appUserStatus: c.appUserStatus ?? c.appStatus ?? c.app_status ?? null,
      app_status: c.appUserStatus ?? c.appStatus ?? c.app_status ?? null,
      segment: derivedSegment,
      order_count: orderCount,
      total_spent: totalSpent,
      netSales: c.netSales ?? null,
      cogs: c.cogs ?? null,
      grossProfit: c.grossProfit ?? null,
      marginPct: c.marginPct ?? null,
      unknownCost: c.unknownCost ?? null,
      active_smartbuy_count: Number(c.activeSmartBuyCount ?? c.active_smartbuy_count ?? 0),
      overdue_count: overdueCount,
      last_order_at: c.lastOrderAt ?? c.last_order_at ?? null,
      created_at: c.createdAt ?? c.created_at ?? null,
    }
  })

  return {
    total: Number(raw?.total ?? customers.length),
    page: Number(raw?.page ?? 1),
    pageSize: Number(raw?.pageSize ?? 25),
    segments: {
      All: Number(seg.total ?? raw?.total ?? customers.length),
      VIP: Number(seg.vip ?? 0),
      Regular: Number(seg.regular ?? 0),
      New: Number(seg.new ?? 0),
      Inactive: Number(seg.inactive ?? 0),
      Overdue: Number(seg.overdue ?? 0),
      'SmartBuy Winners': Number(seg.smartBuyWinners ?? 0),
      'Never Purchased': Number(seg.neverPurchased ?? 0),
    },
    customers,
    generatedAt: raw?.generatedAt,
  }
}

function normalizeCustomerDetail(raw: any): CustomerDetailData {
  const c = raw?.customer || {}
  const orders = (raw?.orders ?? []).map((o: any) => ({
    id: o.id,
    order_no: o.orderNumber ?? o.order_no,
    customer_id: o.customerId ?? o.customer_id,
    customer_name: o.customerName ?? o.customer_name,
    branch_name: o.branchName ?? o.branch_name,
    status: String(o.status || ''),
    payment_status: o.paymentStatus ?? o.payment_status,
    payment_method: o.paymentMethod ?? o.payment_method,
    total_amount: Number(o.totalAmount ?? o.total_amount ?? 0),
    created_at: String(o.createdAt ?? o.created_at ?? ''),
  }))

  const smartBuyMemberships = (raw?.smartBuyMemberships ?? []).map((m: any) => ({
    id: m.id,
    scheme_name: String(m.schemeName ?? m.scheme_name ?? ''),
    status: String(m.status || ''),
    paid_amount: Number(m.paidAmount ?? m.paid_amount ?? 0),
    pending_amount: Number(m.pendingAmount ?? m.pending_amount ?? 0),
    is_winner: m.isWinner ?? m.is_winner,
    redemption_type: m.redemptionType ?? m.redemption_type,
    entitlementValue: m.entitlementValue ?? m.entitlement_value ?? null,
    redeemedValue: m.redeemedValue ?? m.redeemed_value ?? null,
    remainingBalance: m.remainingBalance ?? m.remaining_balance ?? null,
    joined_at: m.joinedAt ?? m.joined_at,
  }))

  const payments = (raw?.payments ?? []).map((p: any) => ({
    id: p.id,
    reference: p.reference ?? p.receiptNo ?? p.receipt_no ?? null,
    method: p.method ?? p.paymentMethod ?? p.payment_method ?? null,
    amount: Number(p.amount ?? 0),
    status: p.status ?? null,
    paid_at: p.paidAt ?? p.paid_at ?? p.createdAt ?? p.created_at ?? null,
    created_at: p.createdAt ?? p.created_at ?? null,
  }))

  const fieldVisits = (raw?.fieldVisits ?? []).map((v: any) => ({
    id: v.id,
    staff_name: v.staffName ?? v.staff_name,
    agent_name: v.agentName ?? v.agent_name,
    customer_name: v.customerName ?? v.customer_name,
    branch_name: v.branchName ?? v.branch_name,
    visit_type: v.visitType ?? v.visit_type,
    purpose: v.purpose,
    outcome: v.outcome,
    notes: v.notes,
    latitude: v.latitude ?? null,
    longitude: v.longitude ?? null,
    gps_missing: Boolean(v.gpsMissing ?? v.gps_missing ?? (v.latitude == null || v.longitude == null)),
    visited_at: v.visitedAt ?? v.visited_at,
    created_at: v.createdAt ?? v.created_at,
  }))

  return {
    customer: {
      id: c.id,
      name: String(c.name || ''),
      phone: c.phone ?? null,
      email: c.email ?? null,
      address: c.address ?? null,
      nic: c.nic ?? null,
      branch_name: c.branchName ?? c.branch_name ?? null,
      isActive: c.isActive ?? c.is_active ?? true,
      appUserStatus: c.appUserStatus ?? c.appStatus ?? c.app_status ?? null,
      app_status: c.appUserStatus ?? c.appStatus ?? c.app_status ?? null,
      credit_limit: c.creditLimit ?? c.credit_limit ?? null,
      outstanding_balance: c.outstanding ?? c.outstanding_balance ?? null,
      order_count: orders.length,
      total_spent: orders.reduce((s: number, o: { total_amount: number }) => s + o.total_amount, 0),
      netSales: raw?.profit?.netSales ?? c.netSales ?? null,
      cogs: raw?.profit?.cogs ?? c.cogs ?? null,
      grossProfit: raw?.profit?.grossProfit ?? c.grossProfit ?? null,
      marginPct: raw?.profit?.marginPct ?? c.marginPct ?? null,
      unknownCost: raw?.profit?.unknownCost ?? c.unknownCost ?? null,
      active_smartbuy_count: smartBuyMemberships.filter(
        (m: { status: string }) => m.status.toLowerCase() === 'active'
      ).length,
      overdue_count: 0,
      created_at: c.createdAt ?? c.created_at ?? null,
    },
    orders,
    smartBuyMemberships,
    payments,
    fieldVisits,
    statement: raw?.statement ?? null,
  }
}

function toAlertPriority(sev: unknown): AlertPriority {
  const s = String(sev || '').toLowerCase()
  if (s === 'critical') return 'Critical'
  if (s === 'high') return 'High'
  if (s === 'medium') return 'Medium'
  return 'Low'
}

function normalizeAlerts(raw: any): AlertsMonitorData {
  const alerts = (raw?.alerts ?? []).map((a: any) => ({
    id: String(a.id),
    priority: a.priority ? toAlertPriority(a.priority) : toAlertPriority(a.severity),
    category: String(a.category ?? a.type ?? 'Operational'),
    title: String(a.title || ''),
    description: String(a.description ?? a.message ?? ''),
    count: a.count == null ? undefined : Number(a.count),
    amount: a.amount == null ? undefined : Number(a.amount),
    branch_name: a.branchName ?? a.branch_name ?? null,
    created_at: a.createdAt ?? a.created_at ?? null,
  }))

  const sum = raw?.summary || raw?.counts || {}
  return {
    counts: {
      critical: Number(sum.critical ?? alerts.filter((a: { priority: string }) => a.priority === 'Critical').length),
      high: Number(sum.high ?? alerts.filter((a: { priority: string }) => a.priority === 'High').length),
      medium: Number(sum.medium ?? alerts.filter((a: { priority: string }) => a.priority === 'Medium').length),
      low: Number(sum.low ?? alerts.filter((a: { priority: string }) => a.priority === 'Low').length),
      total: Number(sum.totalAlerts ?? sum.total ?? alerts.length),
    },
    alerts,
    generatedAt: raw?.generatedAt,
  }
}

const DIRECTOR_SAVED_LOGIN_KEY = 'director_saved_login'

interface SavedDirectorLogin {
  company: string
  email: string
}

export default function DirectorPage() {
  const [session, setSession] = useState<Row | null>(null)
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [login, setLogin] = useState({ company: '', email: '', password: '' })
  const [savedLogin, setSavedLogin] = useState<SavedDirectorLogin | null>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)

  const [accountModalOpen, setAccountModalOpen] = useState(false)
  const [accountEmail, setAccountEmail] = useState('')
  const [accountCurrentPassword, setAccountCurrentPassword] = useState('')
  const [accountNewPassword, setAccountNewPassword] = useState('')
  const [accountConfirmPassword, setAccountConfirmPassword] = useState('')
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountError, setAccountError] = useState('')
  const [accountSuccess, setAccountSuccess] = useState('')
  const [accountToast, setAccountToast] = useState('')

  const [locations, setLocations] = useState<{
    branches: LocationItem[]
    regions: LocationItem[]
    zones: LocationItem[]
  }>({ branches: [], regions: [], zones: [] })

  const [section, setSection] = useState<SectionId>('executive')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [metric, setMetric] = useState('netSales')
  const [activePreset, setActivePreset] = useState<'Today' | 'Weekly' | 'Monthly' | 'Yearly' | 'Custom'>('Monthly')
  const [filters, setFilters] = useState({
    from: today().slice(0, 7) + '-01',
    to: today(),
    branch: '',
    region: '',
    zone: '',
  })
  const fromDateRef = useRef<HTMLInputElement>(null)

  // Global search state
  const [globalSearch, setGlobalSearch] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)

  // Finance + Monitoring data states
  const [data, setData] = useState<FinanceData | null>(null)

  const [appOverview, setAppOverview] = useState<AppOverviewData | null>(null)
  const [appOverviewError, setAppOverviewError] = useState('')

  const [appActivity, setAppActivity] = useState<AppActivityData | null>(null)
  const [appActivityLoading, setAppActivityLoading] = useState(false)
  const [appActivityError, setAppActivityError] = useState('')

  const [smartBuy, setSmartBuy] = useState<SmartBuyMonitorData | null>(null)
  const [smartBuyLoading, setSmartBuyLoading] = useState(false)
  const [smartBuyError, setSmartBuyError] = useState('')

  const [customers, setCustomers] = useState<CustomersMonitorData | null>(null)
  const [customersLoading, setCustomersLoading] = useState(false)
  const [customersError, setCustomersError] = useState('')
  const [customerSearch, setCustomerSearch] = useState('')
  const [customerSegment, setCustomerSegment] = useState('All')
  const [customerPage, setCustomerPage] = useState(1)
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDetailData | null>(null)
  const [customerDetailLoading, setCustomerDetailLoading] = useState(false)
  const [customerStatement, setCustomerStatement] = useState<CustomerStatementData | null>(null)
  const [customerStatementLoading, setCustomerStatementLoading] = useState(false)

  const [managerRoleFilter, setManagerRoleFilter] = useState('ALL')
  const [selectedManager, setSelectedManager] = useState<ManagerPerfItem | null>(null)
  const [staffStatusModal, setStaffStatusModal] = useState<{
    userId: string
    name: string
    nextActive: boolean
  } | null>(null)
  const [staffStatusReason, setStaffStatusReason] = useState('')
  const [staffStatusBusy, setStaffStatusBusy] = useState(false)
  const [staffStatusError, setStaffStatusError] = useState('')

  const [staffCredModal, setStaffCredModal] = useState<{ userId: string; name: string } | null>(null)
  const [staffCredPassword, setStaffCredPassword] = useState('')
  const [staffCredPin, setStaffCredPin] = useState('')
  const [staffCredBusy, setStaffCredBusy] = useState(false)
  const [staffCredError, setStaffCredError] = useState('')
  const [staffCredSuccess, setStaffCredSuccess] = useState('')

  const [staffTargetModal, setStaffTargetModal] = useState<{
    userId: string
    name: string
  } | null>(null)
  const [targetFrom, setTargetFrom] = useState(today())
  const [targetTo, setTargetTo] = useState(today())
  const [targetAmount, setTargetAmount] = useState('')
  const [targetActiveFrom, setTargetActiveFrom] = useState(today())
  const [targetActiveTo, setTargetActiveTo] = useState('')
  const [targetStatus, setTargetStatus] = useState<'active' | 'inactive'>('active')
  const [targetBusy, setTargetBusy] = useState(false)
  const [targetError, setTargetError] = useState('')
  const [staffActionMessage, setStaffActionMessage] = useState('')

  const [alertsData, setAlertsData] = useState<AlertsMonitorData | null>(null)
  const [alertsLoading, setAlertsLoading] = useState(false)
  const [alertsError, setAlertsError] = useState('')

  const handleAuthError = useCallback((err: unknown) => {
    const status = (err as { status?: number })?.status
    if (status === 401 || status === 403) {
      setSession(null)
    }
  }, [])

  useEffect(() => {
    try {
      const raw = localStorage.getItem(DIRECTOR_SAVED_LOGIN_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      const company = typeof parsed?.company === 'string' ? parsed.company.trim() : ''
      const email = typeof parsed?.email === 'string' ? parsed.email.trim() : ''
      if (company && email) {
        setSavedLogin({ company, email })
        setLogin({ company, email, password: '' })
      }
    } catch {
      // Ignore malformed localStorage entry
    }
  }, [])

  useEffect(() => {
    if (!checking && !session && savedLogin) {
      passwordInputRef.current?.focus()
    }
  }, [checking, session, savedLogin])

  useEffect(() => {
    let live = true
    api('me')
      .then((user) => {
        if (live && user.platform === 'director') setSession(user)
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setChecking(false)
      })
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (!session) return
    api<{ branches: LocationItem[]; regions: LocationItem[]; zones: LocationItem[] }>('locations')
      .then(setLocations)
      .catch((e) => setError(sanitizeApiError(e, 'Failed to load locations.')))
  }, [session])

  const loadCoreOverview = useCallback(async () => {
    if (!session) return
    setBusy(true)
    const qs = buildFilterParams(filters)
    try {
      const [financeRes, overviewRes, alertsRes] = await Promise.allSettled([
        api<FinanceData>('finance?' + qs),
        api('app-overview?' + qs),
        api('alerts?' + qs),
      ])

      if (financeRes.status === 'fulfilled') {
        setData(financeRes.value)
        setError('')
      } else {
        setData(null)
        setError(sanitizeApiError(financeRes.reason, 'Failed to load financial overview.'))
        handleAuthError(financeRes.reason)
      }

      if (overviewRes.status === 'fulfilled') {
        setAppOverview(normalizeAppOverview(overviewRes.value))
        setAppOverviewError('')
      } else {
        setAppOverviewError(sanitizeApiError(overviewRes.reason, 'Failed to load app overview.'))
        handleAuthError(overviewRes.reason)
      }

      if (alertsRes.status === 'fulfilled') {
        setAlertsData(normalizeAlerts(alertsRes.value))
        setAlertsError('')
      } else {
        setAlertsError(sanitizeApiError(alertsRes.reason, 'Failed to load alerts.'))
        handleAuthError(alertsRes.reason)
      }
    } finally {
      setBusy(false)
    }
  }, [session, filters, handleAuthError])

  const loadAppMonitor = useCallback(async () => {
    if (!session) return
    setAppActivityLoading(true)
    setAppActivityError('')
    try {
      const res = await api('app-monitor?' + buildFilterParams(filters))
      setAppActivity(normalizeAppActivity(res))
    } catch (e) {
      setAppActivityError(sanitizeApiError(e, 'Failed to load live app monitor.'))
      handleAuthError(e)
    } finally {
      setAppActivityLoading(false)
    }
  }, [session, filters, handleAuthError])

  const loadSmartBuy = useCallback(async () => {
    if (!session) return
    setSmartBuyLoading(true)
    setSmartBuyError('')
    try {
      const res = await api('smartbuy?' + buildFilterParams(filters))
      setSmartBuy(normalizeSmartBuy(res))
    } catch (e) {
      setSmartBuyError(sanitizeApiError(e, 'Failed to load SmartBuy monitor.'))
      handleAuthError(e)
    } finally {
      setSmartBuyLoading(false)
    }
  }, [session, filters, handleAuthError])

  const loadCustomers = useCallback(async () => {
    if (!session) return
    setCustomersLoading(true)
    setCustomersError('')
    try {
      const qs = buildFilterParams(filters, {
        q: customerSearch.trim() || undefined,
        segment: customerSegment !== 'All' ? customerSegment : undefined,
        page: customerPage,
        pageSize: 25,
      })
      const res = await api('customers?' + qs)
      setCustomers(normalizeCustomers(res))
    } catch (e) {
      setCustomersError(sanitizeApiError(e, 'Failed to load customers.'))
      handleAuthError(e)
    } finally {
      setCustomersLoading(false)
    }
  }, [session, filters, customerSearch, customerSegment, customerPage, handleAuthError])

  const loadAlerts = useCallback(async () => {
    if (!session) return
    setAlertsLoading(true)
    setAlertsError('')
    try {
      const res = await api('alerts?' + buildFilterParams(filters))
      setAlertsData(normalizeAlerts(res))
    } catch (e) {
      setAlertsError(sanitizeApiError(e, 'Failed to load alerts.'))
      handleAuthError(e)
    } finally {
      setAlertsLoading(false)
    }
  }, [session, filters, handleAuthError])

  const handleSelectCustomer = useCallback(
    async (customerId: string | number): Promise<CustomerDetailData | null> => {
      setCustomerDetailLoading(true)
      setCustomerStatement(null)
      try {
        const res = await api('customers?customerId=' + encodeURIComponent(String(customerId)))
        const normalized = normalizeCustomerDetail(res)
        setSelectedCustomer(normalized)
        return normalized
      } catch (e) {
        setCustomersError(sanitizeApiError(e, 'Failed to load customer profile.'))
        handleAuthError(e)
        return null
      } finally {
        setCustomerDetailLoading(false)
      }
    },
    [handleAuthError]
  )

  const handleToggleCustomerStatus = useCallback(
    async (customerId: string | number, nextActive: boolean, reason: string) => {
      await api('customer-status', {
        customerId: String(customerId),
        isActive: nextActive,
        reason,
      })
      await Promise.all([loadCustomers(), handleSelectCustomer(customerId)])
    },
    [loadCustomers, handleSelectCustomer]
  )

  const handleCreateCustomerCredentials = useCallback(
    async (customerId: string | number): Promise<CustomerCredentialsResult | null> => {
      const res = await api<any>('customer-credentials', { customerId: String(customerId) })
      await Promise.all([loadCustomers(), handleSelectCustomer(customerId)])
      return {
        username: res?.username ?? res?.loginIds?.[0],
        phone: res?.phone ?? null,
        tempPassword: res?.tempPassword,
        paperReferenceCode: res?.paperReferenceCode ?? null,
        whatsappUrl: res?.whatsappUrl ?? null,
        message: res?.message,
      }
    },
    [loadCustomers, handleSelectCustomer]
  )

  const handleLoadCustomerStatement = useCallback(
    async (customerId: string | number): Promise<CustomerStatementData | null> => {
      setCustomerStatementLoading(true)
      try {
        const qs = buildFilterParams(filters, {
          customerId: String(customerId),
          statement: 1,
        })
        const res = await api<CustomerStatementData>('customers?' + qs)
        setCustomerStatement(res)
        return res
      } finally {
        setCustomerStatementLoading(false)
      }
    },
    [filters]
  )

  const handleExportCustomerStatement = useCallback(
    async (customerId: string | number, format: 'pdf' | 'xlsx') => {
      const params = new URLSearchParams({
        report: 'customer-statement',
        customerId: String(customerId),
        format,
      })
      if (filters.from) params.set('from', filters.from)
      if (filters.to) params.set('to', filters.to)
      const response = await fetch('/api/management/export?' + params.toString(), {
        credentials: 'include',
      })
      if (!response.ok) {
        const errText = await response.text().catch(() => '')
        throw new Error(errText || `Failed to export ${format.toUpperCase()}`)
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `customer-statement-${customerId}.${format}`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    },
    [filters.from, filters.to]
  )

  const handleResetAppPassword = useCallback(
    async (
      _requestId: string | number,
      appUserId?: string | number | null
    ): Promise<PasswordResetResult | null> => {
      const res = await api<any>('app-user-reset-password', {
        appUserId: appUserId != null ? String(appUserId) : undefined,
      })
      await Promise.all([loadCoreOverview(), loadAppMonitor()])
      return {
        tempPassword: res?.tempPassword,
        whatsappUrl: res?.whatsappUrl ?? null,
        message: res?.message,
      }
    },
    [loadCoreOverview, loadAppMonitor]
  )

  const openStaffStatusModal = (userId: string, name: string, currentlyActive: boolean) => {
    setStaffStatusModal({ userId, name, nextActive: !currentlyActive })
    setStaffStatusReason('')
    setStaffStatusError('')
  }

  const submitStaffStatus = async (e: FormEvent) => {
    e.preventDefault()
    if (!staffStatusModal) return
    if (!staffStatusModal.nextActive && !staffStatusReason.trim()) {
      setStaffStatusError('Please enter a reason to deactivate this staff member.')
      return
    }
    setStaffStatusBusy(true)
    setStaffStatusError('')
    try {
      await api('staff-status', {
        userId: staffStatusModal.userId,
        isActive: staffStatusModal.nextActive,
        reason: staffStatusReason.trim() || undefined,
      })
      setStaffActionMessage(
        `${staffStatusModal.name} has been ${staffStatusModal.nextActive ? 'activated' : 'deactivated'}.`
      )
      setStaffStatusModal(null)
      await Promise.all([loadCoreOverview(), loadAppMonitor()])
    } catch (err) {
      setStaffStatusError((err as Error).message || 'Failed to update staff status')
    } finally {
      setStaffStatusBusy(false)
    }
  }

  const openStaffCredModal = (userId: string, name: string) => {
    setStaffCredModal({ userId, name })
    setStaffCredPassword('')
    setStaffCredPin('')
    setStaffCredError('')
    setStaffCredSuccess('')
  }

  const submitStaffCred = async (e: FormEvent) => {
    e.preventDefault()
    if (!staffCredModal) return
    const password = staffCredPassword.trim()
    const pin = staffCredPin.trim()
    if (!password && !pin) {
      setStaffCredError('Enter a new password (min 12 chars) or a 4–8 digit PIN.')
      return
    }
    if (password && password.length < 12) {
      setStaffCredError('Password must be at least 12 characters.')
      return
    }
    if (pin && !/^\d{4,8}$/.test(pin)) {
      setStaffCredError('PIN must be 4 to 8 digits.')
      return
    }
    setStaffCredBusy(true)
    setStaffCredError('')
    try {
      const res = await api<{ passwordReset: boolean; pinReset: boolean }>('staff-reset-credentials', {
        userId: staffCredModal.userId,
        ...(password ? { password } : {}),
        ...(pin ? { pin } : {}),
      })
      const parts: string[] = []
      if (res.passwordReset) parts.push('password')
      if (res.pinReset) parts.push('PIN')
      setStaffCredSuccess(`Reset ${parts.join(' & ') || 'credentials'} for ${staffCredModal.name}.`)
      setStaffCredPassword('')
      setStaffCredPin('')
      await loadCoreOverview()
    } catch (err) {
      setStaffCredError((err as Error).message || 'Failed to reset staff credentials')
    } finally {
      setStaffCredBusy(false)
    }
  }

  const openStaffTargetModal = (userId: string, name: string, currentTarget: number) => {
    setStaffTargetModal({ userId, name })
    setTargetFrom(filters.from || today())
    setTargetTo(filters.to || today())
    setTargetAmount(currentTarget > 0 ? String(currentTarget) : '')
    setTargetActiveFrom(filters.from || today())
    setTargetActiveTo(filters.to || '')
    setTargetStatus('active')
    setTargetError('')
  }

  const submitStaffTarget = async (e: FormEvent) => {
    e.preventDefault()
    if (!staffTargetModal) return
    const amount = Number(targetAmount)
    if (!Number.isFinite(amount) || amount < 0) {
      setTargetError('Enter a valid non-negative target amount.')
      return
    }
    setTargetBusy(true)
    setTargetError('')
    try {
      await api('target', {
        userId: staffTargetModal.userId,
        from: targetFrom,
        to: targetTo,
        amount,
        activeFrom: targetActiveFrom,
        activeTo: targetActiveTo || null,
        status: targetStatus,
      })
      setStaffActionMessage(`Saved target (${formatLkr(amount)}) for ${staffTargetModal.name}.`)
      setStaffTargetModal(null)
      await loadCoreOverview()
    } catch (err) {
      setTargetError((err as Error).message || 'Failed to save target')
    } finally {
      setTargetBusy(false)
    }
  }

  const appActivityRef = useRef(appActivity)
  appActivityRef.current = appActivity
  const smartBuyRef = useRef(smartBuy)
  smartBuyRef.current = smartBuy
  const customersRef = useRef(customers)
  customersRef.current = customers

  // Core 60s auto-refresh + active section fetch
  useEffect(() => {
    if (!session) return
    loadCoreOverview()
    const timer = setInterval(() => {
      loadCoreOverview()
    }, 60000)
    return () => clearInterval(timer)
  }, [session, loadCoreOverview])

  useEffect(() => {
    if (!session) return
    if (section === 'app-monitor' || section === 'staff' || section === 'alerts') {
      loadAppMonitor()
    }
    if (section === 'smartbuy') {
      loadSmartBuy()
    }
    if (section === 'customers') {
      loadCustomers()
    }
    if (section === 'reports') {
      if (!appActivityRef.current) loadAppMonitor()
      if (!smartBuyRef.current) loadSmartBuy()
      if (!customersRef.current) loadCustomers()
    }
  }, [session, section, loadAppMonitor, loadSmartBuy, loadCustomers])

  const refreshActiveSection = () => {
    loadCoreOverview()
    if (section === 'app-monitor' || section === 'staff') loadAppMonitor()
    if (section === 'smartbuy') loadSmartBuy()
    if (section === 'customers') loadCustomers()
    if (section === 'alerts') {
      loadAlerts()
      loadAppMonitor()
    }
    if (section === 'reports') {
      loadAppMonitor()
      loadSmartBuy()
      loadCustomers()
    }
  }

  const preset = (key: 'Today' | 'Weekly' | 'Monthly' | 'Yearly' | 'Custom') => {
    setActivePreset(key)
    if (key === 'Custom') {
      fromDateRef.current?.focus()
      return
    }
    const to = today()
    let from = to
    if (key === 'Weekly') {
      const d = new Date(to + 'T12:00:00Z')
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
      from = d.toISOString().slice(0, 10)
    }
    if (key === 'Monthly') from = to.slice(0, 7) + '-01'
    if (key === 'Yearly') from = to.slice(0, 4) + '-01-01'
    setFilters((f) => ({ ...f, from, to }))
  }

  async function signIn(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('login', { ...login, platform: 'director' })
      const user = await api<Row>('me')
      if (user.platform !== 'director') throw new Error('Director website account required')
      const remembered: SavedDirectorLogin = {
        company: login.company.trim(),
        email: String(user.email || login.email).trim(),
      }
      if (remembered.company && remembered.email) {
        try {
          localStorage.setItem(DIRECTOR_SAVED_LOGIN_KEY, JSON.stringify(remembered))
        } catch {
          // Ignore storage errors
        }
        setSavedLogin(remembered)
      }
      setLogin({ company: remembered.company, email: remembered.email, password: '' })
      setSession(user)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleSwitchAccount = () => {
    try {
      localStorage.removeItem(DIRECTOR_SAVED_LOGIN_KEY)
    } catch {
      // Ignore storage errors
    }
    setSavedLogin(null)
    setLogin({ company: '', email: '', password: '' })
    setError('')
  }

  const openAccountModal = () => {
    setAccountEmail(String(session?.email || ''))
    setAccountCurrentPassword('')
    setAccountNewPassword('')
    setAccountConfirmPassword('')
    setAccountError('')
    setAccountSuccess('')
    setAccountModalOpen(true)
  }

  const submitSelfAccount = async (e: FormEvent) => {
    e.preventDefault()
    if (!session) return
    const currentPassword = accountCurrentPassword
    const nextEmail = accountEmail.trim().toLowerCase()
    const currentEmail = String(session.email || '').trim().toLowerCase()
    const emailChanged = nextEmail.length > 0 && nextEmail !== currentEmail
    const passwordChanged = accountNewPassword.length > 0

    if (!currentPassword) {
      setAccountError('Current password is required.')
      return
    }
    if (!emailChanged && !passwordChanged) {
      setAccountError('Enter a new email address or a new password.')
      return
    }
    if (emailChanged && (nextEmail.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail))) {
      setAccountError('Enter a valid email address.')
      return
    }
    if (passwordChanged && accountNewPassword.length < 8) {
      setAccountError('New password must be at least 8 characters.')
      return
    }
    if (passwordChanged && accountNewPassword !== accountConfirmPassword) {
      setAccountError('New password and confirm password do not match.')
      return
    }

    setAccountBusy(true)
    setAccountError('')
    setAccountSuccess('')
    try {
      const payload: { currentPassword: string; email?: string; newPassword?: string } = {
        currentPassword,
      }
      if (emailChanged) payload.email = nextEmail
      if (passwordChanged) payload.newPassword = accountNewPassword

      const res = await api<{
        userId: string
        email: string
        emailUpdated: boolean
        passwordUpdated: boolean
      }>('self-account', payload)

      const updatedEmail = res?.email || (emailChanged ? nextEmail : String(session.email || ''))
      setSession((prev) => (prev ? { ...prev, email: updatedEmail } : prev))

      try {
        const raw = localStorage.getItem(DIRECTOR_SAVED_LOGIN_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed.company === 'string' && parsed.company.trim()) {
            const updatedSaved = { company: parsed.company.trim(), email: updatedEmail }
            localStorage.setItem(DIRECTOR_SAVED_LOGIN_KEY, JSON.stringify(updatedSaved))
            setSavedLogin(updatedSaved)
          }
        }
      } catch {
        // Ignore storage errors
      }

      setAccountCurrentPassword('')
      setAccountNewPassword('')
      setAccountConfirmPassword('')
      const updatedParts: string[] = []
      if (res?.emailUpdated || emailChanged) updatedParts.push('email')
      if (res?.passwordUpdated || passwordChanged) updatedParts.push('password')
      const msg = `Updated ${updatedParts.join(' and ') || 'account'} successfully.`
      setAccountSuccess(msg)
      setAccountToast(msg)
    } catch (err) {
      setAccountError((err as Error).message || 'Failed to update account settings')
    } finally {
      setAccountBusy(false)
    }
  }

  const searchNeedle = globalSearch.trim().toLowerCase()
  const searchResults = useMemo(() => {
    if (!searchNeedle) return { customers: [], orders: [], staff: [] }
    const matchedCustomers = (customers?.customers || [])
      .filter(
        (c) =>
          c.name.toLowerCase().includes(searchNeedle) ||
          String(c.phone || '').toLowerCase().includes(searchNeedle)
      )
      .slice(0, 4)
    const matchedOrders = (appActivity?.recentOrders || [])
      .filter(
        (o) =>
          String(o.order_no || o.id).toLowerCase().includes(searchNeedle) ||
          String(o.customer_name || '').toLowerCase().includes(searchNeedle)
      )
      .slice(0, 4)
    const matchedStaff = (data?.employees || [])
      .filter(
        (e) =>
          e.name.toLowerCase().includes(searchNeedle) ||
          String(e.role_code || '').toLowerCase().includes(searchNeedle)
      )
      .slice(0, 4)
    return { customers: matchedCustomers, orders: matchedOrders, staff: matchedStaff }
  }, [searchNeedle, customers, appActivity, data])

  if (checking) return <main className={styles.loading}>Checking secure session…</main>

  if (!session) {
    return (
      <main className={styles.loginPage}>
        <div className={styles.loginIntro}>
          <div className={styles.eyebrow}>SUPERMARKET · DIRECTOR</div>
          <h1>
            A clear view
            <br />
            of your business.
          </h1>
          <p>
            Investment, operating performance and people.
            <br />
            Connected to your existing POS.
          </p>
          <small>Account access is managed by your Company Admin in POS.</small>
        </div>
        <form className={styles.loginForm} onSubmit={signIn}>
          <span className={styles.eyebrow}>SECURE DIRECTOR ACCESS</span>
          <h2>{savedLogin ? 'Welcome back' : 'Sign in'}</h2>
          {savedLogin ? (
            <div className={styles.rememberedCard}>
              <div className={styles.rememberedRow}>
                <span>Company</span>
                <strong>{savedLogin.company}</strong>
              </div>
              <div className={styles.rememberedRow}>
                <span>Director / Email</span>
                <strong>{savedLogin.email}</strong>
              </div>
              <button
                type="button"
                className={styles.switchAccountBtn}
                onClick={handleSwitchAccount}
                disabled={busy}
              >
                Switch Company / Account
              </button>
            </div>
          ) : (
            <>
              <label>
                Company name / ID
                <input
                  required
                  type="text"
                  autoComplete="organization"
                  placeholder="Enter company name or ID"
                  value={login.company}
                  onChange={(e) => setLogin((l) => ({ ...l, company: e.target.value }))}
                />
              </label>
              <label>
                Director email / User ID
                <input
                  required
                  type="text"
                  autoComplete="username"
                  placeholder="Director email / User ID"
                  value={login.email}
                  onChange={(e) => setLogin((l) => ({ ...l, email: e.target.value }))}
                />
              </label>
            </>
          )}
          <label>
            Password
            <input
              ref={passwordInputRef}
              required
              type="password"
              autoComplete="current-password"
              autoFocus={Boolean(savedLogin)}
              placeholder="••••••••"
              value={login.password}
              onChange={(e) => setLogin((l) => ({ ...l, password: e.target.value }))}
            />
          </label>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <button disabled={busy}>{busy ? 'Signing in…' : 'Continue to dashboard'}</button>
          <p className={styles.muted}>Director accounts have reporting access only.</p>
        </form>
      </main>
    )
  }

  const activeNav = ALL_NAV_ITEMS.find((n) => n.id === section) || ALL_NAV_ITEMS[0]
  const sortedBranches = [...(data?.branches || [])].sort(
    (a, b) => Number(b.netProfit) - Number(a.netProfit)
  )
  const cards: Array<[string, number]> = data
    ? [
        ['Total investment', data.investment],
        ['Total sales · incl. tax', data.totalSales],
        ['Net sales · excl. tax', data.netSales],
        ['Received purchase cost', data.purchaseCost],
        ['Cost of goods sold', data.cogs],
        ['Gross profit', data.grossProfit],
        ['Operating expenses', data.operatingExpenses],
        ['Salary expenses', data.salaryExpenses],
        ['Commission expenses', data.commissionExpenses],
        ['Other expenses', data.otherExpenses],
        ['Net profit', data.netProfit],
        ['Actual capital returned', data.principalReturned],
        ['Outstanding investment', data.outstandingInvestment],
      ]
    : []

  const maxBar = Math.max(
    1,
    ...(data?.branches || []).map((b) => Math.abs(Number((b as Row)[metric])))
  )
  const alertTotal = alertsData?.counts.total ?? 0
  const fieldVisits = appActivity?.fieldVisits || []

  return (
    <div className={`${styles.app} ${sidebarCollapsed ? styles.appCollapsed : ''}`}>
      {mobileMenuOpen && (
        <div
          className={styles.sidebarBackdrop}
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside className={`${styles.sidebar} ${mobileMenuOpen ? styles.sidebarMobileOpen : ''}`}>
        <div className={styles.sidebarHeader}>
          <a className={styles.brand} href="/director" title="Director Dashboard">
            {sidebarCollapsed ? 'DIR' : 'DIRECTOR'}
            {!sidebarCollapsed && <span>Supermarket management</span>}
          </a>
          <button
            type="button"
            className={styles.collapseBtn}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setSidebarCollapsed((c) => !c)}
          >
            {sidebarCollapsed ? '»' : '«'}
          </button>
        </div>

        {NAV_GROUPS.map((group) => (
          <div key={group.caption} className={styles.navGroup}>
            {!sidebarCollapsed && <p className={styles.navCaption}>{group.caption}</p>}
            <nav aria-label={group.caption}>
              {group.items.map((item) => {
                const isActive = item.id === section
                const showBadge = item.id === 'alerts' && alertTotal > 0
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={isActive ? styles.active : ''}
                    title={item.label}
                    onClick={() => {
                      setSection(item.id)
                      setMobileMenuOpen(false)
                    }}
                  >
                    <span className={styles.navLabelWrap}>
                      <span className={styles.navShort}>{item.short}</span>
                      {!sidebarCollapsed && <span>{item.label}</span>}
                    </span>
                    {!sidebarCollapsed && showBadge && (
                      <span className={styles.navBadge}>{alertTotal}</span>
                    )}
                  </button>
                )
              })}
            </nav>
          </div>
        ))}

        <div className={styles.sidebarFoot}>
          {!sidebarCollapsed && <span>Read-only access</span>}
          <button
            type="button"
            className={styles.sidebarAccountBtn}
            title="Account Settings"
            onClick={() => {
              setMobileMenuOpen(false)
              openAccountModal()
            }}
          >
            {sidebarCollapsed ? 'Acct' : 'Account Settings'}
          </button>
          <button
            type="button"
            onClick={async () => {
              setMobileMenuOpen(false)
              try {
                await api('logout', {})
              } finally {
                setSession(null)
                setData(null)
              }
            }}
          >
            {sidebarCollapsed ? 'Exit' : 'Sign out'}
          </button>
        </div>
      </aside>

      <main className={styles.main}>
        <header className={styles.header}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <button
              type="button"
              className={styles.mobileMenuBtn}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((o) => !o)}
            >
              ☰
            </button>
            <div>
              <div className={styles.eyebrow}>COMPANY PERFORMANCE · DIRECTOR</div>
              <h1>{activeNav.label}</h1>
              <p>{activeNav.subtitle}</p>
            </div>
          </div>

          <div className={styles.headerActions}>
            <div className={styles.globalSearchWrap}>
              <input
                type="search"
                className={styles.globalSearchInput}
                aria-label="Global search"
                placeholder="Search customers, orders, staff…"
                value={globalSearch}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                onChange={(e) => setGlobalSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && globalSearch.trim()) {
                    setCustomerSearch(globalSearch.trim())
                    setCustomerPage(1)
                    setSection('customers')
                    setSearchFocused(false)
                  }
                }}
              />
              {searchFocused && searchNeedle && (
                <div className={styles.searchDropdown}>
                  <div className={styles.searchGroupTitle}>Quick Jump</div>
                  <button
                    type="button"
                    className={styles.searchItem}
                    onMouseDown={() => {
                      setCustomerSearch(globalSearch.trim())
                      setCustomerPage(1)
                      setSection('customers')
                    }}
                  >
                    <span>Search &ldquo;{globalSearch.trim()}&rdquo; in Customers 360°</span>
                    <span className={styles.muted}>→</span>
                  </button>
                  <button
                    type="button"
                    className={styles.searchItem}
                    onMouseDown={() => setSection('app-monitor')}
                  >
                    <span>Inspect Orders in Live App Monitor</span>
                    <span className={styles.muted}>→</span>
                  </button>

                  {searchResults.customers.length > 0 && (
                    <>
                      <div className={styles.searchGroupTitle}>Customers</div>
                      {searchResults.customers.map((c) => (
                        <button
                          key={`sc-${c.id}`}
                          type="button"
                          className={styles.searchItem}
                          onMouseDown={() => {
                            setSection('customers')
                            handleSelectCustomer(c.id)
                          }}
                        >
                          <span>{c.name}</span>
                          <span className={styles.muted}>{c.phone || c.branch_name || '—'}</span>
                        </button>
                      ))}
                    </>
                  )}

                  {searchResults.orders.length > 0 && (
                    <>
                      <div className={styles.searchGroupTitle}>App Orders</div>
                      {searchResults.orders.map((o) => (
                        <button
                          key={`so-${o.id}`}
                          type="button"
                          className={styles.searchItem}
                          onMouseDown={() => setSection('app-monitor')}
                        >
                          <span>#{o.order_no || o.id} · {o.customer_name || 'Customer'}</span>
                          <span className={styles.muted}>{formatLkr(o.total_amount)}</span>
                        </button>
                      ))}
                    </>
                  )}

                  {searchResults.staff.length > 0 && (
                    <>
                      <div className={styles.searchGroupTitle}>Staff</div>
                      {searchResults.staff.map((st) => (
                        <button
                          key={`ss-${st.id}`}
                          type="button"
                          className={styles.searchItem}
                          onMouseDown={() => setSection('staff')}
                        >
                          <span>{st.name}</span>
                          <span className={styles.muted}>{st.role_code.replace(/_/g, ' ')}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              className={styles.refreshBtn}
              onClick={refreshActiveSection}
              disabled={busy}
            >
              {busy ? 'Refreshing…' : '↻ Refresh'}
            </button>

            <div className={styles.status}>
              {busy ? 'Updating…' : 'Connected · 60s auto-refresh'}
            </div>
          </div>
        </header>

        <section className={styles.filters} aria-label="Report filters">
          <div className={styles.presets}>
            {(['Today', 'Weekly', 'Monthly', 'Yearly', 'Custom'] as const).map((p) => (
              <button
                key={p}
                type="button"
                className={activePreset === p ? styles.presetActive : ''}
                onClick={() => preset(p)}
              >
                {p}
              </button>
            ))}
          </div>
          <div className={styles.filterInputs}>
            <label>
              From
              <input
                ref={fromDateRef}
                aria-label="From date"
                type="date"
                value={filters.from}
                max={filters.to}
                onChange={(e) => {
                  setActivePreset('Custom')
                  setFilters((f) => ({ ...f, from: e.target.value }))
                }}
              />
            </label>
            <label>
              To
              <input
                aria-label="To date"
                type="date"
                min={filters.from}
                value={filters.to}
                onChange={(e) => {
                  setActivePreset('Custom')
                  setFilters((f) => ({ ...f, to: e.target.value }))
                }}
              />
            </label>
            {(['branch', 'region', 'zone'] as const).map((key) => (
              <label key={key}>
                {key[0].toUpperCase() + key.slice(1)}
                <select
                  value={filters[key]}
                  onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))}
                >
                  <option value="">
                    All assigned {key === 'branch' ? 'branches' : key + 's'}
                  </option>
                  {(locations[
                    key === 'branch' ? 'branches' : key === 'region' ? 'regions' : 'zones'
                  ] || []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </section>

        {accountToast && (
          <div role="status" className={styles.toastSuccess}>
            <span>{accountToast}</span>
            <button
              type="button"
              className={styles.miniBtn}
              onClick={() => setAccountToast('')}
            >
              Dismiss
            </button>
          </div>
        )}

        {error && (
          <div role="alert" className={styles.errorBanner}>
            <span>{error}</span>
            <button type="button" className={styles.miniBtnPrimary} onClick={refreshActiveSection}>
              Retry
            </button>
          </div>
        )}

        <ErrorBoundary resetKey={section} onReset={refreshActiveSection}>
        {section === 'executive' && (
          <>
            {alertsData && alertsData.counts.total > 0 && (
              <div className={styles.alertBanner}>
                <div>
                  <strong style={{ color: '#FECACA', fontSize: 14 }}>
                    Priority Alerts: {alertsData.counts.total} active item(s)
                  </strong>
                  <div className={styles.muted} style={{ marginTop: 2 }}>
                    {alertsData.counts.critical} critical · {alertsData.counts.high} high ·{' '}
                    {alertsData.counts.medium} medium priority
                  </div>
                </div>
                <button
                  type="button"
                  className={styles.alertBannerBtn}
                  onClick={() => setSection('alerts')}
                >
                  Open Alert Center →
                </button>
              </div>
            )}

            {!data && !error && <div className={styles.empty}>Loading your financial records…</div>}

            {data && (
              <>
                {!data.complete && (
                  <div className={styles.warning}>
                    <strong>Financial records need review.</strong> Unknown/missing cost units:{' '}
                    {data.warnings.unknownCostQuantity}. Unclassified expenses:{' '}
                    {data.warnings.unclassifiedExpenses}. Unclassified withdrawals:{' '}
                    {data.warnings.unclassifiedWithdrawals}. Profit is provisional; ROI is withheld
                    until coverage is complete.
                  </div>
                )}

                <div className={styles.heroMetrics}>
                  <div>
                    <span>{data.complete ? 'NET PROFIT' : 'PROVISIONAL NET PROFIT'}</span>
                    <strong>{formatLkr(data.netProfit)}</strong>
                    <small>
                      Selected period · {filters.from} — {filters.to}
                    </small>
                  </div>
                  <div>
                    <span>CUMULATIVE ROI</span>
                    <strong>
                      {data.roi == null ? 'Unavailable' : Number(data.roi).toFixed(2) + '%'}
                    </strong>
                    <small>Profit and capital returned are separate</small>
                  </div>
                </div>

                <section className={styles.metrics}>
                  {cards.map(([name, value]) => (
                    <article key={name}>
                      <h2>{name}</h2>
                      <strong>{formatLkr(value)}</strong>
                    </article>
                  ))}
                </section>
              </>
            )}

            <section className={styles.panel}>
              <div className={styles.panelHeading}>
                <h2>Connected App Summary</h2>
                <button
                  type="button"
                  className={styles.refreshBtn}
                  onClick={() => setSection('app-monitor')}
                >
                  Open Live App Monitor →
                </button>
              </div>
              {appOverviewError && (
                <div role="alert" className={styles.errorBanner}>
                  <span>{appOverviewError}</span>
                  <button type="button" className={styles.miniBtnPrimary} onClick={loadCoreOverview}>
                    Retry
                  </button>
                </div>
              )}
              <section className={styles.metrics} style={{ marginBottom: 0 }}>
                <article>
                  <h2>App Users</h2>
                  <strong>{appOverview?.users.total ?? 0}</strong>
                  <span className={styles.muted} style={{ fontSize: 11 }}>
                    {appOverview?.users.customers ?? 0} customers · {appOverview?.users.staff ?? 0}{' '}
                    staff · {appOverview?.users.agents ?? 0} agents
                  </span>
                </article>
                <article>
                  <h2>App Orders</h2>
                  <strong>{appOverview?.orders.total ?? 0}</strong>
                  <span className={styles.muted} style={{ fontSize: 11 }}>
                    Revenue {formatLkr(appOverview?.orders.revenue ?? 0)}
                  </span>
                </article>
                <article>
                  <h2>App Collections</h2>
                  <strong>{formatLkr(appOverview?.collections.totalAmount ?? 0)}</strong>
                  <span className={styles.muted} style={{ fontSize: 11 }}>
                    {appOverview?.collections.count ?? 0} receipts ·{' '}
                    {appOverview?.pendingPaymentSlips ?? 0} pending slips
                  </span>
                </article>
                <article>
                  <h2>Field Visits &amp; SmartBuy</h2>
                  <strong>{appOverview?.fieldVisits.count ?? 0} visits</strong>
                  <span className={styles.muted} style={{ fontSize: 11 }}>
                    {appOverview?.pendingJoinRequests ?? 0} SmartBuy join requests
                  </span>
                </article>
              </section>
            </section>

            {data && (
              <section className={styles.panel}>
                <h2>Investment by branch</h2>
                <div className={styles.tableWrap}>
                  <table>
                    <thead>
                      <tr>
                        <th>Branch</th>
                        <th>Transaction</th>
                        <th>Classification</th>
                        <th>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.capitalByBranch.map((r, i) => (
                        <tr key={i}>
                          <td>
                            {locations.branches.find((b) => b.id === r.branch_id)?.name ||
                              'Company / unallocated'}
                          </td>
                          <td>{r.transaction_type}</td>
                          <td>{r.classification || '—'}</td>
                          <td>{formatLkr(r.amount)}</td>
                        </tr>
                      ))}
                      {!data.capitalByBranch.length && (
                        <tr>
                          <td colSpan={4}>No investment records. Record them in POS.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}

        {section === 'app-monitor' && (
          <>
            {(appActivityError || appOverviewError) && (
              <div role="alert" className={styles.errorBanner}>
                <span>{appActivityError || appOverviewError}</span>
                <button
                  type="button"
                  className={styles.miniBtnPrimary}
                  onClick={() => {
                    loadCoreOverview()
                    loadAppMonitor()
                  }}
                >
                  Retry
                </button>
              </div>
            )}
            {(appActivity || !(appActivityError || appOverviewError)) && (
              <AppMonitorTab
                overview={appOverview}
                activity={appActivity}
                loading={appActivityLoading}
                error={undefined}
                onRefresh={() => {
                  loadCoreOverview()
                  loadAppMonitor()
                }}
                onResetAppPassword={handleResetAppPassword}
              />
            )}
          </>
        )}

        {section === 'branches' && (
          <>
            {!data && !error && <div className={styles.empty}>Loading branch performance…</div>}
            {data && (
              <>
                <div className={styles.summaryLine}>
                  <span>
                    <b>{data.totalBranches}</b> branches in scope
                  </span>
                  <span>
                    Highest net profit: <b>{sortedBranches[0]?.name || 'No data'}</b>
                  </span>
                  <span>
                    Lowest net profit: <b>{sortedBranches.at(-1)?.name || 'No data'}</b>
                  </span>
                </div>
                <section className={styles.panel}>
                  <div className={styles.panelHeading}>
                    <h2>Branch comparison</h2>
                    <label>
                      Compare
                      <select value={metric} onChange={(e) => setMetric(e.target.value)}>
                        <option value="netSales">Net sales</option>
                        <option value="grossProfit">Gross profit</option>
                        <option value="netProfit">Net profit</option>
                      </select>
                    </label>
                  </div>
                  <div className={styles.bars}>
                    {data.branches.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setFilters((f) => ({ ...f, branch: b.id }))}
                        title="Filter to this branch"
                      >
                        <span>{b.name}</span>
                        <div>
                          <i
                            className={
                              Number((b as Row)[metric]) < 0 ? styles.negative : ''
                            }
                            style={{
                              width:
                                (Math.abs(Number((b as Row)[metric])) / maxBar) * 100 + '%',
                            }}
                          />
                        </div>
                        <b>{formatLkr((b as Row)[metric])}</b>
                      </button>
                    ))}
                  </div>
                </section>
                <section className={styles.panel}>
                  <h2>Branch financial performance</h2>
                  <div className={styles.tableWrap}>
                    <table>
                      <thead>
                        <tr>
                          <th>Branch</th>
                          <th>Net sales</th>
                          <th>COGS</th>
                          <th>Gross profit</th>
                          <th>Expenses</th>
                          <th>Net profit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.branches.map((b) => (
                          <tr key={b.id}>
                            <td>{b.name}</td>
                            {(['netSales', 'cogs', 'grossProfit', 'expenses', 'netProfit'] as const).map(
                              (k) => (
                                <td key={k}>{formatLkr(b[k])}</td>
                              )
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className={styles.muted}>
                    Company/unallocated payroll costs {formatLkr(data.warnings.unallocatedPayroll)}{' '}
                    are included in company totals, not assigned arbitrarily to branches.
                  </p>
                </section>
              </>
            )}
          </>
        )}

        {section === 'staff' && (() => {
          const managerRows: ManagerPerfItem[] = (data?.managerPerformance || []).map(normalizeManagerRow)
          const managerRoles = Array.from(new Set(managerRows.map((m) => m.role_code).filter(Boolean)))
          const filteredManagers =
            managerRoleFilter === 'ALL'
              ? managerRows
              : managerRows.filter((m) => m.role_code === managerRoleFilter)

          return (
          <>
            {!data && !error && <div className={styles.empty}>Loading staff &amp; field team…</div>}
            {staffActionMessage && (
              <div className={styles.summaryLine} style={{ borderColor: 'rgba(52, 211, 153, 0.35)' }}>
                <span>{staffActionMessage}</span>
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={() => setStaffActionMessage('')}
                >
                  Dismiss
                </button>
              </div>
            )}
            {data && (
              <>
                <div className={styles.summaryLine}>
                  <span>
                    <b>{data.employeeCount}</b> employees
                  </span>
                  <span>
                    <b>{data.activeEmployees}</b> active
                  </span>
                  <span>
                    <b>{data.employeeCount - data.activeEmployees}</b> inactive / suspended
                  </span>
                  <span>
                    Salary: <b>{formatLkr(data.salaryExpenses)}</b>
                  </span>
                  <span>
                    Commission: <b>{formatLkr(data.commissionExpenses)}</b>
                  </span>
                  <span>
                    Field Visits: <b>{appOverview?.fieldVisits.count ?? fieldVisits.length}</b>
                  </span>
                </div>
                <section className={styles.panel}>
                  <h2>Staff Directory, Targets &amp; Performance</h2>
                  <div className={styles.tableWrap}>
                    <table>
                      <thead>
                        <tr>
                          <th>Staff Details</th>
                          <th>Branch</th>
                          <th>Role</th>
                          <th>Status</th>
                          <th>Target</th>
                          <th>Eligible sales</th>
                          <th>COGS</th>
                          <th>Gross profit</th>
                          <th>Margin %</th>
                          <th>Achievement</th>
                          <th>Last Login</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.employees.map((e) => {
                          const isActive = String(e.status).toLowerCase() === 'active'
                          const contactLine = [e.login_id ? `ID: ${e.login_id}` : '', e.email || '', e.phone || '']
                            .filter(Boolean)
                            .join(' · ')
                          return (
                          <tr key={e.id}>
                            <td>
                              <strong>{e.name}</strong>
                              {contactLine && (
                                <div className={styles.muted} style={{ fontSize: 12, marginTop: 2 }}>
                                  {contactLine}
                                </div>
                              )}
                            </td>
                            <td>{e.branch_name || 'All Branches'}</td>
                            <td>{e.role_name || String(e.role_code).replace(/_/g, ' ')}</td>
                            <td>
                              <StatusBadge label={e.status} />
                            </td>
                            <td>{e.target > 0 ? formatLkr(e.target) : 'Not configured'}</td>
                            <td>{formatLkr(e.achieved)}</td>
                            <td>{formatLkr(e.cogs ?? 0)}</td>
                            <td>{formatLkr(e.grossProfit ?? 0)}</td>
                            <td>
                              {e.marginPct == null ? '—' : Number(e.marginPct).toFixed(2) + '%'}
                            </td>
                            <td>
                              {e.achievement == null
                                ? '—'
                                : Number(e.achievement).toFixed(2) + '%'}
                            </td>
                            <td>{e.last_login_at ? formatDateTime(e.last_login_at) : 'Never'}</td>
                            <td>
                              <div className={styles.inlineActions}>
                                <button
                                  type="button"
                                  className={isActive ? styles.miniBtnDanger : styles.miniBtnPrimary}
                                  onClick={() => openStaffStatusModal(String(e.id), e.name, isActive)}
                                >
                                  {isActive ? 'Deactivate' : 'Activate'}
                                </button>
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  onClick={() => openStaffCredModal(String(e.id), e.name)}
                                >
                                  Reset Login
                                </button>
                                <button
                                  type="button"
                                  className={styles.miniBtnPrimary}
                                  onClick={() => openStaffTargetModal(String(e.id), e.name, e.target)}
                                >
                                  Set Target
                                </button>
                              </div>
                            </td>
                          </tr>
                        )})}
                        {!data.employees.length && (
                          <tr>
                            <td colSpan={12}>No staff members found in this scope.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className={styles.panel}>
                  <div className={styles.panelHeading}>
                    <div>
                      <h2>Individual Manager Performance</h2>
                      <span className={styles.muted}>
                        {filteredManagers.length} managers in scope
                      </span>
                    </div>
                    <label>
                      Role filter{' '}
                      <select
                        value={managerRoleFilter}
                        onChange={(ev) => setManagerRoleFilter(ev.target.value)}
                      >
                        <option value="ALL">All Roles</option>
                        {managerRoles.map((r) => (
                          <option key={r} value={r}>
                            {r.replace(/_/g, ' ')}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className={styles.tableWrap}>
                    <table>
                      <thead>
                        <tr>
                          <th>Manager</th>
                          <th>Role</th>
                          <th>Status</th>
                          <th>Scope sales</th>
                          <th>COGS</th>
                          <th>Gross profit</th>
                          <th>Net profit</th>
                          <th>Margin %</th>
                          <th>Team size</th>
                          <th>Team target</th>
                          <th>Team ach. %</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredManagers.map((m) => (
                          <tr key={m.id}>
                            <td>
                              <div>{m.name}</div>
                              <div className={styles.muted} style={{ fontSize: 11 }}>
                                {m.scope_type} · {m.branchCount} branch{m.branchCount === 1 ? '' : 'es'}
                              </div>
                            </td>
                            <td>{m.role_code.replace(/_/g, ' ')}</td>
                            <td>
                              <StatusBadge label={m.is_active ? m.status : 'inactive'} />
                            </td>
                            <td>{formatLkr(m.scopeSales)}</td>
                            <td>{formatLkr(m.scopeCogs)}</td>
                            <td>{formatLkr(m.scopeGrossProfit)}</td>
                            <td>{formatLkr(m.scopeNetProfit)}</td>
                            <td>
                              {m.scopeMarginPct == null
                                ? '—'
                                : Number(m.scopeMarginPct).toFixed(2) + '%'}
                            </td>
                            <td>{m.teamSize}</td>
                            <td>{m.teamTarget > 0 ? formatLkr(m.teamTarget) : 'Not configured'}</td>
                            <td>
                              {m.teamAchievement == null
                                ? '—'
                                : Number(m.teamAchievement).toFixed(2) + '%'}
                            </td>
                            <td>
                              <div className={styles.inlineActions}>
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  onClick={() => setSelectedManager(m)}
                                >
                                  Drill down
                                </button>
                                <button
                                  type="button"
                                  className={m.is_active ? styles.miniBtnDanger : styles.miniBtnPrimary}
                                  onClick={() => openStaffStatusModal(m.id, m.name, m.is_active)}
                                >
                                  {m.is_active ? 'Deactivate' : 'Activate'}
                                </button>
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  onClick={() => openStaffCredModal(m.id, m.name)}
                                >
                                  Reset Login
                                </button>
                                <button
                                  type="button"
                                  className={styles.miniBtnPrimary}
                                  onClick={() => openStaffTargetModal(m.id, m.name, m.directTarget)}
                                >
                                  Set Target
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                        {!filteredManagers.length && (
                          <tr>
                            <td colSpan={12}>No manager performance records for this filter.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}

            <section className={styles.panel}>
              <div className={styles.panelHeading}>
                <h2>Field Visits Summary</h2>
                <span className={styles.muted}>
                  {appOverview?.fieldVisits.count ?? fieldVisits.length} visits ·{' '}
                  {appOverview?.fieldVisits.gpsMissing ?? 0} missing GPS
                </span>
              </div>
              {appActivityError && (
                <div role="alert" className={styles.errorBanner}>
                  <span>{appActivityError}</span>
                  <button type="button" className={styles.miniBtnPrimary} onClick={loadAppMonitor}>
                    Retry
                  </button>
                </div>
              )}
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th>Staff / Agent</th>
                      <th>Customer</th>
                      <th>Branch</th>
                      <th>Purpose / Outcome</th>
                      <th>GPS</th>
                      <th>Visited At</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fieldVisits.slice(0, 25).map((v) => (
                      <tr key={v.id}>
                        <td>{v.staff_name || v.agent_name || '—'}</td>
                        <td>{v.customer_name || '—'}</td>
                        <td>{v.branch_name || '—'}</td>
                        <td>{v.outcome || v.purpose || v.visit_type || '—'}</td>
                        <td>
                          {v.gps_missing ? (
                            <StatusBadge label="Missing GPS" tone="warning" />
                          ) : (
                            <StatusBadge label="GPS Verified" tone="success" />
                          )}
                        </td>
                        <td>{formatDateTime(v.visited_at || v.created_at)}</td>
                      </tr>
                    ))}
                    {!fieldVisits.length && (
                      <tr>
                        <td colSpan={6}>
                          {appActivityLoading
                            ? 'Loading field visits…'
                            : 'No field visits recorded in this period.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </>
          )
        })()}

        {section === 'customers' && (
          <>
            {customersError && (
              <div role="alert" className={styles.errorBanner}>
                <span>{customersError}</span>
                <button type="button" className={styles.miniBtnPrimary} onClick={loadCustomers}>
                  Retry
                </button>
              </div>
            )}
            {(customers || !customersError) && (
              <CustomersTab
                data={customers}
                loading={customersLoading}
                error={undefined}
                search={customerSearch}
                segment={customerSegment}
                page={customerPage}
                onSearchChange={(q) => {
                  setCustomerSearch(q)
                  setCustomerPage(1)
                }}
                onSegmentChange={(seg) => {
                  setCustomerSegment(seg)
                  setCustomerPage(1)
                }}
                onPageChange={(p) => setCustomerPage(p)}
                onSelectCustomer={handleSelectCustomer}
                selectedCustomer={selectedCustomer}
                onCloseCustomer={() => {
                  setSelectedCustomer(null)
                  setCustomerStatement(null)
                }}
                detailLoading={customerDetailLoading}
                onToggleCustomerStatus={handleToggleCustomerStatus}
                onCreateCustomerCredentials={handleCreateCustomerCredentials}
                statementData={customerStatement}
                statementLoading={customerStatementLoading}
                onLoadCustomerStatement={handleLoadCustomerStatement}
                onExportCustomerStatement={handleExportCustomerStatement}
              />
            )}
          </>
        )}

        {section === 'smartbuy' && (
          <>
            {smartBuyError && (
              <div role="alert" className={styles.errorBanner}>
                <span>{smartBuyError}</span>
                <button type="button" className={styles.miniBtnPrimary} onClick={loadSmartBuy}>
                  Retry
                </button>
              </div>
            )}
            {(smartBuy || !smartBuyError) && (
              <SmartBuyTab
                data={smartBuy}
                loading={smartBuyLoading}
                error={undefined}
                onRefresh={loadSmartBuy}
              />
            )}
          </>
        )}

        {section === 'alerts' && (
          <>
            {(alertsError || appActivityError) && (
              <div role="alert" className={styles.errorBanner}>
                <span>{alertsError || appActivityError}</span>
                <button
                  type="button"
                  className={styles.miniBtnPrimary}
                  onClick={() => {
                    loadAlerts()
                    loadAppMonitor()
                  }}
                >
                  Retry
                </button>
              </div>
            )}
            {(alertsData || !(alertsError || appActivityError)) && (
              <AlertsAndLogsTab
                alertsData={alertsData}
                activityData={appActivity}
                loading={alertsLoading || appActivityLoading}
                error={undefined}
                onRefresh={() => {
                  loadAlerts()
                  loadAppMonitor()
                }}
              />
            )}
          </>
        )}

        {section === 'reports' && (
          <>
            {(appOverviewError || appActivityError || smartBuyError || customersError) && (
              <div role="alert" className={styles.errorBanner}>
                <span>
                  {appOverviewError || appActivityError || smartBuyError || customersError}
                </span>
                <button
                  type="button"
                  className={styles.miniBtnPrimary}
                  onClick={refreshActiveSection}
                >
                  Retry
                </button>
              </div>
            )}
            <ReportsTab
              finance={data}
              appOverview={appOverview}
              smartBuy={smartBuy}
              customers={customers}
              appActivity={appActivity}
              locations={locations}
              filters={filters}
            />
          </>
        )}
        </ErrorBoundary>

        {data && (
          <footer className={styles.footer}>
            <p>{data.basis}</p>
            <p>{data.freshness}</p>
            <span>
              Report generated:{' '}
              {new Date(data.generatedAt).toLocaleString('en-LK', { timeZone: 'Asia/Colombo' })} ·
              Asia/Colombo
            </span>
          </footer>
        )}
      </main>

      {selectedManager && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Manager drill-down"
          onClick={() => setSelectedManager(null)}
        >
          <div
            className={`${styles.modalCard} ${styles.modalCardWide}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <div>
                <div className={styles.eyebrow}>MANAGER PERFORMANCE DRILL-DOWN</div>
                <h3>{selectedManager.name}</h3>
                <span className={styles.muted}>
                  {selectedManager.role_code.replace(/_/g, ' ')} · {selectedManager.scope_type} (
                  {selectedManager.branchCount} branch{selectedManager.branchCount === 1 ? '' : 'es'})
                </span>
              </div>
              <button
                type="button"
                className={styles.miniBtn}
                onClick={() => setSelectedManager(null)}
              >
                Close
              </button>
            </div>
            <div className={styles.metrics}>
              <article>
                <span>Scope Net Sales</span>
                <strong>{formatLkr(selectedManager.scopeSales)}</strong>
                <small>COGS {formatLkr(selectedManager.scopeCogs)}</small>
              </article>
              <article>
                <span>Scope Gross Profit</span>
                <strong>{formatLkr(selectedManager.scopeGrossProfit)}</strong>
                <small>
                  Margin{' '}
                  {selectedManager.scopeMarginPct == null
                    ? '—'
                    : Number(selectedManager.scopeMarginPct).toFixed(2) + '%'}
                </small>
              </article>
              <article>
                <span>Scope Net Profit</span>
                <strong>{formatLkr(selectedManager.scopeNetProfit)}</strong>
                <small>Expenses {formatLkr(selectedManager.scopeExpenses)}</small>
              </article>
              <article>
                <span>Direct Target vs Achieved</span>
                <strong>{formatLkr(selectedManager.directAchieved)}</strong>
                <small>
                  Target {formatLkr(selectedManager.directTarget)} (
                  {selectedManager.directAchievement == null
                    ? '—'
                    : Number(selectedManager.directAchievement).toFixed(1) + '%'}
                  )
                </small>
              </article>
              <article>
                <span>Team Performance ({selectedManager.teamSize} members)</span>
                <strong>{formatLkr(selectedManager.teamSales)}</strong>
                <small>
                  Team Target {formatLkr(selectedManager.teamTarget)} (
                  {selectedManager.teamAchievement == null
                    ? '—'
                    : Number(selectedManager.teamAchievement).toFixed(1) + '%'}
                  )
                </small>
              </article>
              <article>
                <span>Team Gross Profit</span>
                <strong>{formatLkr(selectedManager.teamGrossProfit)}</strong>
                <small>Team COGS {formatLkr(selectedManager.teamCogs)}</small>
              </article>
            </div>
          </div>
        </div>
      )}

      {staffStatusModal && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Update staff status"
          onClick={() => !staffStatusBusy && setStaffStatusModal(null)}
        >
          <form
            className={styles.modalCard}
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitStaffStatus}
          >
            <div className={styles.modalHeader}>
              <div>
                <div className={styles.eyebrow}>STAFF ACCESS CONTROL</div>
                <h3>
                  {staffStatusModal.nextActive ? 'Activate' : 'Deactivate'} {staffStatusModal.name}
                </h3>
              </div>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={staffStatusBusy}
                onClick={() => setStaffStatusModal(null)}
              >
                Close
              </button>
            </div>
            <div className={styles.modalBody}>
              <p className={styles.muted} style={{ margin: 0 }}>
                {staffStatusModal.nextActive
                  ? 'Restores login access for this staff member.'
                  : 'Immediately revokes active management sessions and disables login access.'}
              </p>
              <div className={styles.fieldGroup}>
                <label htmlFor="staff-status-reason">
                  Reason {staffStatusModal.nextActive ? '(optional)' : '(required)'}
                </label>
                <textarea
                  id="staff-status-reason"
                  rows={3}
                  value={staffStatusReason}
                  onChange={(e) => setStaffStatusReason(e.target.value)}
                  placeholder="Enter audit reason..."
                />
              </div>
              {staffStatusError && (
                <p role="alert" className={styles.error}>
                  {staffStatusError}
                </p>
              )}
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={staffStatusBusy}
                onClick={() => setStaffStatusModal(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className={staffStatusModal.nextActive ? styles.miniBtnPrimary : styles.miniBtnDanger}
                disabled={staffStatusBusy}
              >
                {staffStatusBusy
                  ? 'Saving…'
                  : staffStatusModal.nextActive
                    ? 'Confirm Activate'
                    : 'Confirm Deactivate'}
              </button>
            </div>
          </form>
        </div>
      )}

      {staffCredModal && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Reset staff password or PIN"
          onClick={() => !staffCredBusy && setStaffCredModal(null)}
        >
          <form
            className={styles.modalCard}
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitStaffCred}
          >
            <div className={styles.modalHeader}>
              <div>
                <div className={styles.eyebrow}>STAFF CREDENTIAL RESET</div>
                <h3>Reset Password / PIN — {staffCredModal.name}</h3>
              </div>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={staffCredBusy}
                onClick={() => setStaffCredModal(null)}
              >
                Close
              </button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.fieldGroup}>
                <label htmlFor="staff-new-password">New Password (min 12 characters, optional)</label>
                <input
                  id="staff-new-password"
                  type="password"
                  value={staffCredPassword}
                  onChange={(e) => setStaffCredPassword(e.target.value)}
                  placeholder="Leave blank to keep current password"
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="staff-new-pin">New PIN (4–8 digits, optional)</label>
                <input
                  id="staff-new-pin"
                  type="password"
                  inputMode="numeric"
                  value={staffCredPin}
                  onChange={(e) => setStaffCredPin(e.target.value)}
                  placeholder="Leave blank to keep current PIN"
                />
              </div>
              {staffCredError && (
                <p role="alert" className={styles.error}>
                  {staffCredError}
                </p>
              )}
              {staffCredSuccess && (
                <p className={styles.muted} style={{ color: 'var(--success)', margin: 0 }}>
                  {staffCredSuccess}
                </p>
              )}
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={staffCredBusy}
                onClick={() => setStaffCredModal(null)}
              >
                Close
              </button>
              <button type="submit" className={styles.miniBtnPrimary} disabled={staffCredBusy}>
                {staffCredBusy ? 'Resetting…' : 'Reset Credentials'}
              </button>
            </div>
          </form>
        </div>
      )}

      {staffTargetModal && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Set or edit staff target"
          onClick={() => !targetBusy && setStaffTargetModal(null)}
        >
          <form
            className={styles.modalCard}
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitStaffTarget}
          >
            <div className={styles.modalHeader}>
              <div>
                <div className={styles.eyebrow}>SALES TARGET CONFIGURATION</div>
                <h3>Set / Edit Target — {staffTargetModal.name}</h3>
              </div>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={targetBusy}
                onClick={() => setStaffTargetModal(null)}
              >
                Close
              </button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.fieldGroup}>
                <label htmlFor="target-amount">Target Amount (LKR)</label>
                <input
                  id="target-amount"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={targetAmount}
                  onChange={(e) => setTargetAmount(e.target.value)}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className={styles.fieldGroup}>
                  <label htmlFor="target-from">Period From</label>
                  <input
                    id="target-from"
                    type="date"
                    required
                    value={targetFrom}
                    onChange={(e) => setTargetFrom(e.target.value)}
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor="target-to">Period To</label>
                  <input
                    id="target-to"
                    type="date"
                    required
                    value={targetTo}
                    onChange={(e) => setTargetTo(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className={styles.fieldGroup}>
                  <label htmlFor="target-active-from">Active From</label>
                  <input
                    id="target-active-from"
                    type="date"
                    required
                    value={targetActiveFrom}
                    onChange={(e) => setTargetActiveFrom(e.target.value)}
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor="target-active-to">Active To (optional)</label>
                  <input
                    id="target-active-to"
                    type="date"
                    value={targetActiveTo}
                    onChange={(e) => setTargetActiveTo(e.target.value)}
                  />
                </div>
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="target-status">Status</label>
                <select
                  id="target-status"
                  value={targetStatus}
                  onChange={(e) => setTargetStatus(e.target.value as 'active' | 'inactive')}
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
              {targetError && (
                <p role="alert" className={styles.error}>
                  {targetError}
                </p>
              )}
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={targetBusy}
                onClick={() => setStaffTargetModal(null)}
              >
                Cancel
              </button>
              <button type="submit" className={styles.miniBtnPrimary} disabled={targetBusy}>
                {targetBusy ? 'Saving…' : 'Save Target'}
              </button>
            </div>
          </form>
        </div>
      )}
      {accountModalOpen && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Account Settings"
          onClick={() => !accountBusy && setAccountModalOpen(false)}
        >
          <form
            className={styles.modalCard}
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitSelfAccount}
          >
            <div className={styles.modalHeader}>
              <div>
                <div className={styles.eyebrow}>DIRECTOR ACCOUNT</div>
                <h3>Account Settings</h3>
              </div>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={accountBusy}
                onClick={() => setAccountModalOpen(false)}
              >
                Close
              </button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.fieldGroup}>
                <label htmlFor="self-account-email">Email</label>
                <input
                  id="self-account-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={accountEmail}
                  onChange={(e) => setAccountEmail(e.target.value)}
                  placeholder="director@company.com"
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="self-account-current-password">Current Password (required)</label>
                <input
                  id="self-account-current-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={accountCurrentPassword}
                  onChange={(e) => setAccountCurrentPassword(e.target.value)}
                  placeholder="Enter current password"
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="self-account-new-password">New Password (min 8 characters, optional)</label>
                <input
                  id="self-account-new-password"
                  type="password"
                  autoComplete="new-password"
                  value={accountNewPassword}
                  onChange={(e) => setAccountNewPassword(e.target.value)}
                  placeholder="Leave blank to keep current password"
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="self-account-confirm-password">Confirm New Password</label>
                <input
                  id="self-account-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={accountConfirmPassword}
                  onChange={(e) => setAccountConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                />
              </div>
              {accountError && (
                <p role="alert" className={styles.error}>
                  {accountError}
                </p>
              )}
              {accountSuccess && (
                <p className={styles.muted} style={{ color: 'var(--success)', margin: 0 }}>
                  {accountSuccess}
                </p>
              )}
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.miniBtn}
                disabled={accountBusy}
                onClick={() => setAccountModalOpen(false)}
              >
                Close
              </button>
              <button type="submit" className={styles.miniBtnPrimary} disabled={accountBusy}>
                {accountBusy ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
