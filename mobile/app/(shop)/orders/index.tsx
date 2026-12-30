import React, { useState } from 'react';
import { TextInput, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { radii, shadows, useTheme } from '@/theme';
import { Text, useBodyFont } from '@/components/Text';
import { Button } from '@/components/Button';
import { Card, EmptyState, ErrorState, SkeletonList } from '@/components/ui';
import { ActiveOrderCard, HeroCard, SectionLabel, StatusPill } from '@/components/launch';
import { Screen } from '@/components/Shell';
import { selectIsLoggedIn, useSessionStore } from '@/store/sessionStore';
import { useUiStore } from '@/store/uiStore';
import { formatRs } from '@/lib/money';
import { formatDate } from '@/lib/format';
import { useOrders } from '@/features/shop/hooks';
import { findOrderByNumber } from '@/features/shop/orderLookup';

const isActive = (stage: string) => stage !== 'delivered' && stage !== 'cancelled';

/** Track tab: look an order up by its number, see the orders on their way, then the history. Server list, cached for offline. */
export default function OrdersScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const body = useBodyFont(600);
  const router = useRouter();
  const showToast = useUiStore((s) => s.showToast);
  const loggedIn = useSessionStore(selectIsLoggedIn);
  const { data, isLoading, isError, refetch, isRefetching } = useOrders();
  const [number, setNumber] = useState('');
  if (!loggedIn) return <Redirect href="/login" />;
  const items = data?.items ?? [];
  const active = items.filter((o) => isActive(o.stage));
  const past = items.filter((o) => !isActive(o.stage));
  const open = (id: string) => router.push({ pathname: '/orders/[id]', params: { id } });
  const track = () => {
    const hit = findOrderByNumber(items, number);
    if (hit) open(hit.id);
    else showToast(t('track.notFound'));
  };

  return (
    <Screen onRefresh={refetch} refreshing={isRefetching}>
      <HeroCard label={t('track.label')} title={t('track.title')} sub={t('track.sub')} />

      <Card padding={20} style={{ gap: 12 }}>
        <Text size={16} weight={800}>{t('track.orderNumber')}</Text>
        <TextInput
          value={number}
          onChangeText={setNumber}
          placeholder={t('track.orderNumberPh')}
          placeholderTextColor={theme.colors.textSubtle}
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="search"
          onSubmitEditing={track}
          accessibilityLabel={t('track.orderNumber')}
          style={{ minHeight: 56, borderRadius: radii.control, borderWidth: 1.5, borderColor: theme.colors.surfaceBorder, backgroundColor: theme.colors.surfaceSubtle, paddingHorizontal: 16, fontSize: 17, fontFamily: body, color: theme.colors.textMain }}
        />
        <Button label={t('track.trackOrder')} icon="📍" variant="primaryBlock" fullWidth onPress={track} disabled={number.trim().length === 0} />
      </Card>

      {isLoading ? (
        <SkeletonList rows={3} />
      ) : isError && !data ? (
        <ErrorState onRetry={() => refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon="📦" title={t('orders.empty')} actionLabel={t('cart.startShopping')} onAction={() => router.navigate('/')} />
      ) : (
        <>
          {active.length > 0 ? (
            <View style={{ gap: 12 }}>
              <Text size={20} weight={800}>{t('track.active')}</Text>
              {active.map((o) => <ActiveOrderCard key={o.id} order={o} onPress={() => open(o.id)} />)}
            </View>
          ) : (
            <Text size={15} color="textMuted">{t('track.noneActive')}</Text>
          )}
          {past.length > 0 ? (
            <View style={{ gap: 12 }}>
              <SectionLabel color="textMuted">{t('track.history')}</SectionLabel>
              {past.map((o) => (
                <Card key={o.id} onPress={() => open(o.id)} accessibilityLabel={`${t('orders.order')} ${o.order_number}`} style={{ gap: 6, ...shadows.soft }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <Text size={16} weight={800} style={{ flex: 1 }} numberOfLines={1}>{`#${o.order_number}`}</Text>
                    <StatusPill label={t(`orders.stage.${o.stage}`)} tone={o.stage === 'delivered' ? 'success' : 'error'} />
                  </View>
                  <Text size={14} color="textMuted">{`${formatDate(o.created_at)} · ${t('orders.items', { count: o.item_count })} · ${formatRs(o.total_amount)}`}</Text>
                </Card>
              ))}
            </View>
          ) : null}
        </>
      )}
    </Screen>
  );
}
