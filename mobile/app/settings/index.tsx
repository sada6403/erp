import React, { useEffect, useState } from 'react';
import { AppState, Linking, Pressable, View } from 'react-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useTheme, radii } from '@/theme';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { Card } from '@/components/ui';
import { Heading, SectionLabel } from '@/components/launch';
import { Frame, Screen } from '@/components/Shell';
import { LANGS } from '@/i18n';
import { ENV } from '@/lib/env';
import { formatPhone } from '@/lib/format';
import { useThemeStore } from '@/store/themeStore';
import { useSessionStore, type NavRole } from '@/store/sessionStore';
import { useIsManager } from '@/features/staff/hooks';
import { logout } from '@/features/auth/session';
import { getPermissionStatus } from '@/features/push/push';
import { authApi } from '@/api/endpoints';
import { useCompany } from '@/features/common/hooks';
import { selectIsOffline, useUiStore } from '@/store/uiStore';
import { useCheckForUpdates } from '@/features/updates/updateCheck';

/** Card title row (.settings-card-title): emoji + title, 14/800, 4 dp below. */
function CardTitle({ title }: { icon?: string; title: string }) {
  return (
    <Text size={17} weight={800} style={{ marginBottom: 6 }}>
      {title}
    </Text>
  );
}

/** Account & preferences: profile, theme, language, notifications, security, version + sign out. */
export default function SettingsScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const { check, checking } = useCheckForUpdates();
  const user = useSessionStore((s) => s.user);
  const role = useSessionStore((s) => s.activeRole);
  const branch = useSessionStore((s) => s.branchName);
  const company = useCompany();
  const setActiveRole = useSessionStore((s) => s.setActiveRole);
  const setFieldView = useSessionStore((s) => s.setFieldView);
  const isManager = useIsManager();
  const patchUser = useSessionStore((s) => s.patchUser);
  const { language, setLanguage } = useThemeStore();
  const offline = useUiStore(selectIsOffline);
  const [perm, setPerm] = useState<string>('undetermined');

  useEffect(() => {
    const read = () => getPermissionStatus().then(setPerm).catch(() => undefined);
    read();
    const sub = AppState.addEventListener('change', (st) => st === 'active' && read());
    return () => sub.remove();
  }, []);

  const pickLang = (code: (typeof LANGS)[number]['code']) => {
    setLanguage(code);
    if (user && !offline) authApi.updateMe({ language: code }).then(() => patchUser({ language: code })).catch(() => undefined);
  };
  const roles = user?.roles ?? [];
  // A manager works in the management layout only (v1.2: no switch to the field-officer tabs); everyone else keeps the role switch they have.
  const switchRoles: NavRole[] = isManager ? roles.flatMap((r) => (r === 'agent' ? (['manager'] as NavRole[]) : [r])) : roles;

  const row = (label: string, onPress: () => void, tone: 'textMain' | 'error' = 'textMain') => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={{ minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder }}>
      <Text size={15} weight={600} color={tone} style={{ flex: 1 }}>
        {label}
      </Text>
      <Text size={20} color="textMuted">
        ›
      </Text>
    </Pressable>
  );

  const accountLabel = t(`settings.accountType.${role}`);

  return (
    <Frame>
      <Screen>
        <Heading title={t('settings.title')} />
        <SectionLabel>{t('settings.secAccount')}</SectionLabel>

        {/* .user-profile-header */}
        {user ? (
          <Card radius={radii.card} padding={16}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <View style={{ width: 52, height: 52, borderRadius: radii.circle, backgroundColor: theme.colors.container, alignItems: 'center', justifyContent: 'center' }}>
                <Text size={26}>👤</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text size={20} weight={800}>
                  {user.name}
                </Text>
                <Text size={12} color="textMuted" style={{ marginTop: 2 }}>
                  {[user.phone ? formatPhone(user.phone) : user.email, accountLabel].filter(Boolean).join(' • ')}
                </Text>
                {user.member_no || user.agent_code ? (
                  <Text size={11} weight={700} color="primary" style={{ marginTop: 2 }}>
                    {user.member_no ? `${t('settings.member')} ${user.member_no}` : ''}
                    {user.member_no && user.agent_code ? ' • ' : ''}
                    {user.agent_code ? `${t('settings.agentCode')} ${user.agent_code}` : ''}
                  </Text>
                ) : null}
              </View>
            </View>
            {switchRoles.length > 1 ? (
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                {switchRoles.map((r) => (
                  <Button
                    key={r}
                    label={t(`role.${r}`)}
                    variant={role === r ? 'primarySm' : 'secondarySm'}
                    onPress={() => {
                      if (r === 'manager' || r === 'agent') setFieldView(r === 'agent');
                      setActiveRole(r);
                      router.replace(r === 'manager' ? '/mgr-dashboard' : r === 'agent' ? '/deliveries' : r === 'smartbuy' ? '/schemes' : '/');
                    }}
                  />
                ))}
              </View>
            ) : null}
          </Card>
        ) : (
          <Card radius={radii.card} padding={16}>
            <Text size={13} color="textMuted" style={{ marginBottom: 10 }}>
              {t('settings.guest')}
            </Text>
            <Button label={`${t('auth.signIn')} ➔`} variant="loginBlock" fullWidth onPress={() => router.push('/login')} />
          </Card>
        )}

        <SectionLabel>{t('settings.secPreferences')}</SectionLabel>
        {/* Language */}
        <Card radius={radii.card} padding={16}>
          <CardTitle icon="🌐" title={t('settings.langTitle')} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {LANGS.map((l) => {
              const active = language === l.code;
              return (
                <Pressable
                  key={l.code}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={l.label}
                  onPress={() => pickLang(l.code)}
                  style={{
                    flex: 1,
                    minHeight: 52,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: radii.control,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.primary : theme.colors.surfaceBorder,
                    backgroundColor: active ? theme.colors.primary : theme.colors.surfaceSubtle,
                  }}
                >
                  <Text size={15} weight={800} color={active ? 'white' : 'textMain'}>
                    {l.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Card>

        {user ? <SectionLabel>{t('settings.secNotifications')}</SectionLabel> : null}
        {user ? (
          <Card radius={radii.card} padding={16}>
            <CardTitle icon="🔔" title={t('settings.notifications')} />
            <Text size={12} color={perm === 'granted' ? 'success' : 'warning'} weight={700}>
              {perm === 'granted' ? t('settings.pushOn') : t('settings.pushOff')}
            </Text>
            {perm !== 'granted' ? <Button label={t('settings.enablePush')} variant="secondaryBlock" fullWidth style={{ marginTop: 8 }} onPress={() => router.push('/notification-permission')} /> : null}
            {row(t('settings.notificationSettings'), () => router.push('/settings/notification-settings'))}
            {row(t('notifications.inbox'), () => router.push('/notifications'))}
            {role === 'customer' || role === 'smartbuy' ? row(t('joinReq.myRequestsTitle'), () => router.push('/join-requests')) : null}
          </Card>
        ) : null}

        {user ? <SectionLabel>{t('settings.secSecurity')}</SectionLabel> : null}
        {user ? (
          <Card radius={radii.card} padding={16}>
            <CardTitle icon="🔒" title={t('settings.security')} />
            {row(t('settings.changePassword'), () => router.push('/settings/password'))}
            {row(t('settings.deleteAccount'), () => router.push('/settings/delete-account'), 'error')}
          </Card>
        ) : null}

        {company && (company.support_phone || company.support_email || company.website || company.address) ? <SectionLabel>{t('settings.secHelp')}</SectionLabel> : null}
        {/* Help & contact: everything comes from POS company settings, nothing is hard-coded in the app */}
        {company && (company.support_phone || company.support_email || company.website || company.address) ? (
          <Card radius={radii.card} padding={16}>
            <CardTitle icon="💬" title={t('settings.companyContact')} />
            <Text size={11} color="textMuted" lineHeightRatio={1.4} style={{ marginBottom: 8 }}>
              {t('settings.companyContactSub')}
            </Text>
            <Text size={13} weight={700}>{company.legal_name}</Text>
            {company.address ? <Text size={12} color="textMuted" lineHeightRatio={1.4}>{company.address}</Text> : null}
            {company.tin ? <Text size={11} color="textMuted">{t('settings.companyRegNo')}: {company.tin}</Text> : null}
            <View style={{ marginTop: 10, gap: 8 }}>
              {company.support_phone ? <Button label={`📞 ${t('settings.companyCall')}: ${company.support_phone}`} variant="secondaryBlock" fullWidth onPress={() => Linking.openURL(`tel:${company.support_phone}`)} /> : null}
              {company.support_email ? <Button label={`✉️ ${t('settings.companyEmail')}: ${company.support_email}`} variant="secondaryBlock" fullWidth onPress={() => Linking.openURL(`mailto:${company.support_email}`)} /> : null}
              {company.website ? <Button label={`🌐 ${t('settings.companyWebsite')}: ${company.website}`} variant="secondaryBlock" fullWidth onPress={() => Linking.openURL(/^https?:/i.test(company.website!) ? company.website! : `https://${company.website}`)} /> : null}
              <Button label={`🔒 ${t('settings.companyPrivacy')}`} variant="secondaryBlock" fullWidth onPress={() => Linking.openURL(company.privacy_url)} />
              <Button label={`🗑️ ${t('settings.companyDeleteInfo')}`} variant="secondaryBlock" fullWidth onPress={() => Linking.openURL(company.delete_account_url)} />
            </View>
          </Card>
        ) : null}

        <SectionLabel>{t('settings.secAbout')}</SectionLabel>
        {/* App info + sign out */}
        <Card radius={radii.card} padding={16}>
          <CardTitle icon="ℹ️" title={t('settings.aboutTitle', { app: company?.name || t('app.name'), version: Constants.expoConfig?.version ?? '1.0.0' })} />
          <Text size={11} color="textMuted" lineHeightRatio={1.4} style={{ marginBottom: 12 }}>
            {t('settings.aboutDesc', { tenant: branch ?? (company?.name || t('app.name')) })}
          </Text>
          {ENV.appEnv === 'staging' ? <Text size={12} weight={700} color="primary" style={{ marginBottom: 12 }}>🧪 {t('settings.testServer')}</Text> : null}
          <Button label={`🔄 ${checking ? t('update.checking') : t('update.check')}`} variant="secondaryBlock" fullWidth disabled={checking} onPress={check} style={{ marginBottom: 10 }} testID="check-updates" />
          {user ? (
            <Button label={`🚪 ${t('settings.logoutFull')}`} variant="logout" fullWidth onPress={() => logout().then((ok) => (ok ? router.replace('/') : useUiStore.getState().showToast(t('collect.logoutBlocked'))))} />
          ) : null}
        </Card>
      </Screen>
    </Frame>
  );
}
