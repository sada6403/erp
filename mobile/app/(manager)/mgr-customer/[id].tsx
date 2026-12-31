import React from 'react';
import { Pressable, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Badge, Card, EmptyState, ErrorState, SectionHeader, SkeletonList } from '@/components/ui';
import { useStaffCustomer } from '@/features/staff/hooks';
import { formatDate, formatTime } from '@/lib/format';
import { formatRs } from '@/lib/money';

/** Everything I may know about one customer of my team: contact, schemes with what is due, payments and visits. Never the NIC. The server answers 404 for anyone outside my team. */
export default function ManagerCustomer() {
  const { t } = useTranslation();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useStaffCustomer(String(id ?? ''));
  const c = q.data;

  if (q.isError) {
    return (
      <Screen>
        <ErrorState message={t('mgr.customer.notFound')} onRetry={() => q.refetch()} />
      </Screen>
    );
  }
  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      {!c ? <SkeletonList rows={3} height={110} /> : (
        <>
          <View>
            <Text size={18} weight={800} accessibilityRole="header">{c.name}</Text>
            <Text size={12} color="textMuted" style={{ marginTop: 3 }}>{[c.phone_masked, c.registered_at ? t('mgr.customer.registered', { date: formatDate(c.registered_at) }) : null].filter(Boolean).join(' • ')}</Text>
            <Text size={12} color="textMuted" style={{ marginTop: 2 }}>{`📍 ${c.address || t('mgr.customer.noAddress')}`}</Text>
          </View>

          <SectionHeader icon={'💎'} title={t('mgr.customer.schemes')} />
          {c.memberships.length === 0 ? <EmptyState icon={'💎'} title={t('mgr.customer.noSchemes')} /> : (
            <View style={{ gap: 8 }}>
              {c.memberships.map((m) => (
                <Card key={m.member_id} radius={14} padding={12}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                    <View style={{ flex: 1 }}>
                      <Text size={13} weight={700}>{m.scheme_name}</Text>
                      <Text size={11} color="textMuted">{[m.scheme_number, m.joined_at ? t('mgr.customer.joined', { date: formatDate(m.joined_at) }) : null].filter(Boolean).join(' • ')}</Text>
                    </View>
                    {m.first_payment_pending ? <Badge label={t('mgr.customer.firstPending')} bg="errorBg" fg="error" /> : m.is_late || m.arrears > 0 ? <Badge label={t('mgr.customer.late')} bg="errorBg" fg="error" /> : <Badge label={t('mgr.customer.upToDate')} bg="successBg" fg="success" />}
                  </View>
                  <Text size={12} style={{ marginTop: 6 }}>{`${t('mgr.customer.paidCount', { n: m.contributions_paid })} • ${t('mgr.customer.perCycle', { amount: formatRs(m.contribution_amount, { decimals: 2 }) })}`}</Text>
                  {m.balance_due > 0 ? <Text size={12} weight={700} color={m.is_late ? 'error' : 'textMain'}>{t('mgr.customer.balanceDue', { amount: formatRs(m.balance_due, { decimals: 2 }) })}</Text> : null}
                  {m.arrears > 0 ? <Text size={12} color="error">{t('mgr.customer.arrears', { amount: formatRs(m.arrears, { decimals: 2 }) })}</Text> : null}
                  {m.due_date ? <Text size={11} color="textMuted">{t('mgr.customer.nextDue', { date: formatDate(m.due_date) })}</Text> : null}
                  {m.agent_id ? (
                    <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/mgr-person/[id]', params: { id: m.agent_id as string } })}>
                      <Text size={11} color="primary" style={{ marginTop: 4 }}>{t('mgr.customer.agent', { name: `${m.agent_name ?? ''}${m.agent_code ? ` (${m.agent_code})` : ''}` })}</Text>
                    </Pressable>
                  ) : null}
                </Card>
              ))}
            </View>
          )}

          <SectionHeader icon={'💰'} title={t('mgr.customer.payments')} />
          {c.payments.length === 0 ? <EmptyState icon={'💰'} title={t('mgr.customer.noPayments')} /> : (
            <View style={{ gap: 6 }}>
              {c.payments.map((p) => (
                <Card key={p.id} radius={12} padding={10}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Text size={12} weight={700}>{p.scheme_name}</Text>
                      <Text size={11} color="textMuted">{[p.cycle_no != null ? t('mgr.customer.cycle', { n: p.cycle_no }) : null, p.receipt_number, p.paid_at ? formatDate(p.paid_at) : null].filter(Boolean).join(' • ')}</Text>
                      {p.collected_by ? <Text size={11} color="textMuted">{p.collected_by}</Text> : null}
                    </View>
                    <View style={{ alignItems: 'flex-end', gap: 4 }}>
                      <Text size={12} weight={700}>{formatRs(p.amount, { decimals: 2 })}</Text>
                      <Badge label={t(`collect.status.${p.status}`, { defaultValue: p.status })} bg={p.status === 'rejected' ? 'errorBg' : p.status === 'pending_verification' ? 'warningBg' : 'successBg'} fg={p.status === 'rejected' ? 'error' : p.status === 'pending_verification' ? 'warning' : 'success'} />
                    </View>
                  </View>
                </Card>
              ))}
            </View>
          )}

          <SectionHeader icon={'📍'} title={t('mgr.customer.visits')} />
          {c.visits.length === 0 ? <EmptyState icon={'📍'} title={t('mgr.customer.noVisits')} /> : (
            <View style={{ gap: 6 }}>
              {c.visits.map((v) => (
                <Pressable key={v.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/mgr-visit/[id]', params: { id: v.id } })}>
                  <Card radius={12} padding={10}>
                    <Text size={12} weight={700}>{`${t(`sf.outcome.${v.outcome}`, { defaultValue: v.outcome })} • ${v.staff_name}`}</Text>
                    <Text size={11} color="textMuted">{v.visited_at ? `${formatDate(v.visited_at)} ${formatTime(v.visited_at)}` : ''}</Text>
                    {v.notes ? <Text size={11} color="textMuted">{v.notes}</Text> : null}
                  </Card>
                </Pressable>
              ))}
            </View>
          )}
        </>
      )}
    </Screen>
  );
}
