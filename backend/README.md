# Tunely backend — YouTube Music via ytmusicapi

FastAPI service wrapping [sigma67/ytmusicapi](https://github.com/sigma67/ytmusicapi)
so the Tunely Expo app (and the built-in web tester) can search YouTube Music
and, after a user links their Google account, read/manage their library.

**No API key is needed for public search** — ytmusicapi talks to YouTube
Music's internal API. Account linking uses Google OAuth (device flow); that
needs *your own* Google OAuth client (below). Tokens are stored server-side
only (`backend/data/sessions.json`, gitignored, `0600`) and never sent to
the app/browser — clients just hold an HttpOnly session cookie.

## Run

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # fill in GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

- Web testing page: <http://localhost:8000/> (search, link account,
  my playlists/liked, create playlist, like buttons, raw JSON)
- API docs: <http://localhost:8000/docs> · Health: `/api/health`
- Tests: `pip install -r requirements-dev.txt && python -m pytest -q`
  (mocked ytmusicapi — no network/account needed)

Point the app at it: set `EXPO_PUBLIC_API_URL=http://<your-LAN-IP>:8000`
in the repo-root `.env` (localhost only works on web/simulator), then
`npx expo start`. Unset = the default hosted backend
`https://tunely-henna.vercel.app` (editable in Profile → Backend).

## Google Cloud setup (one time, for account linking)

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
| GET | `/api/health` | status + whether Google linking is configured |
| GET | `/api/search?q=&filter=songs\|albums\|artists\|playlists&limit=` | normalized results |
| GET | `/api/songs/{videoId}` | song details |
| GET | `/api/lyrics/{videoId}?title=&artist=&album=&durationSeconds=` | `{available, synced, lyrics, lines:[{timeMs,text}], source}` — YouTube Music timed lyrics, LRCLIB fallback, honest `available:false` |
| GET | `/api/featured-albums?limit=` | real albums for Home/Search/Library |
| GET | `/api/movie-hits?limit=&language=bollywood\|telugu\|tamil` | current-month movie-hit albums/playlists per language (`sections[]` + flat `albums`/`playlists`) |
| GET | `/api/trending?country=IN` | trending tracks resolved from charts |
| GET | `/api/trending-playlist?country=IN` | the trending playlist itself + tracks |
| GET | `/api/albums/{browseId}` | album + tracks |
| GET | `/api/artists/{channelId}` | artist + top songs/albums |
| GET | `/api/playlists/{playlistId}` | playlist + tracks |
| GET | `/api/charts?country=ZZ` | charts (raw) |

Auth (session cookie):

| Method | Path | Notes |
|---|---|---|
| GET | `/api/auth/status` | `{authConfigured, linked}` |
| POST | `/api/auth/start` | returns device `userCode` + `verificationUrl` |
| POST | `/api/auth/poll` | completes linking after approval |
| POST | `/api/auth/logout` | deletes stored token |

Library (401 until linked):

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
