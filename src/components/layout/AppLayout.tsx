import PasswordInput from '@/components/shared/PasswordInput'
import { Outlet, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useAuthStore } from '@/store/authStore'
import { useBusinessType } from '@/hooks/useBusinessType'
import { useProductsStore } from '@/store/productsStore'
import { useSyncStatus } from '@/hooks/useSyncStatus'
import {
  LayoutDashboard, Package, Users, Warehouse, BarChart3, GitBranch,
  Truck, Settings, LogOut, Wifi, WifiOff, AlertCircle, UserCog,
  FileText, ShoppingCart, Receipt, Sun, Moon, ChevronDown,
  ChevronRight, ShoppingBag, Menu, Building2, Shield, HardDrive,
  Activity, Download, RefreshCw, Ticket, Coins, Percent, KeyRound, Smartphone, type LucideIcon
} from 'lucide-react'
import { useState, useEffect, useRef, memo } from 'react'
import toast from 'react-hot-toast'
import NotificationPanel from './NotificationPanel'
import { setSystemTheme } from '@/lib/systemTheme'
import ThemeToggle from '@/components/shared/ThemeToggle'
import { getHomeLabel, getLandingRoute, getSessionProfile, type SessionRoleKind } from '@/lib/sessionRouting'
import { resolveImageSrc } from '@/lib/imageUrl'
import ProductSyncModal from '@/components/shared/ProductSyncModal'
import Modal from '@/components/shared/Modal'
import { canManageProcurement } from '@/lib/branchAccess'
import { applyBrandTheme } from '@/lib/brandTheme'

const MASKED_SECRET = '********'

function canUseRendererApiKey(value: unknown): value is string {
  const key = String(value || '').trim()
  return Boolean(key) && key !== MASKED_SECRET && !key.startsWith('safe:')
}

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const sync = () => setDark(document.documentElement.classList.contains('dark'))
    window.addEventListener('themechange', sync)
    return () => window.removeEventListener('themechange', sync)
  }, [])
  const toggle = () => {
    const next = !dark
    const theme = next ? 'dark' : 'light'
    setSystemTheme(theme)
    window.api?.settings?.update?.({ theme }).catch(() => undefined)
    setDark(next)
  }
  return { dark, toggle }
}

function Clock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  return (
    <span className="hidden lg:inline text-xs tabular-nums" style={{ color: 'var(--text-3)' }}>
      {now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}{' '}
      {now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
    </span>
  )
}

type NavItem = { to: string; label: string; perm?: string | string[]; adminOnly?: boolean }
type NavGroup = { label: string; icon: LucideIcon; items: NavItem[]; perm?: string | string[]; adminOnly?: boolean; module?: string }

