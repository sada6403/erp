/**
 * Query keys. Only keys whose first segment is in PERSISTED_ROOTS are written to the MMKV cache
 * (offline-cache skill). Never persist tokens or the checkout quote.
 */
export const qk = {
  status: ['status'] as const,
  watermark: ['status', 'watermark'] as const,
  company: ['status', 'company'] as const,

  catalog: {
    all: ['catalog'] as const,
    categories: ['catalog', 'categories'] as const,
    products: ['catalog', 'products', 'snapshot'] as const,
    product: (id: string) => ['catalog', 'product', id] as const,
    reviews: (id: string) => ['catalog', 'reviews', id] as const,
    banners: ['catalog', 'banners'] as const,
    homeLayout: ['catalog', 'home-layout'] as const,
    branches: ['catalog', 'branches'] as const,
  },

  me: {
    profile: ['me', 'profile'] as const,
    orders: ['me', 'orders'] as const,
    order: (id: string) => ['me', 'orders', id] as const,
    tracking: (id: string) => ['me', 'orders', id, 'tracking'] as const,
    slips: (id: string) => ['me', 'orders', id, 'slips'] as const,
    addresses: ['me', 'addresses'] as const,
    wishlist: ['me', 'wishlist'] as const,
    notifications: ['me', 'notifications'] as const,
    notificationSettings: ['me', 'notification-settings'] as const,
    smsOptOut: ['me', 'sms-optout'] as const,
  },

  /** Checkout quote: never persisted. */
  quote: (hash: string) => ['quote', hash] as const,

  smartbuy: {
    all: ['smartbuy'] as const,
    schemes: ['smartbuy', 'schemes'] as const,
    open: ['smartbuy', 'open'] as const,
    joinRequests: ['smartbuy', 'join-requests'] as const,
    statement: (id: string) => ['smartbuy', 'statement', id] as const,
    draws: (id: string) => ['smartbuy', 'draws', id] as const,
    winners: ['smartbuy', 'winners'] as const,
  },
  wallet: {
    balance: ['wallet', 'balance'] as const,
    transactions: ['wallet', 'transactions'] as const,
  },

  agent: {
    all: ['agent'] as const,
    dashboard: ['agent', 'dashboard'] as const,
    deliveries: ['agent', 'deliveries'] as const,
    members: ['agent', 'members'] as const,
    // v1.5: the schemes an agent may add customers to (open + assigned to them), and the manager's scheme list
    schemes: ['agent', 'schemes'] as const,
    staffSchemes: ['agent', 'staff', 'schemes'] as const,
    // one member's read-only profile (cached for offline reading, wiped on logout)
    memberProfile: (id: string) => ['agent', 'member', id, 'profile'] as const,
    memberCycles: (id: string) => ['agent', 'member', id, 'cycles'] as const,
    memberWallet: (id: string) => ['agent', 'member', id, 'wallet'] as const,
    memberBills: (id: string) => ['agent', 'member', id, 'bills'] as const,
    memberDraws: (id: string) => ['agent', 'member', id, 'draws'] as const,
    memberProxyOrders: (id: string) => ['agent', 'member', id, 'proxy-orders'] as const,
    commission: (month: string) => ['agent', 'commission', month] as const,
    bill: (id: string) => ['agent', 'bill', id] as const,
    // sales force (kept under the agent root: cached for offline reading, wiped on logout)
    staffDashboard: ['agent', 'staff', 'dashboard'] as const,
    team: (period: string) => ['agent', 'staff', 'team', period] as const,
    staffDetail: (id: string, period: string) => ['agent', 'staff', 'detail', id, period] as const,
    staffCustomer: (id: string) => ['agent', 'staff', 'customer', id] as const,
    staffVisit: (id: string) => ['agent', 'staff', 'visit', id] as const,
    staffReport: (range: string, group: string) => ['agent', 'staff', 'report', range, group] as const,
    staffRegistrations: (range: string) => ['agent', 'staff', 'registrations', range] as const,
    visitsToday: ['agent', 'visits', 'today'] as const,
    visitReport: (period: string) => ['agent', 'visits', 'report', period] as const,
    collectionsToday: ['agent', 'collections', 'today'] as const,
    // v1.2 cash handover (the agent's position/history, and the manager's list)
    cash: ['agent', 'cash'] as const,
    handover: (id: string) => ['agent', 'cash', 'handover', id] as const,
    teamVisits: (range: string, staffId: string) => ['agent', 'staff', 'visits', range, staffId] as const,
    handovers: (status: string) => ['agent', 'staff', 'handovers', status] as const,
    managerHandover: (id: string) => ['agent', 'staff', 'handover', id] as const,
  },
};

export const PERSISTED_ROOTS = ['catalog', 'me', 'smartbuy', 'wallet', 'agent', 'status'];

/** Keys containing user data that must be wiped on logout. */
export const USER_ROOTS = ['me', 'smartbuy', 'wallet', 'agent', 'quote'];

export function shouldPersistQuery(queryKey: readonly unknown[]): boolean {
  const root = queryKey[0];
  return typeof root === 'string' && PERSISTED_ROOTS.includes(root);
}
