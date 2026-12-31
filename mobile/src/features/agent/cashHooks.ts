import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HandoverDecisionRequest } from '@contracts/cash';
import { cashApi } from '@/api/endpoints';
import { toAppError } from '@/api/client';
import { qk } from '@/query/keys';
import { selectHasRole, useSessionStore } from '@/store/sessionStore';

/** The agent's cash: collected / awaiting the manager / to hand over, plus the handover history. Polls while a request waits for the manager. */
export function useAgentCash() {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({
    queryKey: qk.agent.cash,
    queryFn: () => cashApi.get(),
    enabled,
    refetchInterval: (q) => (q.state.data?.position.pending_handover_id ? 10_000 : false),
    retry: (count, err) => toAppError(err).status !== 403 && count < 1,
  });
}

export function useRequestHandover() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (clientEventId: string) => cashApi.request({ client_event_id: clientEventId }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.agent.cash }); void qc.invalidateQueries({ queryKey: qk.agent.collectionsToday }); },
  });
}

export function useHandoverDetail(id: string | null) {
  return useQuery({ queryKey: qk.agent.handover(id ?? ''), queryFn: () => cashApi.detail(id as string), enabled: !!id });
}

// ── manager ──
export function useManagerHandovers(status = 'all') {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.handovers(status), queryFn: () => cashApi.list(status === 'all' ? undefined : status), enabled, refetchInterval: 30_000 });
}
export function useManagerHandover(id: string) {
  return useQuery({ queryKey: qk.agent.managerHandover(id), queryFn: () => cashApi.managerDetail(id), enabled: !!id });
}
export function useDecideHandover(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: HandoverDecisionRequest) => cashApi.decide(id, body),
    onSuccess: (data) => {
      qc.setQueryData(qk.agent.managerHandover(id), data);
      void qc.invalidateQueries({ queryKey: ['agent', 'staff', 'handovers'] });
    },
  });
}
