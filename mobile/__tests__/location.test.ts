// The visit location: say WHY it failed (denied / blocked / switched off / no fix), use a recent position when a fresh fix is slow, never throw.
const mockLoc = {
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  reverseGeocodeAsync: jest.fn(),
  Accuracy: { High: 4 },
};
jest.mock('expo-location', () => mockLoc);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { addressOf, locate } = require('@/features/staff/location') as typeof import('@/features/staff/location');

const pos = (lat: number, lng: number, accuracy: number) => ({ coords: { latitude: lat, longitude: lng, accuracy } });
beforeEach(() => {
  Object.values(mockLoc).forEach((f) => typeof f === 'function' && (f as jest.Mock).mockReset());
  mockLoc.getForegroundPermissionsAsync.mockResolvedValue({ status: 'granted', canAskAgain: true });
  mockLoc.hasServicesEnabledAsync.mockResolvedValue(true);
  mockLoc.getLastKnownPositionAsync.mockResolvedValue(null);
});

describe('locate', () => {
  it('returns a fresh fix with its accuracy', async () => {
    mockLoc.getCurrentPositionAsync.mockResolvedValue(pos(7.29, 80.63, 12.46));
    expect(await locate(500)).toEqual({ ok: true, fresh: true, fix: { lat: 7.29, lng: 80.63, accuracy: 12.5 } });
  });
  it('asks for permission and reports denied / blocked', async () => {
    mockLoc.getForegroundPermissionsAsync.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    mockLoc.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: true });
    expect(await locate(100)).toEqual({ ok: false, reason: 'denied' });
    mockLoc.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: false });
    expect(await locate(100)).toEqual({ ok: false, reason: 'blocked' });
  });
  it('says when the phone location switch is off', async () => {
    mockLoc.hasServicesEnabledAsync.mockResolvedValue(false);
    expect(await locate(100)).toEqual({ ok: false, reason: 'off' });
  });
  it('falls back to a recent position when the fresh fix is too slow', async () => {
    mockLoc.getLastKnownPositionAsync.mockResolvedValue(pos(6.9, 79.8, 40));
    mockLoc.getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));
    expect(await locate(50)).toEqual({ ok: true, fresh: false, fix: { lat: 6.9, lng: 79.8, accuracy: 40 } });
  });
  it('reports a timeout when there is nothing at all, and never throws', async () => {
    mockLoc.getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));
    expect(await locate(50)).toEqual({ ok: false, reason: 'timeout' });
    mockLoc.getForegroundPermissionsAsync.mockRejectedValue(new Error('boom'));
    expect(await locate(50)).toEqual({ ok: false, reason: 'error' });
  });
});

describe('addressOf', () => {
  it('builds a short readable address and returns empty when the lookup fails', async () => {
    mockLoc.reverseGeocodeAsync.mockResolvedValue([{ streetNumber: '12', street: 'Temple Road', district: 'Kandy', city: 'Kandy', region: 'Central' }]);
    expect(await addressOf({ lat: 1, lng: 2, accuracy: 5 })).toBe('12 Temple Road, Kandy, Central');
    mockLoc.reverseGeocodeAsync.mockRejectedValue(new Error('no geocoder'));
    expect(await addressOf({ lat: 1, lng: 2, accuracy: 5 })).toBe('');
  });
});
