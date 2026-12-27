// M6: "Buy for customer". The verified session lives in memory only, the cart is emptied when the mode starts and ends, and the
// API calls go to the agent's own proxy endpoints with the Idempotency-Key on the order.
const mockGet = jest.fn(async (..._a: unknown[]) => ({ data: {} }));
const mockPost = jest.fn(async (..._a: unknown[]) => ({ data: {} }));
const mockDelete = jest.fn(async (..._a: unknown[]) => ({ data: {} }));
jest.mock('../src/api/instance', () => ({ getClient: () => ({ get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a), delete: (...a: unknown[]) => mockDelete(...a) }) }));
jest.mock('../src/lib/storage', () => ({ zustandStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } }));

import type { ProxySessionDto } from '../../backend/lib/app/contracts/agent';
import { agentApi } from '../src/api/endpoints';
import { qk } from '../src/query/keys';
import { liveSession, useOnBehalfStore } from '../src/store/onBehalfStore';
import { useCartStore } from '../src/store/cartStore';

const session = (expires: number): ProxySessionDto => ({
  session_id: 's1', member_id: 'm1', customer_name: 'Anula', expires_at: new Date(expires).toISOString(),
  wallet: { balance: 1000, reserved: 0, available: 1000 }, address: { recipient_name: 'Anula', phone: '0771110001', line1: '10 Temple Road' },
});
const product = { productId: 'p1', name: 'Tea', unitPrice: 100, unit: 'pcs', saleBy: 'normal' as const };

describe('buy for customer', () => {
  beforeEach(() => { mockGet.mockClear(); mockPost.mockClear(); mockDelete.mockClear(); useOnBehalfStore.getState().end(); useCartStore.getState().clear(); });

  it('empties the cart when the mode starts and when it ends, and keeps nothing once ended', () => {
    useCartStore.getState().add(product, 1);
    useOnBehalfStore.getState().start(session(Date.now() + 60_000));
    expect(useCartStore.getState().lines).toHaveLength(0);
    useCartStore.getState().add(product, 2);
    expect(useCartStore.getState().lines).toHaveLength(1);
    useOnBehalfStore.getState().end();
    expect(useCartStore.getState().lines).toHaveLength(0);
    expect(useOnBehalfStore.getState().session).toBeNull();
  });

  it('treats a session past its expiry as no session', () => {
    expect(liveSession(session(Date.now() + 60_000))).not.toBeNull();
    expect(liveSession(session(Date.now() - 1))).toBeNull();
    expect(liveSession(null)).toBeNull();
  });

  it('calls the agent proxy endpoints with the ids escaped and the Idempotency-Key on the order', async () => {
    await agentApi.proxyStart('m/1', { nic: '199012304567', phone: '0771110001' });
    await agentApi.proxyQuote('s 1', { items: [{ product_id: 'p1', quantity: 2 }] });
    await agentApi.proxyOrder('s 1', { items: [{ product_id: 'p1', quantity: 2 }], wallet_amount: 100 }, 'key-1');
    await agentApi.proxyEnd('s 1');
    await agentApi.memberProxyOrders('m1');
    expect(mockPost.mock.calls.map((c) => c[0])).toEqual(['/agent/members/m%2F1/proxy-session', '/agent/proxy/s%201/quote', '/agent/proxy/s%201/orders']);
    expect(mockPost.mock.calls[2][2]).toEqual({ headers: { 'Idempotency-Key': 'key-1' } });
    expect(mockDelete.mock.calls[0][0]).toBe('/agent/proxy/s%201');
    expect(mockGet.mock.calls[0][0]).toBe('/agent/members/m1/proxy-orders');
  });

  it('keeps the orders list under the agent cache root (wiped on logout)', () => {
    expect(qk.agent.memberProxyOrders('m1')[0]).toBe('agent');
  });
});
