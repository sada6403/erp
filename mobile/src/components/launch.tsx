import React from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { OrderSummaryDto } from '@contracts/orders';
import { radii, shadows, useTheme, type ThemeColors } from '@/theme';
import { useThemeStore } from '@/store/themeStore';
import { Text } from './Text';
import { Gradient } from './Gradient';

/**
 * Launch design system (v1.1): the few building blocks every customer, agent and manager screen shares.
 * Cards, buttons and the header/tab bar live in ui.tsx / Button.tsx / Shell.tsx; this file adds the parts the reference design needs.
 * Colours and radii only ever come from the theme (brand colours stay TK Fresh Choice's own).
 */

/** Small-caps accent label above a heading ("TRACK", "YOUR ACTIVE ORDERS"). */
/** Small-caps section label. Default is a dark amber (readable on the light page); pass color="accent" on dark/brand surfaces. */
export function SectionLabel({ children, color = 'warningText', style }: { children: string; color?: keyof ThemeColors; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style}>
      <Text size={12} weight={800} color={color} letterSpacing={1.2} accessibilityRole="header">
        {children.toUpperCase()}
      </Text>
    </View>
  );
}

/** Greeting / hero heading: big bold title with an optional muted line under it. */
export function Heading({ title, sub, light }: { title: string; sub?: string; light?: boolean }) {
  return (
    <View>
      <Text size={26} weight={800} color={light ? 'white' : 'textMain'} lineHeightRatio={1.2}>{title}</Text>
      {sub ? <Text size={15} color={light ? 'glassText' : 'textMuted'} lineHeightRatio={1.4} style={{ marginTop: 6 }}>{sub}</Text> : null}
    </View>
  );
}

/** Dark brand card at the top of a page (label + title + sub), like the reference's "Where is my order?" card. */
export function HeroCard({ label, title, sub, children }: { label?: string; title: string; sub?: string; children?: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Gradient from={theme.colors.primaryDark} to={theme.colors.primary} style={[{ borderRadius: radii.hero, padding: 20, gap: 10 }, shadows.soft]}>
      {label ? <SectionLabel color="accent">{label}</SectionLabel> : null}
      <Heading title={title} sub={sub} light />
      {children}
    </Gradient>
  );
}

export function StatusPill({ label, tone = 'info' }: { label: string; tone?: 'info' | 'success' | 'warning' | 'error' }) {
  const m = { info: ['container', 'primary'], success: ['successBg', 'successText'], warning: ['warningBg', 'warningText'], error: ['errorBg', 'error'] } as const;
  const theme = useTheme();
  const [bg, fg] = m[tone];
  return (
    <View style={{ backgroundColor: theme.colors[bg], borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 5, alignSelf: 'flex-start' }}>
      <Text size={12} weight={800} color={fg} letterSpacing={0.4} numberOfLines={1}>{label.toUpperCase()}</Text>
    </View>
  );
}

/** Muted label left, bold value right, thin divider underneath. */
export function DetailRow({ label, value, last, strong }: { label: string; value: React.ReactNode; last?: boolean; strong?: boolean }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingVertical: 13, borderBottomWidth: last ? 0 : 1, borderBottomColor: theme.colors.surfaceBorder }}>
      <Text size={15} color="textMuted" style={{ flexShrink: 1 }}>{label}</Text>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text size={strong ? 17 : 15} weight={strong ? 800 : 700} align="right" style={{ flex: 1 }}>{String(value)}</Text>
      ) : (
        <View style={{ flex: 1, alignItems: 'flex-end' }}>{value}</View>
      )}
    </View>
  );
}

