/**
 * Tunely backend client (FastAPI + ytmusicapi, see /backend).
 * Backend URL comes from in-app Settings (persisted), defaulting to
 * the hosted Tunely backend. No .env file is needed to launch.
 * Google/YouTube tokens never reach the app: linking happens server-side
 * via the device flow; the app only holds the backend session cookie.
 */
import { getBackendUrl } from '@/stores/useSettingsStore';
import type { Album, Playlist, Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';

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
    artwork: FALLBACK_ARTWORK, thumbnailUrl: squareArtworkUrl(song.thumbnailUrl),
    source: 'youtube',
  };
}

export function apiAlbumToAlbum(al: ApiAlbum): Album {
  return {
    id: al.id, title: al.title, artist: al.artist ?? 'Unknown artist',
    year: al.year ?? null, thumbnailUrl: squareArtworkUrl(al.thumbnailUrl),
    trackCount: al.trackCount ?? undefined, source: 'youtube',
  };
}

export function apiPlaylistToPlaylist(pl: ApiPlaylist): Playlist {
  return {
    id: pl.id, title: pl.title, subtitle: pl.author ?? 'YouTube Music',
    description: pl.description ?? '', trackIds: (pl.tracks ?? []).map((t) => t.id),
    artwork: { ...FALLBACK_ARTWORK, icon: 'list' as const },
    updatedLabel: pl.trackCount != null ? `${pl.trackCount} tracks` : 'YouTube',
    thumbnailUrl: squareArtworkUrl(pl.thumbnailUrl), source: 'youtube',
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
        thumbnailUrl: squareArtworkUrl(thumbs[thumbs.length - 1]?.url),
        source: 'youtube' as const,
      } satisfies Track;
    })
    .filter((t) => t.id.length > 0);
}


/** Special playlist-route id for the Top Trending playlist card. */
export const TRENDING_PLAYLIST_ID = 'top-trending';

export interface LyricLine {
  /** Start time in ms, or null when the source has no timing. */
  startMs: number | null;
  text: string;
}

export interface LyricsResult {
  available: boolean;
  lyrics: string | null;
  lines: LyricLine[];
  source: string | null;
}

const UNAVAILABLE_LYRICS: LyricsResult = {
  available: false, lyrics: null, lines: [], source: null,
};

function lyricStartMs(item: Record<string, unknown>): number | null {
  const ms = item.startMs ?? item.start_ms ?? item.timeMs ?? item.time_ms
    ?? item.timestampMs ?? item.timestamp_ms ?? item.offsetMs;
  if (typeof ms === 'number' && Number.isFinite(ms)) return Math.max(0, ms);
  const raw = item.start ?? item.time ?? item.timestamp ?? item.seconds ?? item.offset;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Bare start/time values are seconds unless implausibly large.
    return Math.max(0, raw > 7200 ? raw : raw * 1000);
  }
  if (typeof raw === 'string') {
    const parts = raw.split(':').map(Number);
    if (parts.length >= 2 && parts.every(Number.isFinite)) {
      return parts.reduce((acc, part) => acc * 60 + part, 0) * 1000;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return Math.max(0, parsed > 7200 ? parsed : parsed * 1000);
  }
  return null;
}

