import React, { useCallback } from 'react';
import { View } from 'react-native';
import { Redirect, Tabs, useFocusEffect } from 'expo-router';
import { useTheme } from '@/theme';
import { useSessionStore, type NavRole } from '@/store/sessionStore';
import { useModules, useSyncFeatures } from '@/features/common/hooks';
import { isManagerLevel, useStaffDashboard } from '@/features/staff/hooks';
import { AppHeader, RoleTabBar } from './Shell';
import { OfflineBanner } from './Overlays';
import { OnBehalfBanner } from './OnBehalfBanner';
import { HandoverWatcher } from '@/features/agent/HandoverWatcher';
import { WinWatcher } from '@/features/smartbuy/WinWatcher';

/** Expo Router only renders routes declared in the navigator, so each role lists its screens. */
const SCREENS: Record<NavRole, string[]> = {
  customer: ['index', 'cart', 'catalog', 'checkout', 'categories', 'flash-deals', 'orders/index', 'smartbuy-promo', 'order-confirmed', 'orders/[id]', 'product/[id]', 'buy-checkout'],
  smartbuy: ['schemes', 'draws', 'draw-video/[id]', 'wallet', 'spend', 'statement'],
  manager: ['mgr-dashboard', 'mgr-team', 'mgr-activity', 'mgr-visits', 'mgr-person/[id]', 'mgr-customer/[id]', 'mgr-visit/[id]', 'mgr-handovers/index', 'mgr-handovers/[id]', 'mgr-schemes', 'mgr-me'],
  agent: ['deliveries/index', 'deliveries/[id]', 'members/index', 'members/[id]', 'add-member', 'commission', 'bill/index', 'bill/[id]', 'visits', 'team', 'buy-for', 'agent-schemes'],
};

/**
 * Shared layout for the (shop), (smartbuy) and (agent) groups: header, offline banner and a Tabs
 * navigator drawn with the role's own bottom navigation. Smartbuy/agent groups redirect when the
 * session lacks the role (the server enforces it too).
 */
export function RoleLayout({ role }: { role: NavRole }) {
  const theme = useTheme();
  const user = useSessionStore((s) => s.user);
  const setActiveRole = useSessionStore((s) => s.setActiveRole);
  const modules = useModules();
  useSyncFeatures();
  const fieldView = useSessionStore((s) => s.fieldView);
  const dash = useStaffDashboard();

  useFocusEffect(
    useCallback(() => {
      setActiveRole(role);
    }, [role, setActiveRole]),
  );

  // Login-first: a signed-out phone only ever sees the sign-in screen (no guest browsing).
  if (!user) return <Redirect href="/login" />;
  if (role !== 'customer') {
    if (!user.roles.includes(role === 'manager' ? 'agent' : role)) return <Redirect href="/" />;
    // The management layout is for management levels only (the server decides the level); a manager who chose the field tabs stays in them.
    if (role === 'manager') {
      if (dash.isLoading) return null;
      if (!isManagerLevel(dash.data?.level)) return <Redirect href="/deliveries" />;
    }
    if (role === 'agent' && !fieldView && isManagerLevel(dash.data?.level)) return <Redirect href="/mgr-dashboard" />;
    if (role === 'smartbuy' && !modules.smartbuy) return <Redirect href="/" />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface }}>
      <AppHeader />
      <OnBehalfBanner />
      <OfflineBanner />
      {role === 'agent' ? <HandoverWatcher /> : null}
      {role === 'smartbuy' || (role === 'customer' && user.roles.includes('smartbuy')) ? <WinWatcher /> : null}
      <Tabs
        backBehavior="history"
        tabBar={() => <RoleTabBar role={role} />}
        screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: theme.colors.pageFill } }}
      >
        {SCREENS[role].map((name) => (
          <Tabs.Screen key={name} name={name} />
        ))}
      </Tabs>
    </View>
  );
}
