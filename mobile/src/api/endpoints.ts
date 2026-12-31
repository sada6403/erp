import { ENV, UPDATE_CHANNEL } from '@/lib/env';
import type { AxiosInstance } from 'axios';
import type { OkResponse } from '@contracts/common';
import type { CollectionsTodayResponse, CreateCollectionRequest, CreateCollectionResponse, ReceiptDto } from '@contracts/collections';
import type { StatusResponse, WatermarkResponse } from '@contracts/status';
import type { AgentCashResponse, HandoverDecisionRequest, HandoverDetailDto, HandoverListResponse, HandoverRequest } from '@contracts/cash';
import type { FirstPaymentRequest, FirstPaymentResponse, RegisterMemberRequest, RegisterMemberResponse, RegistrationBillPreview, RegistrationReceipt, StaffRegistrationsResponse } from '@contracts/memberRegistration';
import type { CompanyProfileResponse } from '@contracts/company';
import type {
  ChangePasswordRequest,
  ChangePasswordResponse,
  DeleteMeRequest,
  EmailStartRequest,
  EmailStartResponse,
  EmailVerifyRequest,
  EmailVerifyResponse,
  ForgotRequest,
  ForgotResetRequest,
  ForgotResponse,
  LoginRequest,
  LoginResponse,
  LogoutRequest,
  MeResponse,
  RefreshRequest,
  RefreshResponse,
  RegisterRequest,
  RegisterResponse,
  UpdateMeRequest,
} from '@contracts/auth';
import type {
  BannersResponse,
  BannerEventBody,
  BannerEventResponse,
  HomeLayoutResponse,
  BranchesResponse,
  CategoriesResponse,
  ReviewCreateBody,
  ReviewsResponse,
  ProductDetailDto,
  ProductsQuery,
  ProductsResponse,
  SearchResponse,
  SuggestResponse,
} from '@contracts/catalog';
import type { WishlistAddRequest, WishlistResponse } from '@contracts/wishlist';
import type { AddressDto, AddressInput, AddressesResponse } from '@contracts/addresses';
import type {
  CancelOrderRequest,
  CreateOrderRequest,
  CreateOrderResponse,
  OrderDto,
  OrderSlipDto,
  OrderSlipsResponse,
  OrdersListResponse,
  QuoteRequest,
  QuoteResponse,
  TrackingResponse,
} from '@contracts/orders';
import type { RegisterDeviceRequest, UnregisterDeviceRequest } from '@contracts/devices';
import type {
  MarkReadRequest,
  NotificationSettingsDto,
  NotificationsResponse,
} from '@contracts/notifications';
import type {
  DrawsResponse,
  MySchemesResponse,
  AgentLookupResponse,
  JoinRequestDto,
  JoinRequestsResponse,
  OpenSchemesResponse,
  StatementResponse,
  WalletResponse,
  WalletOtpResponse,
  WalletTransactionsResponse,
} from '@contracts/smartbuy';
import type {
  AgentDashboardResponse,
  AgentDeliveriesResponse,
  AgentMemberDetailDto,
  MemberBillsResponse,
  MemberCyclesResponse,
  MemberDrawsResponse,
  MemberProfileDto,
  MemberWalletResponse,
  AgentMembersResponse,
  AgentSchemesResponse,
  CommissionResponse,
  DeliveryCompleteRequest,
  DeliveryCompleteResponse,
  DeliveryStatusRequest,
} from '@contracts/agent';
import type {
  CreateVisitRequest,
  CreateVisitResponse,
  SetTargetRequest,
  StaffDashboardResponse,
  StaffDetailResponse,
  StaffTeamResponse,
  TeamVisitDto,
  TeamVisitsResponse,
  VisitReportResponse,
  VisitsTodayResponse,
} from '@contracts/staff';
import type { MyWinnersResponse } from '@contracts/winners';
import type { ReportGroupBy, ReportPreset, StaffReportResponse } from '@contracts/staffReport';
import type { StaffSchemesResponse } from '@contracts/staffSchemes';
import type { StaffCustomerDto } from '@contracts/staffCustomer';
import type { AgentBillDto } from './localTypes';
import type { ProxyOrderRequest, ProxyOrdersResponse, ProxySessionDto, ProxyVerifyRequest } from '@contracts/agent';
import { getClient } from './instance';

