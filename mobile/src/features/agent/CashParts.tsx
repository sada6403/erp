import React, { useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { CashItemDto, HandoverDto } from '@contracts/cash';
import { Button } from '@/components/Button';
import { Text } from '@/components/Text';
import { StatusPill } from '@/components/launch';
import { formatDate, formatTime } from '@/lib/format';
import { formatRs } from '@/lib/money';
import { radii, useTheme } from '@/theme';

/** One line per collection: who paid, what it was and when, and how much. Shared by the agent's cash page and the manager's handover page. */
export function CashItemRow({ item, last }: { item: CashItemDto; last?: boolean }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 10, borderBottomWidth: last ? 0 : 1, borderBottomColor: theme.colors.surfaceBorder }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={700} numberOfLines={1}>{item.customer_name}</Text>
        <Text size={13} color="textMuted" numberOfLines={1}>
          {`${t(item.source === 'cod' ? 'cash.sourceCod' : 'cash.sourceSb')}${item.reference ? ` • ${item.reference}` : ''}`}
        </Text>
        <Text size={13} color="textMuted">{item.collected_at ? `${formatDate(item.collected_at)} • ${formatTime(item.collected_at)}` : ''}</Text>
      </View>
      <Text size={15} weight={800} numberOfLines={1} style={{ flexShrink: 0 }}>{formatRs(item.amount, { decimals: 2 })}</Text>
    </View>
  );
}

export function CashItemList({ items, limit }: { items: CashItemDto[]; limit?: number }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = limit && !all ? items.slice(0, limit) : items;
  return (
    <View>
      {shown.map((i, k) => <CashItemRow key={`${i.source}-${i.source_id}`} item={i} last={k === shown.length - 1 && !(limit && items.length > limit)} />)}
      {limit && items.length > limit ? (
        <Button label={all ? t('cash.showLess') : t('cash.showAll', { n: items.length })} variant="link" onPress={() => setAll((v) => !v)} />
      ) : null}
    </View>
  );
}

/** Status chip of a handover: accepted (green, with the time), waiting (amber) or rejected (red, with the reason). */
export function HandoverStatus({ h }: { h: Pick<HandoverDto, 'status' | 'decided_at' | 'reject_reason'> }) {
  const { t } = useTranslation();
  if (h.status === 'accepted') return <StatusPill tone="success" label={t('cash.accepted', { when: `${formatDate(h.decided_at)} ${formatTime(h.decided_at)}` })} />;
  if (h.status === 'rejected') return <StatusPill tone="error" label={t('cash.rejected', { reason: h.reject_reason ?? '' })} />;
  return <StatusPill tone="warning" label={t('cash.pending')} />;
}

/** Full-screen "Handover successful" popup. */
export function HandoverSuccessModal({ visible, amount, manager, voucher, onVoucher, onClose }: { visible: boolean; amount: number; manager: string; voucher: string; onVoucher: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.overlay, justifyContent: 'center', padding: 24 }]}>
        <View accessibilityViewIsModal style={{ backgroundColor: theme.colors.surface, borderRadius: radii.hero, padding: 24, alignItems: 'center', gap: 10 }}>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: theme.colors.successBg, alignItems: 'center', justifyContent: 'center' }}>
            <Text size={36}>{'✅'}</Text>
          </View>
          <Text size={22} weight={800} accessibilityRole="header">{t('cash.successTitle')}</Text>
          <Text size={15} color="textMuted" style={{ textAlign: 'center' }} lineHeightRatio={1.4}>{t('cash.successBody', { amount: formatRs(amount, { decimals: 2 }), name: manager, no: voucher })}</Text>
          <View style={{ alignSelf: 'stretch', gap: 8, marginTop: 8 }}>
            <Button label={t('cash.viewVoucher')} variant="secondaryBlock" fullWidth onPress={onVoucher} />
            <Button label={t('cash.ok')} variant="primaryBlock" fullWidth onPress={onClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

