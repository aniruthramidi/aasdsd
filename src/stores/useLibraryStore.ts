import { create } from 'zustand';
import {
  DEMO_PLAYLISTS,
  INITIAL_LIKED_TRACK_IDS,
  INITIAL_RECENT_TRACK_IDS,
} from '@/data/catalog';
import type { ArtworkPalette, Playlist, Track } from '@/types/music';

const CUSTOM_ARTWORKS: ArtworkPalette[] = [
  { primary: '#1E2A78', secondary: '#2EE59D', glow: '#536DFE', icon: 'musical-notes' },
  { primary: '#3B1E54', secondary: '#C77DFF', glow: '#7C6CFF', icon: 'disc' },
  { primary: '#163A3E', secondary: '#80FFDB', glow: '#2A6F72', icon: 'headset' },
  { primary: '#4A1942', secondary: '#FF758F', glow: '#C83E4D', icon: 'sparkles' },
];

interface LibraryState {
  likedTrackIds: string[];
  playlists: Playlist[];
  recentTrackIds: string[];
  /** YouTube playlists/tracks seen this session, for detail screens. */
  remotePlaylists: Playlist[];
  remoteTracksById: Record<string, Track>;
  cacheRemotePlaylists: (playlists: Playlist[]) => void;
  cacheRemoteTracks: (tracks: Track[]) => void;

  toggleLike: (trackId: string) => void;
  isLiked: (trackId: string) => boolean;
  recordPlayed: (trackId: string) => void;
  createPlaylist: (title: string, description?: string) => Playlist;
  addTrackToPlaylist: (playlistId: string, trackId: string) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  resetLibrary: () => void;
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  likedTrackIds: INITIAL_LIKED_TRACK_IDS,
  playlists: DEMO_PLAYLISTS,
  recentTrackIds: INITIAL_RECENT_TRACK_IDS,
  remotePlaylists: [],
  remoteTracksById: {},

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
  },

  toggleLike: (trackId) => {
    set((state) => {
      const exists = state.likedTrackIds.includes(trackId);
      return {
        likedTrackIds: exists
          ? state.likedTrackIds.filter((id) => id !== trackId)
          : [trackId, ...state.likedTrackIds],
      };
    });
  },

  isLiked: (trackId) => get().likedTrackIds.includes(trackId),

  recordPlayed: (trackId) => {
    set((state) => {
      const next = [trackId, ...state.recentTrackIds.filter((id) => id !== trackId)];
      return { recentTrackIds: next.slice(0, 12) };
    });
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
  },

  resetLibrary: () => {
    set({
      likedTrackIds: INITIAL_LIKED_TRACK_IDS,
      playlists: DEMO_PLAYLISTS,
      recentTrackIds: INITIAL_RECENT_TRACK_IDS,
    });
  },
}));