/**
 * Typed endpoint functions for /api/app/v1 (v1.0 scope). Components never call axios: they use the
 * TanStack Query hooks in src/features/* which call these.
 */
const c = (): AxiosInstance => getClient();

const get = async <T>(url: string, params?: object): Promise<T> => (await c().get<T>(url, { params })).data;
const post = async <T>(url: string, body?: unknown, headers?: Record<string, string>): Promise<T> =>
  (await c().post<T>(url, body, { headers })).data;

/** multipart upload (NIC photos, bank slips): the RN adapter sets the boundary, uploads get a longer timeout. */
const postForm = async <T>(url: string, form: FormData): Promise<T> =>
  (await c().post<T>(url, form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60_000, transformRequest: (d: unknown) => d })).data;

export const statusApi = {
  status: () => get<StatusResponse>('/status', { platform: 'android', channel: UPDATE_CHANNEL, version: ENV.appVersion }),
  watermark: () => get<WatermarkResponse>('/watermark'),
  company: () => get<CompanyProfileResponse>('/company'),
};

export const authApi = {
  login: (body: LoginRequest) => post<LoginResponse>('/auth/login', body),
  register: (body: RegisterRequest) => post<RegisterResponse>('/auth/register', body),
  refresh: (body: RefreshRequest) => post<RefreshResponse>('/auth/refresh', body),
  logout: (body: LogoutRequest) => post<OkResponse>('/auth/logout', body),
  changePassword: (body: ChangePasswordRequest) => post<ChangePasswordResponse>('/auth/change-password', body),
  emailStart: (body: EmailStartRequest) => post<EmailStartResponse>('/auth/email/start', body),
  emailVerify: (body: EmailVerifyRequest) => post<EmailVerifyResponse>('/auth/email/verify', body),
  forgot: (body: ForgotRequest) => post<ForgotResponse>('/auth/forgot', body),
  forgotReset: (body: ForgotResetRequest) => post<OkResponse>('/auth/forgot/reset', body),
  me: () => get<MeResponse>('/me'),
  updateMe: async (body: UpdateMeRequest) => (await c().patch<MeResponse>('/me', body)).data,
  deleteMe: async (body: DeleteMeRequest) => (await c().delete<OkResponse>('/me', { data: body })).data,
};

export const catalogApi = {
  categories: (updated_since?: string) => get<CategoriesResponse>('/catalog/categories', { updated_since }),
  products: (q: ProductsQuery) => get<ProductsResponse>('/catalog/products', q),
  product: (id: string) => get<ProductDetailDto>(`/catalog/products/${encodeURIComponent(id)}`),
  banners: (lang?: string) => get<BannersResponse>('/catalog/banners', { lang }),
  bannerEvents: (body: BannerEventBody) => post<BannerEventResponse>('/catalog/banners/events', body),
  homeLayout: () => get<HomeLayoutResponse>('/catalog/home-layout'),
  search: (q: string) => get<SearchResponse>('/catalog/search', { q }),
  suggest: (q: string) => get<SuggestResponse>('/catalog/suggest', { q }),
  branchesNearby: (lat?: number, lng?: number) => get<BranchesResponse>('/branches/nearby', { lat, lng }),
  reviews: (id: string, cursor?: string) => get<ReviewsResponse>(`/catalog/products/${encodeURIComponent(id)}/reviews`, { cursor }),
  addReview: (id: string, body: ReviewCreateBody, idempotencyKey?: string) =>
    post<OkResponse>(`/catalog/products/${encodeURIComponent(id)}/reviews`, body, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined),
};

