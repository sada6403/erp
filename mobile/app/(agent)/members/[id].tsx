import React, { useState } from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { MemberCycleDto } from '@contracts/agent';
import { useTheme } from '@/theme';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { Badge, Card, ErrorState, SectionHeader, SkeletonList } from '@/components/ui';
import { Screen } from '@/components/Shell';
import { formatQty, formatRs } from '@/lib/money';
import { formatDate } from '@/lib/format';
import { useFeature } from '@/features/common/hooks';
import { useMemberBills, useMemberCycles, useMemberDraws, useMemberProfile, useMemberProxyOrders, useMemberWallet } from '@/features/agent/hooks';

const SHORT = 6;

/** Read-only profile of one Smart Buy member: details, contributions, bills, draws and wallet. Nothing here can be changed. */
export default function MemberProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const theme = useTheme();
  const profile = useMemberProfile(id);
  const cycles = useMemberCycles(id);
  const canBills = useFeature('billing');
  const bills = useMemberBills(id, canBills);
  const draws = useMemberDraws(id);
  const wallet = useMemberWallet(id);
  const router = useRouter();
  const canBuyFor = useFeature('buy_for_customer');
  const proxyOrders = useMemberProxyOrders(id);
  const [allCycles, setAllCycles] = useState(false);
  const [allBills, setAllBills] = useState(false);
  const [allTxns, setAllTxns] = useState(false);

  const refetchAll = () => { void profile.refetch(); void cycles.refetch(); if (canBills) void bills.refetch(); void draws.refetch(); void wallet.refetch(); };
  const refreshing = profile.isRefetching || cycles.isRefetching || (canBills && bills.isRefetching) || draws.isRefetching || wallet.isRefetching;

  if (profile.isLoading) return <Screen><SkeletonList rows={4} height={110} /></Screen>;
  if (!profile.data) return <Screen><ErrorState onRetry={() => profile.refetch()} message={profile.isError ? undefined : t('errors.NOT_FOUND')} /></Screen>;
  const p = profile.data;

  const row = (label: string, value: string | null | undefined, opts: { warn?: boolean; ok?: boolean; mono?: boolean } = {}) => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, paddingVertical: 3 }}>
      <Text size={12} color="textMuted">{label}</Text>
      <Text size={12} weight={700} mono={opts.mono} color={opts.warn ? 'warning' : opts.ok ? 'success' : undefined} style={{ flexShrink: 1, textAlign: 'right' }}>{value || '—'}</Text>
    </View>
  );
  const section = (failed: boolean, retry: () => unknown, loading: boolean, body: React.ReactNode) =>
    loading ? <SkeletonList rows={1} height={70} /> : failed ? <Text size={12} color="error" onPress={() => retry()}>{`${t('memberProfile.loadFailed')} — ${t('common.retry')}`}</Text> : body;

  const c = p.contributions;
  const cycleBadge = (status: MemberCycleDto['status']) => {
    const bad = status === 'overdue';
    const good = status === 'paid';
    return <Badge label={t(`memberProfile.cycleStatus.${status}`)} bg={good ? 'successBg' : bad ? 'errorBg' : 'warningBg'} fg={good ? 'success' : bad ? 'error' : 'warning'} />;
  };
  const cycleRows = allCycles ? (cycles.data?.items ?? []) : (cycles.data?.items ?? []).slice(0, SHORT);

  return (
    <Screen onRefresh={refetchAll} refreshing={refreshing}>
      <View>
        <Text size={18} weight={800}>{p.personal.name}</Text>
        <Text size={12} color="textMuted" style={{ marginTop: 2 }}>{`${p.personal.scheme_name}${p.personal.scheme_number ? ` • ${p.personal.scheme_number}` : ''}`}</Text>
        <Text size={11} color="textMuted" style={{ marginTop: 2 }}>{t('memberProfile.readOnly')}</Text>
      </View>

      {canBuyFor ? <Button label={t('buyFor.button')} icon={'🛒'} fullWidth onPress={() => router.push({ pathname: '/buy-for', params: { id } })} /> : null}
      {(proxyOrders.data?.items.length ?? 0) > 0 ? (
        <Card>
          <SectionHeader icon={'📦'} title={t('buyFor.ordersTitle')} />
          {proxyOrders.data?.items.slice(0, 5).map((o) => (
            <View key={o.id} style={{ paddingVertical: 4 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text size={12} weight={700} mono>{o.order_number}</Text>
                <Text size={12} weight={700}>{formatRs(o.total_amount, { decimals: 2 })}</Text>
              </View>
              <Text size={11} color="textMuted">{`${formatDate(o.created_at)} • ${t(`buyFor.status.${o.status}`, { defaultValue: o.status })}${o.wallet_amount > 0 ? ` • ${t('buyFor.walletPart', { amount: formatRs(o.wallet_amount, { decimals: 2 }) })}` : ''}`}</Text>
            </View>
          ))}
        </Card>
      ) : null}

      <Card>
        <SectionHeader icon={'👤'} title={t('memberProfile.personal')} />
        {row(t('memberProfile.name'), p.personal.name)}
        {row(t('memberProfile.phone'), p.personal.phone)}
        {row(t('memberProfile.address'), p.personal.address)}
        {row(t('memberProfile.nic'), p.personal.nic_masked ?? t('memberProfile.nicGone'), { mono: !!p.personal.nic_masked })}
        {row(t('memberProfile.branch'), p.personal.branch_name)}
        {row(t('memberProfile.scheme'), p.personal.scheme_name)}
        {row(t('memberProfile.memberNo'), `#${p.personal.member_no}`)}
        {row(t('memberProfile.since'), formatDate(p.personal.member_since))}
        {p.personal.phone ? (
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
            <Button label={t('common.call')} icon={'📞'} variant="verify" style={{ flex: 1 }} onPress={() => Linking.openURL(`tel:${p.personal.phone}`)} />
            <Button label={t('common.whatsapp')} icon={'💬'} variant="whatsapp" style={{ flex: 1 }} onPress={() => Linking.openURL(`https://wa.me/${p.personal.phone!.replace(/\D/g, '').replace(/^0/, '94')}`)} />
          </View>
        ) : null}
      </Card>

      <Card>
        <SectionHeader icon={'💵'} title={t('memberProfile.contrib')} right={<Badge label={t(c.overdue.is_overdue ? 'memberProfile.overdue' : 'memberProfile.upToDate')} bg={c.overdue.is_overdue ? 'errorBg' : 'successBg'} fg={c.overdue.is_overdue ? 'error' : 'success'} size={11} />} />
        {row(t(c.frequency === 'weekly' ? 'memberProfile.weekly' : 'memberProfile.monthly'), formatRs(c.installment_amount, { decimals: 2 }))}
        {row(t('memberProfile.paidTotal'), formatRs(c.paid_total, { decimals: 2 }))}
        {row(t('memberProfile.cycles'), t('memberProfile.cyclesPaid', { paid: c.cycles_paid, total: c.cycles_total }))}
        {c.current ? row(t('memberProfile.thisCycle', { n: c.current.cycle_no }), `${formatRs(c.current.balance_due, { decimals: 2 })} • ${formatDate(c.current.due_date)}`, { warn: c.current.is_late && c.current.balance_due > 0 }) : null}
        {c.current && c.current.pending > 0 ? row(t('memberProfile.waiting'), formatRs(c.current.pending, { decimals: 2 })) : null}
        {c.next_due ? row(t('memberProfile.nextDue'), `${formatRs(c.next_due.amount, { decimals: 2 })} • ${formatDate(c.next_due.due_date)}`) : null}
        {c.overdue.arrears > 0 ? row(t('memberProfile.arrears'), formatRs(c.overdue.arrears, { decimals: 2 }), { warn: true }) : null}
        {c.overdue.late_fee > 0 ? row(t('memberProfile.lateFee'), formatRs(c.overdue.late_fee, { decimals: 2 }), { warn: true }) : null}
        {row(t('memberProfile.lastPayment'), c.last_payment ? `${formatRs(c.last_payment.amount, { decimals: 2 })} • ${formatDate(c.last_payment.at)}` : t('memberProfile.none'))}
        {section(cycles.isError && !cycles.data, cycles.refetch, cycles.isLoading, (
          <View style={{ marginTop: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder }}>
            {cycleRows.map((cy) => (
              <View key={cy.cycle_no} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4 }}>
                <View style={{ flex: 1 }}>
                  <Text size={12} weight={700}>{t('memberProfile.thisCycle', { n: cy.cycle_no })}</Text>
                  <Text size={11} color="textMuted">{`${formatDate(cy.due_date)} • ${formatRs(cy.paid, { decimals: 2 })} / ${formatRs(cy.amount, { decimals: 2 })}${cy.pending > 0 ? ` • ${t('memberProfile.waiting')} ${formatRs(cy.pending, { decimals: 2 })}` : ''}`}</Text>
                </View>
                {cycleBadge(cy.status)}
              </View>
            ))}
            {!allCycles && (cycles.data?.items.length ?? 0) > SHORT ? <Button label={t('memberProfile.showMore')} variant="secondarySm" onPress={() => setAllCycles(true)} style={{ marginTop: 6 }} /> : null}
          </View>
        ))}
      </Card>

      {canBills ? <Card>
        <SectionHeader icon={'🧾'} title={t('memberProfile.bills')} right={<Text size={11} color="textMuted">{t('memberProfile.billCount', { n: p.bills.count })}</Text>} />
        {row(t('memberProfile.billed'), formatRs(p.bills.billed, { decimals: 2 }))}
        {row(t('memberProfile.billPaid'), formatRs(p.bills.paid, { decimals: 2 }), { ok: true })}
        {row(t('memberProfile.billDue'), formatRs(p.bills.due, { decimals: 2 }), { warn: p.bills.due > 0 })}
        {section(bills.isError && !bills.data, bills.refetch, bills.isLoading, (
          <View style={{ marginTop: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder }}>
            {(bills.data?.items.length ?? 0) === 0 ? <Text size={12} color="textMuted">{t('memberProfile.noBills')}</Text> : null}
            {(allBills ? bills.data?.items : bills.data?.items.slice(0, SHORT))?.map((b) => (
              <View key={b.id} style={{ paddingVertical: 4 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text size={12} weight={700} mono>{b.invoice_number}</Text>
                  <Text size={12} weight={700}>{formatRs(b.total, { decimals: 2 })}</Text>
                </View>
                <Text size={11} color={b.due > 0 ? 'warning' : 'textMuted'}>
                  {`${formatDate(b.date)} • ${t('memberProfile.billPaid')} ${formatRs(b.paid, { decimals: 2 })}${b.due > 0 ? ` • ${t('memberProfile.billDue')} ${formatRs(b.due, { decimals: 2 })}` : ''}${b.paid_by_wallet > 0 ? ` • ${t('memberProfile.viaWallet', { amount: formatRs(b.paid_by_wallet, { decimals: 2 }) })}` : ''}`}
                </Text>
              </View>
            ))}
            {!allBills && (bills.data?.items.length ?? 0) > SHORT ? <Button label={t('memberProfile.showMore')} variant="secondarySm" onPress={() => setAllBills(true)} style={{ marginTop: 6 }} /> : null}
          </View>
        ))}
      </Card> : null}

      <Card>
        <SectionHeader icon={'🎉'} title={t('memberProfile.draws')} right={<Text size={11} color="textMuted">{t('memberProfile.drawsHeld', { n: p.draws.draws_held })}</Text>} />
        {p.draws.won ? (
          <>
            <Text size={13} weight={800} color="goldText">{`🎉 ${t('memberProfile.won', { n: p.draws.won_cycle_no ?? '—' })}`}</Text>
            {p.draws.prize_value != null ? row(t('memberProfile.prize'), formatRs(p.draws.prize_value, { decimals: 2 })) : null}
            {p.draws.prize_product ? row(t('memberProfile.product'), p.draws.prize_product) : null}
            {row(t('memberProfile.credited'), p.draws.credited_to_wallet > 0 ? formatRs(p.draws.credited_to_wallet, { decimals: 2 }) : t('memberProfile.none'))}
            {p.draws.claim_status ? row(t('memberProfile.claim'), p.draws.claim_status.replace(/_/g, ' ')) : null}
          </>
        ) : <Text size={12} color="textMuted">{t('memberProfile.notWon')}</Text>}
        {section(draws.isError && !draws.data, draws.refetch, draws.isLoading, (
          <View style={{ marginTop: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder }}>
            {(draws.data?.items.length ?? 0) === 0 ? <Text size={12} color="textMuted">{t('memberProfile.noDraws')}</Text> : null}
            {draws.data?.items.map((d) => (
              <View key={d.cycle_no} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 3 }}>
                <Text size={12} color="textMuted">{`${t('memberProfile.thisCycle', { n: d.cycle_no })} • ${formatDate(d.draw_date)}`}</Text>
                <Text size={12} weight={d.is_member ? 800 : 500} color={d.is_member ? 'goldText' : undefined}>{d.is_member ? t('memberProfile.thisMember') : d.winner_label ?? '—'}</Text>
              </View>
            ))}
          </View>
        ))}
      </Card>

      <Card>
        <SectionHeader icon={'💳'} title={t('memberProfile.wallet')} />
        {row(t('memberProfile.walletBalance'), formatRs(p.wallet.balance, { decimals: 2 }), { ok: p.wallet.balance > 0 })}
        {row(t('memberProfile.creditedTotal'), formatRs(p.wallet.credited_total, { decimals: 2 }))}
        {row(t('memberProfile.used'), formatRs(p.wallet.used_total, { decimals: 2 }))}
        {row(t('memberProfile.productsBought'), String(p.wallet.products_bought))}
        {section(wallet.isError && !wallet.data, wallet.refetch, wallet.isLoading, (
          <View style={{ marginTop: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder }}>
            {(wallet.data?.purchases.length ?? 0) > 0 ? <Text size={12} weight={800} style={{ marginBottom: 4 }}>{t('memberProfile.boughtWith')}</Text> : null}
            {wallet.data?.purchases.map((x) => (
              <View key={x.invoice_id} style={{ paddingVertical: 3 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text size={12} weight={700} mono>{x.invoice_number}</Text>
                  <Text size={12} weight={700}>{formatRs(x.wallet_amount, { decimals: 2 })}</Text>
                </View>
                <Text size={11} color="textMuted">{`${formatDate(x.date)} • ${x.items.map((i) => `${i.name} × ${formatQty(i.quantity, null)}`).join(', ')}`}</Text>
              </View>
            ))}
            {(wallet.data?.transactions.length ?? 0) === 0 ? <Text size={12} color="textMuted">{t('memberProfile.noWallet')}</Text> : <Text size={12} weight={800} style={{ marginTop: 8, marginBottom: 4 }}>{t('memberProfile.history')}</Text>}
            {(allTxns ? wallet.data?.transactions : wallet.data?.transactions.slice(0, SHORT))?.map((x) => (
              <View key={x.id} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
                <Text size={11} color="textMuted">{`${formatDate(x.created_at)} • ${t(x.type === 'credit' ? 'memberProfile.credit' : 'memberProfile.debit')}`}</Text>
                <Text size={12} weight={700} color={x.type === 'credit' ? 'success' : undefined}>{`${x.type === 'credit' ? '+' : '−'}${formatRs(x.amount, { decimals: 2 })}`}</Text>
              </View>
            ))}
            {!allTxns && (wallet.data?.transactions.length ?? 0) > SHORT ? <Button label={t('memberProfile.showMore')} variant="secondarySm" onPress={() => setAllTxns(true)} style={{ marginTop: 6 }} /> : null}
          </View>
        ))}
      </Card>
    </Screen>
  );
}
