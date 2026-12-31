import { Linking } from 'react-native';
import { ENV } from '@/lib/env';

export const playStoreUrls = (pkg: string) => ({ app: `market://details?id=${pkg}`, web: `https://play.google.com/store/apps/details?id=${pkg}` });

/**
 * Play build: "Update now" opens this app's Google Play page (the Play app, or the browser if Play is missing), where the person taps Update.
 * Same for a soft update and a forced one: the page always shows the newest published version, with no dependency on how the app was installed
 * (an in-app updater stays silent for builds that did not come from Play, which would leave a blocked user stuck).
 */
export async function startPlayUpdate(_forced: boolean): Promise<void> {
  const u = playStoreUrls(ENV.androidPackage);
  await Linking.openURL(u.app).catch(() => Linking.openURL(u.web));
}
