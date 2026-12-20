/**
 * Tunely backend client (FastAPI + ytmusicapi, see /backend).
 * Backend URL comes from in-app Settings (persisted), defaulting to
 * the hosted Tunely backend. No .env file is needed to launch.
 * There is no YouTube account linking: search/playback use the public
 * catalogue and the library (playlists, likes) lives on this device.
 * Discord linking is server-side; the app only holds the backend
 * session cookie and never sees Discord tokens.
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

/** API failure carrying the HTTP status, for callers that branch on it. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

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
    if (!res.ok) throw new ApiError(data.detail ?? `Tunely API error ${res.status}`, res.status);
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

/**
 * Onboarding preferences forwarded to personalised endpoints as
 * `?languages=Hindi,Telugu&artists=Arijit Singh,...`. Both params are
 * optional and omitted when empty, so older backends keep working.
 */
export interface PersonalizationPrefs {
  languages?: string[];
  artists?: string[];
}

function personalizationParams(prefs?: PersonalizationPrefs): URLSearchParams {
  const params = new URLSearchParams();
  const languages = (prefs?.languages ?? []).map((v) => v.trim()).filter(Boolean);
  const artists = (prefs?.artists ?? []).map((v) => v.trim()).filter(Boolean);
  if (languages.length > 0) params.set('languages', languages.join(','));
  if (artists.length > 0) params.set('artists', artists.join(','));
  return params;
}

function withParams(path: string, params: URLSearchParams): string {
  const query = params.toString();
  if (!query) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${query}`;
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

export interface DiscordUser {
  id: string | null;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface DiscordStatus {
  linked: boolean;
  /** false when the backend has no Discord app configured; null if unknown. */
  configured: boolean | null;
  user: DiscordUser | null;
}

export interface DiscordPresencePayload {
  trackId: string;
  title: string;
  artist: string;
  album: string | null;
  thumbnailUrl: string | null;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function firstBoolean(...values: unknown[]): boolean | null {
  for (const value of values) {
    if (typeof value === 'boolean') return value;
  }
  return null;
}

/**
 * Normalise GET /api/discord/status defensively: the user may be nested
 * under user/discord/account or flattened, and the avatar may be a full
 * URL or a Discord CDN hash paired with the user id.
 */
function parseDiscordStatus(raw: unknown): DiscordStatus {
  const root = asRecord(raw);
  const body = asRecord(root.data && typeof root.data === 'object' ? root.data : root);
  const nested = [body.user, body.discord, body.account, body.profile]
    .map(asRecord)
    .find((candidate) => Object.keys(candidate).length > 0) ?? {};
  const username = firstString(
    nested.username, nested.userName, nested.name, body.username, body.userName,
  );
  const id = firstString(nested.id, nested.userId, nested.discordId, body.id, body.userId, body.discordId);
  const avatar = firstString(
    nested.avatarUrl, nested.avatar_url, nested.avatar, nested.image,
    body.avatarUrl, body.avatar_url, body.avatar,
  );
  const avatarUrl = avatar
    ? (/^https?:\/\//i.test(avatar)
        ? avatar
        : id
          ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png?size=128`
          : null)
    : null;
  const linked = firstBoolean(body.linked, body.connected, body.isLinked, nested.linked)
    ?? Boolean(username || id);
  const configured = firstBoolean(
    body.configured, body.authConfigured, body.discordConfigured, body.enabled,
  ) ?? (linked ? true : null);
  return {
    linked,
    configured,
    user: linked || username || avatarUrl
      ? {
          id,
          username,
          displayName: firstString(
            nested.displayName, nested.globalName, nested.global_name,
            body.displayName, body.globalName, body.global_name, username,
          ),
          avatarUrl,
        }
      : null,
  };
}

/** Pull an authorize URL out of a /api/discord/start JSON body, if any. */
function discordUrlFromBody(raw: unknown): string | null {
  const body = asRecord(raw);
  const nested = asRecord(body.data && typeof body.data === 'object' ? body.data : {});
  return firstString(
    body.url, body.authorizeUrl, body.authorizationUrl, body.redirectUrl, body.link,
    nested.url, nested.authorizeUrl, nested.authorizationUrl, nested.redirectUrl,
  );
}


// --- MusicBrainz enrichment (GET /api/musicbrainz/enrich) ---

