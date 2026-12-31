import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentDeliveriesResponse, AgentDeliveryDto, ProxyOrderRequest, ProxyVerifyRequest } from '@contracts/agent';
import type { QuoteRequest } from '@contracts/orders';
import type { FirstPaymentRequest } from '@contracts/memberRegistration';
import { agentApi } from '@/api/endpoints';
import type { DeliveryOfflineOtp } from '@/api/localTypes';
import type { AgentExtras, CommissionView, MemberView } from './types';
import { qk } from '@/query/keys';
import { selectHasRole, useSessionStore } from '@/store/sessionStore';
import { selectIsOffline, useUiStore } from '@/store/uiStore';
import { useOutboxStore, uuid } from '@/store/outboxStore';
import { verifyDeliveryOtp } from '@/lib/sha256';

export type DeliveryItem = AgentDeliveryDto & DeliveryOfflineOtp;

export function useAgentDashboard() {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({
    queryKey: qk.agent.dashboard,
    queryFn: async () => (await agentApi.dashboard()) as Awaited<ReturnType<typeof agentApi.dashboard>> & { extras?: AgentExtras },
    enabled,
  });
}

export function useDeliveries() {
  const enabled = useSessionStore(selectHasRole('agent'));
  const q = useQuery({ queryKey: qk.agent.deliveries, queryFn: agentApi.deliveries, enabled });
  const items = useMemo(() => (q.data?.items ?? []) as DeliveryItem[], [q.data]);
  return { ...q, items };
}

export const isDelivered = (d: Pick<AgentDeliveryDto, 'status'>) => d.status === 'delivered';

/** Cash still to collect on open COD deliveries. */
export function codToCollect(items: AgentDeliveryDto[]): number {
  return items.filter((d) => !isDelivered(d) && d.collect_cash).reduce((s, d) => s + d.amount_due, 0);
}

/** One member's read-only profile pieces. Each is its own query so a slow or failed section does not block the page. */
export function useMemberProfile(id: string | undefined) {
  const enabled = useSessionStore(selectHasRole('agent')) && !!id;
  return useQuery({ queryKey: qk.agent.memberProfile(id ?? ''), queryFn: () => agentApi.memberProfile(id as string), enabled });
}
export function useMemberCycles(id: string | undefined) {
  const enabled = useSessionStore(selectHasRole('agent')) && !!id;
  return useQuery({ queryKey: qk.agent.memberCycles(id ?? ''), queryFn: () => agentApi.memberCycles(id as string), enabled });
}
export function useMemberWallet(id: string | undefined) {
  const enabled = useSessionStore(selectHasRole('agent')) && !!id;
  return useQuery({ queryKey: qk.agent.memberWallet(id ?? ''), queryFn: () => agentApi.memberWallet(id as string), enabled });
}
export function useMemberBills(id: string | undefined, on = true) {
  const enabled = useSessionStore(selectHasRole('agent')) && !!id && on;
  return useQuery({ queryKey: qk.agent.memberBills(id ?? ''), queryFn: () => agentApi.memberBills(id as string), enabled });
}
export function useMemberDraws(id: string | undefined) {
  const enabled = useSessionStore(selectHasRole('agent')) && !!id;
  return useQuery({ queryKey: qk.agent.memberDraws(id ?? ''), queryFn: () => agentApi.memberDraws(id as string), enabled });
}

/** v1.2 "Add member": creates the customer, member and login at once (no payment, no approval). The same client_event_id on a retry never adds twice. */
export function useAddMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (form: FormData) => agentApi.addMember(form),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.agent.members }); void qc.invalidateQueries({ queryKey: qk.agent.dashboard });
      void qc.invalidateQueries({ queryKey: qk.agent.schemes }); void qc.invalidateQueries({ queryKey: ['agent', 'commission'] }); // seats and commission just changed
    },
  });
}

/** v1.2: the first payment bill of a member added without paying (separate, later action; texts the customer the receipt). */
export function useFirstPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { memberId: string; body: FirstPaymentRequest }) => agentApi.firstPayment(v.memberId, v.body),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.agent.members }); void qc.invalidateQueries({ queryKey: qk.agent.dashboard }); },
  });
}

