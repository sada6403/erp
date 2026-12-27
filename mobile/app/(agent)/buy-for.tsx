import React, { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { Card, Field } from '@/components/ui';
import { Screen } from '@/components/Shell';
import { errorMessage } from '@/lib/errors';
import { useProxyStart } from '@/features/agent/hooks';
import { useOnBehalfStore } from '@/store/onBehalfStore';
import { useUiStore } from '@/store/uiStore';

/**
 * Step 1 of "Buy for customer": the agent sits with the customer and types their NIC and registered mobile. Both must match
 * the member's record on the server; a wrong pair is refused without saying which part was wrong.
 */
export default function BuyForScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const router = useRouter();
  const start = useProxyStart();
  const begin = useOnBehalfStore((s) => s.start);
  const showToast = useUiStore((s) => s.showToast);
  const [nic, setNic] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ready = nic.trim().length >= 9 && phone.trim().length >= 9;

  const verify = async () => {
    setError(null);
    try {
      const session = await start.mutateAsync({ memberId: id, body: { nic: nic.trim(), phone: phone.trim() } });
      begin(session);
      setNic('');
      setPhone('');
      showToast(t('buyFor.started', { name: session.customer_name }));
      router.replace('/');
    } catch (e) {
      setError(errorMessage(e, t));
    }
  };

  return (
    <Screen>
      <Text size={18} weight={800}>{t('buyFor.title')}</Text>
      <Text size={12} color="textMuted" style={{ marginTop: 4, marginBottom: 12 }}>{t('buyFor.intro')}</Text>
      <Card>
        <Field label={t('buyFor.nic')} value={nic} onChangeText={setNic} autoCapitalize="characters" autoCorrect={false} maxLength={14} />
        <Field label={t('buyFor.phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={16} />
        {error ? <Text size={12} color="error" style={{ marginBottom: 8 }}>{error}</Text> : null}
        <Button label={t('buyFor.verify')} loading={start.isPending} disabled={!ready} onPress={verify} fullWidth />
      </Card>
      <View style={{ height: 8 }} />
      <Text size={11} color="textMuted">{t('buyFor.privacy')}</Text>
    </Screen>
  );
}
