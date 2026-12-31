import React from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Badge, Card, ErrorState, SkeletonList } from '@/components/ui';
import { useStaffVisit } from '@/features/staff/hooks';
import { formatDate, formatTime } from '@/lib/format';

const Row = ({ label, value }: { label: string; value: string | null | undefined }) =>
  value ? (
    <View style={{ marginTop: 8 }}>
      <Text size={11} color="textMuted">{label}</Text>
      <Text size={14}>{value}</Text>
    </View>
  ) : null;

/** One field visit of my team with its follow-up reminder: who, where, when, outcome and notes. The server answers 404 for a visit outside my team. */
export default function ManagerVisit() {
  const { t } = useTranslation();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useStaffVisit(String(id ?? ''));
  const v = q.data;

  if (q.isError) {
    return (
      <Screen>
        <ErrorState message={t('mgr.visit.notFound')} onRetry={() => q.refetch()} />
      </Screen>
    );
  }
  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      {!v ? <SkeletonList rows={2} height={120} /> : (
        <>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Text size={18} weight={800} accessibilityRole="header">{v.customer_name ?? v.prospect_name ?? t('mgr.visit.title')}</Text>
              <Text size={12} color="textMuted">{v.customer_name ? t('mgr.visit.who') : t('mgr.visit.prospect')}</Text>
            </View>
            <Badge label={t(`sf.outcome.${v.outcome}`, { defaultValue: v.outcome })} bg="successBg" fg="success" />
          </View>
          <Card radius={16} padding={14}>
            <Row label={t('mgr.visit.by')} value={`${v.staff_name}${v.staff_code ? ` (${v.staff_code})` : ''}`} />
            <Row label={t('mgr.visit.when')} value={v.visited_at ? `${formatDate(v.visited_at)} • ${formatTime(v.visited_at)}` : null} />
            <Row label={t('mgr.visit.address')} value={v.address} />
            <Row label={t('mgr.visit.phone')} value={v.prospect_phone} />
            <Row label={t('mgr.visit.reason')} value={v.reason} />
            <Row label={t('mgr.visit.notes')} value={v.notes} />
            <Row label={t('mgr.visit.followUp')} value={v.follow_up_at ? `${formatDate(v.follow_up_at)} • ${formatTime(v.follow_up_at)}` : t('mgr.visit.noFollowUp')} />
          </Card>
          {v.lat != null && v.lng != null ? (
            <Button label={t('mgr.visit.openMap')} variant="secondaryBlock" fullWidth onPress={() => void Linking.openURL(`geo:${v.lat},${v.lng}?q=${v.lat},${v.lng}`)} />
          ) : <Badge label={t('mgr.visit.noGps')} bg="warningBg" fg="warning" />}
          {v.prospect_phone ? <Button label={`📞 ${v.prospect_phone}`} variant="secondaryBlock" fullWidth onPress={() => void Linking.openURL(`tel:${v.prospect_phone}`)} /> : null}
          {v.customer_id ? <Button label={t('mgr.visit.openCustomer')} variant="primaryBlock" fullWidth onPress={() => router.push({ pathname: '/mgr-customer/[id]', params: { id: v.customer_id as string } })} /> : null}
        </>
      )}
    </Screen>
  );
}