export interface MusicBrainzArtist {
  mbid: string | null;
  name: string | null;
  type: string | null;
  country: string | null;
  area: string | null;
  disambiguation: string | null;
  genres: string[];
  tags: string[];
  lifeSpan: { begin: string | null; end: string | null; ended: boolean | null } | string | null;
  verified: boolean;
  score: number | null;
}

export interface MusicBrainzRelease {
  mbid: string | null;
  title: string | null;
  date: string | null;
  country: string | null;
  status: string | null;
  primaryType: string | null;
  secondaryTypes: string[];
  genres: string[];
  tags: string[];
  artistCredit: string | null;
  disambiguation: string | null;
}

export interface MusicBrainzCredit {
  name: string;
  role: string | null;
}

export interface MusicBrainzRecording {
  mbid: string | null;
  title: string | null;
  firstReleaseDate: string | null;
  lengthMs: number | null;
  genres: string[];
  tags: string[];
  artistCredit: string | null;
  credits: MusicBrainzCredit[];
}

export interface MusicBrainzEnrichment {
  source: string | null;
  artist: MusicBrainzArtist | null;
  release: MusicBrainzRelease | null;
  recording: MusicBrainzRecording | null;
}

export interface MusicBrainzEnrichParams {
  artist?: string | null;
  album?: string | null;
  track?: string | null;
}

/** Genres/tags may arrive as strings or { name, count } objects. */
function mbStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = typeof item === 'string'
      ? item.trim()
      : firstString(asRecord(item).name, asRecord(item).title);
    if (text && !out.some((v) => v.toLowerCase() === text.toLowerCase())) out.push(text);
  }
  return out;
}

function mbNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function mbArtistCredit(value: unknown): string | null {
  if (typeof value === 'string') return firstString(value);
  if (Array.isArray(value)) {
    const names = value
      .map((item) => typeof item === 'string'
        ? item.trim()
        : firstString(asRecord(item).name, asRecord(asRecord(item).artist).name))
      .filter((v): v is string => Boolean(v));
    return names.length > 0 ? names.join(', ') : null;
  }
  return firstString(asRecord(value).name);
}

function parseMusicBrainzEnrichment(raw: unknown): MusicBrainzEnrichment {
  const root = asRecord(raw);
  const body = asRecord(root.data && typeof root.data === 'object' ? root.data : root);
  const artistRaw = body.artist && typeof body.artist === 'object' ? asRecord(body.artist) : null;
  const releaseRaw = body.release && typeof body.release === 'object' ? asRecord(body.release) : null;
  const recordingRaw = body.recording && typeof body.recording === 'object' ? asRecord(body.recording) : null;

  const lifeSpanRaw = artistRaw?.lifeSpan ?? artistRaw?.['life-span'];
  const lifeSpan: MusicBrainzArtist['lifeSpan'] = typeof lifeSpanRaw === 'string'
    ? firstString(lifeSpanRaw)
    : lifeSpanRaw && typeof lifeSpanRaw === 'object'
      ? {
          begin: firstString(asRecord(lifeSpanRaw).begin),
          end: firstString(asRecord(lifeSpanRaw).end),
          ended: firstBoolean(asRecord(lifeSpanRaw).ended),
        }
      : null;

  const credits: MusicBrainzCredit[] = Array.isArray(recordingRaw?.credits)
    ? recordingRaw.credits.flatMap((item) => {
        if (typeof item === 'string') {
          return item.trim() ? [{ name: item.trim(), role: null }] : [];
        }
        const rec = asRecord(item);
        const name = firstString(rec.name, asRecord(rec.artist).name, rec.artistCredit);
        if (!name) return [];
        return [{ name, role: firstString(rec.role, rec.type, rec.instrument, rec.relationship) }];
      })
    : [];

  return {
    source: firstString(body.source),
    artist: artistRaw
      ? {
          mbid: firstString(artistRaw.mbid, artistRaw.id),
          name: firstString(artistRaw.name),
          type: firstString(artistRaw.type),
          country: firstString(artistRaw.country),
          area: firstString(artistRaw.area),
          disambiguation: firstString(artistRaw.disambiguation),
          genres: mbStringArray(artistRaw.genres),
          tags: mbStringArray(artistRaw.tags),
          lifeSpan,
          verified: firstBoolean(artistRaw.verified) ?? false,
          score: mbNumber(artistRaw.score),
        }
      : null,
    release: releaseRaw
      ? {
          mbid: firstString(releaseRaw.mbid, releaseRaw.id),
          title: firstString(releaseRaw.title, releaseRaw.name),
          date: firstString(releaseRaw.date, releaseRaw.releaseDate),
          country: firstString(releaseRaw.country),
          status: firstString(releaseRaw.status),
          primaryType: firstString(releaseRaw.primaryType, releaseRaw.type),
          secondaryTypes: mbStringArray(releaseRaw.secondaryTypes),
          genres: mbStringArray(releaseRaw.genres),
          tags: mbStringArray(releaseRaw.tags),
          artistCredit: mbArtistCredit(releaseRaw.artistCredit),
          disambiguation: firstString(releaseRaw.disambiguation),
        }
      : null,
    recording: recordingRaw
      ? {
          mbid: firstString(recordingRaw.mbid, recordingRaw.id),
          title: firstString(recordingRaw.title, recordingRaw.name),
          firstReleaseDate: firstString(
            recordingRaw.firstReleaseDate, recordingRaw['first-release-date'],
          ),
          lengthMs: mbNumber(recordingRaw.lengthMs ?? recordingRaw.length),
          genres: mbStringArray(recordingRaw.genres),
          tags: mbStringArray(recordingRaw.tags),
          artistCredit: mbArtistCredit(recordingRaw.artistCredit),
          credits,
        }
      : null,
  };
}

