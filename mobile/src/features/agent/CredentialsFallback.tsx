import React, { useState } from 'react';
import { Linking, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/Button';
import { Text } from '@/components/Text';
import { Card } from '@/components/ui';
import { DetailRow } from '@/components/launch';
import { useTheme } from '@/theme';
import { useUiStore } from '@/store/uiStore';
import { maskPassword, whatsAppLoginUrl } from './credentials';

/**
 * Shown only when the login SMS was NOT queued (gateway off, bad number...). The agent can hand the login over on WhatsApp.
 * The temporary password is masked until the agent taps Show, lives only in this component's props, and is never logged or stored.
 */
export function CredentialsFallback({ userId, password, phone, appName }: { userId: string; password: string; phone: string; appName: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [show, setShow] = useState(false);
  const showToast = useUiStore((s) => s.showToast);
  const url = whatsAppLoginUrl(phone, t('reg.waMessage', { app: appName, id: userId, password }));
  return (
    <Card padding={18} style={{ gap: 6, backgroundColor: theme.colors.warningBg, borderColor: theme.colors.warningBorder }}>
      <Text size={17} weight={800}>{t('reg.credentialsTitle')}</Text>
      <Text size={14} color="warningText" lineHeightRatio={1.4}>{t('reg.credentialsHint')}</Text>
      <DetailRow label={t('reg.userId')} value={userId} />
      <DetailRow label={t('reg.passwordLabel')} last value={
        <Text size={15} weight={800} mono accessibilityLabel={show ? password : t('reg.passwordLabel')}>{show ? password : maskPassword(password)}</Text>
      } />
      <View style={{ gap: 10, marginTop: 8 }}>
        <Button label={t('reg.sendWhatsApp')} icon="💬" variant="primaryBlock" fullWidth onPress={() => (url ? void Linking.openURL(url) : showToast(t('joinReq.badPhone')))} />
        <Button label={show ? t('reg.hidePassword') : t('reg.showPassword')} variant="secondaryBlock" fullWidth onPress={() => setShow((v) => !v)} />
      </View>
    </Card>
  );
}
