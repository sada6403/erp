import {storage} from '@/lib/storage';
import React, { useState, useEffect } from 'react';
import { Image } from 'expo-image';
import { Pressable, ScrollView, View } from 'react-native';
import { useForm } from 'react-hook-form';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { makeStyles, radii, shadows, useTheme } from '@/theme';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { FormField } from '@/components/FormField';
import { zodResolver } from '@/lib/zodResolver';
import { errorMessage } from '@/lib/errors';
import { toAppError } from '@/api/client';
import { ENV } from '@/lib/env';
import { authApi } from '@/api/endpoints';
import { useSessionStore } from '@/store/sessionStore';
import { useUiStore } from '@/store/uiStore';
import { homeRouteFor, login, register, viaPushExplainer } from './session';
import { forgotIdentifierError, forgotOutcome } from './forgotFlow';
import { KeyboardAvoid } from '@/components/KeyboardAvoid';
import { perf, perfNow } from '@/lib/perf';
import { useCompany, useInviteOnly } from '@/features/common/hooks';
import { HeroCard, LangToggle } from '@/components/launch';
import { loginSchema, registerSchema, resetSchema, type LoginForm, type RegisterForm } from './schemas';
import { Field } from '@/components/ui';

const logo = require('../../../assets/logo.jpg');

/** The demo pre-fills the sign-in form; only with dev mocks (never in a real build). */
const rememberKey = `auth.rememberedIdentifier:${ENV.apiBaseUrl}:${ENV.appKey}`;
const DEV_LOGIN = __DEV__ && ENV.useMocks ? { identifier: '0771234567', password: 'dev-password' } : { identifier: '', password: '' };

type Mode = 'login' | 'register' | 'forgot' | 'reset';
type ForgotState = { identifier: string; error?: string; sent: 'none' | 'branch' };
type ResetVia = 'email' | 'sms';

const useStyles = makeStyles((t) => ({
  nav: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.colors.surfaceBorder },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: radii.hero,
    backgroundColor: t.colors.surfaceSubtle,
    borderWidth: 1,
    borderColor: t.colors.surfaceBorder,
  },
  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: t.colors.surfaceBorder, marginBottom: 14 },
  tab: { flex: 1, minHeight: 48, padding: 10, alignItems: 'center', justifyContent: 'center' },
  tabLine: { position: 'absolute', bottom: -1, left: '10%', right: '10%', height: 2, backgroundColor: t.colors.primary },
  demo: { marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: t.colors.surfaceBorder, borderStyle: 'dashed' },
  check: { width: 16, height: 16, borderRadius: radii.xs - 1, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  demoRow: { flexDirection: 'row', gap: 6 },
  demoCard: {
    flex: 1,
    minHeight: 58,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.colors.surfaceSubtle,
    borderWidth: 1.5,
    borderColor: t.colors.surfaceBorder,
    borderRadius: radii.chip,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
}));

