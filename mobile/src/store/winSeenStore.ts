import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { zustandStorage } from '@/lib/storage';

/** The winner announcements this phone has already shown "Congratulations, you won!" for (once per win). */
interface Seen { ids: string[]; mark: (id: string) => void; clear: () => void }
export const useWinSeen = create<Seen>()(persist(
  (set) => ({ ids: [], mark: (id) => set((s) => (s.ids.includes(id) ? s : { ids: [...s.ids, id].slice(-50) })), clear: () => set({ ids: [] }) }),
  { name: 'win-seen', storage: createJSONStorage(() => zustandStorage), partialize: (s) => ({ ids: s.ids }) },
));