/** v1.5: the schemes THIS agent may add customers to (open to all + assigned to them) with the seats still free and their commission per customer. */
export function useAgentSchemes() {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.schemes, queryFn: () => agentApi.schemes(), enabled });
}

/** v1.5: place a customer added before schemes were mandatory into a scheme. The same client_event_id on a retry never adds twice. */
export function useAssignScheme() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { client_event_id: string; customer_id: string; scheme_id: string }) => agentApi.assignScheme(v),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.agent.members }); void qc.invalidateQueries({ queryKey: qk.agent.schemes });
      void qc.invalidateQueries({ queryKey: qk.agent.dashboard }); void qc.invalidateQueries({ queryKey: ['agent', 'commission'] });
    },
  });
}

export function useAgentMembers() {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.members, queryFn: async () => (await agentApi.members()) as Omit<Awaited<ReturnType<typeof agentApi.members>>, 'items'> & { items: MemberView[] }, enabled });
}

export function useCommission(month: string) {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.commission(month), queryFn: async () => (await agentApi.commission(month)) as unknown as CommissionView, enabled });
}

export function useBill(id: string) {
  return useQuery({ queryKey: qk.agent.bill(id), queryFn: () => agentApi.bill(id) });
}

export type CompleteResult = 'ok' | 'queued' | 'wrong_otp';

/**
 * Complete a delivery. If the delivery carries delivery_otp_hash the OTP is checked locally first, so a
 * wrong code is rejected offline. Offline completions go to the outbox (event id = idempotency key);
 * the server re-verifies on upload.
 */
export function useCompleteDelivery() {
  const qc = useQueryClient();
  const offline = useUiStore(selectIsOffline);
  return useMutation({
    mutationFn: async ({ delivery, otp, note }: { delivery: DeliveryItem; otp: string; note?: string }): Promise<CompleteResult> => {
      if (delivery.delivery_otp_hash && !verifyDeliveryOtp(otp, delivery.delivery_otp_hash)) return 'wrong_otp';
      const eventId = uuid();
      const applyLocal = () =>
        qc.setQueryData<AgentDeliveriesResponse>(qk.agent.deliveries, (old) =>
          old ? { items: old.items.map((d) => (d.id === delivery.id ? { ...d, status: 'delivered' as const } : d)) } : old,
        );
      if (offline) {
        if (!delivery.delivery_otp_hash) {
          // Cannot verify offline without the hash: still queue; the server decides.
        }
        useOutboxStore.getState().enqueue({ type: 'delivery_complete', payload: { deliveryId: delivery.id, otp, note } }, eventId);
        applyLocal();
        return 'queued';
      }
      await agentApi.deliveryComplete(delivery.id, { otp, event_id: eventId, note });
      applyLocal();
      qc.invalidateQueries({ queryKey: qk.agent.dashboard });
      return 'ok';
    },
  });
}

// -- Buy for customer (v1.1 M6) ---------------------------------------------------
export function useProxyStart() {
  return useMutation({ mutationFn: ({ memberId, body }: { memberId: string; body: ProxyVerifyRequest }) => agentApi.proxyStart(memberId, body) });
}

/** Server quote for the customer being bought for (their wallet, the shop's prices). Never persisted. */
export function useProxyQuote(sessionId: string | undefined, req: QuoteRequest | null, hash: string) {
  const offline = useUiStore(selectIsOffline);
  return useQuery({
    queryKey: ['proxy-quote', sessionId ?? '', hash],
    queryFn: () => agentApi.proxyQuote(sessionId as string, req as QuoteRequest),
    enabled: !!sessionId && !!req && req.items.length > 0 && !offline,
    networkMode: 'online',
    gcTime: 0,
    staleTime: 15_000,
  });
}

export function useProxyOrder(memberId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, body, key }: { sessionId: string; body: ProxyOrderRequest; key: string }) => agentApi.proxyOrder(sessionId, body, key),
    onSuccess: () => { if (memberId) void qc.invalidateQueries({ queryKey: qk.agent.memberProxyOrders(memberId) }); },
  });
}

export function useMemberProxyOrders(id: string | undefined) {
  const enabled = useSessionStore(selectHasRole('agent')) && !!id;
  return useQuery({ queryKey: qk.agent.memberProxyOrders(id ?? ''), queryFn: () => agentApi.memberProxyOrders(id as string), enabled });
}
