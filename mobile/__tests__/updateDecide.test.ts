import { decideUpdate } from '../src/features/updates/decide';
import { playStoreUrls } from '../src/features/updates/playUpdate';

describe('update decision (driven by the POS "App Versions" min / latest / critical settings)', () => {
  it('does nothing before the status loaded, or when up to date', () => {
    expect(decideUpdate(undefined, '1.1.0')).toEqual({ required: false, available: false });
    expect(decideUpdate({ min_app_version: '1.0.0', latest_version: '1.1.0' }, '1.1.0')).toEqual({ required: false, available: false });
  });
  it('soft prompt: a newer latest version that is not critical', () => {
    expect(decideUpdate({ min_app_version: '1.0.0', latest_version: '1.2.0', latest_version_critical: false }, '1.1.0')).toEqual({ required: false, available: true });
  });
  it('forced: installed is below the minimum version', () => {
    expect(decideUpdate({ min_app_version: '1.2.0', latest_version: '1.2.0' }, '1.1.0')).toEqual({ required: true, available: true });
  });
  it('forced: a newer version the POS marked critical (mandatory)', () => {
    expect(decideUpdate({ min_app_version: '1.0.0', latest_version: '1.2.0', latest_version_critical: true }, '1.1.0')).toEqual({ required: true, available: true });
  });
  it('a critical flag on the version the person already has blocks nobody', () => {
    expect(decideUpdate({ min_app_version: '1.0.0', latest_version: '1.1.0', latest_version_critical: true }, '1.1.0')).toEqual({ required: false, available: false });
  });
  it("the server's own verdict wins over a local comparison", () => {
    expect(decideUpdate({ min_app_version: '9.9.9', latest_version: '9.9.9', update_required: false, update_available: false }, '1.1.0')).toEqual({ required: false, available: false });
    expect(decideUpdate({ update_required: true, update_available: true }, '1.1.0')).toEqual({ required: true, available: true });
  });
  it('opens the Play Store page of this app', () => {
    const u = playStoreUrls('nfgroups.naturefarming.app');
    expect(u.app).toBe('market://details?id=nfgroups.naturefarming.app');
    expect(u.web).toBe('https://play.google.com/store/apps/details?id=nfgroups.naturefarming.app');
  });
});
