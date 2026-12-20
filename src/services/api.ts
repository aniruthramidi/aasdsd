/**
 * Tunely backend client (FastAPI + ytmusicapi, see /backend).
 * Backend URL comes from in-app Settings (persisted), defaulting to
 * EXPO_PUBLIC_API_URL, defaulting to the hosted Tunely backend.
 * Google/YouTube tokens never reach the app: linking happens server-side
 * via the device flow; the app only holds the backend session cookie.
 */
import { getBackendUrl } from '@/stores/useSettingsStore';
import type { Album, Playlist, Track } from '@/types/music';

export const isApiConfigured = () => getBackendUrl().length > 0;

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
export interface ApiAlbum {
  type: 'album'; id: string; title: string; artist?: string | null;
  year?: string | number | null; thumbnailUrl: string | null; tracks?: ApiSong[] | null; trackCount?: number | null;
}
export interface ApiArtist {
  type: 'artist'; id: string; title: string; name?: string;
  subscribers?: string | null; thumbnailUrl: string | null;
  topSongs?: ApiSong[]; albums?: ApiAlbum[];
}
export type ApiSearchResult = ApiSong | ApiPlaylist | ApiAlbum | ApiArtist;
export type SearchFilter = 'songs' | 'albums' | 'artists' | 'playlists';

