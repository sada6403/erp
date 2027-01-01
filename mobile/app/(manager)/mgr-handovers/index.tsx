import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Card, EmptyState, ErrorState, MetricCard, Pill, SkeletonList } from '@/components/ui';
import { formatDate, formatTime } from '@/lib/format';
import { formatRs } from '@/lib/money';
import { useManagerHandovers } from '@/features/agent/cashHooks';
import { HandoverStatus } from '@/features/agent/CashParts';

const FILTERS: Array<[string, string]> = [['all', 'mgr.handovers.all'], ['pending', 'mgr.handovers.pending'], ['accepted', 'mgr.handovers.accepted'], ['rejected', 'mgr.handovers.rejected']];

/** Cash my agents hand over to me. Waiting requests come first; tap one to see who the cash came from and accept it. */
export default function ManagerHandovers() {
  const { t } = useTranslation();
  const router = useRouter();
  const [status, setStatus] = useState('all');
  const q = useManagerHandovers(status);
  const items = q.data?.items ?? [];
  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <Text size={22} weight={800} accessibilityRole="header">{t('mgr.handovers.title')}</Text>
      <Text size={14} color="textMuted" lineHeightRatio={1.4}>{t('mgr.handovers.sub')}</Text>
      {q.data ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <MetricCard value={String(q.data.pending_count)} label={t('mgr.handovers.waiting')} highlight={q.data.pending_count > 0} />
          <MetricCard value={formatRs(q.data.pending_total, { decimals: 0 })} label={t('mgr.handovers.total')} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {FILTERS.map(([k, key]) => <Pill key={k} label={t(key)} active={status === k} onPress={() => setStatus(k)} />)}
      </View>
      {q.isError ? <ErrorState onRetry={() => q.refetch()} /> : q.isLoading ? <SkeletonList rows={3} height={84} /> : items.length === 0 ? (
        <EmptyState icon={'🤝'} title={t('mgr.handovers.empty')} />
      ) : (
        <View style={{ gap: 10 }}>
          {items.map((h) => (
            <Pressable key={h.id} accessibilityRole="button" onPress={() => router.push(`/mgr-handovers/${h.id}` as never)}>
              <Card radius={16} padding={14}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text size={16} weight={800} numberOfLines={1}>{h.agent_name}</Text>
                    <Text size={13} color="textMuted">{[h.agent_code, h.branch_name].filter(Boolean).join(' • ')}</Text>
                    <Text size={13} color="textMuted">{`${formatDate(h.requested_at)} • ${formatTime(h.requested_at)} • ${t('cash.count', { n: h.items_count })}`}</Text>
                  </View>
                  <Text size={18} weight={800} numberOfLines={1} style={{ flexShrink: 0 }}>{formatRs(h.amount, { decimals: 2 })}</Text>
                </View>
                <View style={{ marginTop: 8, alignItems: 'flex-start' }}><HandoverStatus h={h} /></View>
              </Card>
            </Pressable>
          ))}
        </View>
      )}
    </Screen>
  );
}
