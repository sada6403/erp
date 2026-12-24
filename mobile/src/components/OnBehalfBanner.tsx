import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/theme';
import { agentApi } from '@/api/endpoints';
import { liveSession, useOnBehalfStore } from '@/store/onBehalfStore';
import { selectIsLoggedIn, useSessionStore } from '@/store/sessionStore';
import { useUiStore } from '@/store/uiStore';
import { Text } from './Text';

/**
 * Stays at the top of every screen while an agent is buying for a customer, so it is never unclear whose order this is.
 * Leaving (or the 30-minute expiry, or logging out) ends the mode and tells the server to stop honouring the session.
 */
export function OnBehalfBanner() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const session = useOnBehalfStore((s) => s.session);
  const end = useOnBehalfStore((s) => s.end);
  const loggedIn = useSessionStore(selectIsLoggedIn);
  const showToast = useUiStore((s) => s.showToast);
  const [, tick] = useState(0);

  const leave = (toastKey?: string) => {
    const s = useOnBehalfStore.getState().session;
    end();
    if (s) {
      void agentApi.proxyEnd(s.session_id).catch(() => undefined);
      if (toastKey) showToast(t(toastKey));
      router.replace(`/members/${s.member_id}` as never);
    }
  };

  useEffect(() => {
    if (!session) return undefined;
    const id = setInterval(() => {
      tick((n) => n + 1);
      if (!liveSession(useOnBehalfStore.getState().session)) leave('buyFor.expired');
    }, 15_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  useEffect(() => {
    if (!loggedIn && session) end();
  }, [loggedIn, session, end]);

  const live = liveSession(session);
  if (!live) return null;
  const minutes = Math.max(0, Math.ceil((Date.parse(live.expires_at) - Date.now()) / 60000));
  return (
    <View
      accessibilityRole="alert"
      style={{ backgroundColor: theme.colors.primary, paddingVertical: 8, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}
    >
      <View style={{ flex: 1 }}>
        <Text size={12} weight={800} color="white">{t('buyFor.banner', { name: live.customer_name })}</Text>
        <Text size={10} color="white">{t('buyFor.minutesLeft', { n: minutes })}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={t('buyFor.exit')} onPress={() => leave()} style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 14, backgroundColor: theme.colors.goldDark }}>
        <Text size={11} weight={800} color="white">{t('buyFor.exit')}</Text>
      </Pressable>
    </View>
  );
}
