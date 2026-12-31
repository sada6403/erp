import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { locate, type Fix } from './location';
import type { CreateVisitRequest, SetTargetRequest, StaffLevel } from '@contracts/staff';
import type { ReportGroupBy, ReportPreset } from '@contracts/staffReport';
import { staffApi } from '@/api/endpoints';
import { toAppError } from '@/api/client';
import { qk } from '@/query/keys';
import { selectHasRole, useSessionStore } from '@/store/sessionStore';
import { selectIsOffline, useUiStore } from '@/store/uiStore';
import { useOutboxStore, uuid } from '@/store/outboxStore';

/**
 * The sales-force scope is decided by the server (staff_assignments). An agent who is not on the hierarchy gets 403, which means
 * "no Team area": the app hides it and never retries.
 */
export function useStaffDashboard(period?: string) {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({
    queryKey: period ? [...qk.agent.staffDashboard, period] : qk.agent.staffDashboard,
    queryFn: () => staffApi.dashboard(period),
    enabled,
    retry: (count, err) => toAppError(err).status !== 403 && count < 1,
    staleTime: 60_000,
  });
}

/** True once the server confirmed the caller is on the sales hierarchy. */
export function useIsStaff(): boolean {
  return !!useStaffDashboard().data;
}

/** Management levels (everyone above a field officer) get the management layout; a field officer keeps the agent tabs. */
export function isManagerLevel(level: StaffLevel | undefined): boolean {
  return !!level && level !== 'field_officer';
}
export function useIsManager(): boolean {
  return isManagerLevel(useStaffDashboard().data?.level);
}

/** One person inside my scope: own sales, collections and visits (the server answers 404 for anyone outside it). */
export function useStaffDetail(staffId: string, period: string) {
  return useQuery({
    queryKey: qk.agent.staffDetail(staffId, period),
    queryFn: () => staffApi.detail(staffId, period),
    enabled: !!staffId,
    retry: (count, err) => toAppError(err).status !== 404 && count < 1,
  });
}

/** One customer inside my scope (never the NIC); the server answers 404 for anyone outside my team. */
export function useStaffCustomer(id: string) {
  return useQuery({
    queryKey: qk.agent.staffCustomer(id),
    queryFn: () => staffApi.customer(id),
    enabled: !!id,
    retry: (count, err) => toAppError(err).status !== 404 && count < 1,
  });
}

/** One field visit / follow-up reminder of my team. */
export function useStaffVisit(id: string) {
  return useQuery({
    queryKey: qk.agent.staffVisit(id),
    queryFn: () => staffApi.visit(id),
    enabled: !!id,
    retry: (count, err) => toAppError(err).status !== 404 && count < 1,
  });
}

/** Staff & sales report for my scope (the server decides who is in it: office staff everyone, a manager their team). */
export function useStaffReport(range: ReportPreset, groupBy: ReportGroupBy) {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({
    queryKey: qk.agent.staffReport(range, groupBy),
    queryFn: () => staffApi.report(range, groupBy),
    enabled,
    retry: (count, err) => toAppError(err).status !== 403 && count < 1,
    staleTime: 60_000,
  });
}

/** Smart Buy customers my team registered (fee + meeting notes), for the same range as the report; the server sends only my scope. */
export function useStaffRegistrations(range: ReportPreset) {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({
    queryKey: qk.agent.staffRegistrations(range),
    queryFn: () => staffApi.registrations(range),
    enabled,
    retry: (count, err) => toAppError(err).status !== 403 && count < 1,
    staleTime: 60_000,
  });
}

/** v1.5: scheme details for managers (open schemes + the assigned schemes that have an agent inside my own scope). */
export function useStaffSchemes() {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.staffSchemes, queryFn: () => staffApi.schemes(), enabled, retry: (count, err) => toAppError(err).status !== 403 && count < 1, staleTime: 60_000 });
}

export function useTeam(period: string) {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.team(period), queryFn: () => staffApi.team(period), enabled });
}

export function useVisitReport(period: string, enabled = true) {
  return useQuery({ queryKey: qk.agent.visitReport(period), queryFn: () => staffApi.visitReport(period), enabled });
}

export function useSetTarget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ staffId, body }: { staffId: string; body: SetTargetRequest }) => staffApi.setTarget(staffId, body),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: [...qk.agent.all, 'staff'] }); },
  });
}

export function useVisitsToday() {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.visitsToday, queryFn: staffApi.visitsToday, enabled });
}

/** Position for a visit when none was captured on the form: a quick attempt (recent fix, else a short wait). null flags the visit as having no GPS. */
export async function currentPosition(timeoutMs = 8000): Promise<Fix | null> {
  const r = await locate(timeoutMs);
  return r.ok ? r.fix : null;
}

export type VisitDraft = Omit<CreateVisitRequest, 'client_event_id' | 'visited_at' | 'lat' | 'lng' | 'accuracy_m'>;

/**
 * Save a visit. Works offline: the visit is queued with its own event id (same rule as deliveries) and the server answers a
 * replay with the stored row, so a dropped connection never makes a duplicate.
 */
export function useLogVisit() {
  const qc = useQueryClient();
  return async (draft: VisitDraft, captured?: Fix | null): Promise<{ result: 'sent' | 'queued'; gps: boolean }> => {
    const pos = captured ?? (await currentPosition());
    const body: Omit<CreateVisitRequest, 'client_event_id'> = { ...draft, visited_at: new Date().toISOString(), ...(pos ? { lat: pos.lat, lng: pos.lng, ...(pos.accuracy != null ? { accuracy_m: pos.accuracy } : {}) } : {}) };
    const eventId = uuid();
    const queue = () => { useOutboxStore.getState().enqueue({ type: 'visit', payload: body }, eventId); return { result: 'queued' as const, gps: !!pos }; };
    if (selectIsOffline(useUiStore.getState())) return queue();
    try {
      await staffApi.createVisit({ ...body, client_event_id: eventId });
      void qc.invalidateQueries({ queryKey: [...qk.agent.all, 'visits'] });
      return { result: 'sent', gps: !!pos };
    } catch (e) {
      if (toAppError(e).isUnreachable) return queue();
      throw e;
    }
  };
}

/** Visits of everyone below me (manager app). `staffId` narrows to one person; the server returns nothing for someone outside my team. */
export function useTeamVisits(range: ReportPreset, staffId = '') {
  const enabled = useSessionStore(selectHasRole('agent'));
  return useQuery({ queryKey: qk.agent.teamVisits(range, staffId), queryFn: () => staffApi.teamVisits(range, staffId || undefined), enabled, refetchInterval: 60_000 });
}

export const LEVEL_KEY: Record<StaffLevel, string> = {
  director: 'sf.level.director', agm: 'sf.level.agm', manager: 'sf.level.manager', zonal_manager: 'sf.level.zonal_manager',
  regional_manager: 'sf.level.regional_manager', branch_manager: 'sf.level.branch_manager', field_officer: 'sf.level.field_officer',
};