/** Login screen with Sign in / Sign up tabs. ONE identifier field: mobile number, member number or agent code. */
export function AuthScreen({ initialMode = 'login' }: { initialMode?: Mode }) {
  const s = useStyles();
  const theme = useTheme();
  const { t } = useTranslation();
  const company = useCompany();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const showToast = useUiStore((x) => x.showToast);
  const inviteOnly = useInviteOnly();
  // Invite-only: there is no public sign-up, so a /register link just shows sign-in.
  const [chosenMode, setModeState] = useState<Mode>(initialMode);
  const mode: Mode = inviteOnly && chosenMode === 'register' ? 'login' : chosenMode;
  const [show, setShow] = useState(false);
  const setMode=(value:Mode)=>{setShow(false);setModeState(value === 'register' && inviteOnly ? 'login' : value)};
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [forgotId, setForgotId] = useState('');
  const [resetVia, setResetVia] = useState<ResetVia>('email');
  const [forgot, setForgot] = useState<ForgotState>({ identifier: '', sent: 'none' });

  const loginForm = useForm<LoginForm>({ resolver: zodResolver(loginSchema), defaultValues: DEV_LOGIN, mode: 'onTouched' });
  useEffect(()=>{try{const remembered=storage.getItem(rememberKey);if(remembered)loginForm.setValue('identifier',remembered)}catch{}},[loginForm]);

  const regForm = useForm<RegisterForm>({ resolver: zodResolver(registerSchema), defaultValues: { name: '', phone: '', password: '' } });
  const resetForm = useForm<{ code: string; password: string }>({ resolver: zodResolver(resetSchema), defaultValues: { code: '', password: '' } });

  const finish = (user: Parameters<typeof homeRouteFor>[0], welcome: string) => {
    showToast(welcome);
    const pending = useSessionStore.getState().pendingRoute;
    const home = homeRouteFor(user);
    if (pending && home === '/') {
      useSessionStore.getState().setPendingRoute(null);
      router.replace(viaPushExplainer(pending) as never);
    } else {
      router.replace(viaPushExplainer(home) as never);
    }
  };

  const doLogin = async (identifier: string, password: string) => {
    setBusy(true);
    const t0 = perfNow();
    perf('login:submit');
    try {
      const res = await login(identifier, password);
      perf('login:response+session stored', t0);
      try{if(remember)storage.setItem(rememberKey,identifier.trim());else storage.removeItem(rememberKey)}catch{}
      loginForm.setValue('password','');
      finish(res.user, t('auth.welcome', { name: res.user.name }));
      perf('login:navigated', t0);
    } catch (e) {
      showToast(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const onLogin = loginForm.handleSubmit((v) => doLogin(v.identifier, v.password));
  const onRegister = regForm.handleSubmit(async (v) => {
    setBusy(true);
    try {
      const res = await register(v);
      finish(res.user, t('auth.created', { name: res.user.name }));
    } catch (e) {
      showToast(toAppError(e).status === 409 ? t('auth.phoneTaken') : errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  });

  /** "Forgot password?" opens its own step (never a silent toast): the identifier typed on Sign in carries over. */
  const openForgot = () => {
    setForgot({ identifier: loginForm.getValues('identifier').trim(), sent: 'none' });
    setMode('forgot');
  };

  const onForgot = async () => {
    const id = (mode === 'reset' ? forgotId : forgot.identifier).trim();
    const err = forgotIdentifierError(id);
    if (err) {
      setForgot((f) => ({ ...f, error: err }));
      return;
    }
    setBusy(true);
    try {
      const res = await authApi.forgot({ identifier: id });
      setForgotId(id);
      const kind = forgotOutcome(res).kind;
      if (kind === 'email_code' || kind === 'sms_code') {
        setResetVia(kind === 'sms_code' ? 'sms' : 'email');
        resetForm.reset({ code: '', password: '' });
        setMode('reset');
      } else {
        setForgot({ identifier: id, sent: 'branch' });
        setMode('forgot');
      }
    } catch (e) {
      showToast(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const onReset = resetForm.handleSubmit(async (v) => {
    setBusy(true);
    try {
      await authApi.forgotReset({ identifier: forgotId, code: v.code, new_password: v.password });
      showToast(t('auth.resetDone'));
      setMode('login');
    } catch (e) {
      showToast(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  });

  const eye = (
    <Pressable accessibilityRole="button" accessibilityLabel={t('auth.togglePassword')} onPress={() => setShow((v) => !v)} hitSlop={10} style={{ paddingVertical: 4, paddingHorizontal: 6 }}>
      <Text size={16} color="textMuted">👁️</Text>
    </Pressable>
  );

  const tab = (key: 'login' | 'register', label: string) => (
    <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: mode === key }} hitSlop={{ top: 2, bottom: 2 }} style={s.tab} onPress={() => setMode(key)}>
      <Text size={12} weight={700} color={mode === key ? 'primary' : 'textMuted'}>
        {label}
      </Text>
      {mode === key ? <View style={s.tabLine} /> : null}
    </Pressable>
  );

  const showBack = !inviteOnly && router.canGoBack();
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.pageFill }}>
      {/* solid brand bar: logo left, EN / தமிழ் right */}
      <View style={{ backgroundColor: theme.colors.primary, paddingTop: Math.max(10, insets.top + 6), paddingBottom: 12, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {showBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t('auth.back')} hitSlop={8} onPress={() => router.back()} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: theme.colors.glass25, alignItems: 'center', justifyContent: 'center' }}>
            <Text size={18} weight={800} color="white">←</Text>
          </Pressable>
        ) : null}
        <View style={{ width: 46, height: 46, borderRadius: 23, overflow: 'hidden', backgroundColor: theme.colors.surface, borderWidth: 2, borderColor: theme.colors.glass30 }}>
          <Image source={logo} style={{ width: '100%', height: '100%' }} contentFit="cover" accessibilityLabel={t('app.name')} />
        </View>
        <View style={{ flex: 1 }} />
        <LangToggle />
      </View>
      <KeyboardAvoid>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 16, paddingBottom: 36 + insets.bottom }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <HeroCard
          label={mode === 'register' ? t('auth.signUp') : t('auth.signIn')}
          title={company?.name || t('app.name')}
          sub={mode === 'register' ? t('auth.subtitleRegister') : mode === 'reset' ? t(resetVia === 'sms' ? 'auth.subtitleResetSms' : 'auth.subtitleReset') : t('auth.subtitle')}
        />

        <View style={{ backgroundColor: theme.colors.surface, borderRadius: radii.lg, padding: 20, borderWidth: 1, borderColor: theme.colors.divider, ...shadows.soft }}>
        {!inviteOnly && (mode === 'login' || mode === 'register') ? (
          <View style={s.tabs}>
            {tab('login', t('auth.signIn'))}
            {tab('register', t('auth.signUp'))}
          </View>
        ) : null}

        {mode === 'login' ? (
          <View>
            <FormField control={loginForm.control} name="identifier" label={t('auth.identifier')} left="👤" placeholder={t('auth.identifierPlaceholder')} autoCapitalize="none" autoCorrect={false} />
            <FormField control={loginForm.control} name="password" label={t('auth.password')} left="🔒" placeholder="••••••••" secureTextEntry={!show} right={eye} autoCapitalize="none" />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, marginBottom: 16 }}>
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: remember }} hitSlop={{ top: 12, bottom: 12, right: 12 }} onPress={() => setRemember((v) => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={[s.check, { borderColor: theme.colors.primary, backgroundColor: remember ? theme.colors.primary : theme.colors.surface }]}>
                  {remember ? <Text size={10} weight={800} color="white">✓</Text> : null}
                </View>
                <Text size={12} weight={600} color="textMuted">{t('auth.rememberMe')}</Text>
              </Pressable>
              <Pressable accessibilityRole="link" hitSlop={{ top: 12, bottom: 12, left: 12 }} onPress={openForgot}>
                <Text size={11.5} weight={700} color="primary" style={{ textDecorationLine: 'underline' }}>{t('auth.forgot')}</Text>
              </Pressable>
            </View>
            <Button label={`${t('auth.signIn')} ➔`} variant="loginBlock" fullWidth loading={busy} onPress={onLogin} style={{ marginTop: 6 }} />

            {__DEV__ && ENV.useMocks ? (
              <View style={s.demo}>
                <Text size={11} weight={700} color="textMuted" style={{ marginBottom: 8 }}>⚡ Quick Login (Demo):</Text>
                <View style={s.demoRow}>
                  {[
                    { icon: '🛒', label: 'Customer', id: '0771234567' },
                    { icon: '💎', label: 'Smart Buy', id: 'NP-1042' },
                    { icon: '🛵', label: 'Field Agent', id: 'NP-AG-204' },
                  ].map((d) => (
                    <Pressable key={d.id} accessibilityRole="button" accessibilityLabel={d.label} style={s.demoCard} onPress={() => doLogin(d.id, 'dev-password')}>
                      <Text size={16} style={{ marginBottom: 2 }}>{d.icon}</Text>
                      <Text size={11} weight={700} style={{ marginBottom: 2 }}>{d.label}</Text>
                      <Text size={10} weight={700} color="primary">{t('header.login')}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        ) : null}

        {mode === 'register' ? (
          <View>
            <FormField control={regForm.control} name="name" label={t('auth.fullName')} placeholder={t('auth.fullNamePlaceholder')} />
            <FormField control={regForm.control} name="phone" label={t('auth.mobile')} placeholder="07XXXXXXXX" keyboardType="phone-pad" />
            <FormField control={regForm.control} name="password" label={t('auth.password')} placeholder={t('auth.createPassword')} secureTextEntry={!show} right={eye} autoCapitalize="none" hint={t('auth.passwordHint')} />
            <Button label={`${t('auth.createAccount')} ➔`} variant="loginBlock" fullWidth loading={busy} onPress={onRegister} style={{ marginTop: 6 }} />
          </View>
        ) : null}

        {mode === 'forgot' ? (
          <View>
            <Text size={15} weight={800} style={{ marginBottom: 6 }}>{forgot.sent === 'branch' ? t('auth.forgotSentTitle') : t('auth.forgotTitle')}</Text>
            {forgot.sent === 'branch' ? (
              <View>
                <Text size={13} color="textMuted" style={{ marginBottom: 16 }}>{t('auth.forgotSentBranch')}</Text>
                <Button label={t('auth.backToSignIn')} onPress={() => setMode('login')} />
              </View>
            ) : (
              <View>
                <Text size={12} color="textMuted" style={{ marginBottom: 12 }}>{t('auth.forgotSub')}</Text>
                <Field
                  label={t('auth.identifier')}
                  left="👤"
                  placeholder={t('auth.identifierPlaceholder')}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={forgot.identifier}
                  onChangeText={(v) => setForgot({ identifier: v, sent: 'none' })}
                  error={forgot.error}
                />
                <Button label={t('auth.sendResetRequest')} loading={busy} onPress={onForgot} />
                <Button label={t('auth.backToSignIn')} variant="link" onPress={() => setMode('login')} />
              </View>
            )}
          </View>
        ) : null}

        {mode === 'reset' ? (
          <View>
            <Text size={15} weight={800} style={{ marginBottom: 12 }}>{t('auth.resetTitle')}</Text>
            <Text size={12} color="textMuted" style={{ marginBottom: 12 }}>{t(resetVia === 'sms' ? 'auth.forgotSentSms' : 'auth.forgotSentEmail')}</Text>
            <FormField control={resetForm.control} name="code" label={t('auth.code')} keyboardType="number-pad" maxLength={6} />
            <FormField control={resetForm.control} name="password" label={t('auth.newPassword')} secureTextEntry={!show} right={eye} autoCapitalize="none" />
            <Button label={t('auth.resetPassword')} loading={busy} onPress={onReset} />
            <Button label={t('auth.resendCode')} variant="link" loading={busy} onPress={onForgot} />
            <Button label={t('common.cancel')} variant="link" onPress={() => setMode('login')} />
          </View>
        ) : null}
        </View>
        {inviteOnly && (mode === 'login' || mode === 'forgot') ? (
          <View style={{ backgroundColor: theme.colors.container, borderRadius: radii.lg, padding: 16, gap: 4 }}>
            <Text size={15} weight={800}>{t('auth.inviteTitle')}</Text>
            <Text size={14} color="textMuted" lineHeightRatio={1.4}>{t('auth.inviteBody')}</Text>
          </View>
        ) : null}
      </ScrollView>
      </KeyboardAvoid>
    </View>
  );
}
