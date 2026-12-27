// SMS opt-out: the app reads and saves the customer's own switch through the endpoint the server enforces.
const mockGet = jest.fn(async (..._a: unknown[]) => ({ data: { opted_out: false } }));
const mockPut = jest.fn(async (..._a: unknown[]) => ({ data: { opted_out: true } }));
jest.mock('../src/api/instance', () => ({ getClient: () => ({ get: (...a: unknown[]) => mockGet(...a), put: (...a: unknown[]) => mockPut(...a) }) }));

import { notificationApi } from '../src/api/endpoints';
import { qk } from '../src/query/keys';

describe('SMS opt-out', () => {
  beforeEach(() => { mockGet.mockClear(); mockPut.mockClear(); });

  it('reads the current choice from /me/sms-optout', async () => {
    expect(await notificationApi.smsOptOut()).toEqual({ opted_out: false });
    expect(String(mockGet.mock.calls[0][0])).toBe('/me/sms-optout');
  });

  it('saves the choice as a boolean and returns what the server stored', async () => {
    expect(await notificationApi.saveSmsOptOut(true)).toEqual({ opted_out: true });
    expect(mockPut).toHaveBeenCalledWith('/me/sms-optout', { opted_out: true });
  });

  it('has its own query key so saving it does not disturb the push channel switches', () => {
    expect(qk.me.smsOptOut).toEqual(['me', 'sms-optout']);
    expect(qk.me.smsOptOut).not.toEqual(qk.me.notificationSettings);
  });
});
