import { create } from 'zustand';
import { getOAuthConfig, isTokenExpired, refreshStoredTokens } from '@/services/auth';
import { deleteSecureItem, getSecureItem, setSecureItem } from '@/services/storage';
import type { AuthStatus, StoredTokens, UserProfile } from '@/types/music';

const STORAGE_KEYS = {
  tokens: 'tunely.auth.tokens',
  mode: 'tunely.auth.mode',
  profile: 'tunely.auth.profile',
} as const;

const DEMO_USER: UserProfile = {
  id: 'demo-user',
  displayName: 'Alex Rivera',
  handle: '@alex.tunely',
  planLabel: 'Demo Library',
};

const OAUTH_FALLBACK_USER: UserProfile = {
  id: 'oauth-user',
  displayName: 'Tunely Listener',
  handle: '@connected',
  planLabel: 'OAuth Connected',
};

interface AuthState {
  status: AuthStatus;
  isDemo: boolean;
  user: UserProfile | null;
  tokens: StoredTokens | null;
  authError: string | null;

  hydrate: () => Promise<void>;
  signInAsDemo: () => Promise<void>;
  signInWithTokens: (tokens: StoredTokens, profile?: UserProfile) => Promise<void>;
  setAuthError: (message: string | null) => void;
  signOut: () => Promise<void>;
  getValidAccessToken: () => Promise<string | null>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'hydrating',
  isDemo: false,
  user: null,
  tokens: null,
  authError: null,

  hydrate: async () => {
    try {
      const mode = await getSecureItem(STORAGE_KEYS.mode);
      if (mode === 'demo') {
        set({
          status: 'authenticated',
          isDemo: true,
          user: DEMO_USER,
          tokens: null,
          authError: null,
        });
        return;
      }

      const rawTokens = await getSecureItem(STORAGE_KEYS.tokens);
      if (rawTokens) {
        const tokens = JSON.parse(rawTokens) as StoredTokens;
        const rawProfile = await getSecureItem(STORAGE_KEYS.profile);
        const user = rawProfile
          ? (JSON.parse(rawProfile) as UserProfile)
          : OAUTH_FALLBACK_USER;

        set({
          status: 'authenticated',
          isDemo: false,
          user,
          tokens,
          authError: null,
        });
        return;
      }
    } catch {
      // Fall through to unauthenticated state
    }

    set({
      status: 'unauthenticated',
      isDemo: false,
      user: null,
      tokens: null,
      authError: null,
    });
  },

  signInAsDemo: async () => {
    await setSecureItem(STORAGE_KEYS.mode, 'demo');
    await deleteSecureItem(STORAGE_KEYS.tokens);
    await deleteSecureItem(STORAGE_KEYS.profile);

    set({
      status: 'authenticated',
      isDemo: true,
      user: DEMO_USER,
      tokens: null,
      authError: null,
    });
  },

  signInWithTokens: async (tokens, profile = OAUTH_FALLBACK_USER) => {
    await setSecureItem(STORAGE_KEYS.mode, 'oauth');
    await setSecureItem(STORAGE_KEYS.tokens, JSON.stringify(tokens));
    await setSecureItem(STORAGE_KEYS.profile, JSON.stringify(profile));

    set({
      status: 'authenticated',
      isDemo: false,
      user: profile,
      tokens,
      authError: null,
    });
  },

  setAuthError: (message) => {
    set({ authError: message });
  },

  signOut: async () => {
    await Promise.all([
      deleteSecureItem(STORAGE_KEYS.mode),
      deleteSecureItem(STORAGE_KEYS.tokens),
      deleteSecureItem(STORAGE_KEYS.profile),
    ]);

    set({
      status: 'unauthenticated',
      isDemo: false,
      user: null,
      tokens: null,
      authError: null,
    });
  },

  getValidAccessToken: async () => {
    const { tokens } = get();
    if (!tokens) return null;

    if (!isTokenExpired(tokens)) {
      return tokens.accessToken;
    }

    if (!tokens.refreshToken) {
      return null;
    }

    const config = getOAuthConfig();
    if (!config.isConfigured) {
      return null;
    }

    try {
      const refreshed = await refreshStoredTokens(tokens.refreshToken, config);
      await setSecureItem(STORAGE_KEYS.tokens, JSON.stringify(refreshed));
      set({ tokens: refreshed });
      return refreshed.accessToken;
    } catch {
      await get().signOut();
      return null;
    }
  },
}));
