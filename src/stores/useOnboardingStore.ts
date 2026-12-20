import { create } from 'zustand';
import { deleteSecureItem, getSecureItem, setSecureItem } from '@/services/storage';

const STORAGE_KEY = 'tunely.onboarding.v1';

export const PREFERRED_LANGUAGES = [
  'Hindi',
  'Telugu',
  'Tamil',
  'Punjabi',
  'English',
  'Malayalam',
  'Kannada',
  'Bengali',
  'Marathi',
] as const;

export type PreferredLanguage = (typeof PREFERRED_LANGUAGES)[number];

export interface FavouriteArtist {
  /** Backend/YouTube Music artist id when picked from search; null for suggested chips. */
  id: string | null;
  name: string;
  thumbnailUrl?: string | null;
}

export interface OnboardingPreferences {
  favouriteArtists: FavouriteArtist[];
  languages: string[];
}

interface PersistedOnboarding extends OnboardingPreferences {
  completed: boolean;
}

interface OnboardingState extends OnboardingPreferences {
  /** False until the persisted value has been read on launch. */
  hydrated: boolean;
  completed: boolean;
  hydrate: () => Promise<void>;
  /** Save preferences and mark onboarding complete (also used for edits). */
  complete: (preferences: OnboardingPreferences) => Promise<void>;
  /** Clear preferences and completion, so onboarding runs again. */
  reset: () => Promise<void>;
}

function sanitise(value: unknown): PersistedOnboarding {
  const raw = (value ?? {}) as Partial<PersistedOnboarding>;
  const artists = Array.isArray(raw.favouriteArtists)
    ? raw.favouriteArtists
        .filter(
          (artist): artist is FavouriteArtist =>
            Boolean(artist) && typeof artist.name === 'string' && artist.name.trim().length > 0,
        )
        .map((artist) => ({
          id: typeof artist.id === 'string' ? artist.id : null,
          name: artist.name.trim(),
          thumbnailUrl: typeof artist.thumbnailUrl === 'string' ? artist.thumbnailUrl : null,
        }))
    : [];
  const languages = Array.isArray(raw.languages)
    ? raw.languages.filter(
        (language): language is string =>
          typeof language === 'string' &&
          (PREFERRED_LANGUAGES as readonly string[]).includes(language),
      )
    : [];
  return { completed: raw.completed === true, favouriteArtists: artists, languages };
}

export const useOnboardingStore = create<OnboardingState>((set) => ({
  hydrated: false,
  completed: false,
  favouriteArtists: [],
  languages: [],

  hydrate: async () => {
    try {
      const raw = await getSecureItem(STORAGE_KEY);
      const persisted = sanitise(raw ? JSON.parse(raw) : null);
      set({ ...persisted, hydrated: true });
    } catch {
      // Unreadable storage behaves like a first launch.
      set({ hydrated: true, completed: false, favouriteArtists: [], languages: [] });
    }
  },

  complete: async (preferences) => {
    const persisted = sanitise({ ...preferences, completed: true });
    // Update in memory first so routing never waits on SecureStore.
    set({ ...persisted, hydrated: true });
    try {
      await setSecureItem(STORAGE_KEY, JSON.stringify(persisted));
    } catch {
      // Keep the in-memory value even if persistence fails.
    }
  },

  reset: async () => {
    set({ hydrated: true, completed: false, favouriteArtists: [], languages: [] });
    try {
      await deleteSecureItem(STORAGE_KEY);
    } catch {
      // In-memory state is already cleared.
    }
  },
}));
