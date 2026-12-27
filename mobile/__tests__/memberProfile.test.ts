// M5: the agent's member profile reads five read-only endpoints; their cache keys sit under the 'agent' root so they are kept for offline
// reading and wiped on logout, like the rest of the agent screens.
const mockGet = jest.fn(async (..._a: unknown[]) => ({ data: {} }));
jest.mock('../src/api/instance', () => ({ getClient: () => ({ get: (...a: unknown[]) => mockGet(...a) }) }));
jest.mock('../src/lib/storage', () => ({ zustandStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } }));

import { agentApi } from '../src/api/endpoints';
import { qk } from '../src/query/keys';

describe('agent member profile API', () => {
  beforeEach(() => mockGet.mockClear());

  it('reads each part from its own read-only endpoint, with the id escaped', async () => {
    await agentApi.memberProfile('a/b c');
    await agentApi.memberCycles('m1');
    await agentApi.memberWallet('m1');
    await agentApi.memberBills('m1', '30');
    await agentApi.memberDraws('m1');
    expect(mockGet.mock.calls.map((c) => c[0])).toEqual([
      '/agent/members/a%2Fb%20c/profile',
      '/agent/members/m1/cycles',
      '/agent/members/m1/wallet',
      '/agent/members/m1/bills',
      '/agent/members/m1/draws',
    ]);
    expect(mockGet.mock.calls[3][1]).toEqual({ params: { cursor: '30' } });
  });

  it('keeps every profile cache key under the agent root and per member', () => {
    const keys = [qk.agent.memberProfile('m1'), qk.agent.memberCycles('m1'), qk.agent.memberWallet('m1'), qk.agent.memberBills('m1'), qk.agent.memberDraws('m1')];
    for (const k of keys) { expect(k[0]).toBe('agent'); expect(k).toContain('m1'); }
    expect(new Set(keys.map((k) => k.join('/'))).size).toBe(5);
    expect(qk.agent.memberProfile('m1')).not.toEqual(qk.agent.memberProfile('m2'));
  });
});
