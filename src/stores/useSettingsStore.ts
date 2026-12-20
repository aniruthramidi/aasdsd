import { create } from 'zustand';
import { getSecureItem, setSecureItem } from '@/services/storage';

const BACKEND_URL_KEY = 'tunely.backendUrl';

export const DEFAULT_BACKEND_URL = 'https://tunely-henna.vercel.app';
export const ENV_BACKEND_URL =
  process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/$/, '') || DEFAULT_BACKEND_URL;
const NO_BACKEND_SENTINEL = '__tunely_no_backend__';

export function normalizeBackendUrl(raw: string): string {
  let url = raw.trim().replace(/\/$/, '');
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url;
}

interface SettingsState {
  backendUrl: string;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  setBackendUrl: (url: string) => Promise<void>;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  backendUrl: ENV_BACKEND_URL,
  hydrated: false,

  hydrate: async () => {
    try {
      const saved = await getSecureItem(BACKEND_URL_KEY);
      set({ backendUrl: saved === NO_BACKEND_SENTINEL ? '' : saved ? normalizeBackendUrl(saved) : ENV_BACKEND_URL, hydrated: true });
    } catch {
      set({ hydrated: true });
    }
  },

  setBackendUrl: async (raw) => {
    const url = normalizeBackendUrl(raw);
    set({ backendUrl: url });
    try {
      await setSecureItem(BACKEND_URL_KEY, url || NO_BACKEND_SENTINEL);
    } catch {
      // Keep the in-memory value even if persistence fails.
    }
  },
}));

export const getBackendUrl = () => useSettingsStore.getState().backendUrl;
export const useBackendUrl = () => useSettingsStore((s) => s.backendUrl);
export const useIsApiConfigured = () =>
  useSettingsStore((s) => s.backendUrl.length > 0);
