import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { FlashListRef } from '@shopify/flash-list';
import type { ProductListItemDto } from '@contracts/catalog';
import { useTheme } from '@/theme';
import { Text } from '@/components/Text';
import { ActiveOrderCard } from '@/components/launch';
import { useSessionStore } from '@/store/sessionStore';
import { useOrders } from '@/features/shop/hooks';
import { CategoryPills, FlashDealsHeader, ProductGrid, SearchBox, SmartBuyPromo } from '@/features/shop/ShopParts';
import { FeaturedRail, NewArrivalsRail } from '@/features/shop/HomeRails';
import { BannerCarousel } from '@/features/banners/BannerCarousel';
import { useHomeLayout, useProducts } from '@/features/shop/hooks';
import { activeDeals } from '@/features/shop/deals';
import { useWatermark } from '@/features/common/hooks';
import { qk } from '@/query/keys';

/**
 * Shop home. The search box is always first; the other sections follow the order and on/off switches the shop owner sets
 * in the POS (App Control > Home page). Sections before "flash deals" sit above the product grid, the rest below it.
 */
/** Greeting + the order that is on its way (first thing a returning customer wants to see). */
function Welcome() {
  const { t } = useTranslation();
  const router = useRouter();
  const user = useSessionStore((s) => s.user);
  const orders = useOrders();
  const active = (orders.data?.items ?? []).find((o) => o.stage !== 'delivered' && o.stage !== 'cancelled');
  const first = (user?.name || '').trim().split(/\s+/)[0];
  return (
    <View style={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 8, gap: 14 }}>
      <View>
        <Text size={16} weight={600} color="textMuted">{t('home.welcomeBack')}</Text>
        <Text size={28} weight={800} lineHeightRatio={1.2} style={{ marginTop: 2 }}>{first ? t('home.hi', { name: first }) : t('home.hello')} 👋</Text>
      </View>
      {active ? <ActiveOrderCard order={active} onPress={() => router.push({ pathname: '/orders/[id]', params: { id: active.id } })} /> : null}
    </View>
  );
}

export default function HomeScreen() {
  const theme = useTheme();
  const listRef = useRef<FlashListRef<ProductListItemDto>>(null);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string | null>(null);
  const sections = useHomeLayout();
  const { items, isLoading, isError, refetch } = useProducts({ q, categoryId: cat });
  const { endsAt } = activeDeals(items);
  useWatermark({
    catalog: [qk.catalog.products],
    categories: [qk.catalog.categories],
    banners: [qk.catalog.banners],
    company: [qk.company],
  });

  const render = (key: string): React.ReactNode => {
    switch (key) {
      case 'banners':
        return <BannerCarousel key={key} />;
      case 'categories':
        return (
          <View key={key} style={{ backgroundColor: theme.colors.surface, marginHorizontal: -10, paddingHorizontal: 16, paddingBottom: 12 }}>
            <CategoryPills selected={cat} onSelect={setCat} />
          </View>
        );
      case 'flash_deals':
        return endsAt ? <FlashDealsHeader key={key} endsAt={endsAt} /> : null;
      case 'smartbuy_promo':
        return <SmartBuyPromo key={key} />;
      case 'new_arrivals':
        return <NewArrivalsRail key={key} items={items} />;
      case 'featured':
        return <FeaturedRail key={key} items={items} />;
      default:
        return null;
    }
  };
  const enabled = sections.filter((s) => s.enabled);
  const split = enabled.findIndex((s) => s.key === 'flash_deals');
  const above = split === -1 ? enabled : enabled.slice(0, split + 1);
  const below = split === -1 ? [] : enabled.slice(split + 1);

  const header = (
    <View>
      <View style={{ marginHorizontal: -10 }}><Welcome /></View>
      <View>
        <View style={{ backgroundColor: theme.colors.surface, marginHorizontal: -10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 }}>
          <SearchBox value={q} onChange={setQ} />
        </View>
        {above.filter((s) => s.key !== 'flash_deals').map((s) => render(s.key))}
      </View>
      {above.some((s) => s.key === 'flash_deals') ? render('flash_deals') : null}
    </View>
  );
  const footer = <View>{below.map((s) => render(s.key))}</View>;
  return <ProductGrid listRef={listRef} items={items} loading={isLoading} error={isError} onRetry={refetch} header={header} footer={footer} />;
}
