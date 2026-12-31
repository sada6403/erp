import React, { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '@/components/Button';
import { useTranslation } from 'react-i18next';
import type { ReportGroupBy, ReportPreset } from '@contracts/staffReport';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Card, EmptyState, ErrorState, MetricCard, Pill, SectionHeader, SkeletonList } from '@/components/ui';
import { LEVEL_KEY, useStaffRegistrations, useStaffReport } from '@/features/staff/hooks';
import { formatRs } from '@/lib/money';

const RANGES: Array<[ReportPreset, string]> = [['today', 'mgr.act.today'], ['week', 'mgr.act.week'], ['month', 'mgr.act.month']];
const GROUPS: Array<[ReportGroupBy, string]> = [['staff', 'mgr.act.groupStaff'], ['branch', 'mgr.act.groupBranch'], ['region', 'mgr.act.groupRegion']];

/** Staff activity for my scope: sales, orders (incl. for customers), collections, target vs achieved and overdue members, for today / this week / this month. The server sends only the people I may see. */
export default function ManagerActivity() {
  const { t } = useTranslation();
  const router = useRouter();
  const [range, setRange] = useState<ReportPreset>('today');
  const [group, setGroup] = useState<ReportGroupBy>('staff');
  const report = useStaffReport(range, group);
  const regs = useStaffRegistrations(range);
  const data = report.data;
  const levelOf = (l: string | null) => (l && l in LEVEL_KEY ? t(LEVEL_KEY[l as keyof typeof LEVEL_KEY]) : '');
  const rows = useMemo(() => (group === 'staff' ? data?.staff ?? [] : []), [data, group]);

  return (
    <Screen onRefresh={() => { void report.refetch(); void regs.refetch(); }} refreshing={report.isRefetching}>
      <Text size={18} weight={800}>{t('mgr.act.title')}</Text>
      <Button label={`📍 ${t('mgr.act.visitsLink')}`} variant="secondaryBlock" fullWidth onPress={() => router.push('/mgr-visits' as never)} />
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {RANGES.map(([k, key]) => <Pill key={k} label={t(key)} active={range === k} onPress={() => setRange(k)} />)}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {GROUPS.map(([k, key]) => <Pill key={k} label={t(key)} active={group === k} onPress={() => setGroup(k)} />)}
      </View>

      {report.isError ? <ErrorState onRetry={() => report.refetch()} /> : !data ? <SkeletonList rows={3} height={96} /> : (
        <>
          <Text size={11} color="textMuted">{data.range.from_day === data.range.to_day ? data.range.from_day : `${data.range.from_day} → ${data.range.to_day}`}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <MetricCard value={formatRs(data.totals.sales_amount, { decimals: 0 })} label={t('mgr.act.sales')} />
            <MetricCard value={formatRs(data.totals.collections, { decimals: 0 })} label={t('mgr.act.collected')} />
            <MetricCard value={String(data.totals.overdue)} label={t('mgr.act.overdue')} />
          </View>
          {data.totals.target > 0 ? (
            <Text size={12} color="textMuted">{`${t('mgr.act.achieved')} ${formatRs(data.totals.achieved, { decimals: 0 })} / ${t('mgr.act.target')} ${formatRs(data.totals.target, { decimals: 0 })}${data.totals.achievement_pct != null ? ` (${data.totals.achievement_pct}%)` : ''}`}</Text>
          ) : null}

          {group !== 'staff' ? (
            <>
              <SectionHeader icon={'🏢'} title={t(group === 'branch' ? 'mgr.act.groupBranch' : 'mgr.act.groupRegion')} />
              <View style={{ gap: 8 }}>
                {data.groups.map((g) => (
                  <Card key={g.key || g.name} radius={14} padding={12}>
                    <Text size={13} weight={700}>{g.name}</Text>
                    <Text size={11} color="textMuted">{`${t('mgr.act.people', { n: g.people })} • ${t('mgr.act.sales')} ${formatRs(g.sales_amount, { decimals: 0 })} • ${t('mgr.act.collected')} ${formatRs(g.collections, { decimals: 0 })} • ${t('mgr.act.overdue')} ${g.overdue}`}</Text>
                  </Card>
                ))}
              </View>
            </>
          ) : rows.length === 0 ? (
            <EmptyState icon={'👥'} title={t('mgr.act.empty')} />
          ) : (
            <View style={{ gap: 8 }}>
              {rows.map((s) => (
                <Pressable key={s.staff_id} accessibilityRole="button" onPress={() => router.push({ pathname: '/mgr-person/[id]', params: { id: s.staff_id } })}>
                <Card radius={14} padding={12}>
                  <Text size={13} weight={700}>{s.name}</Text>
                  <Text size={11} color="textMuted">{[levelOf(s.level), s.code, s.branch_name].filter(Boolean).join(' • ')}</Text>
                  <Text size={12} style={{ marginTop: 6 }}>{`${t('mgr.act.sales')} ${formatRs(s.sales_amount, { decimals: 0 })} • ${t('mgr.act.orders')} ${s.orders}${s.on_behalf_orders ? ` (${t('mgr.act.forCustomers', { n: s.on_behalf_orders })})` : ''}`}</Text>
                  <Text size={12}>{`${t('mgr.act.collected')} ${formatRs(s.collections, { decimals: 0 })}${s.collections_waiting ? ` (+${formatRs(s.collections_waiting, { decimals: 0 })} ${t('mgr.act.waiting')})` : ''} • ${t('mgr.act.members')} ${s.members}${s.sb_registered ? ` • ${t('mgr.act.sbSignups')} ${s.sb_registered} (${formatRs(s.sb_fees, { decimals: 0 })} ${t('mgr.act.sbFees')})` : ''}`}</Text>
                  <Text size={12} color={s.overdue ? 'error' : 'textMuted'}>{`${s.target > 0 ? `${t('mgr.act.target')} ${formatRs(s.target, { decimals: 0 })} • ${t('mgr.act.achieved')} ${formatRs(s.achieved, { decimals: 0 })}${s.achievement_pct != null ? ` (${s.achievement_pct}%)` : ''} • ` : ''}${t('mgr.act.overdue')} ${s.overdue}`}</Text>
                </Card>
                </Pressable>
              ))}
            </View>
          )}
          <SectionHeader icon={'🧾'} title={`${t('mgr.act.registrations')} (${data.totals.sb_registered ?? 0} • ${formatRs(data.totals.sb_fees ?? 0, { decimals: 0 })})`} />
          {(regs.data?.items.length ?? 0) === 0 ? (
            <Text size={12} color="textMuted">{t('mgr.act.empty2')}</Text>
          ) : (
            <View style={{ gap: 8 }}>
              {regs.data?.items.map((r) => (
                <Pressable key={r.id} accessibilityRole="button" disabled={!r.customer_id} onPress={() => router.push({ pathname: '/mgr-customer/[id]', params: { id: r.customer_id as string } })}>
                <Card radius={14} padding={12}>
                  <Text size={13} weight={700}>{r.customer_name}</Text>
                  <Text size={11} color="textMuted">{`${r.agent_name} • ${r.scheme_name} • ${formatRs(r.fee_amount, { decimals: 0 })} • ${r.receipt_number}`}</Text>
                  {r.notes ? <Text size={12} style={{ marginTop: 4 }}>{`${t('mgr.act.notes')}: ${r.notes}`}</Text> : null}
                </Card>
                </Pressable>
              ))}
            </View>
          )}
          <Text size={11} color="textMuted">{t('mgr.act.note')}</Text>
        </>
      )}
    </Screen>
  );
}