function hasAnyPerm(perm: string | string[] | undefined, permissions: Record<string, unknown>): boolean {
  if (!perm) return true
  const keys = Array.isArray(perm) ? perm : [perm]
  return keys.some(k => Boolean(permissions[k]))
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Products', icon: Package, perm: 'inventory', module: 'inventory',
    items: [
      { to: '/admin/products', label: 'List Products', perm: 'inventory' },
      { to: '/admin/categories', label: 'Categories', perm: 'inventory' },
      { to: '/admin/stock-intelligence', label: 'Stock Intelligence', perm: 'inventory' },
      { to: '/admin/stock-lookup', label: 'Stock Lookup', perm: 'inventory' },
      { to: '/admin/stock-count', label: 'Stock Count', perm: 'inventory' },
      { to: '/admin/batches',     label: 'Batch / Expiry', perm: 'inventory' },
    ]
  },
  { label: 'Purchase Orders', icon: ShoppingCart, perm: 'inventory', module: 'purchase_orders', items: [{ to: '/admin/purchase-orders', label: 'Purchase Orders', perm: 'inventory' }] },
  { label: 'Supplier Management', icon: Users, perm: 'inventory', module: 'inventory', items: [{ to: '/admin/suppliers', label: 'Supplier List', perm: 'inventory' }] },
  {
    label: 'Customer Management', icon: UserCog, perm: 'customers', module: 'customers',
    items: [
      { to: '/admin/customers', label: 'Customers', perm: 'customers' },
      { to: '/admin/installments', label: 'Installments', perm: 'customers' },
    ]
  },
  {
    // Umbrella home for every Smart Buy (chit fund) feature — schemes,
    // member/customer management, and a dedicated agent view all live here.
    // Gated by 'chits' alone (or 'all') — NOT 'customers'. Before the
    // SmartBuy fix audit (HIGH-2), this also accepted 'customers', which
    // meant every seeded Branch Manager/Cashier role (customers:true, no
    // 'chits') saw this menu and could act on it, even though they were
    // never explicitly granted Smart Buy access. A company that wants those
    // roles to keep Smart Buy access must now grant 'chits' explicitly via
    // Roles & Permissions.
    label: 'Smart Buy', icon: Coins, perm: ['chits'], module: 'smartbuy',
    items: [
      { to: '/admin/smart-buy', label: 'Dashboard', perm: ['chits'] },
      { to: '/admin/smart-buy-winners', label: 'Announce Winners', perm: ['chits'] },
      { to: '/admin/smart-buy-award', label: 'Award Winners', perm: ['chits'] },
      { to: '/admin/agent-cash', label: 'Agent Cash', perm: ['chits'] },
      // Was adminOnly:true, hiding this from every chits-only user even
      // though both the route (RequireSmartBuyAccess) and the backend
      // (chits:templates:list -> canManage = chits∨all) already allow a
      // chits user to VIEW the catalog — only create/update require all
      // (isGlobalChitAccess), which SchemeMasterPage now gates client-side
      // too (see its own isSuperAdmin check). Not a security relaxation:
      // the route/backend were already this permissive, the menu just
      // hadn't caught up.
      { to: '/admin/scheme-master', label: 'Scheme Catalog', perm: ['chits'] }, // the TEMPLATES (was "Scheme Master"); running schemes are the next entry
      { to: '/admin/chits', label: 'Running Schemes', perm: ['chits'] }, // the schemes customers are enrolled in (was "Schemes")
      { to: '/admin/smart-buy-calculator', label: 'Viability Calculator', perm: ['chits'] },
      { to: '/admin/chit-customers', label: 'Customers', perm: ['chits'] },
      { to: '/admin/smart-buy-agents', label: 'Agents', perm: ['chits'] },
      { to: '/admin/smart-buy-reminders', label: 'Payment Reminders', perm: ['chits'] },
      { to: '/admin/smart-buy-transfers', label: 'Bank Transfers', perm: ['chits'] },
      { to: '/admin/smart-buy-reports', label: 'Reports', perm: ['chits'] },
      // Was adminOnly:true — same story as Scheme Master above: the route
      // (RequireSmartBuyAccess) and backend (canViewCommissions = chits∨all)
      // already permit a chits user to view rules/ledger; only mutating
      // rules requires all (isCommissionAdmin), which CommissionRulesPage
      // already gates client-side (isSuperAdmin around Create/Edit/Delete).
      { to: '/admin/commission-rules', label: 'Commission Rules', perm: ['chits'] },
      // Stays admin-only on purpose — settings:update requires all∨settings
      // and never accepts chits, unlike the two items above.
      { to: '/admin/smart-buy-settings', label: 'Admin Configuration', adminOnly: true },
    ]
  },
  {
    label: 'Stock Transfers', icon: Warehouse, perm: 'inventory', module: 'stock_transfers',
    items: [
      { to: '/admin/stock-transfers',  label: 'Stock Transfers', perm: 'inventory' },
      { to: '/admin/track-transfer',  label: 'Track Transfer',  perm: 'inventory' },
      { to: '/admin/branch-transfers',  label: 'Branch Transfers', perm: 'inventory' },
      { to: '/admin/stock-requests',  label: 'Stock Requests',  perm: 'inventory' },
    ]
  },
  {
    label: 'Sell', icon: ShoppingBag, perm: 'pos', module: 'pos',
    items: [
      { to: '/admin/bills', label: 'Bills', perm: 'pos' },
      { to: '/admin/orders', label: 'Orders', perm: 'pos' },
      { to: '/admin/quotations', label: 'Quotations', perm: 'pos' },
      { to: '/admin/credit-bills', label: 'Credit Bills', perm: 'reports' },
      { to: '/admin/returns', label: 'Returns & Refunds', perm: 'pos' },
      { to: '/admin/cash-register', label: 'Cash Register', perm: 'pos' },
    ]
  },
  {
    // No `module` key — coupons work offline and are not gated by cloud modules
    label: 'Coupons', icon: Ticket, perm: 'coupons',
    items: [
      { to: '/admin/coupons', label: 'Coupon Management', perm: 'coupons' },
      { to: '/admin/coupon-reports', label: 'Coupon Reports', perm: 'coupons' },
    ]
  },
  {
    // Fully admin-only — RequireSuperAdmin also gates the route itself.
    label: 'Discounts', icon: Percent, adminOnly: true,
    items: [
      { to: '/admin/discounts', label: 'Discount Management', adminOnly: true },
    ]
  },
  { label: 'Deliveries', icon: Truck, perm: 'deliveries', module: 'deliveries', items: [{ to: '/admin/deliveries', label: 'Deliveries', perm: 'deliveries' }] },
  { label: 'Expenses', icon: Receipt, perm: 'expenses', module: 'expenses', items: [{ to: '/admin/expenses', label: 'Expenses', perm: 'expenses' }] },
  { label: 'Reports', icon: BarChart3, perm: 'reports', module: 'reports_basic', items: [
    { to: '/admin/analytics', label: 'Analytics', perm: 'reports' },
    { to: '/admin/reports', label: 'Advanced Reports', perm: 'reports' },
    { to: '/admin/transactions', label: 'Transaction Report', perm: 'reports' },
  ]},
  {
    label: 'Employee Management', icon: UserCog, perm: 'employees',
    items: [
      { to: '/admin/users', label: 'User List', perm: 'employees' },
      { to: '/admin/roles', label: 'Roles & Permissions', perm: 'employees' },
    ]
  },
  {
    // Delegated (P6c): a branch role with app_users_manage / app_features_manage manages its own branch's app users here.
    label: 'Mobile App Users', icon: Smartphone, perm: ['app_users_manage', 'app_features_manage'],
    items: [{ to: '/admin/app-users', label: 'App Users & Roles', perm: ['app_users_manage', 'app_features_manage'] }]
  },
  {
    // P7: staff activity, sales and collections by person / branch / region, with Excel and PDF export. A branch role sees its own branch only.
    label: 'Staff & Sales', icon: Users, perm: 'staff_reports',
    items: [
      { to: '/admin/staff-dashboard', label: 'Staff Dashboard & Reports', perm: 'staff_reports' },
      { to: '/admin/agent-cash-handovers', label: 'Agent Cash & Handovers', perm: 'staff_reports' },
      { to: '/admin/field-visits', label: 'Field Visits', perm: 'staff_reports' },
    ]
  },
  {
    label: 'Branches', icon: GitBranch, perm: 'branches',
    items: [
      { to: '/admin/branches', label: 'Branches', perm: 'branches', adminOnly: true },
      { to: '/admin/branch-inspect', label: 'Branch Inspect', adminOnly: true },
      { to: '/admin/audit-logs', label: 'Audit Logs', adminOnly: true },
      { to: '/admin/edit-requests', label: 'Edit Requests', adminOnly: true },
      { to: '/admin/sync', label: 'Sync Monitor', adminOnly: true },
      { to: '/admin/operations', label: 'Operations Hub' },
    ]
  },
  {
    // Super Admin only (route is wrapped in RequireSuperAdmin; branch roles never see it).
    label: 'App Control', icon: Smartphone, adminOnly: true,
    items: [
      { to: '/admin/app-control',  label: 'App Control',  adminOnly: true },
      { to: '/admin/app-requests', label: 'App Requests', adminOnly: true },
      { to: '/admin/sales-team',   label: 'Sales Team',   adminOnly: true },
    ]
  },
  {
    label: 'System', icon: Shield, adminOnly: true,
    items: [
      { to: '/admin/security',      label: 'Security & 2FA',   adminOnly: true },
      { to: '/admin/backup',        label: 'Backup',           adminOnly: true },
      { to: '/admin/system-health', label: 'System Health',    adminOnly: true },
    ]
  },
]

