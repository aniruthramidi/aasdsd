import { create } from 'zustand';
import { getSecureItem, setSecureItem } from '@/services/storage';
import type { ArtworkPalette, Playlist, Track } from '@/types/music';

const CUSTOM_ARTWORKS: ArtworkPalette[] = [
  { primary: '#1E2A78', secondary: '#0A84FF', glow: '#536DFE', icon: 'musical-notes' },
  { primary: '#3B1E54', secondary: '#C77DFF', glow: '#7C6CFF', icon: 'disc' },
  { primary: '#163A3E', secondary: '#80FFDB', glow: '#2A6F72', icon: 'headset' },
  { primary: '#4A1942', secondary: '#FF758F', glow: '#C83E4D', icon: 'sparkles' },
];

const LIBRARY_KEY = 'tunely.library.v1';
const MAX_PERSISTED_TRACKS = 400;

interface PersistedLibrary {
  likedTrackIds: string[];
  playlists: Playlist[];
  recentTrackIds: string[];
  /** Saved AI-generated songs, newest first. */
  generatedTrackIds?: string[];
  /** Saved Free Music (CC/public-domain) tracks, newest first. */
  freeTrackIds?: string[];
  /** Track details for liked/playlist/recent ids, so they render offline. */
  tracks: Track[];
  playCounts?: Record<string, number>;
  estimatedListeningMs?: number;
}

interface LibraryState {
  likedTrackIds: string[];
  playlists: Playlist[];
  recentTrackIds: string[];
  /** Saved AI-generated songs (ids into remoteTracksById), newest first. */
  generatedTrackIds: string[];
  /** Saved Free Music tracks (ids into remoteTracksById), newest first. */
  freeTrackIds: string[];
  /** Local listening stats for Tunely Wrapped (real plays on this device). */
  playCounts: Record<string, number>;
  estimatedListeningMs: number;
  /** Catalogue playlists/tracks seen this session, for detail screens. */
  remotePlaylists: Playlist[];
  remoteTracksById: Record<string, Track>;
  cacheRemotePlaylists: (playlists: Playlist[]) => void;
  cacheRemoteTracks: (tracks: Track[]) => void;

  hydrate: () => Promise<void>;
  toggleLike: (track: Track | string) => void;
  isLiked: (trackId: string) => boolean;
  /** Save an AI-generated song to the Library's AI Songs list (persisted). */
  saveGeneratedTrack: (track: Track) => void;
  removeGeneratedTrack: (trackId: string) => void;
  /** Save a Free Music track to the Library's Free list (persisted). */
  saveFreeTrack: (track: Track) => void;
  removeFreeTrack: (trackId: string) => void;
  recordPlayed: (trackId: string, estimatedMs?: number) => void;
  createPlaylist: (title: string, description?: string) => Playlist;
  addTrackToPlaylist: (playlistId: string, trackId: string) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  resetLibrary: () => void;
}

let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistPending = false;
let resetBeforeHydrate = false;

/**
 * The library is local-only (no YouTube account), so persist it
 * on-device: playlists, likes, recents, and the track details needed
 * to render them after a restart.
 */
function schedulePersist(): void {
  if (!hydrated) {
    // Mutations before hydration finishes are merged in hydrate(),
    // which then persists the merged result.
    persistPending = true;
    return;
  }
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const state = useLibraryStore.getState();
    const neededIds = new Set<string>([
      ...state.likedTrackIds,
      ...state.recentTrackIds,
      ...state.generatedTrackIds,
      ...state.freeTrackIds,
      ...Object.keys(state.playCounts),
      ...state.playlists.flatMap((pl) => pl.trackIds),
    ]);
    const tracks = [...neededIds]
      .map((id) => state.remoteTracksById[id])
      .filter((track): track is Track => Boolean(track))
      .slice(0, MAX_PERSISTED_TRACKS);
    const payload: PersistedLibrary = {
      likedTrackIds: state.likedTrackIds,
      playlists: state.playlists.filter((pl) => !pl.isSystem),
      recentTrackIds: state.recentTrackIds,
      generatedTrackIds: state.generatedTrackIds,
      freeTrackIds: state.freeTrackIds,
      playCounts: state.playCounts,
      estimatedListeningMs: state.estimatedListeningMs,
      tracks,
    };
    void setSecureItem(LIBRARY_KEY, JSON.stringify(payload)).catch(() => {});
  }, 300);
}

