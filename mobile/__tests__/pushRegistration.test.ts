import * as Notifications from 'expo-notifications';
import {
  clearStoredPushToken, getStoredPushToken, pauseRegistration, registerDevice, REGISTRATION_REFRESH_MS, resumeRegistration,
} from '../src/features/push/push';
import { initSession, logout, viaPushExplainer } from '../src/features/auth/session';
import { useSessionStore } from '../src/store/sessionStore';
import { secureTokenStore } from '../src/api/tokenStore';

const mockRegister = jest.fn(async (..._a: unknown[]) => ({ ok: true }));
const mockUnregister = jest.fn(async (..._a: unknown[]) => ({ ok: true }));
const mockLogout = jest.fn(async (..._a: unknown[]) => ({ ok: true }));
let mockExpired: (reason?: string, refreshToken?: string) => void;

jest.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
}));
jest.mock('expo-device', () => ({ isDevice: true, modelName: 'Test phone' }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.1.0', extra: { eas: { projectId: 'project-1' } } } } }));
jest.mock('../src/api/endpoints', () => ({
  deviceApi: { register: (...a: unknown[]) => mockRegister(...a), unregister: (...a: unknown[]) => mockUnregister(...a) },
  authApi: { logout: (...a: unknown[]) => mockLogout(...a) },
}));
jest.mock('../src/api/instance', () => ({ setDeviceIdProvider: jest.fn(), setSessionExpiredHandler: (fn: typeof mockExpired) => (mockExpired = fn) }));
jest.mock('../src/query/queryClient', () => ({ clearUserCache: jest.fn(), queryClient: { invalidateQueries: jest.fn() } }));
jest.mock('../src/features/common/outbox', () => ({ flushOutbox: jest.fn(async () => undefined) }));
jest.mock('../src/i18n', () => ({ __esModule: true, default: { t: (k: string) => k } }));

const permission = Notifications.getPermissionsAsync as jest.Mock;
const expoToken = Notifications.getExpoPushTokenAsync as jest.Mock;
const user = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, name: id, phone: null, email: null, email_verified: false, roles: ['customer'], member_no: null, agent_code: null, language: 'en', must_change_password: false, phone_verified: true, ...over }) as never;
const signIn = (id: string, over: Record<string, unknown> = {}) => useSessionStore.getState().setUser(user(id, over));

beforeAll(() => initSession());
beforeEach(async () => {
  jest.clearAllMocks();
  resumeRegistration();
  clearStoredPushToken();
  useSessionStore.getState().clear();
  useSessionStore.getState().setPushExplained(false);
  await secureTokenStore.clear();
  permission.mockResolvedValue({ granted: true, canAskAgain: true });
  expoToken.mockResolvedValue({ data: 'ExponentPushToken[a]' });
  mockRegister.mockImplementation(async () => ({ ok: true }));
});

describe('push registration', () => {
  it('registers the signed-in phone once, then leaves it alone', async () => {
    signIn('u1');
    await registerDevice();
    await registerDevice();
    expect(mockRegister).toHaveBeenCalledTimes(1);
    expect(mockRegister).toHaveBeenCalledWith({ expo_push_token: 'ExponentPushToken[a]', platform: 'android', app_version: expect.any(String), device_label: 'Test phone' });
    expect(expoToken).toHaveBeenCalledTimes(1);
    expect(getStoredPushToken()).toBe('ExponentPushToken[a]');
  });

  it('waits for a sign-in, a changed temporary password and the permission', async () => {
    await registerDevice();
    signIn('u1', { must_change_password: true });
    await registerDevice();
    signIn('u1');
    permission.mockResolvedValueOnce({ granted: false, canAskAgain: true });
    await registerDevice();
    expect(mockRegister).not.toHaveBeenCalled();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    await registerDevice(); // permission switched on later, in the phone settings
    expect(mockRegister).toHaveBeenCalledTimes(1);
  });

  it('moves the phone to the next account even when the token is unchanged', async () => {
    signIn('u1');
    await registerDevice();
    signIn('u2');
    await registerDevice();
    expect(mockRegister).toHaveBeenCalledTimes(2);
  });

  it('tries again after a failure and repeats an unchanged registration once a day', async () => {
    signIn('u1');
    mockRegister.mockRejectedValueOnce(new Error('offline'));
    await expect(registerDevice()).rejects.toThrow('offline');
    expect(getStoredPushToken()).toBeNull();
    await registerDevice();
    expect(mockRegister).toHaveBeenCalledTimes(2);
    const later = Date.now() + REGISTRATION_REFRESH_MS + 1000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
    await registerDevice();
    clock.mockRestore();
    expect(mockRegister).toHaveBeenCalledTimes(3);
  });

  it('registers a replaced push token at once, passing the new device token on', async () => {
    signIn('u1');
    await registerDevice();
    const deviceToken = { type: 'android', data: 'fcm-new' } as never;
    await registerDevice(deviceToken);
    expect(mockRegister).toHaveBeenCalledTimes(1); // same Expo token
    expoToken.mockResolvedValueOnce({ data: 'ExponentPushToken[b]' });
    await registerDevice(deviceToken);
    expect(expoToken).toHaveBeenLastCalledWith({ projectId: 'project-1', devicePushToken: deviceToken });
    expect(mockRegister).toHaveBeenCalledTimes(2);
    expect(getStoredPushToken()).toBe('ExponentPushToken[b]');
  });
});

describe('signing out', () => {
  it('detaches the phone when the session ends by itself, and registers again at the next sign-in', async () => {
    signIn('u1');
    await registerDevice();
    mockExpired(undefined, 'old-refresh');
    expect(mockLogout).toHaveBeenCalledWith({ refresh_token: 'old-refresh', expo_push_token: 'ExponentPushToken[a]' });
    expect(getStoredPushToken()).toBeNull();
    expect(useSessionStore.getState().user).toBeNull();
    signIn('u1');
    await registerDevice();
    expect(mockRegister).toHaveBeenCalledTimes(2);
  });

  it('waits for a running registration, so the logout carries its token and nothing registers afterwards', async () => {
    signIn('u1');
    await secureTokenStore.set({ accessToken: 'a', refreshToken: 'r' });
    let finish = () => undefined as void;
    mockRegister.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ ok: true }))));
    const running = registerDevice();
    await new Promise((r) => setTimeout(r, 0));
    const out = logout();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockLogout).not.toHaveBeenCalled();
    finish();
    await running;
    expect(await out).toBe(true);
    expect(mockLogout).toHaveBeenCalledWith({ refresh_token: 'r', expo_push_token: 'ExponentPushToken[a]' });
    expect(getStoredPushToken()).toBeNull();
  });

  it('does not wait for ever on a stuck registration, and registers nothing while paused', async () => {
    signIn('u1');
    let finish = () => undefined as void;
    mockRegister.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ ok: true }))));
    const stuck = registerDevice();
    await new Promise((r) => setTimeout(r, 0));
    await pauseRegistration(10); // returns although the request is still open
    const second = registerDevice();
    finish();
    await stuck;
    expect(await second).toBeNull();
    expect(mockRegister).toHaveBeenCalledTimes(1);
  });
});

describe('notification explainer', () => {
  it('is shown once on the way to the next screen, never before a password change', () => {
    expect(viaPushExplainer('/set-password')).toBe('/set-password');
    expect(viaPushExplainer('/deliveries')).toEqual({ pathname: '/notification-permission', params: { next: '/deliveries' } });
    useSessionStore.getState().setPushExplained(true);
    expect(viaPushExplainer('/deliveries')).toBe('/deliveries');
  });
});
