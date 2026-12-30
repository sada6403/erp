// v1.1 launch build: login-first + invite-only, the SMS-first login hand-over (WhatsApp fallback) and the shared design system. FAKE people and numbers.
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Linking, Text as MockText, View as MockView } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, string>) => (o ? `${k}|${Object.values(o).join('|')}` : k) }) }));
jest.mock('@/theme', () => {
  const colors = new Proxy({}, { get: (_t, k) => `#${String(k).length.toString(16).padStart(6, '0')}` });
  return { useTheme: () => ({ colors }), radii: new Proxy({}, { get: () => 8 }), makeStyles: () => () => ({}), shadows: new Proxy({}, { get: () => ({}) }) };
});
jest.mock('@/components/Text', () => ({ Text: ({ children, accessibilityLabel }: any) => <MockText accessibilityLabel={accessibilityLabel}>{children}</MockText>, legibleSize: jest.requireActual('../src/components/Text').legibleSize }));
jest.mock('@/components/Gradient', () => ({ Gradient: ({ children }: any) => <MockView>{children}</MockView> }));
jest.mock('@/store/themeStore', () => ({ useThemeStore: (sel: (s: any) => unknown) => sel({ language: 'en', setLanguage: jest.fn() }) }));
jest.mock('@/store/uiStore', () => ({ useUiStore: (sel: (s: any) => unknown) => sel({ showToast: jest.fn() }) }));

import { ORDER_STEP_KEYS, OrderStepper, stepIndexFor } from '@/components/launch';
import { findOrderByNumber, normalizeOrderNumber } from '@/features/shop/orderLookup';
import { maskPassword, toWhatsAppNumber, whatsAppLoginUrl } from '@/features/agent/credentials';
import { CredentialsFallback } from '@/features/agent/CredentialsFallback';
import { resolveInviteOnly } from '@/lib/inviteOnly';
import { legibleSize } from '@/components/Text';

describe('login-first + invite-only', () => {
  it('the server switch wins; otherwise the build default (invite-only at launch)', () => {
    expect(resolveInviteOnly(null, true)).toBe(true);
    expect(resolveInviteOnly(undefined, true)).toBe(true);
    expect(resolveInviteOnly(false, true)).toBe(false); // public sign-up re-opened from the server, no rebuild
    expect(resolveInviteOnly(true, false)).toBe(true);
  });
  it('the build flag defaults to ON and INVITE_ONLY=0 turns it off', () => {
    const cfg = read('app.config.ts');
    expect(cfg).toContain("const INVITE_ONLY = process.env.INVITE_ONLY !== '0'");
    expect(cfg).toContain('inviteOnly: INVITE_ONLY');
    expect(read('src/lib/env.ts')).toContain('inviteOnly: extra.inviteOnly ?? true');
  });
  it('a signed-out phone is sent to the login screen from every layout and frame (no guest browse)', () => {
    expect(read('src/components/RoleLayout.tsx')).toMatch(/if \(!user\) return <Redirect href="\/login" \/>/);
    expect(read('src/components/Shell.tsx')).toMatch(/if \(!loggedIn\) return <Redirect href="\/login" \/>/);
    expect(read('app/(shop)/orders/index.tsx')).toContain('<Redirect href="/login" />');
  });
  it('the sign-in screen hides sign-up (tabs, /register) when invite-only and explains how to get an account', () => {
    const src = read('src/features/auth/AuthScreen.tsx');
    expect(src).toContain('useInviteOnly()');
    expect(src).toMatch(/initialMode === 'register' && inviteOnly \? 'login'/);
    expect(src).toMatch(/!inviteOnly && \(mode === 'login' \|\| mode === 'register'\)/);
    expect(src).toContain("t('auth.inviteBody')");
  });
  it('the register API refuses with INVITE_ONLY when the server switch is on, and /status reports it', () => {
    expect(read('../backend/app/api/app/v1/auth/register/route.ts')).toMatch(/flag\(\(await getSettings\(company\)\)\.invite_only\)\) fail\(403, 'INVITE_ONLY'/);
    expect(read('../backend/app/api/app/v1/status/route.ts')).toContain("invite_only: s.invite_only === '' ? null : flag(s.invite_only)");
  });
});