// --- AI song generation (/api/generate, MUSICAPI_KEY stays server-side) ---

export interface GenerateStatus {
  configured: boolean;
  available: boolean;
  reason: string | null;
}

export interface CreateAiSongInput {
  prompt: string;
  tags?: string;
  title?: string;
  customMode?: boolean;
}

export type AiSongTaskStatus = 'pending' | 'running' | 'succeeded' | 'failed';

export interface AiSong {
  id: string;
  title: string;
  audioUrl: string | null;
  imageUrl: string | null;
  durationSeconds: number | null;
  tags: string | null;
  lyrics: string | null;
}

export interface AiSongTask {
  taskId: string;
  status: AiSongTaskStatus;
  songs: AiSong[];
  error: string | null;
}

const NOT_CONFIGURED_REASON =
  'AI generation is not configured on the server — add MUSICAPI_KEY to the backend environment.';

function parseGenerateStatus(raw: unknown): GenerateStatus {
  const root = asRecord(raw);
  const body = asRecord(root.data && typeof root.data === 'object' ? root.data : root);
  const configured = firstBoolean(body.configured, body.isConfigured) ?? false;
  const available = firstBoolean(body.available, body.enabled, body.ready) ?? configured;
  return {
    configured,
    available: configured && available,
    reason: firstString(body.reason, body.message, body.detail)
      ?? (configured ? null : NOT_CONFIGURED_REASON),
  };
}

function normaliseTaskStatus(value: unknown, hasSongs: boolean): AiSongTaskStatus {
  const status = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['succeeded', 'success', 'complete', 'completed', 'done', 'ready'].includes(status)) {
    return 'succeeded';
  }
  if (['failed', 'failure', 'error', 'errored', 'cancelled', 'canceled'].includes(status)) {
    return 'failed';
  }
  if (['running', 'processing', 'generating', 'in_progress', 'in-progress'].includes(status)) {
    return 'running';
  }
  if (['pending', 'queued', 'waiting', 'created', 'submitted'].includes(status)) {
    return 'pending';
  }
  // Unknown/absent status: songs present means it finished, else assume
  // it is still working so the caller keeps polling until its deadline.
  return hasSongs ? 'succeeded' : 'running';
}

function parseAiSong(raw: unknown, index: number): AiSong | null {
  const song = asRecord(raw);
  const audioUrl = firstString(
    song.audioUrl, song.audio_url, song.url, song.streamUrl, song.stream_url,
  );
  const id = firstString(song.id, song.songId, song.song_id) ?? audioUrl;
  if (!id && !audioUrl) return null;
  const duration = mbNumber(
    song.durationSeconds ?? song.duration_seconds ?? song.duration,
  );
  const tags = Array.isArray(song.tags)
    ? song.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).join(', ') || null
    : firstString(song.tags, song.style, song.genre);
  return {
    id: id ?? `song-${index}`,
    title: firstString(song.title, song.name) ?? 'Untitled AI song',
    audioUrl,
    imageUrl: firstString(
      song.imageUrl, song.image_url, song.thumbnailUrl, song.thumbnail_url, song.coverUrl,
    ),
    durationSeconds: duration != null && duration > 0 ? duration : null,
    tags,
    lyrics: firstString(song.lyrics, song.lyric, song.text),
  };
}

