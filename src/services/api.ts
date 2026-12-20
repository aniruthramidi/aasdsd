/**
 * Tunely backend client (FastAPI + ytmusicapi, see /backend).
 * Set EXPO_PUBLIC_API_URL (e.g. http://192.168.1.10:8000 on a real phone,
 * http://localhost:8000 on web/simulator). Unset = demo catalog fallback.
 * Google/YouTube tokens never reach the app: linking happens server-side
 * via the device flow; the app only holds the backend session cookie.
 */
import type { Playlist, Track } from '@/types/music';

export const API_URL = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/$/, '') ?? '';
export const isApiConfigured = API_URL.length > 0;

export interface ApiArtistRef { id: string | null; name: string }
export interface ApiSong {
  type: 'song'; id: string; title: string; artists: ApiArtistRef[];
  artist: string | null; album: { id: string | null; title: string } | null;
  durationSeconds: number | null; durationMs: number | null;
  thumbnailUrl: string | null; likeStatus?: string | null;
}
export interface ApiPlaylist {
  type: 'playlist'; id: string; title: string; description?: string | null;
  author?: string | null; privacy?: string | null; trackCount?: number | null;
  thumbnailUrl: string | null; tracks?: ApiSong[];
}
export type ApiSearchResult = ApiSong | ApiPlaylist |
  { type: 'album' | 'artist'; id: string; title: string; artist?: string | null; thumbnailUrl: string | null };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!isApiConfigured) throw new Error('EXPO_PUBLIC_API_URL is not set');
  const res = await fetch(`${API_URL}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { detail?: string };
  if (!res.ok) throw new Error(data.detail ?? `Tunely API error ${res.status}`);
  return data;
}

const FALLBACK_ARTWORK = { primary: '#163A3E', secondary: '#2EE59D', glow: '#536DFE', icon: 'musical-notes' as const };

export function apiSongToTrack(song: ApiSong): Track {
  return {
    id: song.id, title: song.title, artist: song.artist ?? 'Unknown artist',
    album: song.album?.title ?? 'YouTube Music', durationMs: song.durationMs ?? 0,
    genre: 'YouTube Music', year: new Date().getFullYear(), bpm: 0,
    artwork: FALLBACK_ARTWORK, thumbnailUrl: song.thumbnailUrl ?? undefined,
    source: 'youtube',
  };
}

export function apiPlaylistToPlaylist(pl: ApiPlaylist): Playlist {
  return {
    id: pl.id, title: pl.title, subtitle: pl.author ?? 'YouTube Music',
    description: pl.description ?? '', trackIds: (pl.tracks ?? []).map((t) => t.id),
    artwork: { ...FALLBACK_ARTWORK, icon: 'list' as const },
    updatedLabel: pl.trackCount != null ? `${pl.trackCount} tracks` : 'YouTube',
    thumbnailUrl: pl.thumbnailUrl ?? undefined, source: 'youtube',
  };
}

export const tunelyApi = {
  health: () => request<{ ok: boolean; authConfigured: boolean }>('/api/health'),
  search: (q: string, filter?: 'songs' | 'albums' | 'artists' | 'playlists') =>
    request<{ results: ApiSearchResult[] }>(
      `/api/search?q=${encodeURIComponent(q)}${filter ? `&filter=${filter}` : ''}`),
  searchSongs: async (q: string): Promise<Track[]> => {
    const { results } = await tunelyApi.search(q, 'songs');
    return (results as ApiSong[]).map(apiSongToTrack);
  },
  authStatus: () => request<{ authConfigured: boolean; linked: boolean }>('/api/auth/status'),
  startLinking: () => request<{ userCode: string; verificationUrl: string; interval: number }>(
    '/api/auth/start', { method: 'POST' }),
  pollLinking: () => request<{ linked: boolean; status: string }>('/api/auth/poll', { method: 'POST' }),
  unlink: () => request('/api/auth/logout', { method: 'POST' }),
  libraryPlaylists: async (): Promise<Playlist[]> => {
    const { playlists } = await request<{ playlists: ApiPlaylist[] }>('/api/library/playlists');
    return playlists.map(apiPlaylistToPlaylist);
  },
  likedSongs: async (): Promise<Track[]> => {
    const { tracks } = await request<{ tracks: ApiSong[] }>('/api/library/liked');
    return tracks.map(apiSongToTrack);
  },
  createPlaylist: (title: string, description = '', privacy = 'PRIVATE', videoIds: string[] = []) =>
    request<{ id: string }>('/api/library/playlists', {
      method: 'POST', body: JSON.stringify({ title, description, privacy, videoIds }) }),
  addToPlaylist: (playlistId: string, videoIds: string[]) =>
    request(`/api/library/playlists/${playlistId}/items`, {
      method: 'POST', body: JSON.stringify({ videoIds }) }),
  likeSong: (videoId: string, rating: 'LIKE' | 'DISLIKE' | 'INDIFFERENT' = 'LIKE') =>
    request(`/api/library/songs/${videoId}/like`, {
      method: 'POST', body: JSON.stringify({ rating }) }),
  likePlaylist: (playlistId: string, rating: 'LIKE' | 'DISLIKE' | 'INDIFFERENT' = 'LIKE') =>
    request(`/api/library/playlists/${playlistId}/like`, {
      method: 'POST', body: JSON.stringify({ rating }) }),
};
