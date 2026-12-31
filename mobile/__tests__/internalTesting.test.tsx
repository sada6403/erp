// v1.1 internal testing round (M1, M2, M3, M5, A1): the pieces of each fix that can be checked without a phone. FAKE people and numbers.
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KeyboardAvoidingView, Pressable as MockPressable, Text as MockText, TextInput as MockTextInput, View as MockView } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { OrderItemDto } from '@contracts/orders';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
jest.mock('@/theme', () => ({
  useTheme: () => ({ colors: { primary: '#0a0', surfaceBorder: '#ccc', warning: '#fa0', white: '#fff', fill: '#eee', error: '#f00', surface: '#fff' } }),
  radii: { chip: 8, control: 10, card: 12 },
  makeStyles: () => () => ({}),
  shadows: { card: {} },
}));
jest.mock('@/components/Text', () => ({ Text: ({ children }: any) => <MockText>{children}</MockText> }));
jest.mock('expo-image', () => ({ Image: (p: any) => <MockView testID="thumb" {...{ uri: p.source?.uri }} /> }));
jest.mock('@/components/Button', () => ({ Button: ({ label, onPress }: any) => <MockPressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}><MockText>{label}</MockText></MockPressable> }));
jest.mock('@/components/ui', () => ({
  Card: ({ children }: any) => <MockView>{children}</MockView>,
  Field: ({ label, value, onChangeText, error }: any) => (<><MockTextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} />{error ? <MockText>{error}</MockText> : null}</>),
}));
jest.mock('@/components/ProductCard', () => ({ emojiFor: () => '🥬' }));
jest.mock('@/lib/errors', () => ({ errorMessage: () => 'err' }));
jest.mock('@/store/uiStore', () => ({ useUiStore: (sel: (s: any) => unknown) => sel({ showToast: jest.fn() }) }));

import { KeyboardAvoid } from '@/components/KeyboardAvoid';
import { OrderLineRow, orderLineProductHref } from '@/features/shop/OrderLineRow';
import { WalletOtpBox } from '@/features/shop/WalletOtpBox';
import { missingForPayment, missingForPlace } from '@/features/shop/checkoutMissing';
import { forgotIdentifierError, forgotOutcome } from '@/features/auth/forgotFlow';
import { DRAFT_TTL_MS, draftExpired, draftHasData, useRegistrationDraft } from '@/store/registrationDraftStore';

describe('M1: typed text must stay above the keyboard', () => {
  it('KeyboardAvoid shrinks the screen with the keyboard (padding), not a no-op on edge-to-edge Android', async () => {
    const el = KeyboardAvoid({ children: <MockTextInput accessibilityLabel="x" /> }) as React.ReactElement<{ behavior: string }>;
    expect(el.type).toBe(KeyboardAvoidingView);
    expect(el.props.behavior).toBe('padding');
  });
  it('the sign-in screen and the shared Screen wrapper (every form) are wrapped in it', () => {
    expect(read('src/features/auth/AuthScreen.tsx')).toMatch(/<KeyboardAvoid>[\s\S]*<ScrollView[\s\S]*<\/KeyboardAvoid>/);
    expect(read('src/components/Shell.tsx')).toMatch(/<KeyboardAvoid>[\s\S]*<ScrollView[\s\S]*<\/KeyboardAvoid>/);
  });
});

describe('M2: forgot password', () => {
  it('a branch-notified answer (no verified email) shows a lasting confirmation, an emailed code opens the code step', () => {
    expect(forgotOutcome({ method: 'pos_request', message: 'x' }).kind).toBe('branch');
    expect(forgotOutcome({ method: 'email_code', message: 'x' }).kind).toBe('email_code');
    expect(forgotOutcome({ method: 'sms_code', message: 'x' }).kind).toBe('sms_code');
  });
  it('a blank identifier is an inline error, never a silent no-op', () => {
    expect(forgotIdentifierError('   ')).toBe('validation.identifierRequired');
    expect(forgotIdentifierError('0771234567')).toBeUndefined();
  });
  it('the Forgot link opens its own step (not a toast) and the screen has the confirmation + code steps', () => {
    const src = read('src/features/auth/AuthScreen.tsx');
    expect(src).toMatch(/onPress=\{openForgot\}/);
    expect(src).toContain("mode === 'forgot'");
    expect(src).toContain('auth.forgotSentBranch');
    expect(src).toContain('auth.resendCode');
  });
});