function parseAiSongTask(raw: unknown, fallbackTaskId = ''): AiSongTask {
  const root = asRecord(raw);
  const body = asRecord(root.data && typeof root.data === 'object' ? root.data : root);
  const rawSongs = Array.isArray(body.songs) ? body.songs
    : Array.isArray(body.results) ? body.results
    : Array.isArray(body.tracks) ? body.tracks
    : body.song && typeof body.song === 'object' ? [body.song]
    : [];
  const songs = rawSongs
    .map((song, index) => parseAiSong(song, index))
    .filter((song): song is AiSong => Boolean(song));
  const errorRaw = body.error ?? body.errorMessage ?? body.detail;
  const error = typeof errorRaw === 'string' && errorRaw.trim()
    ? errorRaw.trim()
    : firstString(asRecord(errorRaw).message, asRecord(errorRaw).detail);
  return {
    taskId: firstString(body.taskId, body.task_id, body.id) ?? fallbackTaskId,
    status: normaliseTaskStatus(body.status ?? body.state, songs.length > 0),
    songs,
    error,
  };
}

/** Map a generated song onto the shared Track shape (full audio_url). */
export function aiSongToTrack(song: AiSong): Track {
  return {
    id: song.id.startsWith('generated:') ? song.id : `generated:${song.id}`,
    title: song.title,
    artist: 'AI generated',
    album: 'AI Songs',
    durationMs: song.durationSeconds != null ? Math.round(song.durationSeconds * 1000) : 0,
    genre: song.tags ?? 'AI generated',
    year: new Date().getFullYear(),
    bpm: 0,
    artwork: { primary: '#3B1E54', secondary: '#BF5AF2', glow: '#7C6CFF', icon: 'sparkles' },
    thumbnailUrl: squareArtworkUrl(song.imageUrl),
    source: 'generated',
    audioUrl: song.audioUrl ?? undefined,
    lyrics: song.lyrics ?? undefined,
    tags: song.tags ?? undefined,
  };
}


// --- Free Music (/api/free-music, CC/public-domain full audio) ---

export type FreeMusicSource =
  | 'openverse' | 'archive' | 'ccmixter' | 'freesound' | 'musopen'
  | 'napster' | '7digital';

export const FREE_MUSIC_SOURCES: { key: FreeMusicSource | 'all'; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'openverse', label: 'Openverse' },
  { key: 'archive', label: 'Archive' },
  { key: 'ccmixter', label: 'ccMixter' },
  { key: 'freesound', label: 'Freesound' },
  { key: 'musopen', label: 'Musopen' },
  { key: 'napster', label: 'Napster' },
  { key: '7digital', label: '7digital' },
];

export interface FreeMusicSourceStatus {
  configured: boolean;
  available: boolean;
  reason: string | null;
}

export type FreeMusicStatus = Partial<Record<FreeMusicSource, FreeMusicSourceStatus>>;

export interface FreeMusicResult {
  tracks: Track[];
  /** Per-source error/disabled reasons (source=all), keyed by source. */
  errors: Record<string, string>;
  error: string | null;
}

const FREE_ARTWORK = {
  primary: '#123524', secondary: '#1DB954', glow: '#2E7D52',
  icon: 'leaf' as const,
};

/** Map one normalized /api/free-music track onto the shared Track shape. */
export function freeMusicToTrack(raw: unknown): Track | null {
  const row = asRecord(raw);
  const id = firstString(row.id);
  const title = firstString(row.title);
  if (!id || !title) return null;
  const durationMs = mbNumber(row.durationMs)
    ?? (mbNumber(row.duration) != null ? Math.round((mbNumber(row.duration) as number) * 1000) : null);
  const sourceLabel = firstString(row.sourceLabel, row.source) ?? 'Free Music';
  return {
    id: id.startsWith('free:') ? id : `free:${id}`,
    title,
    artist: firstString(row.artist) ?? 'Unknown artist',
    album: firstString(row.album) ?? sourceLabel,
    durationMs: durationMs != null && durationMs > 0 ? durationMs : 0,
    genre: sourceLabel,
    year: new Date().getFullYear(),
    bpm: 0,
    artwork: FREE_ARTWORK,
    thumbnailUrl: squareArtworkUrl(firstString(row.thumbnail, row.thumbnailUrl)),
    source: 'free',
    audioUrl: firstString(row.audioUrl) ?? undefined,
    license: firstString(row.license) ?? undefined,
    licenseUrl: firstString(row.licenseUrl) ?? undefined,
    sourceUrl: firstString(row.sourceUrl) ?? undefined,
    attribution: firstString(row.attribution) ?? undefined,
    freeSource: firstString(row.source) ?? undefined,
    previewOnly: firstBoolean(row.previewOnly) ?? false,
  };
}

