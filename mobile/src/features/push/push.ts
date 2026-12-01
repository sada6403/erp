/* eslint-disable import/namespace -- expo-notifications re-exports AndroidImportance; the plugin cannot see it */
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import type { useRouter } from 'expo-router';
import { deviceApi } from '@/api/endpoints';
import { ENV } from '@/lib/env';
import { readJson, storage, writeJson } from '@/lib/storage';
import { useSessionStore } from '@/store/sessionStore';

type Router = ReturnType<typeof useRouter>;

/** Android channels (ARCHITECTURE section 8.1). Users can mute each one in phone settings. */
export const CHANNELS = [
  { id: 'orders', name: 'Orders', importance: Notifications.AndroidImportance.HIGH },
  { id: 'deliveries', name: 'Deliveries', importance: Notifications.AndroidImportance.HIGH },
  { id: 'smartbuy', name: 'Smart Buy', importance: Notifications.AndroidImportance.HIGH },
  { id: 'account', name: 'Account', importance: Notifications.AndroidImportance.HIGH },
  { id: 'offers', name: 'Offers', importance: Notifications.AndroidImportance.DEFAULT },
] as const;

const TOKEN_KEY = 'np-push-token';
const REGISTRATION_KEY = 'np-push-registration';
/** The server can drop a token (dead token, account disabled), so an unchanged registration is repeated once a day. */
export const REGISTRATION_REFRESH_MS = 24 * 60 * 60 * 1000;

interface Registration {
  userId: string;
  token: string;
  version: string;
  at: number;
}

export function getStoredPushToken(): string | null {
  return readJson<string | null>(TOKEN_KEY, null);
}
export function clearStoredPushToken() {
  storage.removeItem(TOKEN_KEY);
  storage.removeItem(REGISTRATION_KEY);
}

export async function setupNotifications() {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: false, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
  if (Platform.OS === 'android') {
    await Promise.all(
      CHANNELS.map((c) =>
        Notifications.setNotificationChannelAsync(c.id, { name: c.name, importance: c.importance, vibrationPattern: [0, 250, 250, 250] }),
      ),
    );
  }
}

export async function getPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined'> {
  const p = await Notifications.getPermissionsAsync();
  return p.granted ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied';
}

/** Ask for permission (Android 13+ POST_NOTIFICATIONS) - call only after the explainer screen. */
export async function requestPermission(): Promise<boolean> {
  const p = await Notifications.requestPermissionsAsync();
  return p.granted;
}

let queue: Promise<unknown> = Promise.resolve();
let paused = false;

async function register(devicePushToken?: Notifications.DevicePushToken): Promise<string | null> {
  const user = useSessionStore.getState().user;
  // A temporary password only allows changing it; registration follows once that is done.
  if (paused || !user || user.must_change_password || !Device.isDevice) return null;
  const perm = await Notifications.getPermissionsAsync();
  if (!perm.granted) return null;
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  if (!projectId) return null; // EAS project not configured yet (Moni creates the Expo account)
  const last = readJson<Registration | null>(REGISTRATION_KEY, null);
  const fresh = !!last && last.userId === user.id && last.version === ENV.appVersion && Date.now() - last.at < REGISTRATION_REFRESH_MS;
  if (fresh && !devicePushToken) return last.token;
  // Passing the new device token on avoids asking for it again, which would fire the token listener once more.
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId, ...(devicePushToken ? { devicePushToken } : {}) });
  if (fresh && last.token === token) return token;
  if (paused || useSessionStore.getState().user?.id !== user.id) return null;
  await deviceApi.register({ expo_push_token: token, platform: 'android', app_version: ENV.appVersion, device_label: Device.modelName ?? undefined });
  if (useSessionStore.getState().user?.id !== user.id) return null;
  writeJson(TOKEN_KEY, token);
  writeJson(REGISTRATION_KEY, { userId: user.id, token, version: ENV.appVersion, at: Date.now() } satisfies Registration);
  return token;
}

/**
 * Register this phone for the signed-in account. Does nothing without notification permission and never asks for it.
 * Calls run one after another.
 */
export function registerDevice(devicePushToken?: Notifications.DevicePushToken): Promise<string | null> {
  const run = queue.then(() => register(devicePushToken));
  queue = run.catch(() => undefined);
  return run;
}

/** Fire and forget: whatever fails is tried again at the next start, sign-in, return to the app or reconnect. */
export function syncPushRegistration(devicePushToken?: Notifications.DevicePushToken) {
  registerDevice(devicePushToken).catch(() => undefined);
}

/** Sign-out: stop new registrations and wait briefly for a running one, so it cannot re-bind the phone afterwards. */
export async function pauseRegistration(timeoutMs = 3000) {
  paused = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([queue, new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
  clearTimeout(timer);
}
export function resumeRegistration() {
  paused = false;
}

/** naturalplantation://orders/ONL-1023 or lankahome://orders/... -> /orders/ONL-1023 */
export function deepLinkToPath(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/^[a-z][a-z0-9+.-]*:\/\/(.*)$/i);
  const rest = m ? m[1] : url;
  const path = `/${rest.replace(/^\/+/, '')}`;
  return path === '/' ? '/' : path;
}

/** Open a notification's deep link; logged-out users go to login first and continue afterwards. */
export function openDeepLink(router: Router, url: string | null | undefined, loggedIn: boolean, setPending: (p: string | null) => void) {
  const path = deepLinkToPath(url);
  if (!path) return;
  if (!loggedIn) {
    setPending(path);
    router.push('/login');
    return;
  }
  router.push(path as never);
}
