import React, { useEffect } from 'react';
import { perf } from '@/lib/perf';
import { Image } from 'expo-image';
import { Pressable, RefreshControl, ScrollView, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { Redirect, usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { makeStyles, radii, shadows, useTheme, BOTTOM_NAV_HEIGHT } from '@/theme';
import { cartLineCount, useCartStore } from '@/store/cartStore';
import { selectIsLoggedIn, useSessionStore, type NavRole } from '@/store/sessionStore';
import { useUnreadCount } from '@/features/notifications/hooks';
import { useCompany } from '@/features/common/hooks';
import { hasFeature, type FeatureKey } from '@/lib/features';
import { useIsStaff } from '@/features/staff/hooks';
import { Text } from './Text';
import { LangToggle } from './launch';
import { OfflineBanner } from './Overlays';
import { KeyboardAvoid } from './KeyboardAvoid';

const logo = require('../../assets/logo.jpg');

const useHeaderStyles = makeStyles((t) => ({
  // launch design: a solid brand-colour bar, logo on the left, language switch on the right
  bar: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: t.colors.primary,
  },
  top: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    overflow: 'hidden',
    backgroundColor: t.colors.surface,
    borderWidth: 2,
    borderColor: t.colors.glass30,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: t.colors.glass25,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 3,
    backgroundColor: t.colors.error,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));

export const HEADER_LOGO = 42;
export const HEADER_ICON = 40;
export const HEADER_ACCOUNT_W = 88;
const HEADER_GAP = 8;
const NAME_MAX = 17;
const NAME_MIN = 12;

/** Splits a name into at most two balanced lines at the space nearest the middle. One word stays on one line. */
export function splitName(name: string): [string, string?] {
  const n = name.trim().replace(/\s+/g, ' ');
  const spaces: number[] = [];
  for (let i = 0; i < n.length; i++) if (n[i] === ' ') spaces.push(i);
  if (spaces.length === 0) return [n];
  const mid = n.length / 2;
  const at = spaces.reduce((best, i) => (Math.abs(i - mid) < Math.abs(best - mid) ? i : best), spaces[0]);
  return [n.slice(0, at), n.slice(at + 1)];
}

/** Largest font (NAME_MIN..NAME_MAX) at which the longest line fits the width; never truncates with an ellipsis. */
export function nameFontSize(lines: string[], width: number): number {
  const longest = Math.max(1, ...lines.map((l) => l.length));
  return Math.max(NAME_MIN, Math.min(NAME_MAX, Math.floor(width / (longest * 0.62))));
}

/** App header, one row: [logo] ........ [bell] [EN | தமிழ்]. A solid brand bar; the company name is shown on the pages themselves. */
export function AppHeader() {
  useEffect(() => perf('header:mounted'), []);
  const s = useHeaderStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const loggedIn = useSessionStore(selectIsLoggedIn);
  const unread = useUnreadCount();
  const company = useCompany();
  return (
    <View style={[s.bar, { paddingTop: Math.max(10, insets.top + 6) }]}>
      <View style={s.top}>
        <View style={s.avatar} testID="header-company-name" accessibilityLabel={company?.name || t('app.name')}>
          <Image source={logo} style={{ width: '100%', height: '100%' }} contentFit="cover" accessibilityLabel={company?.name || t('app.name')} />
        </View>
        <View style={{ flex: 1 }} />
        {loggedIn ? (
          <Pressable accessibilityRole="button" testID="header-bell" accessibilityLabel={t('header.notifications')} hitSlop={6} onPress={() => router.push('/notifications')}>
            <View style={s.iconBtn}>
              <Text size={17}>🔔</Text>
              {unread > 0 ? (
                <View style={s.badge}>
                  <Text size={12} weight={800} color="white">
                    {unread > 99 ? '99+' : unread}
                  </Text>
                </View>
              ) : null}
            </View>
          </Pressable>
        ) : null}
        <LangToggle />
      </View>
    </View>
  );
}

interface NavItem {
  key: string;
  icon: string;
  labelKey: string;
  href: string;
  /** path prefixes that keep this tab highlighted */
  match: string[];
  /** shown only to accounts the server placed on the sales hierarchy */
  staffOnly?: boolean;
  /** hidden when the server has switched this feature off for the person (P6b) */
  feature?: FeatureKey;
}

export const NAV_ITEMS: Record<NavRole, NavItem[]> = {
  customer: [
    { key: 'shop', icon: '🏠', labelKey: 'nav.home', href: '/', match: ['/', '/product', '/catalog', '/categories', '/flash-deals', '/smartbuy-promo', '/join', '/join-requests'] },
    { key: 'cart', icon: '🛒', labelKey: 'nav.order', href: '/cart', match: ['/cart', '/checkout', '/buy-checkout'] },
    { key: 'orders', icon: '📍', labelKey: 'nav.track', href: '/orders', match: ['/orders', '/order-confirmed'] },
    { key: 'settings', icon: '👤', labelKey: 'nav.account', href: '/settings', match: ['/settings'] },
  ],
  smartbuy: [
    { key: 'schemes', icon: '💎', labelKey: 'nav.mySchemes', href: '/schemes', match: ['/schemes', '/statement', '/join', '/join-requests'] },
    { key: 'draws', icon: '🏆', labelKey: 'nav.drawVideos', href: '/draws', match: ['/draws', '/draw-video'] },
    { key: 'wallet', icon: '💰', labelKey: 'nav.passbook', href: '/wallet', match: ['/wallet'] },
    { key: 'spend', icon: '🛒', labelKey: 'nav.spendShop', href: '/spend', match: ['/spend'], feature: 'wallet_spend' },
    { key: 'settings', icon: '⚙️', labelKey: 'nav.settings', href: '/settings', match: ['/settings'] },
  ],
  manager: [
    { key: 'dash', icon: '📊', labelKey: 'mgr.nav.dashboard', href: '/mgr-dashboard', match: ['/mgr-dashboard'] },
    { key: 'team', icon: '👥', labelKey: 'mgr.nav.team', href: '/mgr-team', match: ['/mgr-team', '/mgr-person'], feature: 'team_view' },
    { key: 'activity', icon: '📈', labelKey: 'mgr.nav.activity', href: '/mgr-activity', match: ['/mgr-activity'], feature: 'team_view' },
    { key: 'schemes', icon: '💎', labelKey: 'schemeCard.nav', href: '/mgr-schemes', match: ['/mgr-schemes'], feature: 'team_view' },
    { key: 'cash', icon: '💵', labelKey: 'mgr.nav.handovers', href: '/mgr-handovers', match: ['/mgr-handovers'], feature: 'team_view' },
    { key: 'me', icon: '🙋', labelKey: 'mgr.nav.me', href: '/mgr-me', match: ['/mgr-me', '/settings'] },
  ],
  agent: [
    { key: 'deliveries', icon: '🛵', labelKey: 'nav.deliveries', href: '/deliveries', match: ['/deliveries'], feature: 'deliveries' },
    { key: 'members', icon: '👥', labelKey: 'nav.members', href: '/members', match: ['/members', '/add-member', '/agent-schemes'] },
    { key: 'visits', icon: '📍', labelKey: 'nav.visits', href: '/visits', match: ['/visits'], feature: 'visits' },
    { key: 'team', icon: '🎯', labelKey: 'nav.team', href: '/team', match: ['/team'], staffOnly: true, feature: 'team_view' },
    { key: 'earnings', icon: '📊', labelKey: 'nav.earnings', href: '/commission', match: ['/commission', '/bill'], feature: 'commission' },
    { key: 'settings', icon: '⚙️', labelKey: 'nav.settings', href: '/settings', match: ['/settings'] },
  ],
};

export function isNavActive(item: NavItem, pathname: string): boolean {
  return item.match.some((m) => (m === '/' ? pathname === '/' : pathname === m || pathname.startsWith(`${m}/`)));
}

/** Role-specific bottom navigation (62 dp tabs, emoji icon + 10 px label, tinted active pill). */
export function RoleTabBar({ role }: { role: NavRole }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const count = useCartStore((s) => cartLineCount(s.lines));
  const isStaff = useIsStaff();
  const { width } = useWindowDimensions();
  const features = useSessionStore((s) => s.features);
  const items = NAV_ITEMS[role].filter((i) => (!i.staffOnly || isStaff) && hasFeature(features, i.feature));
  const tabWidth = Math.min(items.length <= 4 ? 84 : 62, Math.floor((width - 12) / items.length));
  return (
    <View
      accessibilityRole="tablist"
      style={{
        height: BOTTOM_NAV_HEIGHT + insets.bottom,
        paddingBottom: Math.max(6, insets.bottom),
        paddingHorizontal: 6,
        flexDirection: 'row',
        justifyContent: 'space-around',
        alignItems: 'center',
        backgroundColor: theme.colors.surface,
        borderTopWidth: 1,
        borderTopColor: theme.colors.divider,
        ...shadows.soft,
      }}
    >
      {items.map((item) => {
        const active = isNavActive(item, pathname);
        const label = t(item.labelKey);
        return (
          <Pressable
            key={item.key}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: active }}
            onPress={() => router.navigate(item.href as never)}
            style={{
              flex: 1,
              maxWidth: tabWidth,
              minHeight: 48,
              borderRadius: radii.control,
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              backgroundColor: active ? theme.colors.goldBg2 : theme.colors.transparent,
            }}
          >
            {/* a fixed icon box so every emoji sits on the same centre line */}
            <View style={{ width: 30, height: 28, alignItems: 'center', justifyContent: 'center' }}>
              <Text size={22} style={{ textAlign: 'center' }}>{item.icon}</Text>
              {item.key === 'cart' && count > 0 ? (
                <View style={{ position: 'absolute', top: -4, right: -8, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: theme.colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2 }}>
                  <Text size={9} weight={800} color="white">
                    {count}
                  </Text>
                </View>
              ) : null}
            </View>
            {/* one size for every tab (11 -> 12sp after legibleSize); labels are kept short so autofit rarely kicks in */}
            <Text size={11} weight={active ? 800 : 600} color={active ? 'textMain' : 'textMuted'} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Scrollable content area (.app-viewport) with optional pull to refresh. */
export function Screen({
  children,
  onRefresh,
  refreshing,
  contentStyle,
  padded = true,
  gap = 14,
}: {
  children: React.ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  padded?: boolean;
  gap?: number;
}) {
  const theme = useTheme();
  return (
    <KeyboardAvoid>
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.pageFill }}
        contentContainerStyle={[{ padding: padded ? 20 : 0, paddingBottom: padded ? 40 : 24, gap: Math.max(gap, 16) }, contentStyle]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} colors={[theme.colors.primary]} /> : undefined}
      >
        {children}
      </ScrollView>
    </KeyboardAvoid>
  );
}

/** Header + offline banner + content + role tab bar, for screens outside the role tab groups. */
export function Frame({ children, tabs = true, header = true, role }: { children: React.ReactNode; tabs?: boolean; header?: boolean; role?: NavRole }) {
  const active = useSessionStore((s) => s.activeRole);
  const loggedIn = useSessionStore(selectIsLoggedIn);
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  // Login-first: nothing outside the sign-in screens is shown to a signed-out phone.
  if (!loggedIn) return <Redirect href="/login" />;
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface, paddingTop: header ? 0 : insets.top }}>
      {header ? <AppHeader /> : null}
      <OfflineBanner />
      <View style={{ flex: 1 }}>{children}</View>
      {tabs ? <RoleTabBar role={role ?? active} /> : null}
    </View>
  );
}
