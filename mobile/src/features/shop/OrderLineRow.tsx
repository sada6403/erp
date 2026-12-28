import React from 'react';
import { Pressable, View } from 'react-native';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import type { OrderItemDto } from '@contracts/orders';
import { useTheme, radii } from '@/theme';
import { Text } from '@/components/Text';
import { emojiFor } from '@/components/ProductCard';
import { formatQty, formatRs } from '@/lib/money';

/** Product page route for an order line (the same route the catalog uses). */
export const orderLineProductHref = (it: Pick<OrderItemDto, 'product_id'>) => `/product/${it.product_id}`;

/** One order line: small thumbnail + name x qty + line total. Tapping it opens that product's page. */
export function OrderLineRow({ item, onOpen }: { item: OrderItemDto; onOpen: (href: string) => void }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const label = `${item.name}${item.variant_name ? ` · ${item.variant_name}` : ''}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t('orders.openProduct')}
      onPress={() => onOpen(orderLineProductHref(item))}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}
    >
      <View style={{ width: 44, height: 44, borderRadius: radii.chip, overflow: 'hidden', backgroundColor: theme.colors.fill, alignItems: 'center', justifyContent: 'center' }}>
        {item.thumbnail_url ? (
          <Image source={{ uri: item.thumbnail_url }} style={{ width: '100%', height: '100%' }} contentFit="cover" cachePolicy="disk" recyclingKey={item.product_id} accessibilityLabel={item.name} />
        ) : (
          <Text size={22}>{emojiFor(item.name)}</Text>
        )}
      </View>
      <Text size={12} style={{ flex: 1 }}>
        {label} × {formatQty(item.quantity, item.unit)}
      </Text>
      <Text size={12} color="textMuted">
        {formatRs(item.line_total)}
      </Text>
    </Pressable>
  );
}
