import React, { useMemo, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { ReportPreset } from '@contracts/staffReport';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Badge, Card, EmptyState, ErrorState, Pill, SkeletonList } from '@/components/ui';
import { useTeamVisits } from '@/features/staff/hooks';
import { formatDate, formatTime } from '@/lib/format';

const RANGES: Array<[ReportPreset, string]> = [['today', 'mgr.act.today'], ['week', 'mgr.act.week'], ['month', 'mgr.act.month']];

/** Field visits of everyone who reports to me (the server limits the list to my team): who, where, when, the outcome. Tap a person to see only theirs. */
export default function ManagerVisits() {
  const { t } = useTranslation();
  const router = useRouter();
  const [range, setRange] = useState<ReportPreset>('today');
  const [who, setWho] = useState('');
  const q = useTeamVisits(range, who);
  const all = useTeamVisits(range, '');
  const items = q.data?.items ?? [];
  // people who have visits in this period (the filter chips)
  const people = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of all.data?.items ?? []) m.set(v.staff_id, v.staff_name);
    return [...m.entries()];
  }, [all.data]);

  return (
    <Screen onRefresh={() => { void q.refetch(); void all.refetch(); }} refreshing={q.isRefetching}>
      <Text size={22} weight={800} accessibilityRole="header">{t('mgr.visits.title')}</Text>
      <Text size={14} color="textMuted" lineHeightRatio={1.4}>{t('mgr.visits.sub')}</Text>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {RANGES.map(([k, key]) => <Pill key={k} label={t(key)} active={range === k} onPress={() => { setRange(k); setWho(''); }} />)}
      </View>
      {people.length > 1 ? (
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Pill label={t('mgr.visits.all')} active={who === ''} onPress={() => setWho('')} />
          {people.map(([id, name]) => <Pill key={id} label={name} active={who === id} onPress={() => setWho(id)} />)}
        </View>
      ) : null}
      {q.data ? <Text size={13} color="textMuted">{t('mgr.visits.count', { n: q.data.total })}</Text> : null}
      {q.isError ? <ErrorState onRetry={() => q.refetch()} /> : q.isLoading ? <SkeletonList rows={3} height={90} /> : items.length === 0 ? (
        <EmptyState icon={'📍'} title={t('mgr.visits.empty')} />
      ) : (
        <View style={{ gap: 10 }}>
          {items.map((v) => (
            <Pressable key={v.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/mgr-visit/[id]', params: { id: v.id } })}>
            <Card radius={16} padding={14}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text size={16} weight={800} numberOfLines={1}>{v.customer_name ?? v.prospect_name ?? '—'}</Text>
                  <Text size={13} color="textMuted">{`${t('mgr.visits.by')} ${v.staff_name}${v.staff_code ? ` (${v.staff_code})` : ''}`}</Text>
                </View>
                <Badge label={t(`sf.outcome.${v.outcome}`)} bg="successBg" fg="success" />
              </View>
              <Text size={13} color="textMuted" style={{ marginTop: 4 }}>{`${formatDate(v.visited_at)} • ${formatTime(v.visited_at)}`}</Text>
              <Text size={13} style={{ marginTop: 4 }}>{`📍 ${v.address ?? t('mgr.visits.noAddress')}`}</Text>
              {v.notes ? <Text size={13} color="textMuted" style={{ marginTop: 2 }}>{v.notes}</Text> : null}
              {v.lat != null && v.lng != null ? (
                <Button label={t('mgr.visits.map')} variant="link" onPress={() => void Linking.openURL(`geo:${v.lat},${v.lng}?q=${v.lat},${v.lng}`)} />
              ) : <Badge label={t('mgr.visits.noGps')} bg="warningBg" fg="warning" />}
            </Card>
            </Pressable>
          ))}
        </View>
      )}
    </Screen>
  );
}
