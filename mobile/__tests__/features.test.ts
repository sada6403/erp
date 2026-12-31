// P6b: the app hides only what the server switched off; unknown means everything shows.
import { hasFeature } from '../src/lib/features';
import { NAV_ITEMS } from '../src/components/Shell';
import { useSessionStore } from '../src/store/sessionStore';

describe('feature switches in the app', () => {
  it('unknown (older server / not loaded) shows everything', () => {
    expect(hasFeature(null, 'commission')).toBe(true);
    expect(hasFeature(undefined, 'visits')).toBe(true);
  });
  it('an item without a feature is always shown; a listed feature shows; a missing one hides', () => {
    expect(hasFeature(['visits'], undefined)).toBe(true);
    expect(hasFeature(['visits', 'deliveries'], 'visits')).toBe(true);
    expect(hasFeature(['deliveries'], 'visits')).toBe(false);
  });
  it('the tabs behind switches are tagged, so the tab bar can hide them', () => {
    const tagged = (role: keyof typeof NAV_ITEMS) => NAV_ITEMS[role].filter((i) => i.feature).map((i) => `${i.key}:${i.feature}`);
    expect(tagged('agent')).toEqual(['deliveries:deliveries', 'visits:visits', 'team:team_view', 'earnings:commission']);
    expect(tagged('manager')).toEqual(['team:team_view', 'activity:team_view', 'schemes:team_view', 'cash:team_view']);
    expect(tagged('smartbuy')).toEqual(['spend:wallet_spend']);
    expect(NAV_ITEMS.agent.every((i) => hasFeature(null, i.feature))).toBe(true); // nothing hidden by default
  });
  it('the session keeps the list from /me and forgets it on logout / new login', () => {
    useSessionStore.getState().setFeatures(['deliveries']);
    expect(useSessionStore.getState().features).toEqual(['deliveries']);
    useSessionStore.getState().clear();
    expect(useSessionStore.getState().features).toBeNull();
  });
});