function canSeeItem(item: NavItem, permissions: Record<string, unknown>, isAdmin: boolean) {
  if (isAdmin) return true
  if (item.adminOnly) return false
  return hasAnyPerm(item.perm, permissions)
}

function canSeeGroup(group: NavGroup, kind: SessionRoleKind) {
  const label = group.label
  if (kind === 'owner') return true
  if (kind === 'smartBuyManager' || kind === 'agent') return label === 'Smart Buy'
  if (kind === 'cashier') return ['Sell', 'Customers', 'Customer Management', 'Smart Buy', 'Coupons', 'Deliveries'].includes(label)
  if (kind === 'accountant') return ['Customer Management', 'Smart Buy', 'Expenses', 'Reports', 'Branches'].includes(label)
  // 'Smart Buy' added — this list only ever REMOVES visibility (each item
  // inside is still individually gated by its own perm:['chits']), so a
  // storeKeeper-shaped role without 'chits' granted sees nothing new; one
  // that was explicitly also granted 'chits' can now actually see the group.
  if (kind === 'storeKeeper') return ['Products', 'Purchase Orders', 'Supplier Management', 'Stock Transfers', 'Branches', 'Smart Buy'].includes(label)
  if (kind === 'branchManager' || kind === 'subBranchManager') {
    return ['Products', 'Purchase Orders', 'Supplier Management', 'Customer Management', 'Smart Buy', 'Stock Transfers', 'Sell', 'Coupons', 'Deliveries', 'Expenses', 'Reports', 'Employee Management', 'Branches'].includes(label)
  }
  return true
}

const SIDEBAR_OPEN_KEY = 'sidebar_group_open'
const SIDEBAR_SCROLL_KEY = 'sidebar_scroll_top'

function getSavedGroupStates(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(SIDEBAR_OPEN_KEY) || '{}') } catch { return {} }
}
function saveGroupState(label: string, open: boolean) {
  try {
    const prev = getSavedGroupStates()
    localStorage.setItem(SIDEBAR_OPEN_KEY, JSON.stringify({ ...prev, [label]: open }))
  } catch {}
}

function getSavedSidebarScroll(): number {
  try { return Number(sessionStorage.getItem(SIDEBAR_SCROLL_KEY) || '0') || 0 } catch { return 0 }
}
function saveSidebarScroll(top: number) {
  try { sessionStorage.setItem(SIDEBAR_SCROLL_KEY, String(Math.max(0, top))) } catch {}
}