/** Normalise whatever /api/lyrics returns into one shape. */
function parseLyrics(raw: unknown): LyricsResult {
  const root = (raw ?? {}) as Record<string, unknown>;
  const body = (root.data && typeof root.data === 'object'
    ? root.data : root) as Record<string, unknown>;
  const rawLines = Array.isArray(body.lines) ? body.lines
    : Array.isArray(body.syncedLines) ? body.syncedLines
    : Array.isArray(body.synced) ? body.synced : [];
  const lrcText = [body.syncedLyrics, body.lrc, body.lyrics, body.text]
    .find((v): v is string => typeof v === 'string' && /\[\d{1,2}:\d{2}/.test(v));
  const lrcLines: LyricLine[] = lrcText
    ? lrcText.split('\n').flatMap((rawLine) => {
        const match = rawLine.match(/^\[(\d{1,2}):(\d{2}(?:\.\d+)?)\]\s*(.*)$/);
        if (!match || !match[3].trim()) return [];
        return [{
          startMs: (Number(match[1]) * 60 + Number(match[2])) * 1000,
          text: match[3].trim(),
        }];
      })
    : [];
  const lines: LyricLine[] = rawLines
    .map((line) => {
      if (typeof line === 'string') return { startMs: null, text: line };
      const item = (line ?? {}) as Record<string, unknown>;
      const text = item.text ?? item.line ?? item.words ?? item.lyric ?? '';
      return { startMs: lyricStartMs(item), text: String(text) };
    })
    .filter((line) => line.text.trim().length > 0);
  const timedLines = lines.some((l) => l.startMs != null) ? lines : lrcLines;
  const allLines = timedLines.length > 0 ? timedLines : lines;
  const lyricsText = typeof body.lyrics === 'string' && body.lyrics.trim()
    ? body.lyrics
    : typeof body.text === 'string' && body.text.trim() ? body.text
    : allLines.length > 0 ? allLines.map((l) => l.text).join('\n')
    : null;
  const available = typeof body.available === 'boolean'
    ? body.available && Boolean(lyricsText)
    : Boolean(lyricsText);
  if (!available) return UNAVAILABLE_LYRICS;
  return {
    available: true,
    lyrics: lyricsText,
    lines: allLines,
    source: typeof body.source === 'string' && body.source ? body.source : null,
  };
}

export interface MovieHits {
  albums: Album[];
  playlists: Playlist[];
}

type RawItem = Record<string, unknown>;

function asItems(value: unknown): RawItem[] {
  return Array.isArray(value)
    ? value.filter((v): v is RawItem => Boolean(v) && typeof v === 'object')
    : [];
}

/** Collect albums/playlists from any plausible /api/movie-hits shape. */
function parseMovieHits(raw: unknown): MovieHits {
  const albums: Album[] = [];
  const playlists: Playlist[] = [];
  const seenAlbums = new Set<string>();
  const seenPlaylists = new Set<string>();

  const normalise = (item: RawItem): RawItem => {
    const artists = Array.isArray(item.artists)
      ? (item.artists as { name?: string }[]).map((a) => a.name).filter(Boolean)
      : [];
    const thumbs = Array.isArray(item.thumbnails)
      ? (item.thumbnails as { url?: string }[])
      : [];
    return {
      ...item,
      id: item.id ?? item.browseId ?? item.playlistId ?? item.albumId,
      title: item.title ?? item.name,
      artist: item.artist ?? (artists.join(', ') || item.author),
      author: item.author ?? (artists.join(', ') || undefined),
      thumbnailUrl: item.thumbnailUrl ?? item.thumbnail
        ?? thumbs[thumbs.length - 1]?.url ?? null,
      trackCount: item.trackCount ?? item.count ?? item.itemCount,
    };
  };
  const addAlbum = (rawItem: RawItem) => {
    const album = apiAlbumToAlbum(normalise(rawItem) as unknown as ApiAlbum);
    if (album.id && album.title && !seenAlbums.has(album.id)) {
      seenAlbums.add(album.id);
      albums.push(album);
    }
  };
  const addPlaylist = (rawItem: RawItem) => {
    const playlist = apiPlaylistToPlaylist(normalise(rawItem) as unknown as ApiPlaylist);
    if (playlist.id && playlist.title && !seenPlaylists.has(playlist.id)) {
      seenPlaylists.add(playlist.id);
      playlists.push(playlist);
    }
  };
  const addMixed = (item: RawItem) => {
    if (item.type === 'album') addAlbum(item);
    else if (item.type === 'playlist') addPlaylist(item);
    else if (item.type === 'song' || item.type === 'artist') return;
    else if (item.artist || item.year) addAlbum(item);
    else addPlaylist(item);
  };
  const walk = (node: unknown, depth: number) => {
    if (depth > 3 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item) => {
        if (item && typeof item === 'object') addMixed(item as RawItem);
      });
      return;
    }
    const obj = node as RawItem;
    asItems(obj.albums).forEach(addAlbum);
    asItems(obj.playlists).forEach(addPlaylist);
    asItems(obj.results).forEach(addMixed);
    asItems(obj.items).forEach(addMixed);
    asItems(obj.movieHits).forEach(addMixed);
    asItems(obj.hits).forEach(addMixed);
    asItems(obj.sections).forEach((section) => walk(section, depth + 1));
    if (obj.data) walk(obj.data, depth + 1);
  };
  walk(raw, 0);
  return { albums, playlists };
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

  /** Lyrics for a track; unavailable is a normal result, not an error. */
  lyrics: async (track: Pick<Track, 'id' | 'title' | 'artist'>): Promise<LyricsResult> => {
    const params = new URLSearchParams({ title: track.title, artist: track.artist });
    const raw = await request<unknown>(
      `/api/lyrics/${encodeURIComponent(track.id)}?${params.toString()}`);
    return parseLyrics(raw);
  },
  /**
   * December (current month) movie hits. Prefers /api/movie-hits in any
   * shape; falls back to album/playlist search when it is missing/empty.
   */
  movieHits: async (monthLabel: string): Promise<MovieHits> => {
    try {
      const parsed = parseMovieHits(await request<unknown>('/api/movie-hits?limit=8'));
      if (parsed.albums.length > 0 || parsed.playlists.length > 0) return parsed;
    } catch { /* endpoint not deployed yet: fall through to search */ }
    const albumQueries = [
      `${monthLabel} movie hits Bollywood`,
      `Bollywood movie hits ${monthLabel}`,
      'latest Bollywood movie songs',
    ];
    for (const q of albumQueries) {
      try {
        const { results } = await tunelyApi.search(q, 'albums');
        const albums = (results as ApiAlbum[])
          .filter((r) => r.id && r.type === 'album').map(apiAlbumToAlbum);
        if (albums.length > 0) return { albums: albums.slice(0, 12), playlists: [] };
      } catch { /* try the next query */ }
    }
    const { results } = await tunelyApi.search(`${monthLabel} movie hits Bollywood`, 'playlists');
    const playlists = (results as ApiPlaylist[])
      .filter((r) => r.id && r.type === 'playlist').map(apiPlaylistToPlaylist);
    return { albums: [], playlists: playlists.slice(0, 12) };
  },
  album: async (id: string): Promise<{ album: Album; tracks: Track[] }> => {
    const raw = await request<ApiAlbum>(`/api/albums/${encodeURIComponent(id)}`);
    const tracks = (raw.tracks ?? []).filter((t) => t.id).map((t) => ({
      ...apiSongToTrack(t),
      album: t.album?.title ?? raw.title,
      thumbnailUrl: squareArtworkUrl(t.thumbnailUrl ?? raw.thumbnailUrl),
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
