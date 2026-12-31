import type { AgentSchemeDto } from '@contracts/agent';
import type { StaffSchemeDto } from '@contracts/staffSchemes';

type SeatInfo = Pick<AgentSchemeDto | StaffSchemeDto, 'capacity' | 'joined' | 'slots_remaining'>;

/** 0..100: how much of the scheme is taken (for the progress bar). */
export function filledPct(s: SeatInfo): number {
  return s.capacity > 0 ? Math.min(100, Math.round((s.joined / s.capacity) * 100)) : 0;
}

/** "need N more members": how many customers the scheme still needs to be full. Never negative. */
export function slotsLeft(s: SeatInfo): number {
  return Math.max(0, s.slots_remaining);
}

/** The scheme can take another customer from this agent. */
export function canPick(s: AgentSchemeDto): boolean {
  return s.can_add && s.slots_remaining > 0;
}
