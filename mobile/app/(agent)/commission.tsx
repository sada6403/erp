import React, { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { radii, useTheme } from '@/theme';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { Card, ErrorState, SkeletonList } from '@/components/ui';
import { DetailRow, Heading, SectionLabel } from '@/components/launch';
import { Screen } from '@/components/Shell';
import { formatRs } from '@/lib/money';
import { formatDate, formatTime } from '@/lib/format';
import { errorMessage } from '@/lib/errors';
import { uuid } from '@/store/outboxStore';
import { useUiStore } from '@/store/uiStore';
import { useCommission } from '@/features/agent/hooks';
import { useAgentCash, useHandoverDetail, useRequestHandover } from '@/features/agent/cashHooks';
import { CashItemList, HandoverStatus } from '@/features/agent/CashParts';
import { ReceiptModal } from '@/features/agent/components';
import { buildHandoverVoucherText } from '@/features/agent/receipt';
import { useCompany } from '@/features/common/hooks';
import { monthLabel, thisMonth } from '@/features/agent/month';

/**
 * Earnings (v1.2): three clear numbers, then the handover.
 *  (a) commission for the period, (b) total cash collected and not yet accepted by the manager (Smart Buy contributions + order/COD cash),
 *  (c) the amount to hand over to the office now. "Handover" sends one request to the branch manager; when the manager accepts, the cash goes back to zero.
 * Below: the history of handovers (what was collected, when, and when each was accepted). The figures all come from the server.
 */
export default function CommissionScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const company = useCompany();
  const showToast = useUiStore((s) => s.showToast);
  const month = thisMonth();
  const com = useCommission(month);
  const cash = useAgentCash();
  const request = useRequestHandover();
  const [attempt, setAttempt] = useState(() => uuid()); // one id per attempt: a double tap or a retry never creates two requests
  const [openId, setOpenId] = useState<string | null>(null);
  const [voucher, setVoucher] = useState(false);
  const detail = useHandoverDetail(openId);
  const pos = cash.data?.position;
  const manager = cash.data?.manager_name ?? '';

  const doHandover = async () => {
    try {
      await request.mutateAsync(attempt);
      setAttempt(uuid());
      showToast(t('cash.requested'));
    } catch (e) {
      setAttempt(uuid());
      showToast(errorMessage(e, t));
    }
  };
  const ask = () => {
    if (!pos || pos.to_hand_over <= 0) return;
    const amount = formatRs(pos.to_hand_over, { decimals: 2 });
    Alert.alert(t('cash.handover'), manager ? t('cash.handoverAsk', { amount, name: manager }) : t('cash.handoverAskNoName', { amount }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('cash.handover'), onPress: () => void doHandover() },
    ]);
  };

  const big = (label: string, value: string, tone: 'primary' | 'textMain' | 'warningText' = 'textMain') => (
    <View style={{ flex: 1 }}>
      <Text size={13} color="textMuted" weight={600}>{label}</Text>
      <Text size={22} weight={800} color={tone} style={{ marginTop: 2 }}>{value}</Text>
    </View>
  );

  return (
    <Screen onRefresh={() => { void com.refetch(); void cash.refetch(); }} refreshing={com.isRefetching || cash.isRefetching}>
      <View style={{ gap: 6 }}>
        <SectionLabel>{t('nav.earnings')}</SectionLabel>
        <Heading title={t('earnings.title')} sub={t('earnings.summary', { month: monthLabel(month, t) })} />
      </View>

      {/* (a) commission for the period */}
      {com.isLoading ? <SkeletonList rows={1} height={110} /> : com.isError || !com.data ? <ErrorState onRetry={() => com.refetch()} /> : (
        <Card radius={16} padding={16}>
          <Text size={14} weight={700} color="textMuted">{t('cash.commissionTitle')}</Text>
          <Text size={30} weight={800} color="primary" style={{ marginTop: 2 }}>{formatRs(com.data.total, { decimals: 2 })}</Text>
          {com.data.pending > 0 || com.data.paid > 0 ? (
            <Text size={13} color="textMuted" weight={600} style={{ marginTop: 4 }}>{`${t('earnings.pending')} ${formatRs(com.data.pending)} • ${t('earnings.paid')} ${formatRs(com.data.paid)}`}</Text>
          ) : null}
          <Text size={12} color="textMuted" lineHeightRatio={1.4} style={{ marginTop: 6 }}>{t('earnings.calc')}</Text>
        </Card>
      )}

      {/* (b) + (c) cash */}
      {cash.isLoading ? <SkeletonList rows={1} height={190} /> : cash.isError || !pos ? <ErrorState onRetry={() => cash.refetch()} /> : (
        <Card radius={16} padding={16}>
          <Text size={14} weight={700} color="textMuted">{t('cash.collected')}</Text>
          <Text size={30} weight={800} style={{ marginTop: 2 }}>{formatRs(pos.collected_total, { decimals: 2 })}</Text>
          <Text size={12} color="textMuted" lineHeightRatio={1.4} style={{ marginTop: 2 }}>{t('cash.collectedHint')}</Text>
          <View style={{ marginTop: 12 }}>
            <DetailRow label={t('cash.sb')} value={formatRs(pos.sb_cash, { decimals: 2 })} />
            <DetailRow label={t('cash.cod')} value={formatRs(pos.cod_cash, { decimals: 2 })} last={pos.pending_handover <= 0} />
            {pos.pending_handover > 0 ? <DetailRow label={manager ? t('cash.awaiting', { name: manager }) : t('cash.awaitingNoName')} value={formatRs(pos.pending_handover, { decimals: 2 })} last /> : null}
          </View>
          <View style={{ backgroundColor: theme.colors.warningBg, borderRadius: radii.chip, padding: 14, marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {big(t('cash.toHandOver'), formatRs(pos.to_hand_over, { decimals: 2 }), 'warningText')}
          </View>
          {!cash.data?.manager_name && pos.to_hand_over > 0 ? <Text size={12} color="warning" style={{ marginTop: 8 }}>{t('cash.noManager')}</Text> : null}
          <Button label={request.isPending ? t('cash.handoverBusy') : t('cash.handover')} icon={'🤝'} variant="primaryBlock" fullWidth loading={request.isPending}
            disabled={pos.to_hand_over <= 0 || !!pos.pending_handover_id} onPress={ask} style={{ marginTop: 12 }} />
          {pos.to_hand_over <= 0 && !pos.pending_handover_id ? <Text size={12} color="textMuted" style={{ marginTop: 6, textAlign: 'center' }}>{t('cash.nothing')}</Text> : null}
          {pos.items.length > 0 ? (
            <View style={{ marginTop: 14 }}>
              <Text size={14} weight={800}>{`${t('cash.collectedFrom')} (${pos.items.length})`}</Text>
              <CashItemList items={pos.items} limit={4} />
            </View>
          ) : null}
        </Card>
      )}

      {/* history */}
      <View style={{ gap: 8 }}>
        <Text size={17} weight={800}>{t('cash.history')}</Text>
        {cash.isLoading ? <SkeletonList rows={2} height={70} /> : (cash.data?.history.length ?? 0) === 0 ? (
          <Text size={13} color="textMuted">{t('cash.noHistory')}</Text>
        ) : cash.data!.history.map((h) => (
          <Pressable key={h.id} accessibilityRole="button" onPress={() => setOpenId(openId === h.id ? null : h.id)}>
            <Card radius={16} padding={14}>
              {/* stacked, not side by side: the status chip is long and used to squeeze the amount and the date into a one-character column */}
              <View style={{ gap: 6 }}>
                <Text size={17} weight={800} numberOfLines={1} style={{ flexShrink: 0 }}>{formatRs(h.amount, { decimals: 2 })}</Text>
                <View style={{ alignSelf: 'flex-start', maxWidth: '100%' }}><HandoverStatus h={h} /></View>
                <Text size={13} color="textMuted">{`${t('cash.requestedAt', { when: `${formatDate(h.requested_at)} ${formatTime(h.requested_at)}` })} • ${t('cash.count', { n: h.items_count })}`}</Text>
              </View>
              {h.voucher_no ? <Text size={13} weight={700} color="primary" style={{ marginTop: 6 }}>{t('cash.voucher', { no: h.voucher_no })}</Text> : null}
              {openId === h.id ? (
                <View style={{ marginTop: 8 }}>
                  {detail.isLoading ? <SkeletonList rows={2} height={44} /> : detail.data ? (
                    <>
                      <CashItemList items={detail.data.items} />
                      {detail.data.voucher ? <Button label={t('cash.viewVoucher')} variant="secondarySm" onPress={() => setVoucher(true)} style={{ marginTop: 6 }} /> : null}
                    </>
                  ) : null}
                </View>
              ) : null}
            </Card>
          </Pressable>
        ))}
      </View>

      <Button label={`🖨️ ${t('nav.printBill')}`} variant="secondaryBlock" fullWidth onPress={() => router.navigate('/bill' as never)} />
      <ReceiptModal visible={voucher && !!detail.data?.voucher} text={detail.data?.voucher ? buildHandoverVoucherText(detail.data.voucher, company) : ''} onClose={() => setVoucher(false)} />
    </Screen>
  );
}