const SidebarGroup = memo(function SidebarGroup({
  group, permissions, isAdmin, collapsed, enabledModules, kind, pendingRoutes, businessType
}: {
  group: NavGroup
  permissions: Record<string, unknown>
  isAdmin: boolean
  collapsed: boolean
  enabledModules: string[] | null
  kind: SessionRoleKind
  pendingRoutes?: string[]
  businessType?: string
}) {
  const isSupermarket = businessType === 'supermarket'

  const location = useLocation()
  const Icon = group.icon
  const label = group.label
  const visibleItems = group.items.filter(item => {
    if (!canSeeItem(item, permissions, isAdmin)) return false
    if (isSupermarket) {
      // Supermarket / Food City doesn't sell groceries on hire-purchase installments or write quotations
      if (item.to === '/admin/installments') return false
      if (item.to === '/admin/quotations') return false
    }
    return true
  })
  const groupActive = visibleItems.some(item =>
    location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)
  )
  const [open, setOpen] = useState(() => {
    const saved = getSavedGroupStates()
    return label in saved ? saved[label] : groupActive
  })

  useEffect(() => {
    if (groupActive && !open) {
      setOpen(true)
      saveGroupState(label, true)
    }
  }, [groupActive]) // intentionally only auto-open, never auto-close

  if (!isAdmin && group.adminOnly) return null
  if (!canSeeGroup(group, kind)) return null
  if (!isAdmin && group.perm && !hasAnyPerm(group.perm, permissions) && !visibleItems.length) return null
  if (!visibleItems.length) return null
  // Module gating: enabledModules null = offline/unknown = show all
  if (group.module && enabledModules) {
    if (group.label === 'Smart Buy') {
      // Allow Smart Buy if explicitly enabled OR if legacy customer module is enabled (backward compatibility)
      if (!enabledModules.includes('smartbuy') && !enabledModules.includes('customers')) return null
    } else if (!enabledModules.includes(group.module)) {
      return null
    }
  }

  const toggleOpen = () => {
    const next = !open
    setOpen(next)
    saveGroupState(label, next)
  }

  if (collapsed) {
    return (
      <NavLink
        to={visibleItems[0].to}
        title={group.label}
        className={({ isActive }) =>
          `mx-auto flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
            isActive ? 'bg-blue-600 text-white' : 'hover:bg-[var(--bg-soft)]'
          }`
        }
        style={({ isActive }) => isActive ? {} : { color: 'var(--text-3)' }}
      >
        <Icon size={16} />
      </NavLink>
    )
  }

  if (visibleItems.length === 1) {
    const item = visibleItems[0]
    return (
      <NavLink
        to={item.to}
        title={group.label}
        className={({ isActive }) =>
          `w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors duration-150 ${
            isActive ? 'bg-blue-600 text-white' : 'hover:bg-[var(--bg-soft)]'
          }`
        }
        style={({ isActive }) => isActive ? {} : { color: 'var(--text-2)' }}
      >
        <Icon size={15} className="flex-shrink-0" />
        <span className="flex-1 text-left truncate">{group.label}</span>
      </NavLink>
    )
  }

  return (
    <div>
      <button
        onClick={toggleOpen}
        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors duration-150 hover:bg-[var(--bg-soft)]"
        style={{
          color: groupActive ? 'var(--text-1)' : open ? 'var(--brand-primary)' : 'var(--text-2)',
          background: groupActive ? 'color-mix(in srgb, var(--brand-primary) 6%, transparent)' : undefined,
          boxShadow: groupActive ? 'inset 3px 0 0 var(--brand-primary)' : undefined,
        }}
      >
        <Icon size={15} className="flex-shrink-0" />
        <span className="flex-1 text-left truncate">{group.label}</span>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
        <div className="overflow-hidden">
          <div className="relative ml-4 mt-1 mb-1 space-y-0.5 pl-3">
            <span
              aria-hidden="true"
              className="absolute left-0 top-0 bottom-0 w-px rounded-full"
              style={{ background: 'var(--border)' }}
            />
            {visibleItems.map(item => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs transition-colors duration-100 truncate font-semibold ${
                    isActive ? 'shadow-sm' : 'hover:bg-[var(--bg-soft)]'
                  }`
                }
                style={({ isActive }) => isActive
                  ? { color: '#ffffff', background: 'var(--brand-primary)' }
                  : { color: 'var(--text-3)' }
                }
              >
                <span className="truncate">{item.label}</span>
                {pendingRoutes?.includes(item.to) && (
                  <span className="h-1.5 w-1.5 rounded-full flex-shrink-0" style={{ background: '#f59e0b' }} />
                )}
              </NavLink>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
})

function SidebarLink({ to, icon: Icon, label, collapsed, end = false }: {
  to: string
  icon: LucideIcon
  label: string
  collapsed: boolean
  end?: boolean
}) {
  return (
    <NavLink
      to={to}
      end={end}
      title={collapsed ? label : undefined}
      className={({ isActive }) =>
        `${collapsed ? 'mx-auto h-9 w-9 justify-center' : 'px-3 py-2'} flex items-center gap-2 rounded-lg text-xs font-medium transition-colors ${
          isActive ? 'bg-blue-600 text-white' : 'hover:bg-[var(--bg-soft)]'
        }`
      }
      style={({ isActive }) => isActive ? {} : { color: 'var(--text-2)' }}
    >
      <Icon size={15} className="flex-shrink-0" />
      {!collapsed && <span className="truncate">{label}</span>}
    </NavLink>
  )
}

export default function AppLayout() {
  const { isSupermarket } = useBusinessType()
  useEffect(() => window.api.on?.('products:updated', () => useProductsStore.getState().invalidate()), [])
  const { user, logout, setEnabledModules: setAuthEnabledModules } = useAuthStore()
  const { status, triggerSync } = useSyncStatus()
  const navigate = useNavigate()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  // POS billing uses the full screen width; the menu button can still reveal the sidebar.
  const routeLocation = useLocation()
  const onPosScreen = routeLocation.pathname === '/pos' || routeLocation.pathname.startsWith('/pos/')
  const [showSidebarOnPos, setShowSidebarOnPos] = useState(false)
  useEffect(() => { if (!onPosScreen) setShowSidebarOnPos(false) }, [onPosScreen])
  const sidebarHidden = onPosScreen && !showSidebarOnPos
  const [branding, setBranding] = useState<Record<string, unknown>>({})
  const [logoFailed, setLogoFailed] = useState(false)
  const [subStatus, setSubStatus] = useState<string | null>(null)
  const [subEndsAt, setSubEndsAt] = useState<string | null>(null)
  const [isLocked, setIsLocked] = useState(false)
  const [lockReason, setLockReason] = useState<'suspended' | 'cancelled' | null>(null)
  const [lockDetail, setLockDetail] = useState<string | null>(null)
  const [enabledModules, setEnabledModules] = useState<string[] | null>(null)
  const [hasPendingStockRequests, setHasPendingStockRequests] = useState(false)
  const [supportSecondsLeft, setSupportSecondsLeft] = useState<number | null>(null)
  const [endingSupportSession, setEndingSupportSession] = useState(false)
  const sidebarNavRef = useRef<HTMLElement | null>(null)
  const mainRef = useRef<HTMLElement | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [pageRefreshing, setPageRefreshing] = useState(false)

  const refreshPage = () => {
    const main = mainRef.current
    const controls = main
      ? Array.from(main.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'))
          .filter(el => !(el instanceof HTMLInputElement && ['password', 'file', 'button', 'submit'].includes(el.type)))
      : []
    const snapshot = controls.map(el => ({
      value: el.value,
      checked: el instanceof HTMLInputElement ? el.checked : false,
    }))
    setPageRefreshing(true)
    setRefreshKey(k => k + 1)
    window.setTimeout(() => {
      const fresh = mainRef.current
        ? Array.from(mainRef.current.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'))
            .filter(el => !(el instanceof HTMLInputElement && ['password', 'file', 'button', 'submit'].includes(el.type)))
        : []
      if (fresh.length === snapshot.length) {
        fresh.forEach((el, i) => {
          const saved = snapshot[i]
          if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
            if (el.checked !== saved.checked) el.click()
            return
          }
          if (el.value === saved.value) return
          const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
            : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
          Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, saved.value)
          el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
        })
      }
      setPageRefreshing(false)
    }, 150)
  }

  const permissions = (user?.role?.permissions ||
    (user as unknown as Record<string, unknown>)?.permissions) as Record<string, unknown> || {}
  const isAdmin = Boolean(permissions.all)
  const profile = getSessionProfile(user)
  const homeRoute = getLandingRoute(user)
  const homeLabel = getHomeLabel(profile.kind)
  const roleName = user?.role?.name || 'System User'
  const userBranchId = (user?.branch?.id || (user as unknown as Record<string, unknown>)?.branch_id as string) ?? ''
  const procurementAllowed = canManageProcurement(user)

  useEffect(() => {
    if (!userBranchId) return
    let cancelled = false
    const checkPending = async () => {
      try {
        const res = await window.api.stocks.listTransfers({ status: 'pending_approval' }) as { success: boolean; data?: Record<string, unknown>[] }
        if (cancelled || !res.success || !res.data) return
        setHasPendingStockRequests(res.data.some(t => String(t.from_branch_id) === userBranchId))
      } catch { /* offline — leave last known state */ }
    }
    checkPending()
    const interval = setInterval(checkPending, 60_000)
    return () => { cancelled = true; clearInterval(interval) }
  }, [userBranchId])

  useEffect(() => {
    const loadBranding = async () => {
      const res = await window.api.settings.get() as { success: boolean; data?: unknown }
      if (res.success && res.data) {
        const d = res.data as Record<string, unknown>
        // Only replace state (and thus reassign the sidebar <img src>) when the
        // fields actually rendered from `branding` really changed — this poll
        // runs every 30s forever, and re-setting an identical object here was
        // causing the logo to visibly reload/flicker on a timer.
        setBranding(prev =>
          prev.company_logo_url === d.company_logo_url && prev.company_name === d.company_name && prev.business_type === d.business_type
            ? prev
            : d
        )
        const cached = (d.brand_color as string) || '#2563eb'
        applyBrandTheme(cached)

        // Fetch fresh brand from backend so superadmin color changes take effect
        const apiUrl = d.cloud_api_url as string
        const apiKey = d.cloud_api_key as string
        if (apiUrl && canUseRendererApiKey(apiKey)) {
          try {
            const resp = await fetch(`${apiUrl}/api/brand`, { headers: { 'x-api-key': apiKey } })
            if (resp.status === 401) {
              // App performs the secure deleted-company check above all routes,
              // including LoginPage. Branding refresh stays non-destructive.
              return
            }
            if (!resp.ok) {
              // 5xx / network error — treat as offline, keep cached settings
              return
            }
            const brand = await resp.json()
            if (brand?.brand_color) {
              applyBrandTheme(brand.brand_color)
              setBranding(prev => ({ ...prev, brand_color: brand.brand_color, company_logo_url: brand.brand_logo_url ?? prev.company_logo_url }))
            }
            // This branch runs every 30s on every poll tick — only commit a
            // setState when the value actually differs, otherwise this loop
            // re-renders AppLayout (and everything under it) forever even
            // when nothing about the subscription/lock/module state changed.
            if (brand?.sub_status) setSubStatus(prev => prev === brand.sub_status ? prev : brand.sub_status)
            if (brand?.sub_ends_at) setSubEndsAt(prev => prev === brand.sub_ends_at ? prev : brand.sub_ends_at)
            if (brand?.is_locked) {
              setIsLocked(prev => prev === true ? prev : true)
              if (brand.lock_reason) setLockReason(prev => prev === brand.lock_reason ? prev : brand.lock_reason as 'suspended' | 'cancelled')
              const detail = typeof brand.suspension_reason === 'string' ? brand.suspension_reason : null
              setLockDetail(prev => prev === detail ? prev : detail)
            }
            if (Array.isArray(brand?.modules)) {
              const modules = brand.modules as string[]
              setEnabledModules(prev =>
                prev && prev.length === modules.length && prev.every((m, i) => m === modules[i]) ? prev : modules
              )
              setAuthEnabledModules(modules)
            }
          } catch { /* offline — cached color stays */ }
        }
      }
    }

    loadBranding()
    // Load cached license immediately for module gating (before async brand fetch)
    window.api.license.status().then((r: { success: boolean; data: { is_locked?: boolean; modules?: string[] } | null }) => {
      if (r.success && r.data) {
        if (r.data.is_locked) setIsLocked(true)
        if (Array.isArray(r.data.modules)) setEnabledModules(r.data.modules)
      }
    })
    window.addEventListener('themechange', loadBranding)
    const offSettingsUpdated = window.api.on?.('settings:updated', () => { loadBranding().catch(() => undefined) })
    // Cached branding is enough for first paint. Do one delayed refresh for
    // cross-device changes without a permanent 30-second network poll.
    const brandingRefreshTimer = window.setTimeout(() => {
      window.api.settings.refreshBranding?.().catch(() => undefined)
    }, 2_000)
    return () => {
      window.clearTimeout(brandingRefreshTimer)
      window.removeEventListener('themechange', loadBranding)
      offSettingsUpdated?.()
    }
  }, [])

  useEffect(() => {
    // Restore once on mount only — the <nav> DOM node persists across route
    // navigation (single layout Route + Outlet), so re-running this on every
    // location.pathname change was force-writing scrollTop on every sidebar
    // click, which could race with the live onScroll save below and appear
    // to reset the scroll position.
    const node = sidebarNavRef.current
    if (!node) return
    const top = getSavedSidebarScroll()
    node.scrollTop = top
    const onBeforeUnload = () => saveSidebarScroll(node.scrollTop)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      saveSidebarScroll(node.scrollTop)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false)
  const [showPasswordForm, setShowPasswordForm] = useState(false)
  const [passwordForm, setPasswordForm] = useState({ current: '', next: '', confirm: '' })
  const [passwordSaving, setPasswordSaving] = useState(false)

  const changeOwnPassword = async () => {
    if (!passwordForm.current) { toast.error('Enter your current password'); return }
    if (passwordForm.next.length < 8) { toast.error('New password must be at least 8 characters'); return }
    if (passwordForm.next !== passwordForm.confirm) { toast.error('New passwords do not match'); return }
    setPasswordSaving(true)
    try {
      const res = await window.api.auth.changePassword({
        userId: user?.id,
        currentPassword: passwordForm.current,
        newPassword: passwordForm.next,
      }) as { success: boolean; error?: string }
      if (!res.success) { toast.error(res.error || 'Password change failed'); return }
      toast.success('Password changed successfully')
      setPasswordForm({ current: '', next: '', confirm: '' })
      setShowPasswordForm(false)
    } catch (err) {
      toast.error((err as Error)?.message || 'Password change failed')
    } finally {
      setPasswordSaving(false)
    }
  }

  // Auto-updater state
  const [updateInfo,    setUpdateInfo]    = useState<{ version: string } | null>(null)
  const [updateState,   setUpdateState]   = useState<'idle' | 'downloading' | 'ready'>('idle')
  const [downloadPct,   setDownloadPct]   = useState(0)

  useEffect(() => {
    if (!window.api?.on) return
    const off1 = window.api.on('update:available',  (info: unknown) => setUpdateInfo(info as { version: string }))
    const off2 = window.api.on('update:progress',   (p: unknown)    => { setUpdateState('downloading'); setDownloadPct(Math.round((p as { percent: number }).percent)) })
    const off3 = window.api.on('update:downloaded', ()              => setUpdateState('ready'))
    const off4 = window.api.on('update:error',      ()              => { setUpdateState('idle'); setUpdateInfo(null) })
    return () => { off1?.(); off2?.(); off3?.(); off4?.() }
  }, [])

  const handleLogout = () => setShowLogoutConfirm(true)

  const confirmLogout = async () => {
    setShowLogoutConfirm(false)
    await logout()
    navigate('/login')
    toast.success('Logged out successfully')
  }

  // Emergency support session (Issue 33) — client-side countdown drives the
  // persistent banner and force-logs-out the instant time runs out, rather
  // than waiting for the next 60s whoami poll. This is UX-layer only; the
  // actual enforcement is server-side (the redeemed JWT's own expiry, plus
  // SyncService's periodic status check), so a tampered local clock can
  // delay this specific countdown but not extend real access.
  useEffect(() => {
    if (!user?.isSupportSession || !user.supportSessionExpiresAt) { setSupportSecondsLeft(null); return }
    const deadline = new Date(user.supportSessionExpiresAt).getTime()
    const tick = () => {
      const secondsLeft = Math.max(0, Math.round((deadline - Date.now()) / 1000))
      setSupportSecondsLeft(secondsLeft)
      if (secondsLeft <= 0) {
        window.api.auth.endSupportSession().finally(() => {
          logout().then(() => navigate('/login'))
        })
      }
    }
    tick()
    const interval = window.setInterval(tick, 1000)
    return () => window.clearInterval(interval)
  }, [user?.isSupportSession, user?.supportSessionExpiresAt, logout, navigate])

  const handleEndSupportSession = async () => {
    setEndingSupportSession(true)
    try {
      await window.api.auth.endSupportSession()
      await logout()
      navigate('/login')
      toast.success('Support session ended')
    } finally {
      setEndingSupportSession(false)
    }
  }

  if (isLocked) {
    const isCancelled = lockReason === 'cancelled'
    return (
      <div className="flex flex-col h-screen items-center justify-center gap-6" style={{ background: 'var(--bg-page)' }}>
        <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${isCancelled ? 'bg-gray-700/40' : 'bg-red-600/20'}`}>
          <Shield size={32} className={isCancelled ? 'text-gray-400' : 'text-red-400'} />
        </div>
        <div className="text-center space-y-2 max-w-md px-6">
          <h1 className="text-xl font-bold" style={{ color: 'var(--text-1)' }}>
            {isCancelled ? 'Account Cancelled' : 'Account Suspended'}
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-3)' }}>
            {isCancelled
              ? 'Your company account has been cancelled. All cloud access has been removed. Please contact your service provider if this was a mistake.'
              : 'Your company account has been suspended. Please contact your service provider to restore access.'}
          </p>
          {!isCancelled && lockDetail && (
            <p className="text-xs px-3 py-2 rounded-lg" style={{ background: 'var(--bg-card)', color: 'var(--text-2)' }}>
              Reason: {lockDetail}
            </p>
          )}
          <p className="text-xs mt-2 font-mono px-3 py-1.5 rounded-lg inline-block" style={{ background: 'var(--bg-card)', color: 'var(--text-2)' }}>
            {String(branding.company_name || 'Your Company')}
          </p>
        </div>
        <button onClick={handleLogout} className="btn-secondary gap-2 flex items-center">
          <LogOut size={14} /> Sign Out
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-screen overflow-hidden" style={{ background: 'var(--bg-page)' }}>
      <header
        className="flex items-center gap-3 px-4 h-14 flex-shrink-0 z-30"
        style={{ background: 'var(--bg-topbar)', borderBottom: '1px solid var(--border)', boxShadow: 'var(--shadow)' }}
      >
        <button onClick={() => { if (onPosScreen) setShowSidebarOnPos(v => !v); else setSidebarOpen(o => !o) }} className="flex items-center gap-2 flex-shrink-0" title={onPosScreen ? (sidebarHidden ? 'Show menu' : 'Hide menu') : undefined}>
          <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center overflow-hidden">
            {branding.company_logo_url && !logoFailed
              ? <img src={resolveImageSrc(String(branding.company_logo_url))} alt="" className="w-full h-full object-cover" onError={() => setLogoFailed(true)} />
              : <ShoppingBag size={16} className="text-white" />}
          </div>
          <span className="text-sm font-bold" style={{ color: 'var(--text-1)' }}>{String(branding.company_name || 'MyPOS')}</span>
          <Menu size={16} style={{ color: 'var(--text-3)' }} />
        </button>

        <div className="hidden md:flex items-center gap-2 px-2.5 py-1.5 rounded-lg border" style={{ background: 'var(--bg-soft)', borderColor: 'var(--border)', color: 'var(--text-2)' }}>
          <Building2 size={13} />
          <span className="text-xs font-semibold truncate max-w-36">{user?.branch?.name || 'Main Branch'}</span>
        </div>

        <div className="flex-1" />
        <Clock />

        {(isAdmin || Boolean(permissions.pos)) && (
          <NavLink
            to="/pos"
            className={({ isActive }) =>
              `inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold text-white transition-colors ${
                isActive ? 'bg-brand-500' : 'bg-brand-600 hover:bg-brand-700'
              }`
            }
          >
            <ShoppingBag size={14} />
            POS Billing
          </NavLink>
        )}

        <button
          type="button"
          onClick={refreshPage}
          disabled={pageRefreshing}
          className="p-2 rounded-lg hover:bg-[var(--bg-soft)] transition-colors disabled:cursor-wait"
          style={{ color: 'var(--text-3)' }}
          title="Refresh this page"
          aria-label="Refresh this page"
        >
          <RefreshCw size={15} className={pageRefreshing ? 'animate-spin' : ''} />
        </button>

        <ThemeToggle />

        {isAdmin ? (
          <button onClick={() => { if (!status.running) void triggerSync() }} disabled={status.running}
            className="relative p-2 rounded-lg hover:bg-[var(--bg-soft)] transition-colors disabled:cursor-wait"
            title={status.running ? 'Synchronization in progress' : `Sync - ${status.pending} pending`} style={{ color: 'var(--text-3)' }}>
            {status.online ? <Wifi size={16} className={`text-green-500 ${status.running ? 'animate-pulse' : ''}`} /> : <WifiOff size={16} className="text-red-400" />}
            {(status.failed > 0 || status.error) && <AlertCircle size={12} className="absolute right-0 top-0 text-yellow-400" />}
          </button>
        ) : (
          <span className="relative p-2 rounded-lg"
            title={status.error || status.failed > 0 ? `Sync issue - ${status.failed} failed` : status.running || status.pending > 0 ? `Auto sync - ${status.pending} pending` : 'Auto sync - Up to date'}
            style={{ color: 'var(--text-3)' }}>
            {status.online ? <Wifi size={16} className={`text-green-500 ${status.running || status.pending > 0 ? 'animate-pulse' : ''}`} /> : <WifiOff size={16} className="text-red-400" />}
            {(status.failed > 0 || status.error) && <span className="absolute right-0 top-0 h-2 w-2 rounded-full bg-yellow-400" />}
          </span>
        )}

        <NotificationPanel />

        <button
          type="button"
          onClick={() => setShowPasswordForm(true)}
          className="p-2 rounded-lg hover:bg-[var(--bg-soft)] transition-colors"
          style={{ color: 'var(--text-3)' }}
          title="Change my password"
          aria-label="Change my password"
        >
          <KeyRound size={15} />
        </button>

        <div className="hidden sm:flex items-center gap-2 px-2 py-1 rounded-lg" style={{ color: 'var(--text-2)' }}>
          <div className="w-7 h-7 bg-blue-600 rounded-full flex items-center justify-center text-white text-xs font-bold">
            {user?.name?.[0]?.toUpperCase() || 'U'}
          </div>
          <div className="leading-tight">
            <p className="text-xs font-semibold truncate max-w-[110px]">{user?.name}</p>
            <p className="text-[10px] uppercase tracking-wide truncate max-w-[110px]" style={{ color: 'var(--text-3)' }}>{roleName}</p>
          </div>
          <ChevronDown size={12} style={{ color: 'var(--text-3)' }} />
        </div>

        <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${status.online ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-600'}`}>
          {status.online ? 'ONLINE' : 'OFFLINE'}
        </span>

        <button onClick={handleLogout} className="p-2 rounded-lg hover:bg-[var(--bg-soft)] transition-colors" style={{ color: 'var(--text-3)' }} title="Logout">
          <LogOut size={15} />
        </button>
      </header>

      <div className="flex flex-1 overflow-hidden">
        <aside
          className="flex flex-col flex-shrink-0 overflow-hidden z-20 transition-[width] duration-200"
          style={{
            width: sidebarOpen ? 208 : 64,
            display: sidebarHidden ? 'none' : undefined,
            background: 'var(--bg-sidebar)',
            borderRight: '1px solid var(--border)',
          }}
        >
          {/* Single stable nav tree — collapsed prop changes only styling/visibility, never unmounts */}
          {sidebarOpen && (
            <div className="px-3 pt-4 pb-2">
              <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--text-3)' }}>Menu</p>
            </div>
          )}
          <nav
            ref={sidebarNavRef}
            onScroll={e => saveSidebarScroll((e.currentTarget as HTMLElement).scrollTop)}
            className={`flex-1 overflow-y-auto space-y-0.5 px-2 ${sidebarOpen ? 'py-1' : 'py-3'}`}
          >
            {profile.kind !== 'cashier' && profile.kind !== 'smartBuyManager' && profile.kind !== 'agent' && (
              <SidebarLink
                to={homeRoute}
                end={profile.kind === 'owner' || profile.kind === 'branchManager' || profile.kind === 'subBranchManager'}
                icon={LayoutDashboard}
                label={homeLabel}
                collapsed={!sidebarOpen}
              />
            )}
            {isSupermarket && (isAdmin || Boolean(permissions.reports)) && <SidebarLink to="/admin/stock-profit" icon={BarChart3} label="Stock & Profit" collapsed={!sidebarOpen} />}
            {isSupermarket && isAdmin && <SidebarLink to="/admin/investments" icon={Coins} label="Owner Investments" collapsed={!sidebarOpen} />}
            {isSupermarket && isAdmin && <SidebarLink to="/admin/management" icon={UserCog} label="Management Control" collapsed={!sidebarOpen} />}
            {NAV_GROUPS
              .filter(group => procurementAllowed || !['Purchase Orders', 'Supplier Management'].includes(group.label))
              .map(group => (
              <SidebarGroup
                key={group.label}
                group={isSupermarket ? { ...group,
                  label: group.label === 'Purchase Orders' ? 'Stock Purchases & Bills' : group.label,
                  items: group.items.map(item => item.to === '/admin/batches' ? { ...item, label: 'Purchase Batches & Stock' } : item),
                } : group}
                permissions={permissions}
                isAdmin={isAdmin}
                collapsed={!sidebarOpen}
                enabledModules={enabledModules}
                kind={profile.kind}
                businessType={String(branding.business_type || user?.business_type || 'retail')}
                pendingRoutes={hasPendingStockRequests ? ['/admin/stock-requests'] : undefined}
              />
            ))}
            {profile.kind === 'owner' && (
              <SidebarLink to="/admin/settings" icon={Settings} label="Settings" collapsed={!sidebarOpen} />
            )}
          </nav>
        </aside>

        <main ref={mainRef} className="relative flex-1 overflow-hidden flex flex-col">
          {user?.isSupportSession && supportSecondsLeft !== null && (
            <div className="flex items-center gap-3 px-4 py-2 text-xs font-semibold flex-shrink-0 bg-amber-500/20 text-amber-300 border-b border-amber-500/30">
              <Shield size={13} className="flex-shrink-0" />
              Support Session active — ends in {String(Math.floor(supportSecondsLeft / 60)).padStart(2, '0')}:{String(supportSecondsLeft % 60).padStart(2, '0')}
              <button onClick={handleEndSupportSession} disabled={endingSupportSession}
                className="ml-auto underline underline-offset-2 disabled:opacity-50">
                {endingSupportSession ? 'Ending…' : 'End Support Session'}
              </button>
            </div>
          )}
          {(subStatus === 'grace' || subStatus === 'expired') && (
            <div className={`flex items-center gap-3 px-4 py-2 text-xs font-medium flex-shrink-0 ${subStatus === 'expired' ? 'bg-red-600/20 text-red-300 border-b border-red-600/30' : 'bg-yellow-500/20 text-yellow-300 border-b border-yellow-500/30'}`}>
              <AlertCircle size={13} className="flex-shrink-0" />
              {subStatus === 'expired'
                ? `Subscription expired. Billing operations are disabled. Please renew to continue.`
                : `Subscription ends ${subEndsAt ? new Date(subEndsAt).toLocaleDateString() : 'soon'}. Please renew to avoid interruption.`}
              {isAdmin && (
                <button onClick={() => navigate('/admin/settings')} className="ml-auto underline underline-offset-2">
                  Renew →
                </button>
              )}
            </div>
          )}
          {/* Update notification banner */}
          {updateInfo && updateState !== 'idle' && (
            <div className="flex items-center gap-3 px-4 py-2 text-sm shrink-0"
              style={{ background: updateState === 'ready' ? 'rgba(34,197,94,0.12)' : 'rgb(var(--brand-600-rgb) / 0.12)', borderBottom: '1px solid var(--border)' }}>
              {updateState === 'downloading' ? (
                <>
                  <RefreshCw size={14} className="animate-spin text-brand-400 shrink-0" />
                  <span style={{ color: 'var(--text-2)' }}>
                    Downloading update v{updateInfo.version}… <strong>{downloadPct}%</strong>
                  </span>
                  <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                    <div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${downloadPct}%` }} />
                  </div>
                </>
              ) : (
                <>
                  <Download size={14} className="text-green-400 shrink-0" />
                  <span style={{ color: 'var(--text-2)' }}>
                    Update v{updateInfo.version} ready to install
                  </span>
                  <button
                    onClick={() => window.api.updater?.install()}
                    className="ml-auto px-3 py-1 rounded-lg text-xs font-semibold text-white"
                    style={{ background: '#16a34a' }}
                  >
                    Restart & Install
                  </button>
                  <button onClick={() => setUpdateInfo(null)} className="text-xs" style={{ color: 'var(--text-3)' }}>Later</button>
                </>
              )}
            </div>
          )}

          {updateInfo && updateState === 'idle' && (
            <div className="flex items-center gap-3 px-4 py-2 text-sm shrink-0"
              style={{ background: 'rgb(var(--brand-600-rgb) / 0.10)', borderBottom: '1px solid var(--border)' }}>
              <Download size={14} className="text-brand-400 shrink-0" />
              <span style={{ color: 'var(--text-2)' }}>
                Update v{updateInfo.version} available
              </span>
              <button
                onClick={() => { setUpdateState('downloading'); window.api.updater?.download() }}
                className="ml-auto px-3 py-1 rounded-lg text-xs font-semibold text-white bg-brand-600 hover:bg-brand-500"
              >
                Download Update
              </button>
              <button onClick={() => setUpdateInfo(null)} className="text-xs" style={{ color: 'var(--text-3)' }}>Later</button>
            </div>
          )}

          <Outlet key={refreshKey} />
        </main>
      </div>

      {/* ── Logout Confirmation Modal ── */}
      {showLogoutConfirm && (
        <div className="fixed inset-0 z-[999] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
          onClick={() => setShowLogoutConfirm(false)}>
          <div className="w-full max-w-sm rounded-2xl p-6 shadow-2xl"
            style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}
            onClick={e => e.stopPropagation()}>
            <div className="flex flex-col items-center text-center gap-3">
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center"
                style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.25)' }}>
                <LogOut size={24} className="text-red-400" />
              </div>
              <div>
                <h3 className="text-base font-bold" style={{ color: 'var(--text-1)' }}>Confirm Logout</h3>
                <p className="text-sm mt-1" style={{ color: 'var(--text-3)' }}>
                  Are you sure you want to log out?<br />
                  Any unsaved changes will be lost.
                </p>
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button
                onClick={() => setShowLogoutConfirm(false)}
                className="flex-1 btn-secondary py-2.5 font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={confirmLogout}
                className="flex-1 py-2.5 rounded-xl font-semibold text-white text-sm transition-all"
                style={{ background: 'linear-gradient(135deg,#dc2626,#b91c1c)', boxShadow: '0 4px 14px rgba(220,38,38,0.35)' }}
              >
                Yes, Logout
              </button>
            </div>
          </div>
        </div>
      )}

      {showPasswordForm && (
        <Modal
          title="Change My Password"
          size="sm"
          onClose={() => {
            if (passwordSaving) return
            setShowPasswordForm(false)
            setPasswordForm({ current: '', next: '', confirm: '' })
          }}
          footer={
            <>
              <button
                type="button"
                onClick={() => {
                  setShowPasswordForm(false)
                  setPasswordForm({ current: '', next: '', confirm: '' })
                }}
                disabled={passwordSaving}
                className="btn-secondary"
              >
                Cancel
              </button>
              <button type="button" onClick={changeOwnPassword} disabled={passwordSaving} className="btn-primary">
                {passwordSaving ? 'Changing...' : 'Change Password'}
              </button>
            </>
          }
        >
          <div className="space-y-3">
            <div>
              <label className="label">Current Password</label>
              <PasswordInput
                
                autoComplete="current-password"
                value={passwordForm.current}
                onChange={e => setPasswordForm(p => ({ ...p, current: e.target.value }))}
                className="input"
              />
            </div>
            <div>
              <label className="label">New Password</label>
              <PasswordInput
                
                autoComplete="new-password"
                value={passwordForm.next}
                onChange={e => setPasswordForm(p => ({ ...p, next: e.target.value }))}
                className="input"
                placeholder="At least 8 characters"
              />
            </div>
            <div>
              <label className="label">Confirm New Password</label>
              <PasswordInput
                
                autoComplete="new-password"
                value={passwordForm.confirm}
                onChange={e => setPasswordForm(p => ({ ...p, confirm: e.target.value }))}
                className="input"
              />
            </div>
          </div>
        </Modal>
      )}

      {/* ── Product Sync Online Deletion / Deactivation Modal ── */}
      <ProductSyncModal />
    </div>
  )
}