export const wishlistApi = {
  list: () => get<WishlistResponse>('/me/wishlist'),
  add: (body: WishlistAddRequest, idempotencyKey?: string) =>
    post<OkResponse>('/me/wishlist', body, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined),
  remove: async (productId: string) => (await c().delete<OkResponse>(`/me/wishlist/${encodeURIComponent(productId)}`)).data,
};

export const addressApi = {
  list: () => get<AddressesResponse>('/me/addresses'),
  create: (body: AddressInput) => post<AddressDto>('/me/addresses', body),
  update: async (id: string, body: AddressInput) => (await c().put<AddressDto>(`/me/addresses/${id}`, body)).data,
  remove: async (id: string) => (await c().delete<OkResponse>(`/me/addresses/${id}`)).data,
};

export const orderApi = {
  quote: (body: QuoteRequest) => post<QuoteResponse>('/checkout/quote', body),
  create: (body: CreateOrderRequest, idempotencyKey: string) =>
    post<CreateOrderResponse>('/orders', body, { 'Idempotency-Key': idempotencyKey }),
  list: (cursor?: string) => get<OrdersListResponse>('/orders', { cursor }),
  get: (id: string) => get<OrderDto>(`/orders/${encodeURIComponent(id)}`),
  tracking: (id: string) => get<TrackingResponse>(`/orders/${encodeURIComponent(id)}/tracking`),
  cancel: (id: string, body: CancelOrderRequest = {}) => post<OrderDto>(`/orders/${encodeURIComponent(id)}/cancel`, body),
  slips: (id: string) => get<OrderSlipsResponse>(`/orders/${encodeURIComponent(id)}/slip`),
  uploadSlip: (id: string, form: FormData) => postForm<OrderSlipDto>(`/orders/${encodeURIComponent(id)}/slip`, form),
};

export const deviceApi = {
  register: (body: RegisterDeviceRequest) => post<OkResponse>('/me/devices', body),
  unregister: async (body: UnregisterDeviceRequest) => (await c().delete<OkResponse>('/me/devices', { data: body })).data,
};

export const notificationApi = {
  list: (cursor?: string) => get<NotificationsResponse>('/me/notifications', { cursor }),
  markRead: (body: MarkReadRequest) => post<OkResponse>('/me/notifications/read', body),
  settings: () => get<NotificationSettingsDto>('/me/notification-settings'),
  saveSettings: async (body: NotificationSettingsDto) =>
    (await c().put<NotificationSettingsDto>('/me/notification-settings', body)).data,
  /** SMS opt-out: no SMS reminders, winner news or announcements. Delivery codes, bills, order updates and receipts still come. */
  smsOptOut: () => get<{ opted_out: boolean }>('/me/sms-optout'),
  saveSmsOptOut: async (opted_out: boolean) => (await c().put<{ opted_out: boolean }>('/me/sms-optout', { opted_out })).data,
};

/** Smart Buy v1.0: read-only for members; agents (and later customers) submit join requests the branch approves. */
export const smartbuyApi = {
  openSchemes: () => get<OpenSchemesResponse>('/smartbuy/schemes/open'),
  mySchemes: () => get<MySchemesResponse>('/smartbuy/me/schemes'),
  statement: (schemeId: string) => get<StatementResponse>(`/smartbuy/me/schemes/${encodeURIComponent(schemeId)}/statement`),
  draws: (schemeId: string) => get<DrawsResponse>(`/smartbuy/me/schemes/${encodeURIComponent(schemeId)}/draws`),
  winners: () => get<MyWinnersResponse>('/smartbuy/me/winners'),
  wallet: () => get<WalletResponse>('/wallet'),
  // v1.1 B: texts a 6-digit code to the customer's own mobile; it must come back as `wallet_otp` on the order that spends the wallet
  walletSpendOtp: () => post<WalletOtpResponse>('/wallet/spend-otp', {}),
  walletTransactions: () => get<WalletTransactionsResponse>('/wallet/transactions'),
  joinRequests: (cursor?: string) => get<JoinRequestsResponse>('/smartbuy/join-requests', { cursor }),
  agentLookup: (code: string) => get<AgentLookupResponse>('/smartbuy/agents/lookup', { code }),
  submitJoin: (form: FormData) => postForm<JoinRequestDto>('/smartbuy/join-requests', form),
};