function parsePersisted(raw: string | null): PersistedLibrary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedLibrary>;
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    return {
      likedTrackIds: strings(parsed.likedTrackIds),
      playlists: Array.isArray(parsed.playlists)
        ? parsed.playlists.filter(
            (pl): pl is Playlist =>
              Boolean(pl) && typeof pl.id === 'string' && Array.isArray(pl.trackIds),
          )
        : [],
      recentTrackIds: strings(parsed.recentTrackIds),
      generatedTrackIds: strings(parsed.generatedTrackIds),
      freeTrackIds: strings(parsed.freeTrackIds),
      playCounts: parsed.playCounts && typeof parsed.playCounts === 'object'
        ? Object.fromEntries(
            Object.entries(parsed.playCounts).filter(
              (entry): entry is [string, number] =>
                typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0,
            ),
          )
        : {},
      estimatedListeningMs:
        typeof parsed.estimatedListeningMs === 'number' && parsed.estimatedListeningMs > 0
          ? parsed.estimatedListeningMs
          : 0,
      tracks: Array.isArray(parsed.tracks)
        ? parsed.tracks.filter(
            (track): track is Track =>
              Boolean(track) && typeof track.id === 'string' && typeof track.title === 'string',
          )
        : [],
    };
  } catch {
    return null;
  }
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  likedTrackIds: [],
  playlists: [],
  recentTrackIds: [],
  generatedTrackIds: [],
  freeTrackIds: [],
  playCounts: {},
  estimatedListeningMs: 0,
  remotePlaylists: [],
  remoteTracksById: {},

  hydrate: () => {
    if (!hydratePromise) {
      hydratePromise = (async () => {
        const saved = parsePersisted(await getSecureItem(LIBRARY_KEY).catch(() => null));
        if (saved && !resetBeforeHydrate) {
          set((state) => {
            // Merge (current session wins) so anything created/liked
            // before hydration finished is not lost.
            const playlistIds = new Set(state.playlists.map((pl) => pl.id));
            const remoteTracksById = { ...state.remoteTracksById };
            saved.tracks.forEach((track) => {
              if (!remoteTracksById[track.id]) remoteTracksById[track.id] = track;
            });
            return {
              likedTrackIds: [
                ...state.likedTrackIds,
                ...saved.likedTrackIds.filter((id) => !state.likedTrackIds.includes(id)),
              ],
              playlists: [
                ...state.playlists,
                ...saved.playlists.filter((pl) => !playlistIds.has(pl.id)),
              ],
              recentTrackIds: state.recentTrackIds.length > 0
                ? state.recentTrackIds
                : saved.recentTrackIds,
              generatedTrackIds: [
                ...state.generatedTrackIds,
                ...(saved.generatedTrackIds ?? []).filter(
                  (id) => !state.generatedTrackIds.includes(id),
                ),
              ],
              freeTrackIds: [
                ...state.freeTrackIds,
                ...(saved.freeTrackIds ?? []).filter(
                  (id) => !state.freeTrackIds.includes(id),
                ),
              ],
              playCounts: Object.fromEntries(
                [...new Set([...Object.keys(state.playCounts), ...Object.keys(saved.playCounts ?? {})])]
                  .map((id) => [id, Math.max(state.playCounts[id] ?? 0, saved.playCounts?.[id] ?? 0)]),
              ),
              estimatedListeningMs: Math.max(
                state.estimatedListeningMs,
                saved.estimatedListeningMs ?? 0,
              ),
              remoteTracksById,
            };
          });
        }
        hydrated = true;
        if (persistPending) {
          persistPending = false;
          schedulePersist();
        }
      })();
    }
    return hydratePromise;
  },

  cacheRemotePlaylists: (incoming) => {
    set((state) => {
      const byId = new Map(state.remotePlaylists.map((pl) => [pl.id, pl]));
      incoming.forEach((pl) => byId.set(pl.id, pl));
      return { remotePlaylists: [...byId.values()] };
    });
  },

  cacheRemoteTracks: (tracks) => {
    if (tracks.length === 0) return;
    set((state) => {
      const next = { ...state.remoteTracksById };
      tracks.forEach((t) => { next[t.id] = t; });
      return { remoteTracksById: next };
    });
    // Persist only when a cached track belongs to the local library,
    // so browsing/search caching does not churn storage.
    const state = get();
    const needed = new Set([
      ...state.likedTrackIds,
      ...state.generatedTrackIds,
      ...state.freeTrackIds,
      ...Object.keys(state.playCounts),
      ...state.playlists.flatMap((pl) => pl.trackIds),
    ]);
    if (tracks.some((track) => needed.has(track.id))) schedulePersist();
  },

  toggleLike: (track) => {
    const trackId = typeof track === 'string' ? track : track.id;
    set((state) => {
      const exists = state.likedTrackIds.includes(trackId);
      return {
        likedTrackIds: exists
          ? state.likedTrackIds.filter((id) => id !== trackId)
          : [trackId, ...state.likedTrackIds],
        // Cache the track itself so Liked renders even if it was
        // never played or queued this session.
        remoteTracksById: typeof track === 'string'
          ? state.remoteTracksById
          : { ...state.remoteTracksById, [track.id]: track },
      };
    });
    schedulePersist();
  },

  isLiked: (trackId) => get().likedTrackIds.includes(trackId),

  saveGeneratedTrack: (track) => {
    set((state) => ({
      generatedTrackIds: [
        track.id,
        ...state.generatedTrackIds.filter((id) => id !== track.id),
      ],
      // Cache the track itself (incl. audioUrl) so AI Songs renders
      // and plays after a restart without re-generating.
      remoteTracksById: { ...state.remoteTracksById, [track.id]: track },
    }));
    schedulePersist();
  },

  removeGeneratedTrack: (trackId) => {
    set((state) => ({
      generatedTrackIds: state.generatedTrackIds.filter((id) => id !== trackId),
    }));
    schedulePersist();
  },

  saveFreeTrack: (track) => {
    set((state) => ({
      freeTrackIds: [
        track.id,
        ...state.freeTrackIds.filter((id) => id !== track.id),
      ],
      // Cache the track itself (incl. audioUrl + licence/attribution)
      // so the Free list renders and plays after a restart.
      remoteTracksById: { ...state.remoteTracksById, [track.id]: track },
    }));
    schedulePersist();
  },

  removeFreeTrack: (trackId) => {
    set((state) => ({
      freeTrackIds: state.freeTrackIds.filter((id) => id !== trackId),
    }));
    schedulePersist();
  },

  recordPlayed: (trackId, estimatedMs = 30_000) => {
    set((state) => {
      const next = [trackId, ...state.recentTrackIds.filter((id) => id !== trackId)];
      return {
        recentTrackIds: next.slice(0, 12),
        playCounts: { ...state.playCounts, [trackId]: (state.playCounts[trackId] ?? 0) + 1 },
        estimatedListeningMs: state.estimatedListeningMs + Math.max(0, estimatedMs),
      };
    });
    schedulePersist();
  },

  createPlaylist: (rawTitle, rawDescription) => {
    const title = rawTitle.trim() || 'Untitled Playlist';
    const description =
      rawDescription?.trim() || 'Custom Tunely playlist created on device.';
    const index = get().playlists.length % CUSTOM_ARTWORKS.length;
    const newPlaylist: Playlist = {
      id: `pl-custom-${Date.now()}`,
      title,
      subtitle: 'Custom Playlist',
      description,
      trackIds: [],
      artwork: CUSTOM_ARTWORKS[index],
      isSystem: false,
      updatedLabel: 'Just now',
    };

    set((state) => ({
      playlists: [newPlaylist, ...state.playlists],
    }));
    schedulePersist();

    return newPlaylist;
  },

  addTrackToPlaylist: (playlistId, trackId) => {
    set((state) => ({
      playlists: state.playlists.map((pl) => {
        if (pl.id !== playlistId || pl.trackIds.includes(trackId)) {
          return pl;
        }
        return {
          ...pl,
          trackIds: [...pl.trackIds, trackId],
          updatedLabel: 'Updated just now',
        };
      }),
    }));
    schedulePersist();
  },

  removeTrackFromPlaylist: (playlistId, trackId) => {
    set((state) => ({
      playlists: state.playlists.map((pl) => {
        if (pl.id !== playlistId) return pl;
        return {
          ...pl,
          trackIds: pl.trackIds.filter((id) => id !== trackId),
          updatedLabel: 'Updated just now',
        };
      }),
    }));
    schedulePersist();
  },

  resetLibrary: () => {
    if (!hydrated) resetBeforeHydrate = true;
    set({
      likedTrackIds: [],
      playlists: [],
      recentTrackIds: [],
      generatedTrackIds: [],
      freeTrackIds: [],
      playCounts: {},
      estimatedListeningMs: 0,
    });
    schedulePersist();
  },
}));
