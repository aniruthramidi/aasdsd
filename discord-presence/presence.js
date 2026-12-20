'use strict';

/**
 * Pure helpers for the Tunely Discord Rich Presence companion.
 *
 * Everything here is side-effect free so it can be unit-tested without a
 * running Discord client (`npm test`). `index.js` owns the IPC connection
 * and the polling loop.
 *
 * The backend contract is `GET /api/discord/presence`. The parser is
 * deliberately tolerant about the exact shape (flat vs nested under
 * `track` / `nowPlaying` / `presence` / `data`, `artist` vs `artists[]`,
 * seconds vs milliseconds, ISO strings vs epoch timestamps) so a backend
 * tweak doesn't silently blank the presence. The canonical shape the
 * companion expects is documented in README.md.
 */

const MAX_TEXT = 128; // Discord caps details/state/asset text at 128 chars.

function truncate(text, max = MAX_TEXT) {
  if (typeof text !== 'string') return undefined;
  const clean = text.trim();
  if (!clean) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function firstString(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function firstNumber(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return undefined;
}

function firstBoolean(obj, keys) {
  for (const key of keys) {
    if (typeof obj?.[key] === 'boolean') return obj[key];
  }
  return undefined;
}

/** Epoch ms from a number (s or ms) or an ISO/date string. */
function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Values below ~2001-09 in ms are really epoch seconds.
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return toEpochMs(numeric);
  }
  return undefined;
}

function artistName(track) {
  const direct = firstString(track, ['artist', 'artistName', 'author', 'channel']);
  if (direct) return direct;
  if (track?.artist && typeof track.artist === 'object') {
    return firstString(track.artist, ['name', 'title']);
  }
  if (Array.isArray(track?.artists)) {
    const names = track.artists
      .map((a) => (typeof a === 'string' ? a : firstString(a, ['name', 'title'])))
      .filter(Boolean);
    if (names.length) return names.join(', ');
  }
  return undefined;
}

function albumName(track) {
  const direct = firstString(track, ['album', 'albumTitle', 'albumName']);
  if (direct) return direct;
  if (track?.album && typeof track.album === 'object') {
    return firstString(track.album, ['title', 'name']);
  }
  return undefined;
}

function artworkUrl(track) {
  const direct = firstString(track, [
    'artworkUrl', 'thumbnailUrl', 'thumbnailURL', 'imageUrl', 'albumArtUrl',
    'coverUrl', 'largeImageUrl',
  ]);
  if (direct) return direct;
  if (typeof track?.thumbnail === 'string') return track.thumbnail;
  const lists = [track?.thumbnails, track?.thumbnail?.thumbnails, track?.images];
  for (const list of lists) {
    if (Array.isArray(list) && list.length) {
      const last = list[list.length - 1];
      const url = typeof last === 'string' ? last : firstString(last, ['url', 'src']);
      if (url) return url;
    }
  }
  return undefined;
}

function durationSeconds(track) {
  const seconds = firstNumber(track, ['durationSeconds', 'duration_seconds']);
  if (seconds != null) return seconds;
  const ms = firstNumber(track, ['durationMs', 'duration_ms']);
  if (ms != null) return ms / 1000;
  const raw = track?.duration;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.includes(':')) {
    const parts = raw.split(':').map(Number);
    if (parts.every(Number.isFinite)) return parts.reduce((acc, p) => acc * 60 + p, 0);
  }
  return undefined;
}

function positionSeconds(track, root) {
  for (const obj of [track, root]) {
    const seconds = firstNumber(obj, [
      'positionSeconds', 'progressSeconds', 'elapsedSeconds', 'position_seconds',
    ]);
    if (seconds != null) return seconds;
    const ms = firstNumber(obj, ['positionMs', 'progressMs', 'elapsedMs', 'position_ms']);
    if (ms != null) return ms / 1000;
  }
  return undefined;
}

/**
 * Normalise a backend (or local now-playing file) payload into:
 *   { active, title, artist, album, artworkUrl, url,
 *     startTimestamp, endTimestamp }   // epoch ms
 * `active: false` means "clear the presence" (paused, disabled, unlinked,
 * or nothing playing).
 */
