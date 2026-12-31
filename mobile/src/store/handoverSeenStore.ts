import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { zustandStorage } from '@/lib/storage';

/** The newest accepted handover the agent has already been told about ("Handover successful" shows once per handover). undefined = never recorded on this phone. */
interface Seen { lastId: string | null | undefined; set: (id: string | null) => void; clear: () => void }
export const useHandoverSeen = create<Seen>()(persist(
  (set) => ({ lastId: undefined, set: (id) => set({ lastId: id }), clear: () => set({ lastId: undefined }) }),
  { name: 'handover-seen', storage: createJSONStorage(() => zustandStorage), partialize: (s) => ({ lastId: s.lastId }) },
));
