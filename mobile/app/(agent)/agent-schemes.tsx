import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { EmptyState, ErrorState, SkeletonList } from '@/components/ui';
import { useAgentSchemes } from '@/features/agent/hooks';
import { SchemeCard } from '@/features/agent/SchemeCard';
import { canPick } from '@/features/agent/schemeText';
import { useFeature } from '@/features/common/hooks';

/** v1.5: the schemes this agent can add customers to: every open scheme plus the ones assigned to them, with the seats still free and the commission per customer. */
export default function AgentSchemesScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const canAdd = useFeature('add_member');
  const q = useAgentSchemes();
  const items = q.data?.items ?? [];
  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <Text size={22} weight={800} accessibilityRole="header">{t('schemeCard.title')}</Text>
      <Text size={14} color="textMuted" lineHeightRatio={1.4}>{t('schemeCard.sub')}</Text>
      {q.isError && !q.data ? <ErrorState onRetry={() => q.refetch()} /> : q.isLoading ? <SkeletonList rows={3} height={150} /> : items.length === 0 ? (
        <EmptyState icon={'💎'} title={t('schemeCard.empty')} />
      ) : (
        <View style={{ gap: 12 }}>
          {items.map((s) => (
            <SchemeCard key={s.id} scheme={s} mode="agent"
              footer={canAdd && canPick(s) ? <Button label={t('schemeCard.addCustomer')} variant="primarySm" fullWidth onPress={() => router.push({ pathname: '/add-member', params: { scheme: s.id } } as never)} style={{ marginTop: 10 }} /> : null} />
          ))}
        </View>
      )}
    </Screen>
  );
}
