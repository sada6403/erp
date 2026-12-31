import React from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { EmptyState, ErrorState, SkeletonList } from '@/components/ui';
import { useStaffSchemes } from '@/features/staff/hooks';
import { SchemeCard } from '@/features/agent/SchemeCard';

/** v1.5: scheme details for managers: every open scheme and the assigned schemes that have an agent inside the manager's own team, with seats left and commission per customer. */
export default function ManagerSchemes() {
  const { t } = useTranslation();
  const q = useStaffSchemes();
  const items = q.data?.items ?? [];
  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <Text size={22} weight={800} accessibilityRole="header">{t('schemeCard.title')}</Text>
      <Text size={14} color="textMuted" lineHeightRatio={1.4}>{t('schemeCard.managerSub')}</Text>
      {q.isError && !q.data ? <ErrorState onRetry={() => q.refetch()} /> : q.isLoading ? <SkeletonList rows={3} height={150} /> : items.length === 0 ? (
        <EmptyState icon={'💎'} title={t('schemeCard.empty')} />
      ) : (
        <View style={{ gap: 12 }}>{items.map((s) => <SchemeCard key={s.id} scheme={s} mode="manager" />)}</View>
      )}
    </Screen>
  );
}