function parseFreeMusicStatus(raw: unknown): FreeMusicStatus {
  const sources = asRecord(asRecord(raw).sources ?? raw);
  const out: FreeMusicStatus = {};
  for (const { key } of FREE_MUSIC_SOURCES) {
    if (key === 'all') continue;
    const row = asRecord(sources[key]);
    if (Object.keys(row).length === 0) continue;
    const configured = firstBoolean(row.configured) ?? false;
    out[key] = {
      configured,
      available: firstBoolean(row.available) ?? configured,
      reason: firstString(row.reason),
    };
  }
  return out;
}

function parseFreeMusicResult(raw: unknown): FreeMusicResult {
  const root = asRecord(raw);
  const rows = Array.isArray(root.results) ? root.results
    : Array.isArray(root.tracks) ? root.tracks : [];
  const tracks = rows
    .map(freeMusicToTrack)
    .filter((track): track is Track => Boolean(track));
  const errors: Record<string, string> = {};
  const rawErrors = asRecord(root.errors);
  for (const [source, message] of Object.entries(rawErrors)) {
    if (typeof message === 'string' && message.trim()) errors[source] = message;
  }
  return { tracks, errors, error: firstString(root.error) };
}

// --- TIDAL (/api/tidal, metadata only, deep links out to TIDAL) ---
// The user links their own TIDAL account server-side via device OAuth;
// the app never sees TIDAL tokens and never receives stream/audio URLs.
// Tapping a result opens tidalUrl ("Open in TIDAL").

export interface TidalStatus {
  configured: boolean;
  linked: boolean;
  pending: boolean;
  username: string | null;
  reason: string | null;
}

export interface TidalLoginStart {
  verificationUrl: string | null;
  userCode: string | null;
  expiresIn: number;
  interval: number;
}

export interface TidalItem {
  id: string;
  type: 'track' | 'album' | 'artist' | 'playlist';
  title: string;
  artist: string | null;
  album: string | null;
  durationMs: number | null;
  trackCount: number | null;
  cover: string | null;
  tidalUrl: string | null;
}

function parseTidalStatus(raw: unknown): TidalStatus {
  const body = asRecord(raw);
  const user = asRecord(body.user);
  return {
    configured: firstBoolean(body.configured, body.available) ?? false,
    linked: firstBoolean(body.linked) ?? false,
    pending: firstBoolean(body.pending) ?? false,
    username: firstString(user.username, user.id),
    reason: firstString(body.reason),
  };
}

function parseTidalItem(raw: unknown): TidalItem | null {
  const item = asRecord(raw);
  const id = firstString(item.id);
  const title = firstString(item.title, item.name);
  if (!id || !title) return null;
  const type = firstString(item.type);
  return {
    id,
    type: type === 'album' || type === 'artist' || type === 'playlist'
      ? type : 'track',
    title,
    artist: firstString(item.artist),
    album: firstString(item.album),
    durationMs: typeof item.durationMs === 'number' ? item.durationMs : null,
    trackCount: typeof item.trackCount === 'number' ? item.trackCount : null,
    cover: firstString(item.cover, item.thumbnailUrl),
    tidalUrl: firstString(item.tidalUrl),
  };
}

function parseTidalItems(raw: unknown, key: string): TidalItem[] {
  const body = asRecord(raw);
  const list = Array.isArray(body[key]) ? body[key]
    : Array.isArray(body.results) ? body.results : [];
  return list.map(parseTidalItem).filter((i): i is TidalItem => i !== null);
}


