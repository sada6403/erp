import { create } from 'zustand';
import type { ProxySessionDto } from '@contracts/agent';
import { useCartStore } from './cartStore';

/**
 * "Buying on behalf of <customer>" mode (v1.1 M6). Lives in memory only: closing the app, logging out or the 30-minute expiry
 * ends it, and the agent verifies the customer's NIC and mobile again. The cart is emptied when the mode starts and ends, so
 * nothing from the agent's own browsing lands in the customer's order or the other way round.
 */
interface OnBehalfState {
  session: ProxySessionDto | null;
  start: (session: ProxySessionDto) => void;
  end: () => void;
}

export const useOnBehalfStore = create<OnBehalfState>()((set) => ({
  session: null,
  start: (session) => {
    useCartStore.getState().clear();
    set({ session });
  },
  end: () => {
    useCartStore.getState().clear();
    set({ session: null });
  },
}));

/** The live session, or null once its expiry has passed. */
export function liveSession(s: ProxySessionDto | null, now = Date.now()): ProxySessionDto | null {
  return s && Date.parse(s.expires_at) > now ? s : null;
}
