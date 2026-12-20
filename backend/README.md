# Tunely backend — Verome-API primary, ytmusicapi fallback, Discord

FastAPI service for the Tunely Expo app (and the built-in web tester).
Public music data comes from a [Verome-API](https://github.com/Kirazul/Verome-API)
instance first (`VEROME_API_URL`, default `https://verome-api.deno.dev`;
set `off` to disable) and falls back to
[sigma67/ytmusicapi](https://github.com/sigma67/ytmusicapi) whenever
Verome is unreachable or returns nothing usable. Responses are normalized
to one shape either way (`source: "verome" | "ytmusicapi"` where relevant).
Verome's `/api/stream` and `/api/proxy` are **never** called — playback
stays with the official YouTube embed in the app.

Lyrics chain: **Verome → LRCLIB → LrcApi** (`https://api.lrc.cx/lyrics?title=&artist=`,
plain synced LRC; `LRCAPI_BASE_URL` overrides) → YouTube Music timed lyrics.

MusicBrainz metadata (`/api/musicbrainz/*`, `app/musicbrainz.py`) needs no
key: search, artist/release/recording lookups by MBID, and a best-effort
`enrich?artist=&album=&track=` best-match (artist `verified` when score
≥ 90 and the name matches closely; upstream failure returns 200 with nulls
+ `error`, never 500). Upstream calls send an identifying User-Agent, are
rate-limited to ≥ 1.1s apart process-wide, cached in memory for 6h, and
honour 503 `Retry-After` (capped).

Optional Spotify23 RapidAPI metadata/search/lyrics (`/api/spotify23/*`,
`app/spotify23.py`, host `spotify23.p.rapidapi.com`) needs `RAPIDAPI_KEY`
in `backend/.env` / Vercel env; without it `/api/spotify23/status` says
so and data routes return a clear 503. Download/stream endpoints are
never called (hard-blocked in the client).

Optional MusicAPI.ai AI song generation (`/api/generate/*`,
`app/musicapi.py`, Sonic API at `https://api.musicapi.ai`) needs
`MUSICAPI_KEY` in `backend/.env` / Vercel env; without it
`/api/generate/status` says so, create/poll return a clear 503, and
nothing is called upstream (the key is only ever sent as a Bearer
header and never appears in responses). `POST /api/generate`
`{prompt, tags?, title?, customMode?, mv?}` starts a generation and
returns `{taskId, status}`: by default `prompt` is a song description
(`gpt_description_prompt`, MusicAPI writes the lyrics); when
`customMode` is true **or** both `title` and `tags` are given,
`prompt` is treated as the lyrics (custom mode). `mv` defaults to
`sonic-v5` (allow-list: `sonic-v3-5`, `sonic-v4`, `sonic-v4-5`,
`sonic-v4-5-plus`, `sonic-v5`). Poll `GET /api/generate/{taskId}` for
`{taskId, status: pending|running|succeeded|failed, songs:
[{id, title, audioUrl, imageUrl, durationSeconds, tags, lyrics}],
error}`. Upstream 401/402/429 pass through; other upstream failures
are 502.

TIDAL (`/api/tidal/*`, `app/tidal.py`, EbbLabs/python-tidal `tidalapi`,
needs Python >=3.11): the user links their own TIDAL account via device
OAuth (`POST /api/tidal/login/start` -> verification link + code, approve
in browser, poll `/api/tidal/login/check`). Tokens are stored server-side
only (`tidal-session.json`, 0600, in the data dir -- `/tmp` on Vercel, so
linking may not survive cold starts; `backend/data/` locally, gitignored)
and never returned to clients. **Metadata only**: search / user playlists
/ favorites with `tidal.com` deep links ("Open in TIDAL"); stream URLs /
downloads are never fetched. No password handling, no env vars needed.

Free Music (`/api/free-music/*`, `app/free_music.py`) is full songs that
are Creative Commons / public domain, each with licence + attribution:
Openverse (anonymous, or `OPENVERSE_CLIENT_ID`/`OPENVERSE_CLIENT_SECRET`
for higher limits), Internet Archive (only CC/public-domain-licensed
items, direct mp3/ogg/m4a), ccMixter, Freesound (needs free
`FREESOUND_API_KEY`; HQ preview of the full sound) and Musopen
(public-domain classical via the Archive `musopen` collection — Musopen
has no direct public API). Napster (`NAPSTER_API_KEY`) and 7digital
(`SEVENDIGITAL_API_KEY`/`SEVENDIGITAL_API_SECRET`) are licensed
partnership catalogues: search/metadata + preview only, clear disabled
status without keys, never fake playback. One failing source never
500s — it reports in `error`/`errors`. Tracks normalize to
`{id,title,artist,album,duration,durationMs,thumbnail,audioUrl,license,
licenseUrl,source,sourceUrl,attribution,previewOnly,playable}` and are
cached in memory for 1h.

Discord linking uses OAuth2 `identify` (below). Tokens (Discord, and the
deprecated Google ones) are stored server-side only
(`backend/data/sessions.json`, gitignored, `0600`) and never sent to the
app/browser — clients just hold an HttpOnly session cookie.

> **Deprecated:** Google/YouTube account linking (`/api/auth/*`,
> `/api/library/*`) still works but the app no longer uses it. It is
> marked deprecated in OpenAPI (`/docs`); do not build on it.

## Run

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # optional: VEROME_API_URL / DISCORD_* (see below)
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

- Web testing page: <http://localhost:8000/> (search, link account,
  my playlists/liked, create playlist, like buttons, raw JSON)
- API docs: <http://localhost:8000/docs> · Health: `/api/health`
- Tests: `pip install -r requirements-dev.txt && python -m pytest -q`
  (mocked Verome/ytmusicapi/Discord/LrcApi — no network/account needed)

Point the app at it: set `EXPO_PUBLIC_API_URL=http://<your-LAN-IP>:8000`
in the repo-root `.env` (localhost only works on web/simulator), then
`npx expo start`. Unset = the default hosted backend
`https://tunely-henna.vercel.app` (editable in Profile → Backend).

## Discord setup (one time, for account linking + presence)

1. <https://discord.com/developers/applications> → New Application.
2. **OAuth2 → Redirects** → add your backend callback exactly, e.g.
   `https://tunely-henna.vercel.app/api/discord/callback`
   (local: `http://localhost:8000/api/discord/callback`).
3. Put the client ID/secret + that redirect URI in `backend/.env` as
   `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `DISCORD_REDIRECT_URI`.
   **Never commit `.env` or paste the secret in chat.** Without them,
   `/api/discord/start` and `/api/discord/callback` return a clear 503
   (`/api/discord/status` reports `configured: false`).

Linking flow: `GET /api/discord/start` returns `{authUrl, state}`; open
`authUrl` (scope `identify`), approve, Discord redirects to the callback,
then poll `GET /api/discord/status?state=<state>` (the signed state finds
your session even though the redirect lands in a browser without the
app's cookie). Presence: `POST /api/discord/presence` with now-playing
`{title, artist, album, thumbnailUrl, durationSeconds, positionSeconds,
isPlaying}` stores it per session and returns the Discord activity
payload (`Listening to Tunely`, details=song, state=artist, timestamps,
`assets.large_image`=album art) for the client to apply via RPC/gateway —
Discord does not let a server set presence from an `identify` token.
`{isPlaying: false}` clears it. The presence builder works even before
linking/configuring Discord.

## Google Cloud setup (deprecated — YouTube account linking)

1. <https://console.cloud.google.com/> → create/select a project.
2. **APIs & Services → Library** → enable **YouTube Data API v3**.
3. **APIs & Services → OAuth consent screen** → External, add your email as
   a test user while the app is in Testing.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**
   → application type **“TVs and Limited Input devices”** (this is what
   ytmusicapi's device flow needs; a Desktop client also works in practice).
5. Put the client ID/secret in `backend/.env` as `GOOGLE_CLIENT_ID` /
   `GOOGLE_CLIENT_SECRET`. **Never commit `.env` or paste the secret in chat.**

Linking flow: `POST /api/auth/start` returns a `userCode` +
`verificationUrl` (google.com/device); the user approves there, then the
client calls `POST /api/auth/poll` until `{"linked": true}`. The web tester
does this automatically. Scope requested: `https://www.googleapis.com/auth/youtube`.

## Endpoints

Public (no key, no login):

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | status + Verome/Discord/MusicBrainz/Spotify23/MusicAPI/Google(deprecated) config (`musicapiConfigured`, …) |
| GET | `/api/musicbrainz/search?q=&type=artist\|release\|recording\|release-group&limit=1..25` | normalized MusicBrainz search (`{query,type,source,results}`) |
| GET | `/api/musicbrainz/artist/{mbid}` · `/artist?name=` · `/release/{mbid}` · `/recording/{mbid}` | normalized entity (genres/tags, life span/aliases, credits); 404 when unknown |
| GET | `/api/musicbrainz/enrich?artist=&album=&track=` | best-match `{source,artist,release,recording,error}`; at least one param; best-effort 200 |
| GET | `/api/spotify23/status` · `/search?q=&type=tracks\|albums\|artists\|playlists` · `/track/{id}` · `/album/{id}` · `/artist/{id}` · `/lyrics/{trackId}` | optional RapidAPI metadata/search/lyrics; needs `RAPIDAPI_KEY`, clear 503 without it; no download/stream |
| GET | `/api/generate/status` | `{source:"musicapi", configured, available, reason}` |
| POST | `/api/generate` | `{prompt, tags?, title?, customMode?, mv?}` → `{taskId, status}`; description mode unless `customMode` or title+tags (prompt = lyrics); needs `MUSICAPI_KEY`, clear 503 without it |
| GET | `/api/tidal/status` · POST `/api/tidal/login/start` · GET/POST `/api/tidal/login/check` · POST `/api/tidal/logout` | device-OAuth account linking; tokens server-side only |
| GET | `/api/tidal/search?q=&type=all\|tracks\|albums\|artists\|playlists` · `/api/tidal/playlists` · `/api/tidal/favorites?type=tracks\|albums\|artists\|playlists` | metadata only + `tidalUrl` deep links; 401 when not linked; no stream/audio URLs |
| GET | `/api/free-music/status` | per-source `{configured, available, reason}` for openverse/archive/ccmixter/freesound/musopen/napster/7digital |
| GET | `/api/free-music/search?q=&source=all\|openverse\|archive\|ccmixter\|freesound\|musopen\|napster\|7digital&limit=1..50` | normalized CC/public-domain full-audio tracks (+ licensed previews); `all` merges round-robin with per-source `errors` |
| GET | `/api/free-music/{source}/search?q=&limit=` · `/{source}/status` | single-source search / status |
| GET | `/api/generate/{taskId}` | poll → `{taskId, status, songs:[{id,title,audioUrl,imageUrl,durationSeconds,tags,lyrics}], error}` |
| GET | `/api/search?q=&filter=songs\|albums\|artists\|playlists&limit=` | normalized results |
| GET | `/api/songs/{videoId}` | song details |
| GET | `/api/lyrics/{videoId}?title=&artist=&album=&durationSeconds=` | `{available, synced, lyrics, lines:[{timeMs,text}], source}` — Verome → LRCLIB → LrcApi → YT timed, honest `available:false` |
| GET | `/api/featured-albums?limit=` | real albums for Home/Search/Library |
| GET | `/api/movie-hits?limit=&language=bollywood\|telugu\|tamil` | current-month movie-hit albums/playlists per language (`sections[]` + flat `albums`/`playlists`) |
| GET | `/api/trending?country=IN` | trending tracks resolved from charts |
| GET | `/api/trending-playlist?country=IN` | the trending playlist itself + tracks |
| GET | `/api/albums/{browseId}` | album + tracks |
| GET | `/api/artists/{channelId}` | artist + top songs/albums |
| GET | `/api/playlists/{playlistId}` | playlist + tracks |
| GET | `/api/charts?country=ZZ` | Verome: `{country, sections:[{title,items}], tracks}`; fallback: raw ytmusicapi charts |
| GET | `/api/radio?videoId=&limit=` | radio mix tracks |
| GET | `/api/related/{videoId}?limit=` | related tracks |
| GET | `/api/top/artists?country=&limit=` · `/api/top/tracks?country=&limit=` | top artists/tracks |

Discord (session cookie; 503 on start/callback when unconfigured):

| Method | Path | Notes |
|---|---|---|
| GET | `/api/discord/status?state=` | `{configured, linked, user, presence, nowPlaying}` |
| GET | `/api/discord/start` | `{authUrl, state}` — OAuth2 `identify` |
| GET/POST | `/api/discord/callback?code=&state=` | exchange code, link account |
| POST | `/api/discord/logout` | unlink + clear presence |
| POST | `/api/discord/presence` | now-playing → stored + activity payload returned |
| GET | `/api/discord/presence` | stored presence/now-playing |

Auth (session cookie, **deprecated** — Google/YouTube linking):

| Method | Path | Notes |
|---|---|---|
| GET | `/api/auth/status` | `{authConfigured, linked}` |
| POST | `/api/auth/start` | returns device `userCode` + `verificationUrl` |
| POST | `/api/auth/poll` | completes linking after approval |
| POST | `/api/auth/logout` | deletes stored token |

Library (**deprecated**, 401 until Google-linked):

| Method | Path | Notes |
|---|---|---|
| GET | `/api/library/playlists` | user's existing YouTube playlists |
| GET | `/api/library/liked` · `/songs` · `/albums` · `/artists` · `/history` | library fields |
| POST | `/api/library/playlists` | `{title, description, privacy, videoIds}` → create |
| POST | `/api/library/playlists/{id}/items` | `{videoIds}` → add |
| DELETE | `/api/library/playlists/{id}/items` | `{items:[{videoId,setVideoId}]}` → remove |
| POST | `/api/library/songs/{videoId}/like` | `{rating: LIKE\|DISLIKE\|INDIFFERENT}` |
| POST | `/api/library/playlists/{id}/like` | like/unlike a playlist |

All song/playlist/album/artist payloads are normalized to one shape
(`id, title, artists[], artist, album{id,title}, durationSeconds,
durationMs, thumbnails[], thumbnailUrl, …`) across search and library —
see `app/normalize.py`.

## Security / limitations

- ytmusicapi is **unofficial** (not a Google API); YouTube can change or
  rate-limit it, and using it should respect YouTube's Terms. Playback/stream
  URLs are intentionally not exposed.
- Session store is a local JSON file — fine for dev/self-hosting single
  instance; swap for a real DB + encryption at rest before multi-user hosting.
  On Vercel it defaults to `/tmp/tunely-data` (`TUNELY_DATA_DIR` overrides;
  a read-only dir falls back to `/tmp`, then in-memory) — `/tmp` is ephemeral
  per instance, so linking may not survive cold starts there. OAuth failures
  return clear JSON (400 for `invalid_client`/`unauthorized_client`/
  `access_denied` etc., 502 for upstream/network), never a plain-text 500.
  Session cookie is HttpOnly, `SameSite=Lax`, `Path=/`, and `Secure` on
  Vercel (override with `TUNELY_COOKIE_SECURE` / `TUNELY_COOKIE_SAMESITE`).
- Serve over HTTPS in production and set a strong `TUNELY_SESSION_SECRET`;
  tighten `TUNELY_CORS_ORIGINS`.
- While the Google consent screen is in *Testing*, only listed test users
  can link, and refresh tokens may expire after 7 days.