function normalizePresence(payload, now = Date.now()) {
  const root = payload && typeof payload === 'object' ? payload : {};
  const body = root.data && typeof root.data === 'object' ? root.data : root;
  const track =
    [body.track, body.nowPlaying, body.now_playing, body.presence, body.song, body.item]
      .find((candidate) => candidate && typeof candidate === 'object') ?? body;

  const enabled = firstBoolean(body, ['enabled', 'presenceEnabled', 'discordEnabled'])
    ?? firstBoolean(track, ['enabled']);
  const linked = firstBoolean(body, ['linked', 'connected']);
  const playing = firstBoolean(body, ['playing', 'isPlaying', 'is_playing'])
    ?? firstBoolean(track, ['playing', 'isPlaying', 'is_playing']);

  // The Tunely backend's GET /api/discord/presence returns
  // { presence: <Discord activity>|null, nowPlaying: <raw>|null }.
  // nowPlaying is preferred above; when only the activity payload is
  // present ({ name: "Tunely", type: 2, details, state, timestamps,
  // assets }), read the song out of details/state/assets instead.
  const isActivityPayload = typeof track.details === 'string'
    && track.title == null && track.song == null;
  const title = isActivityPayload
    ? firstString(track, ['details'])
    : firstString(track, ['title', 'name', 'song', 'trackTitle']);
  if (enabled === false || linked === false || playing === false || !title) {
    return { active: false };
  }

  const duration = durationSeconds(track);
  const position = positionSeconds(track, body);

  let startTimestamp = toEpochMs(
    track.startedAt ?? track.startedAtMs ?? track.startTimestamp
    ?? track.timestamps?.start ?? body.startedAt ?? body.startTimestamp,
  );
  let endTimestamp = toEpochMs(
    track.endsAt ?? track.endTimestamp ?? track.timestamps?.end
    ?? body.endsAt ?? body.endTimestamp,
  );

  if (startTimestamp == null && position != null) {
    startTimestamp = Math.round(now - position * 1000);
  }
  if (endTimestamp == null && startTimestamp != null && duration > 0) {
    endTimestamp = Math.round(startTimestamp + duration * 1000);
  }
  if (startTimestamp == null && endTimestamp != null && duration > 0) {
    startTimestamp = Math.round(endTimestamp - duration * 1000);
  }
  // No timing info at all: start counting from when we first saw the track.
  if (startTimestamp == null) startTimestamp = now;
  if (endTimestamp != null && endTimestamp <= startTimestamp) endTimestamp = undefined;

  // The track should already be over (stale backend state) — clear instead
  // of showing a finished song forever. 15s of grace for clock skew/buffering.
  if (endTimestamp != null && now > endTimestamp + 15_000) {
    return { active: false, stale: true, title };
  }

  const videoId = firstString(track, ['videoId', 'trackId', 'id']);
  const url = firstString(track, ['url', 'trackUrl', 'youtubeUrl'])
    ?? (videoId && /^[\w-]{6,}$/.test(videoId)
      ? `https://music.youtube.com/watch?v=${videoId}`
      : undefined);

  return {
    active: true,
    title,
    artist: isActivityPayload
      ? firstString(track, ['state'])?.replace(/^by\s+/i, '')
      : artistName(track),
    album: albumName(track) ?? firstString(track.assets, ['large_text', 'largeText']),
    artworkUrl: artworkUrl(track)
      ?? firstString(track.assets, ['large_image', 'largeImage'])
      ?? firstString(track, ['largeImage', 'albumArt']),
    url,
    durationSeconds: duration,
    startTimestamp,
    endTimestamp,
  };
}

/**
 * Build the `discord-rpc` setActivity argument object.
 *
 * `type: 2` is Discord's "Listening" activity type. Note that
 * discord-rpc@4's own `setActivity()` drops unknown fields, so `index.js`
 * sends this through the raw IPC `SET_ACTIVITY` request and only falls
 * back to `setActivity()` if Discord rejects it. Even then, Discord's
 * desktop client may render third-party RPC as "Playing Tunely" — see the
 * honest-limitations section in README.md.
 *
 * Album art: an https artwork URL is passed as the large image (Discord
 * proxies external images for Rich Presence); otherwise the configured
 * uploaded-asset key (`largeImageKey`, default "tunely") is used.
 */
function buildActivity(presence, options = {}) {
  if (!presence?.active) return null;
  const {
    largeImageKey = 'tunely',
    smallImageKey,
    appName = 'Tunely',
    showButton = true,
  } = options;

  const details = truncate(presence.title) ?? appName;
  const stateParts = [
    presence.artist ? `by ${presence.artist}` : undefined,
    presence.album,
  ].filter(Boolean);
  const state = truncate(stateParts.join(' • ')) ?? `on ${appName}`;

  const artwork = presence.artworkUrl?.startsWith('https://')
    ? presence.artworkUrl
    : undefined;

  const activity = {
    type: 2, // Listening
    details: details.length < 2 ? `${details} ` : details,
    state: state.length < 2 ? `${state} ` : state,
    startTimestamp: presence.startTimestamp,
    largeImageKey: artwork ?? largeImageKey,
    largeImageText: truncate(presence.album ?? presence.title ?? appName),
    instance: false,
  };
  if (presence.endTimestamp) activity.endTimestamp = presence.endTimestamp;
  if (smallImageKey) {
    activity.smallImageKey = smallImageKey;
    activity.smallImageText = appName;
  }
  if (showButton && presence.url?.startsWith('https://')) {
    activity.buttons = [{ label: 'Listen on YouTube Music', url: presence.url }];
  }
  return activity;
}

/**
 * Identity of an activity for change detection. The start time is bucketed
 * to 5s so normal playback (start = now − position, roughly constant)
 * doesn't re-send every poll, while a seek or track change still does.
 */
function activitySignature(activity) {
  if (!activity) return 'cleared';
  const bucket = activity.startTimestamp
    ? Math.round(activity.startTimestamp / 5000)
    : 0;
  return JSON.stringify([
    activity.details, activity.state, activity.largeImageKey,
    activity.endTimestamp ? Math.round(activity.endTimestamp / 5000) : 0, bucket,
  ]);
}

module.exports = { normalizePresence, buildActivity, activitySignature, truncate };