/** Sales force v1.0. The server resolves the caller's scope; ids outside it answer 404. */
export const cashApi = {
  // v1.2 cash handover: the agent's position + history, the "Handover" request, one handover with its voucher
  get: () => get<AgentCashResponse>('/agent/cash'),
  request: (body: HandoverRequest) => post<HandoverDetailDto>('/agent/cash/handovers', body),
  detail: (id: string) => get<HandoverDetailDto>(`/agent/cash/handovers/${encodeURIComponent(id)}`),
  // the manager's side
  list: (status?: string) => get<HandoverListResponse>('/staff/handovers', { status }),
  managerDetail: (id: string) => get<HandoverDetailDto>(`/staff/handovers/${encodeURIComponent(id)}`),
  decide: (id: string, body: HandoverDecisionRequest) => post<HandoverDetailDto>(`/staff/handovers/${encodeURIComponent(id)}/decision`, body),
};

export const staffApi = {
  dashboard: (period?: string) => get<StaffDashboardResponse>('/staff/me/dashboard', { period }),
  team: (period?: string) => get<StaffTeamResponse>('/staff/team', { period }),
  setTarget: (staffId: string, body: SetTargetRequest) => post<{ ok: true; id: string }>(`/staff/${encodeURIComponent(staffId)}/targets`, body),
  visitsToday: () => get<VisitsTodayResponse>('/visits/today'),
  createVisit: (body: CreateVisitRequest) => post<CreateVisitResponse>('/visits', body, { 'Idempotency-Key': body.client_event_id }),
  teamVisits: (range: ReportPreset, staffId?: string) => get<TeamVisitsResponse>('/staff/visits', { range, ...(staffId ? { staff_id: staffId } : {}) }),
  visitReport: (period?: string) => get<VisitReportResponse>('/visits/report', { period }),
  customer: (id: string) => get<StaffCustomerDto>(`/staff/customers/${encodeURIComponent(id)}`),
  visit: (id: string) => get<TeamVisitDto>(`/staff/visits/${encodeURIComponent(id)}`),
  detail: (staffId: string, period?: string) => get<StaffDetailResponse>(`/staff/${encodeURIComponent(staffId)}/detail`, { period }),
  report: (range: ReportPreset, groupBy: ReportGroupBy) => get<StaffReportResponse>('/staff/report', { range, group_by: groupBy }),
  registrations: (range: ReportPreset) => get<StaffRegistrationsResponse>('/staff/registrations', { range }),
  schemes: () => get<StaffSchemesResponse>('/staff/schemes'),
};

/** Smart Buy cash collection. The server re-validates scope, the due and the receipt number; a replay with the same client_event_id returns the stored row. */
export const collectionsApi = {
  create: (body: CreateCollectionRequest) => post<CreateCollectionResponse>('/agent/collections', body, { 'Idempotency-Key': body.client_event_id }),
  today: () => get<CollectionsTodayResponse>('/agent/collections/today'),
  receipt: (id: string) => get<ReceiptDto>(`/agent/collections/${encodeURIComponent(id)}/receipt`),
};

