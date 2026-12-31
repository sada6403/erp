// v1.5: the seat numbers and "can this scheme take another customer" rule shown on the scheme cards and the add-member picker.
import { canPick, filledPct, slotsLeft } from '@/features/agent/schemeText';
import type { AgentSchemeDto } from '@contracts/agent';

const base = { id: 's', scheme_number: null, name: 'S', member_count: 0, status: 'active', next_draw_date: null, assignment_type: 'open', contribution_amount: 2000, frequency: 'monthly', cycle_count: 12,
  chit_value: 24000, capacity: 50, joined: 10, slots_remaining: 40, commission_pct: 5, commission_per_member: 1200, can_add: true, closed_reason: null } as AgentSchemeDto;

describe('scheme seats', () => {
  it('shows how full the scheme is and how many seats are left', () => {
    expect(filledPct(base)).toBe(20);
    expect(slotsLeft(base)).toBe(40);
    expect(filledPct({ ...base, capacity: 0, joined: 0, slots_remaining: 0 })).toBe(0);
    expect(filledPct({ ...base, joined: 60 })).toBe(100); // never above 100
    expect(slotsLeft({ ...base, slots_remaining: -3 })).toBe(0);
  });
  it('a scheme can be picked only while it has a free seat and its registration is open', () => {
    expect(canPick(base)).toBe(true);
    expect(canPick({ ...base, slots_remaining: 0 })).toBe(false);
    expect(canPick({ ...base, can_add: false, closed_reason: 'Registration for this scheme closed on 2026-01-01' })).toBe(false);
  });
});
