import React from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { QuoteLineDto } from '@contracts/orders';
import { Text } from '@/components/Text';
import { Badge } from '@/components/ui';
import { formatQty, formatRs } from '@/lib/money';
import { useTheme } from '@/theme';

const QTY_W = 72;
const PRICE_W = 92;

/**
 * The products of an order on the place-order screen: name (up to two lines) on the left, quantity and line price in their own aligned columns, and a problem
 * (out of stock, not enough stock, ...) as a separate tag under the name, never inside it. Totals are drawn by the caller, below a divider.
 */
export function QuoteItemList({ lines }: { lines: QuoteLineDto[] }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View accessibilityLabel={t('checkout.itemsTitle')}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.surfaceBorder }}>
        <Text size={11} weight={700} color="textMuted" style={{ flex: 1 }}>{t('checkout.colItem')}</Text>
        <Text size={11} weight={700} color="textMuted" style={{ width: QTY_W, textAlign: 'right' }}>{t('checkout.colQty')}</Text>
        <Text size={11} weight={700} color="textMuted" style={{ width: PRICE_W, textAlign: 'right' }}>{t('checkout.colPrice')}</Text>
      </View>
      {lines.map((l, i) => (
        <View key={`${l.product_id}:${l.variant_id}`} style={{ paddingVertical: 10, borderBottomWidth: i === lines.length - 1 ? 0 : 1, borderBottomColor: theme.colors.surfaceBorder }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
            <View style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
              <Text size={13} weight={700} numberOfLines={2} color={l.issue ? 'textMuted' : 'textMain'}>{l.name}</Text>
              {l.variant_name ? <Text size={11} color="textMuted" numberOfLines={1}>{l.variant_name}</Text> : null}
            </View>
            <Text size={12} color="textMuted" numberOfLines={1} style={{ width: QTY_W, textAlign: 'right' }}>{`× ${formatQty(l.quantity, l.unit)}`}</Text>
            <Text size={13} weight={700} numberOfLines={1} color={l.issue ? 'textMuted' : 'textMain'} style={{ width: PRICE_W, textAlign: 'right' }}>{formatRs(l.line_total)}</Text>
          </View>
          {l.issue ? (
            <View style={{ alignSelf: 'flex-start', marginTop: 6 }}>
              <Badge label={t(`checkout.issue.${l.issue}`)} bg="errorBg" fg="error" />
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}