export const agentApi = {
  // M7: register a Smart Buy customer in the field and take the membership fee (one call; idempotent on client_event_id)
  registerCheck: (body: Omit<RegisterMemberRequest, 'payment_collected'>) => post<RegistrationBillPreview>('/agent/registrations/check', body),
  registerMember: (body: RegisterMemberRequest) => post<RegisterMemberResponse>('/agent/registrations', body),
  // v1.2: "Add member" (multipart: details + optional NIC photos; no money) and the separate first-payment bill
  addMember: (form: FormData) => postForm<RegisterMemberResponse>('/agent/registrations/add', form),
  firstPayment: (memberId: string, body: FirstPaymentRequest) => post<FirstPaymentResponse>(`/agent/members/${encodeURIComponent(memberId)}/first-payment`, body),
  registrationReceipt: (id: string) => get<RegistrationReceipt>(`/agent/registrations/${encodeURIComponent(id)}/receipt`),
  dashboard: () => get<AgentDashboardResponse>('/agent/dashboard'),
  schemes: () => get<AgentSchemesResponse>('/agent/schemes'),
  // v1.5: place a customer added before schemes were mandatory into a scheme (same checks and commission as a normal add)
  assignScheme: (body: { client_event_id: string; customer_id: string; scheme_id: string }) => post<RegisterMemberResponse>('/agent/members/assign-scheme', body),
  members: (cursor?: string) => get<AgentMembersResponse>('/agent/members', { cursor }),
  member: (id: string) => get<AgentMemberDetailDto>(`/agent/members/${encodeURIComponent(id)}`),
  memberProfile: (id: string) => get<MemberProfileDto>(`/agent/members/${encodeURIComponent(id)}/profile`),
  memberCycles: (id: string) => get<MemberCyclesResponse>(`/agent/members/${encodeURIComponent(id)}/cycles`),
  memberWallet: (id: string) => get<MemberWalletResponse>(`/agent/members/${encodeURIComponent(id)}/wallet`),
  memberBills: (id: string, cursor?: string) => get<MemberBillsResponse>(`/agent/members/${encodeURIComponent(id)}/bills`, { cursor }),
  memberDraws: (id: string) => get<MemberDrawsResponse>(`/agent/members/${encodeURIComponent(id)}/draws`),
  // Buy for customer (v1.1 M6): verify NIC + mobile, then quote / order inside the returned session.
  proxyStart: (memberId: string, body: ProxyVerifyRequest) => post<ProxySessionDto>(`/agent/members/${encodeURIComponent(memberId)}/proxy-session`, body),
  proxyQuote: (sessionId: string, body: QuoteRequest) => post<QuoteResponse>(`/agent/proxy/${encodeURIComponent(sessionId)}/quote`, body),
  proxyOrder: (sessionId: string, body: ProxyOrderRequest, idempotencyKey: string) =>
    post<CreateOrderResponse>(`/agent/proxy/${encodeURIComponent(sessionId)}/orders`, body, { 'Idempotency-Key': idempotencyKey }),
  proxyWalletOtp: (sessionId: string) => post<WalletOtpResponse>(`/agent/proxy/${encodeURIComponent(sessionId)}/wallet-otp`, {}),
  proxyEnd: async (sessionId: string) => { await c().delete(`/agent/proxy/${encodeURIComponent(sessionId)}`); },
  memberProxyOrders: (memberId: string) => get<ProxyOrdersResponse>(`/agent/members/${encodeURIComponent(memberId)}/proxy-orders`),
  commission: (month?: string) => get<CommissionResponse>('/agent/commission', { month }),
  deliveries: () => get<AgentDeliveriesResponse>('/agent/deliveries'),
  deliveryStatus: (id: string, body: DeliveryStatusRequest) =>
    post<OkResponse>(`/agent/deliveries/${encodeURIComponent(id)}/status`, body),
  deliveryComplete: (id: string, body: DeliveryCompleteRequest) =>
    post<DeliveryCompleteResponse>(`/agent/deliveries/${encodeURIComponent(id)}/complete`, body, {
      'Idempotency-Key': body.event_id,
    }),
  bill: (id: string) => get<AgentBillDto>(`/agent/deliveries/${encodeURIComponent(id)}/bill`),
};