/** White rounded card holding DetailRows (pass rows as children). */
export function DetailCard({ title, children, style }: { title?: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const theme = useTheme();
  return (
    <View style={[{ backgroundColor: theme.colors.surface, borderRadius: radii.lg, paddingHorizontal: 18, paddingVertical: 16, borderWidth: 1, borderColor: theme.colors.divider }, shadows.soft, style]}>
      {title ? <Text size={18} weight={800} style={{ marginBottom: 4 }}>{title}</Text> : null}
      {children}
    </View>
  );
}

export const ORDER_STEP_KEYS = ['placed', 'assigned', 'on_the_way', 'delivered'] as const;
/** Which step an order is on (0..3). Confirmed and packed both read as "Assigned"; -1 = cancelled (no progress to show). */
export function stepIndexFor(stage: OrderSummaryDto['stage']): number {
  switch (stage) {
    case 'placed': return 0;
    case 'confirmed':
    case 'packed': return 1;
    case 'out_for_delivery': return 2;
    case 'delivered': return 3;
    default: return -1;
  }
}

/** Placed -> Assigned -> On the way -> Delivered: filled nodes up to the current step, outlined after, joined by a line. */
export function OrderStepper({ stage }: { stage: OrderSummaryDto['stage'] }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const at = stepIndexFor(stage);
  if (at < 0) return null;
  const n = ORDER_STEP_KEYS.length;
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={t(`stepper.${ORDER_STEP_KEYS[at]}`)} accessibilityValue={{ min: 0, max: n - 1, now: at }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: 22 }}>
        {ORDER_STEP_KEYS.map((k, i) => {
          const done = i < at;
          const current = i === at;
          return (
            <React.Fragment key={k}>
              <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: done ? theme.colors.accent : current ? theme.colors.primary : theme.colors.surface, borderWidth: 2, borderColor: done ? theme.colors.accent : current ? theme.colors.primary : theme.colors.slate300 }}>
                {current ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.accent }} /> : null}
              </View>
              {i < n - 1 ? <View style={{ flex: 1, height: 3, backgroundColor: i < at ? theme.colors.accent : theme.colors.slate200 }} /> : null}
            </React.Fragment>
          );
        })}
      </View>
      <View style={{ flexDirection: 'row', marginTop: 8 }}>
        {ORDER_STEP_KEYS.map((k, i) => (
          <Text key={k} size={13} weight={i <= at ? 700 : 500} color={i <= at ? 'textMain' : 'textSubtle'} align="center" style={{ flex: 1 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            {t(`stepper.${k}`)}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** EN / தமிழ் segmented switch for the header (Sinhala stays available in Settings). */
export function LangToggle() {
  const theme = useTheme();
  const language = useThemeStore((s) => s.language);
  const setLanguage = useThemeStore((s) => s.setLanguage);
  const opt = (code: 'en' | 'ta', label: string) => {
    const on = language === code;
    return (
      <Pressable key={code} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} hitSlop={{ top: 6, bottom: 6 }} onPress={() => setLanguage(code)}
        style={{ minHeight: 34, minWidth: 52, paddingHorizontal: 14, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? theme.colors.white : 'transparent' }}>
        <Text size={14} weight={800} color={on ? 'primaryDark' : 'white'}>{label}</Text>
      </Pressable>
    );
  };
  return (
    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', alignItems: 'center', padding: 3, borderRadius: radii.pill, backgroundColor: theme.colors.glass25, borderWidth: 1, borderColor: theme.colors.glass30 }}>
      {opt('en', 'EN')}
      {opt('ta', 'தமிழ்')}
    </View>
  );
}

/** One active order: number, status pill, stepper and a "tap to see live status" hint. */
export function ActiveOrderCard({ order, onPress }: { order: OrderSummaryDto; onPress: () => void }) {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${t('orders.order')} ${order.order_number}`} onPress={onPress}
      style={({ pressed }) => [{ backgroundColor: theme.colors.surface, borderRadius: radii.lg, padding: 18, gap: 14, borderWidth: 2, borderColor: theme.colors.goldBorder, opacity: pressed ? 0.94 : 1 }, shadows.soft]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <Text size={16} weight={800} style={{ flex: 1 }} numberOfLines={1}>{`#${order.order_number}`}</Text>
        <StatusPill label={t(`orders.stage.${order.stage}`)} />
      </View>
      <OrderStepper stage={order.stage} />
      <Text size={14} color="textMuted">{t('stepper.tap')}</Text>
    </Pressable>
  );
}