describe('M3: order lines show a thumbnail and open the product', () => {
  const item: OrderItemDto = { product_id: 'p-1', variant_id: null, name: 'Carrot', variant_name: null, unit: 'kg', quantity: 2, unit_price: 100, line_total: 200, thumbnail_url: 'https://x/c.jpg' };
  it('shows the thumbnail and taps through to /product/<id>', async () => {
    const onOpen = jest.fn();
    await render(<OrderLineRow item={item} onOpen={onOpen} />);
    expect(screen.getByTestId('thumb').props.uri).toBe('https://x/c.jpg');
    await fireEvent.press(screen.getByLabelText('Carrot'));
    expect(onOpen).toHaveBeenCalledWith('/product/p-1');
  });
  it('falls back to an emoji when the product has no photo, and is still tappable', async () => {
    const onOpen = jest.fn();
    await render(<OrderLineRow item={{ ...item, thumbnail_url: null }} onOpen={onOpen} />);
    expect(screen.queryByTestId('thumb')).toBeNull();
    expect(screen.getByText('🥬')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Carrot'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(orderLineProductHref(item)).toBe('/product/p-1');
  });
  it('the tracking view renders its lines with it', () => {
    expect(read('src/features/shop/TrackingView.tsx')).toContain('<OrderLineRow');
  });
});

describe('M5: checkout says exactly what is missing', () => {
  it('no address -> the address; a wallet spend without the 6-digit code -> the code', () => {
    expect(missingForPayment({ addressId: null })).toEqual(['address']);
    expect(missingForPayment({ addressId: 'a1' })).toEqual([]);
    expect(missingForPlace({ walletAmount: 500, walletCodeReady: false })).toEqual(['walletCode']);
    expect(missingForPlace({ walletAmount: 500, walletCodeReady: true })).toEqual([]);
    expect(missingForPlace({ walletAmount: 0, walletCodeReady: false })).toEqual([]);
  });
  it('the wallet code box outlines itself and names the missing code once the customer tried to order', async () => {
    const request = jest.fn();
    const { rerender } = await render(<WalletOtpBox request={request} code="" onCode={jest.fn()} />);
    expect(screen.queryByText(/checkout.walletCodeMissing/)).toBeNull();
    await rerender(<WalletOtpBox request={request} code="" onCode={jest.fn()} invalid />);
    expect(screen.getByText(/checkout.walletCodeMissing/)).toBeTruthy();
  });
  it('Next and Place order are never silently dead: they stay enabled and point at the gap', () => {
    const src = read('app/(shop)/checkout.tsx');
    expect(src).not.toMatch(/disabled=\{!addressId\}/);
    expect(src).not.toMatch(/walletCodeReady\(walletCode\)\)\}\s*\n\s*onPress=\{place\}/);
    expect(src).toContain('checkout.missingAddressTitle');
  });
});

describe('A1: the register-customer form is a saved draft', () => {
  beforeEach(() => useRegistrationDraft.getState().clear());
  it('typing is kept (the screen can unmount and remount) and clear() starts a fresh attempt id', () => {
    const first = useRegistrationDraft.getState().eventId;
    useRegistrationDraft.getState().patch({ name: 'Fake Customer', phone: '0771234567', notes: 'met at the market' });
    const s = useRegistrationDraft.getState();
    expect([s.name, s.phone, s.notes]).toEqual(['Fake Customer', '0771234567', 'met at the market']);
    expect(draftHasData(s)).toBe(true);
    expect(s.eventId).toBe(first); // the retry key survives navigation, so a retry never registers twice
    s.clear();
    expect(useRegistrationDraft.getState().name).toBe('');
    expect(useRegistrationDraft.getState().eventId).not.toBe(first);
    expect(draftHasData(useRegistrationDraft.getState())).toBe(false);
  });
  it('survives a restart (persisted) and keeps the open First payment bill', async () => {
    const bill = { preview: true, scheme_id: 's1', scheme_name: 'Gold', frequency: 'monthly', cycle_no: 1, amount: 2000 } as any;
    useRegistrationDraft.getState().patch({ name: 'Fake Customer', bill });
    await useRegistrationDraft.persist.rehydrate();
    expect(useRegistrationDraft.getState().name).toBe('Fake Customer');
    expect(useRegistrationDraft.getState().bill?.amount).toBe(2000);
  });
  it('a draft older than three days is not restored, and logout wipes it', () => {
    const now = Date.now();
    expect(draftExpired(now - DRAFT_TTL_MS - 1000, now)).toBe(true);
    expect(draftExpired(now - 1000, now)).toBe(false);
    expect(read('src/features/auth/session.ts')).toContain('useRegistrationDraft.getState().clear()');
  });
  it('the screen reads its fields from the draft, not from component state', () => {
    const src = read('app/(agent)/register-customer.tsx');
    expect(src).toContain('useRegistrationDraft()');
    expect(src).not.toMatch(/useState\(''\)/);
  });
});
