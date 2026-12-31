import React, { useState } from 'react';
import { Alert, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Card, ErrorState, Field, SkeletonList } from '@/components/ui';
import { DetailRow } from '@/components/launch';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatTime } from '@/lib/format';
import { formatRs } from '@/lib/money';
import { useUiStore } from '@/store/uiStore';
import { useDecideHandover, useManagerHandover } from '@/features/agent/cashHooks';
import { CashItemList, HandoverStatus } from '@/features/agent/CashParts';
import { ReceiptModal } from '@/features/agent/components';
import { buildHandoverVoucherText } from '@/features/agent/receipt';
import { useCompany } from '@/features/common/hooks';

/** One handover: the total, who handed it over and every collection inside it. Accept issues the voucher; reject needs a reason and frees the cash. */
export default function ManagerHandoverDetail() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const hid = String(id ?? '');
  const company = useCompany();
  const showToast = useUiStore((s) => s.showToast);
  const q = useManagerHandover(hid);
  const decide = useDecideHandover(hid);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [voucher, setVoucher] = useState(false);
  const h = q.data;

  const accept = () => {
    if (!h) return;
    Alert.alert(t('mgr.handovers.accept'), t('mgr.handovers.acceptAsk', { amount: formatRs(h.amount, { decimals: 2 }), name: h.agent_name }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('mgr.handovers.accept'), onPress: async () => {
        try { const r = await decide.mutateAsync({ action: 'accept' }); showToast(t('mgr.handovers.acceptedToast', { no: r.voucher_no ?? '' })); setVoucher(true); } catch (e) { showToast(errorMessage(e, t)); }
      } },
    ]);
  };
  const reject = async () => {
    if (reason.trim().length < 3) return showToast(t('mgr.handovers.needReason'));
    try { await decide.mutateAsync({ action: 'reject', reason: reason.trim() }); showToast(t('mgr.handovers.rejectedToast')); setRejecting(false); } catch (e) { showToast(errorMessage(e, t)); }
  };

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      {q.isError ? <ErrorState onRetry={() => q.refetch()} /> : !h ? <SkeletonList rows={3} height={90} /> : (
        <>
          <Card radius={16} padding={16}>
            <Text size={14} weight={700} color="textMuted">{t('mgr.handovers.total')}</Text>
            <Text size={32} weight={800} style={{ marginTop: 2 }}>{formatRs(h.amount, { decimals: 2 })}</Text>
            <View style={{ marginTop: 6, alignItems: 'flex-start' }}><HandoverStatus h={h} /></View>
            <View style={{ marginTop: 12 }}>
              <DetailRow label={t('mgr.handovers.by')} value={`${h.agent_name}${h.agent_code ? ` (${h.agent_code})` : ''}`} />
              <DetailRow label={t('cash.sb')} value={formatRs(h.sb_amount, { decimals: 2 })} />
              <DetailRow label={t('cash.cod')} value={formatRs(h.cod_amount, { decimals: 2 })} />
              <DetailRow label={t('cash.requestedAt', { when: '' }).trim()} value={`${formatDate(h.requested_at)} ${formatTime(h.requested_at)}`} last={!h.voucher_no} />
              {h.voucher_no ? <DetailRow label={t('cash.detailTitle')} value={h.voucher_no} last /> : null}
            </View>
          </Card>

          <Card radius={16} padding={16}>
            <Text size={16} weight={800}>{`${t('mgr.handovers.from')} (${h.items.length})`}</Text>
            <CashItemList items={h.items} />
          </Card>

          {h.status === 'pending' ? (
            rejecting ? (
              <View>
                <Field label={t('mgr.handovers.reasonLabel')} value={reason} onChangeText={setReason} multiline />
                <Button label={t('mgr.handovers.rejectConfirm')} variant="secondaryBlock" fullWidth loading={decide.isPending} onPress={() => void reject()} />
                <Button label={t('common.cancel')} variant="link" onPress={() => setRejecting(false)} />
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                <Button label={t('mgr.handovers.accept')} variant="primaryBlock" fullWidth loading={decide.isPending} onPress={accept} />
                <Button label={t('mgr.handovers.reject')} variant="secondaryBlock" fullWidth onPress={() => setRejecting(true)} />
              </View>
            )
          ) : h.voucher ? (
            <Button label={t('cash.viewVoucher')} variant="primaryBlock" fullWidth onPress={() => setVoucher(true)} />
          ) : null}
          <ReceiptModal visible={voucher && !!h.voucher} text={h.voucher ? buildHandoverVoucherText(h.voucher, company) : ''} onClose={() => setVoucher(false)} />
        </>
      )}
    </Screen>
  );
}
