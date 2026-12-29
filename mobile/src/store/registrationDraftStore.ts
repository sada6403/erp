import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { RegistrationBillPreview } from '@contracts/memberRegistration';
import { zustandStorage } from '@/lib/storage';
import { uuid } from './outboxStore';

/**
 * The agent's "Register customer" form, saved on the phone as they type (v1.1 internal testing A1). Before this the form lived in component state,
 * so leaving the screen (opening the members list, a notification, the phone back button) threw away everything typed, and the First payment bill
 * with it. The draft survives navigation, closing the app and a restart. It holds a customer's name, phone, NIC and address, so it is dropped on
 * logout, after a completed registration, from the "Clear draft" link, and automatically after DRAFT_TTL_MS.
 * `eventId` is the one-id-per-attempt key the server uses to make a retry safe: keeping it with the draft means a retry after navigating away still
 * cannot register the customer twice.
 */
export const DRAFT_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export interface RegistrationDraft {
  schemeId: string | null;
  name: string;
  phone: string;
  nic: string;
  address: string;
  notes: string;
  /** The First payment bill page the agent had open (nothing is created until it is completed). */
  bill: RegistrationBillPreview | null;
  eventId: string;
  confirmExisting: 'ask' | 'yes' | null;
  savedAt: number;
}

interface DraftState extends RegistrationDraft {
  patch: (p: Partial<Omit<RegistrationDraft, 'savedAt'>>) => void;
  clear: () => void;
}

const blank = (): RegistrationDraft => ({ schemeId: null, name: '', phone: '', nic: '', address: '', notes: '', bill: null, eventId: uuid(), confirmExisting: null, savedAt: 0 });

/** Something worth keeping was typed (an untouched form is not a "draft"). */
export const draftHasData = (d: Pick<RegistrationDraft, 'name' | 'phone' | 'nic' | 'address' | 'notes' | 'bill'>): boolean =>
  !!(d.name.trim() || d.phone.trim() || d.nic.trim() || d.address.trim() || d.notes.trim() || d.bill);

export const draftExpired = (savedAt: number, now = Date.now()): boolean => savedAt > 0 && now - savedAt > DRAFT_TTL_MS;

export const useRegistrationDraft = create<DraftState>()(
  persist(
    (set) => ({
      ...blank(),
      patch: (p) => set((s) => ({ ...s, ...p, savedAt: Date.now() })),
      clear: () => set({ ...blank() }),
    }),
    {
      name: 'agent.registrationDraft.v1',
      version: 1,
      storage: createJSONStorage(() => zustandStorage),
      partialize: (s) => ({ schemeId: s.schemeId, name: s.name, phone: s.phone, nic: s.nic, address: s.address, notes: s.notes, bill: s.bill, eventId: s.eventId, confirmExisting: s.confirmExisting, savedAt: s.savedAt }),
      // a stale draft is dropped when it is loaded
      merge: (persisted, current) => {
        const p = persisted as Partial<RegistrationDraft> | undefined;
        if (!p || draftExpired(p.savedAt ?? 0)) return current;
        return { ...current, ...p };
      },
    },
  ),
);