const TIMEOUT_MS = 45_000; // Render free tier cold starts can take ~30s.

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const base = getBackendUrl();
  if (!base) throw new Error('No backend URL set. Add one in Profile → Settings.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      ...init,
    });
    const data = (await res.json().catch(() => ({}))) as T & { detail?: string };
    if (!res.ok) throw new Error(data.detail ?? `Tunely API error ${res.status}`);
    return data;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Backend timed out — it may be waking up. Try again in a few seconds.');
    }
    if (err instanceof TypeError) {
      throw new Error(`Can't reach the backend at ${base}. Check the URL and your connection.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const FALLBACK_ARTWORK = { primary: '#163A3E', secondary: '#0A84FF', glow: '#536DFE', icon: 'musical-notes' as const };

export function apiSongToTrack(song: ApiSong): Track {
  return {
    id: song.id, title: song.title, artist: song.artist ?? 'Unknown artist',
    album: song.album?.title ?? 'YouTube Music', durationMs: song.durationMs ?? 0,
    genre: 'YouTube Music', year: new Date().getFullYear(), bpm: 0,
    artwork: FALLBACK_ARTWORK, thumbnailUrl: song.thumbnailUrl ?? undefined,
    source: 'youtube',
  };
}

export function apiAlbumToAlbum(al: ApiAlbum): Album {
  return {
    id: al.id, title: al.title, artist: al.artist ?? 'Unknown artist',
    year: al.year ?? null, thumbnailUrl: al.thumbnailUrl ?? undefined,
    trackCount: al.trackCount ?? undefined, source: 'youtube',
  };
}

export function apiPlaylistToPlaylist(pl: ApiPlaylist): Playlist {
  return {
    id: pl.id, title: pl.title, subtitle: pl.author ?? 'YouTube Music',
    description: pl.description ?? '', trackIds: (pl.tracks ?? []).map((t) => t.id),
    artwork: { ...FALLBACK_ARTWORK, icon: 'list' as const },
    updatedLabel: pl.trackCount != null ? `${pl.trackCount} tracks` : 'YouTube',
    thumbnailUrl: pl.thumbnailUrl ?? undefined, source: 'youtube',
    trackCount: pl.trackCount ?? undefined,
  };
}

/** ytmusicapi get_charts returns raw sections; pull song items defensively. */
function chartSongs(raw: unknown): Track[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  const section = (root.songs ?? root.videos ?? {}) as { items?: unknown[] };
  const items = Array.isArray(section.items) ? section.items : [];
  return items
    .map((item) => {
      const it = item as Record<string, unknown>;
      const artists = Array.isArray(it.artists)
        ? (it.artists as { name?: string }[]).map((a) => a.name).filter(Boolean).join(', ')
        : '';
      const thumbs = Array.isArray(it.thumbnails)
        ? (it.thumbnails as { url?: string }[])
        : [];
      const duration = typeof it.duration === 'string' ? it.duration : '';
      const [m, s] = duration.split(':').map(Number);
      return {
        id: String(it.videoId ?? ''),
        title: String(it.title ?? 'Unknown'),
        artist: artists || 'Unknown artist',
        album: 'Charts',
        durationMs: Number.isFinite(m) && Number.isFinite(s) ? (m * 60 + s) * 1000 : 0,
        genre: 'YouTube Music',
        year: new Date().getFullYear(),
        bpm: 0,
        artwork: FALLBACK_ARTWORK,
        thumbnailUrl: thumbs[thumbs.length - 1]?.url,
        source: 'youtube' as const,
      } satisfies Track;
    })
    .filter((t) => t.id.length > 0);
}

export const tunelyApi = {
  health: () => request<{ ok: boolean; authConfigured: boolean }>('/api/health'),
  search: (q: string, filter?: SearchFilter) =>
    request<{ results: ApiSearchResult[] }>(
      `/api/search?q=${encodeURIComponent(q)}${filter ? `&filter=${filter}` : ''}`),
  searchSongs: async (q: string): Promise<Track[]> => {
    const { results } = await tunelyApi.search(q, 'songs');
    return (results as ApiSong[]).filter((r) => r.id).map(apiSongToTrack);
  },
  charts: async (country = 'IN'): Promise<Track[]> => {
    try {
      const { tracks } = await request<{ tracks: ApiSong[] }>(
        `/api/trending?country=${country}`);
      const mapped = tracks.filter((t) => t.id).map(apiSongToTrack);
      if (mapped.length) return mapped;
    } catch { /* older backend: fall through to raw charts parsing */ }
    return chartSongs(await request<unknown>(`/api/charts?country=${country}`));
  },
  featuredAlbums: async (limit = 20): Promise<Album[]> => {
    const { albums } = await request<{ albums: ApiAlbum[] }>(
      `/api/featured-albums?limit=${limit}`);
    return albums.filter((a) => a.id).map(apiAlbumToAlbum);
  },
  album: async (id: string): Promise<{ album: Album; tracks: Track[] }> => {
    const raw = await request<ApiAlbum>(`/api/albums/${encodeURIComponent(id)}`);
    const tracks = (raw.tracks ?? []).filter((t) => t.id).map((t) => ({
      ...apiSongToTrack(t),
      album: t.album?.title ?? raw.title,
      thumbnailUrl: t.thumbnailUrl ?? raw.thumbnailUrl ?? undefined,
    }));
    return { album: { ...apiAlbumToAlbum(raw), trackCount: tracks.length || raw.trackCount || undefined }, tracks };
  },
  libraryAlbums: async (): Promise<Album[]> => {
    const { albums } = await request<{ albums: ApiAlbum[] }>('/api/library/albums');
    return albums.filter((a) => a.id).map(apiAlbumToAlbum);
  },
  playlist: async (id: string): Promise<{ playlist: Playlist; tracks: Track[] }> => {
    const pl = await request<ApiPlaylist>(`/api/playlists/${encodeURIComponent(id)}`);
    return {
      playlist: apiPlaylistToPlaylist(pl),
      tracks: (pl.tracks ?? []).filter((t) => t.id).map(apiSongToTrack),
    };
  },
  albumTracks: async (id: string): Promise<Track[]> => {
    const album = await request<ApiAlbum>(`/api/albums/${encodeURIComponent(id)}`);
    return (album.tracks ?? []).filter((t) => t.id).map(apiSongToTrack);
  },
  artistTopSongs: async (id: string): Promise<Track[]> => {
    const artist = await request<ApiArtist>(`/api/artists/${encodeURIComponent(id)}`);
    return (artist.topSongs ?? []).filter((t) => t.id).map(apiSongToTrack);
  },
  authStatus: () =>
    request<{ authConfigured: boolean; linked: boolean; pending?: boolean }>('/api/auth/status'),
  startLinking: () => request<{ userCode: string; verificationUrl: string; interval: number }>(
    '/api/auth/start', { method: 'POST' }),
  pollLinking: () => request<{ linked: boolean; status: string }>('/api/auth/poll', { method: 'POST' }),
  unlink: () => request('/api/auth/logout', { method: 'POST' }),
  libraryPlaylists: async (): Promise<Playlist[]> => {
    const { playlists } = await request<{ playlists: ApiPlaylist[] }>('/api/library/playlists');
    return playlists.filter((p) => p.id).map(apiPlaylistToPlaylist);
  },
  likedSongs: async (): Promise<Track[]> => {
    const { tracks } = await request<{ tracks: ApiSong[] }>('/api/library/liked');
    return tracks.filter((t) => t.id).map(apiSongToTrack);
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
