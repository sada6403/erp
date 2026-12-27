// v1.1 B: the wallet spend code. The app asks the server to text it (to the customer's own mobile; the agent route goes to the MEMBER),
// the order carries it, and the checkout explains the wallet / cash-on-delivery split.
const mockPost = jest.fn(async (..._a: unknown[]) => ({ data: { expires_in_seconds: 300, resend_in_seconds: 45, phone_masked: '077****001' } }));
jest.mock('../src/api/instance', () => ({ getClient: () => ({ get: jest.fn(), post: (...a: unknown[]) => mockPost(...a), delete: jest.fn() }) }));
jest.mock('../src/lib/storage', () => ({ zustandStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } }));

import en from '../src/i18n/en.json';
import { agentApi, smartbuyApi } from '../src/api/endpoints';
import { splitKey, walletCodeReady } from '../src/features/shop/WalletOtpBox';
import { formatRs } from '../src/lib/money';

describe('wallet spend code', () => {
  beforeEach(() => mockPost.mockClear());

  it('asks for the code with no phone number in the request (the server uses the customer\'s own mobile)', async () => {
    const r = await smartbuyApi.walletSpendOtp();
    expect(mockPost.mock.calls[0][0]).toBe('/wallet/spend-otp');
    expect(mockPost.mock.calls[0][1]).toEqual({});
    expect(r.resend_in_seconds).toBe(45);
  });

  it('an agent asks through the verified proxy session, ids escaped', async () => {
    await agentApi.proxyWalletOtp('s 1');
    expect(mockPost.mock.calls[0][0]).toBe('/agent/proxy/s%201/wallet-otp');
  });

  it('the order is allowed only with exactly six digits', () => {
    expect(walletCodeReady('123456')).toBe(true);
    for (const bad of ['', '12345', '1234567', '12345a', ' 12345']) expect(walletCodeReady(bad)).toBe(false);
  });

  it('explains the split: wallet covers X, the rest Y by cash on delivery', () => {
    expect(splitKey(600)).toBe('walletOtp.split');
    expect(splitKey(0)).toBe('walletOtp.splitNone');
    const text = en.walletOtp.split.replace('{{wallet}}', formatRs(1000, { decimals: 2 })).replace('{{rest}}', formatRs(600, { decimals: 2 }));
    expect(text).toBe('Wallet covers Rs 1,000.00, remaining Rs 600.00 by cash on delivery.');
  });

  it('every wallet-code error has a friendly message', () => {
    for (const code of ['WALLET_OTP_REQUIRED', 'WALLET_OTP_INVALID', 'WALLET_OTP_EXPIRED', 'WALLET_OTP_LOCKED', 'WALLET_OTP_TOO_SOON', 'WALLET_OTP_LIMIT', 'NO_PHONE', 'SMS_BLOCKED', 'SMS_UNAVAILABLE']) {
      expect((en.errors as Record<string, string>)[code]).toBeTruthy();
    }
  });
});