export const tunelyApi = {
  health: () => request<{ ok: boolean }>('/api/health'),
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
  featuredAlbums: async (limit = 20, prefs?: PersonalizationPrefs): Promise<Album[]> => {
    const params = personalizationParams(prefs);
    params.set('limit', String(limit));
    const { albums } = await request<{ albums: ApiAlbum[] }>(
      withParams('/api/featured-albums', params));
    return albums.filter((a) => a.id).map(apiAlbumToAlbum);
  },

  /** MusicBrainz enrichment for a track/album; null fields mean no match. */
  musicbrainzEnrich: async (
    params: MusicBrainzEnrichParams,
  ): Promise<MusicBrainzEnrichment> => {
    const query = new URLSearchParams();
    const artist = params.artist?.trim();
    const album = params.album?.trim();
    const track = params.track?.trim();
    if (artist) query.set('artist', artist);
    if (album) query.set('album', album);
    if (track) query.set('track', track);
    const raw = await request<unknown>(withParams('/api/musicbrainz/enrich', query));
    return parseMusicBrainzEnrichment(raw);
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
  movieHits: async (monthLabel: string, prefs?: PersonalizationPrefs): Promise<MovieHits> => {
    try {
      const params = personalizationParams(prefs);
      params.set('limit', '8');
      const parsed = parseMovieHits(
        await request<unknown>(withParams('/api/movie-hits', params)));
      if (parsed.albums.length > 0 || parsed.playlists.length > 0) return parsed;
    } catch { /* endpoint not deployed yet: fall through to search */ }
    // Search fallback honours the first preferred language when set.
    const language = prefs?.languages?.find((v) => v.trim())?.trim();
    const scope = language && language !== 'Hindi' ? `${language} movie` : 'Bollywood';
    const albumQueries = [
      `${monthLabel} movie hits ${scope}`,
      `${scope} movie hits ${monthLabel}`,
      `latest ${scope} movie songs`,
    ];
    for (const q of albumQueries) {
      try {
        const { results } = await tunelyApi.search(q, 'albums');
        const albums = (results as ApiAlbum[])
          .filter((r) => r.id && r.type === 'album').map(apiAlbumToAlbum);
        if (albums.length > 0) return { albums: albums.slice(0, 12), playlists: [] };
      } catch { /* try the next query */ }
    }
    const { results } = await tunelyApi.search(`${monthLabel} movie hits ${scope}`, 'playlists');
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
  // --- Discord linking & Rich Presence (server-side OAuth) ---

  discordStatus: async (): Promise<DiscordStatus> =>
    parseDiscordStatus(await request<unknown>('/api/discord/status')),

  /**
   * Resolve the URL the Link button should open. The backend may either
   * return JSON ({ url }) or answer /api/discord/start with a redirect
   * to Discord; handle both. When the redirect target cannot be read
   * (opaque redirect), fall back to opening the start URL itself and
   * letting the browser follow it.
   */
  discordStartUrl: async (): Promise<string> => {
    const base = getBackendUrl();
    if (!base) throw new Error('No backend URL set. Add one in Profile → Settings.');
    const startUrl = `${base}/api/discord/start`;
    let res: Response;
    try {
      res = await fetch(startUrl, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
      });
    } catch {
      // Some fetch stacks reject manual redirects outright; opening the
      // start URL directly still works for the redirecting backend.
      return startUrl;
    }
    const location = res.headers.get('location');
    if (location) {
      try {
        return new URL(location, `${base}/`).toString();
      } catch {
        return location;
      }
    }
    if (res.status === 0 || (res.status >= 300 && res.status < 400)) {
      // Opaque/undisclosed redirect: let the browser follow it.
      return startUrl;
    }
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = asRecord(data).detail;
      throw new ApiError(
        typeof detail === 'string' && detail
          ? detail
          : `Discord linking unavailable (error ${res.status})`,
        res.status,
      );
    }
    const url = discordUrlFromBody(data);
    if (url) {
      try {
        return new URL(url, `${base}/`).toString();
      } catch {
        return url;
      }
    }
    // 2xx with no URL in the body: the start URL itself is the entry.
    return startUrl;
  },

  discordUnlink: async (): Promise<void> => {
    try {
      await request('/api/discord/unlink', { method: 'POST' });
    } catch (err) {
      // Older/alternate backends name this logout; only fall back when
      // the unlink route simply does not exist there.
      if (err instanceof ApiError && (err.status === 404 || err.status === 405)) {
        await request('/api/discord/logout', { method: 'POST' });
        return;
      }
      throw err;
    }
  },

  /** Fire-and-forget now-playing update; callers ignore failures. */
  discordPresence: (payload: DiscordPresencePayload) =>
    request('/api/discord/presence', {
      method: 'POST', body: JSON.stringify(payload),
    }),

  // --- AI song generation ---

  /**
   * Whether the backend can generate songs. A missing endpoint (older
   * backend) reads as "not configured" rather than an error, so the UI
   * can show its disabled state; network failures still throw.
   */
  generateStatus: async (): Promise<GenerateStatus> => {
    try {
      return parseGenerateStatus(await request<unknown>('/api/generate/status'));
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
        return { configured: false, available: false, reason: NOT_CONFIGURED_REASON };
      }
      throw err;
    }
  },

  /** Start a generation task; poll it with pollAiSong. */
  createAiSong: async (input: CreateAiSongInput): Promise<AiSongTask> => {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error('Describe the song you want first.');
    const body: Record<string, unknown> = { prompt };
    if (input.tags?.trim()) body.tags = input.tags.trim();
    if (input.title?.trim()) body.title = input.title.trim();
    if (input.customMode != null) body.customMode = input.customMode;
    const raw = await request<unknown>('/api/generate', {
      method: 'POST', body: JSON.stringify(body),
    });
    const task = parseAiSongTask(raw);
    if (!task.taskId && task.songs.length === 0) {
      throw new Error('The server did not return a generation task. Try again.');
    }
    return task;
  },

  /** Fetch one generation task's status/songs (single poll, no retry). */
  pollAiSong: async (taskId: string): Promise<AiSongTask> => {
    const raw = await request<unknown>(`/api/generate/${encodeURIComponent(taskId)}`);
    return parseAiSongTask(raw, taskId);
  },
  // --- Free Music ---

  /** Per-source configured/available state; older backend = empty. */
  freeMusicStatus: async (): Promise<FreeMusicStatus> => {
    try {
      return parseFreeMusicStatus(await request<unknown>('/api/free-music/status'));
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
        return {};
      }
      throw err;
    }
  },

  /**
   * Search Free Music. CC/public-domain sources return full playable
   * audio; Napster/7digital are licensed preview/metadata only and
   * report a disabled reason until partnership keys are set server-side.
   */
  freeMusicSearch: async (
    source: FreeMusicSource | 'all', q: string, limit = 30,
  ): Promise<FreeMusicResult> => {
    const params = new URLSearchParams({
      source, q: q.trim(), limit: String(limit),
    });
    return parseFreeMusicResult(
      await request<unknown>(`/api/free-music/search?${params.toString()}`));
  },
  // --- TIDAL (metadata only; opens TIDAL via deep link) ---

  tidalStatus: async (): Promise<TidalStatus> => {
    try {
      return parseTidalStatus(await request<unknown>('/api/tidal/status'));
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
        return { configured: false, linked: false, pending: false,
                 username: null, reason: 'TIDAL is not available on this backend yet.' };
      }
      throw err;
    }
  },

  /** Start device OAuth; open verificationUrl and approve there. */
  tidalLoginStart: async (): Promise<TidalLoginStart> => {
    const body = asRecord(await request<unknown>('/api/tidal/login/start',
      { method: 'POST' }));
    return {
      verificationUrl: firstString(body.verificationUrl, body.verificationUri),
      userCode: firstString(body.userCode),
      expiresIn: typeof body.expiresIn === 'number' ? body.expiresIn : 300,
      interval: typeof body.interval === 'number' ? body.interval : 5,
    };
  },

  /** Poll device OAuth once. */
  tidalLoginCheck: async (): Promise<TidalStatus & { expired: boolean }> => {
    const raw = await request<unknown>('/api/tidal/login/check',
      { method: 'POST' });
    return { ...parseTidalStatus(raw),
             expired: firstBoolean(asRecord(raw).expired) ?? false };
  },

  tidalLogout: async (): Promise<void> => {
    await request('/api/tidal/logout', { method: 'POST' });
  },

  tidalSearch: async (q: string, limit = 20): Promise<TidalItem[]> =>
    parseTidalItems(await request<unknown>(
      `/api/tidal/search?${new URLSearchParams(
        { q: q.trim(), type: 'all', limit: String(limit) }).toString()}`),
      'results'),

  tidalPlaylists: async (): Promise<TidalItem[]> =>
    parseTidalItems(await request<unknown>('/api/tidal/playlists'),
      'playlists'),

  tidalFavorites: async (): Promise<TidalItem[]> =>
    parseTidalItems(await request<unknown>(
      '/api/tidal/favorites?type=tracks'), 'tracks'),

};
