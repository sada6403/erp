import React from 'react';
import { Linking, Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useTheme, radii, rings } from '@/theme';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { Gradient } from '@/components/Gradient';
import { Card, ErrorState, SkeletonList } from '@/components/ui';
import { DetailCard, DetailRow, OrderStepper, SectionLabel, StatusPill } from '@/components/launch';
import { Screen } from '@/components/Shell';
import { formatRs } from '@/lib/money';
import { formatDate, formatTime } from '@/lib/format';
import { errorMessage } from '@/lib/errors';
import { useUiStore } from '@/store/uiStore';
import { useCancelOrder, useOrder, useTracking } from './hooks';
import { useServerActionGuard } from '@/features/common/hooks';
import { stageTone } from './stageTone';
import { SlipCard } from './SlipCard';
import { OrderLineRow } from './OrderLineRow';

/**
 * Order tracking (#view-customer-track): header card, secure delivery OTP box, 5-step timeline,
 * assigned agent card, then the real order items / cancel button and "Continue Shopping".
 */
export function TrackingView({ id }: { id: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const guard = useServerActionGuard();
  const showToast = useUiStore((s) => s.showToast);
  const order = useOrder(id);
  const tracking = useTracking(id);
  const cancel = useCancelOrder();
  const o = order.data;

  if (!o) return <Screen>{order.isError ? <ErrorState onRetry={() => order.refetch()} /> : <SkeletonList rows={4} height={110} />}</Screen>;

  const tone = stageTone(o.stage);
  const otp = tracking.data?.delivery_otp ?? o.delivery_otp;
  const agent = tracking.data?.agent ?? o.agent;
  const steps = tracking.data?.steps ?? [];
  const activeIdx = steps.findIndex((s) => !s.done);
  const closed = o.stage === 'delivered' || o.stage === 'cancelled';

  const doCancel = () =>
    guard(async () => {
      try {
        await cancel.mutateAsync({ id: o.id });
        order.refetch();
        tracking.refetch();
      } catch (e) {
        showToast(errorMessage(e, t));
      }
    });

  return (
    <Screen
      onRefresh={() => {
        order.refetch();
        tracking.refetch();
      }}
      refreshing={order.isRefetching}
    >
      {/* status: number, pill, labelled stepper */}
      <Card padding={18} style={{ gap: 14 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <Text size={17} weight={800} style={{ flex: 1 }} numberOfLines={1}>{`#${o.order_number}`}</Text>
          <StatusPill label={t(`orders.stage.${o.stage}`)} tone={o.stage === 'delivered' ? 'success' : o.stage === 'cancelled' ? 'error' : 'info'} />
        </View>
        <OrderStepper stage={o.stage} />
        {o.estimated_delivery_date && o.stage !== 'cancelled' && o.stage !== 'delivered' ? (
          <Text size={14} color="textMuted">{`${t('track.eta')} ${formatDate(o.estimated_delivery_date)}`}</Text>
        ) : null}
      </Card>

      {/* .otp-security-box */}
      {otp && !closed ? (
        <Gradient from={theme.colors.primary} to={theme.colors.primaryDark} style={{ borderRadius: radii.hero, padding: 18, flexDirection: 'row', gap: 14, alignItems: 'center' }}>
          <Text size={32}>🔐</Text>
          <View style={{ flex: 1 }}>
            <Text size={10} weight={800} color="white" letterSpacing={0.5} style={{ opacity: 0.9 }}>
              {t('track.otpLabel')}
            </Text>
            <Text size={28} weight={900} mono color="accent" letterSpacing={4} style={{ marginVertical: 2 }} accessibilityLabel={`${t('track.otpLabel')} ${otp.split('').join(' ')}`}>
              {otp}
            </Text>
            <Text size={11} color="white" lineHeightRatio={1.35} style={{ opacity: 0.88 }}>
              {agent?.name ? t('track.otpInstruction', { name: agent.name }) : t('track.otpInstructionNoAgent')}
            </Text>
          </View>
        </Gradient>
      ) : null}

      {/* assigned delivery agent */}
      {agent ? (
        <Gradient from={theme.colors.primaryDark} to={theme.colors.primary} style={{ borderRadius: radii.hero, padding: 20, gap: 12 }}>
          <SectionLabel color="accent">{t('track.yourDriver')}</SectionLabel>
          <Text size={26} weight={800} color="white">{agent.name}</Text>
          {agent.phone ? (
            <View style={{ gap: 10 }}>
              <Button label={t('track.callDriver')} icon="📞" variant="primaryBlock" fullWidth onPress={() => Linking.openURL(`tel:${agent.phone}`)} />
              <Button label={t('common.whatsapp')} icon="💬" variant="secondaryBlock" fullWidth onPress={() => Linking.openURL(`https://wa.me/${agent.phone!.replace(/\D/g, '')}`)} />
            </View>
          ) : null}
        </Gradient>
      ) : null}

      {/* order details: items, then muted label / bold value rows */}
      <DetailCard title={t('track.orderDetails')}>
        {o.items.map((it) => (
          <OrderLineRow key={`${it.product_id}:${it.variant_id}`} item={it} onOpen={(href) => router.push(href as never)} />
        ))}
        <DetailRow label={t('track.ordered')} value={`${formatDate(o.created_at)}, ${formatTime(o.created_at)}`} />
        <DetailRow label={t('checkout.sumSubtotal')} value={formatRs(o.subtotal)} />
        <DetailRow label={t('checkout.sumDelivery')} value={formatRs(o.delivery_fee)} />
        {o.payment_method ? <DetailRow label={t('track.payment')} value={t(`track.pay.${o.payment_method}`, { defaultValue: o.payment_method })} /> : null}
        <DetailRow label={t('checkout.sumTotal')} value={formatRs(o.total_amount)} strong last={!o.address} />
        {o.address ? <DetailRow label={t('track.deliverTo')} value={o.address} last /> : null}
      </DetailCard>

      <SlipCard order={o} />

      {o.can_cancel ? <Button label={t('orders.cancel')} variant="logout" fullWidth loading={cancel.isPending} onPress={doCancel} /> : null}
      <Button label={t('track.continueShopping')} variant="secondaryBlock" fullWidth onPress={() => router.replace('/')} />
    </Screen>
  );
}