describe('SMS-first login hand-over with a WhatsApp fallback', () => {
  it('turns a Sri Lankan mobile into a wa.me number and builds the link', () => {
    expect(toWhatsAppNumber('0771234567')).toBe('94771234567');
    expect(toWhatsAppNumber('+94 77 123 4567')).toBe('94771234567');
    expect(toWhatsAppNumber('12345')).toBeNull();
    expect(whatsAppLoginUrl('0771234567', 'hi there')).toBe('https://wa.me/94771234567?text=hi%20there');
    expect(whatsAppLoginUrl('nope', 'x')).toBeNull();
  });
  it('masks a password at its own length (min 8)', () => {
    expect(maskPassword('Ab3dEf9h')).toBe('••••••••');
    expect(maskPassword('Ab3')).toBe('••••••••');
    expect(maskPassword('Ab3dEf9hJk')).toHaveLength(10);
  });
  it('shows the password masked until Show is tapped, and sends it only through the WhatsApp link', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    await render(<CredentialsFallback userId="NP-9" password="Zq7Xp2Lm" phone="0771234567" appName="Shop" />);
    expect(screen.queryByText('Zq7Xp2Lm')).toBeNull();
    expect(screen.getByText('••••••••')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('reg.sendWhatsApp'));
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0][0])).toContain('https://wa.me/94771234567?text=');
    expect(decodeURIComponent(String(open.mock.calls[0][0]))).toContain('NP-9');
    await fireEvent.press(screen.getByLabelText('reg.showPassword'));
    expect(screen.getByText('Zq7Xp2Lm')).toBeTruthy();
    open.mockRestore();
  });
  it('the registration screen only renders the fallback when the server sent credentials, never stores them', () => {
    const src = read('app/(agent)/register-customer.tsx');
    expect(src).toContain('done.login_fallback ?');
    const comp = read('src/features/agent/CredentialsFallback.tsx') + read('src/features/agent/credentials.ts');
    expect(comp).not.toMatch(/console\.|storage|setItem|writeJson/);
  });
});

describe('design system', () => {
  it('maps order stages to the four labelled steps (confirmed/packed read as Assigned, cancelled shows none)', () => {
    expect(ORDER_STEP_KEYS).toEqual(['placed', 'assigned', 'on_the_way', 'delivered']);
    expect(['placed', 'confirmed', 'packed', 'out_for_delivery', 'delivered', 'cancelled'].map((s) => stepIndexFor(s as never))).toEqual([0, 1, 1, 2, 3, -1]);
  });
  it('the stepper shows all four labels', async () => {
    await render(<OrderStepper stage="out_for_delivery" />);
    for (const k of ORDER_STEP_KEYS) expect(screen.getByText(`stepper.${k}`)).toBeTruthy();
  });
  it('nothing renders below 12 sp and the 12-14 sp body sizes are lifted by 1', () => {
    expect([9, 10, 11, 11.5, 12, 13, 14, 15, 18].map(legibleSize)).toEqual([12, 12, 12, 12, 13, 14, 15, 15, 18]);
  });
  it('looks an order up by what the customer types', () => {
    const orders = [{ order_number: 'SG202612300AEAB15FF2' }, { order_number: 'SG202612290BBBB0001' }];
    expect(normalizeOrderNumber(' #sg2026 1230 ')).toBe('SG20261230');
    expect(findOrderByNumber(orders, '#sg202612300aeab15ff2')).toBe(orders[0]);
    expect(findOrderByNumber(orders, 'BBBB0001')).toBe(orders[1]); // the tail of the number is enough
    expect(findOrderByNumber(orders, 'zz')).toBeNull();
    expect(findOrderByNumber(orders, 'NOPE-123')).toBeNull();
  });
  it('the customer tab bar is Home / Order / Track / Account, and the header carries the language switch', () => {
    const shell = read('src/components/Shell.tsx');
    expect(shell).toMatch(/labelKey: 'nav\.home'[\s\S]*labelKey: 'nav\.order'[\s\S]*labelKey: 'nav\.track'[\s\S]*labelKey: 'nav\.account'/);
    expect(shell).toContain('<LangToggle />');
  });
});
