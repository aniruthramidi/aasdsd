# Tunely Discord Rich Presence — desktop companion

Shows what you're playing in Tunely on your Discord profile:

```
Listening to Tunely
Kesariya
by Pritam, Arijit Singh • Brahmastra
[album art]  0:30 ━━━●────── 4:28
```

## The honest limitation (read this first)

**Discord Rich Presence can only be set by a program running on the same
computer as the Discord desktop app.** It works over a local IPC socket
between the two programs. There is no public Discord API that lets a
server, a website, or a phone app set a user's presence — the mobile
Tunely app on your iPhone/Android **cannot** do this by itself, no matter
what account you link in Profile.

So the setup is: this small Node script runs on your Mac/Windows/Linux
machine, next to the Discord desktop app. It polls the Tunely backend
(`GET /api/discord/presence`) for what you're playing and mirrors it into
Discord. If the companion isn't running, or Discord desktop is closed,
nothing shows — that's a Discord platform limit, not a Tunely bug.
Linking Discord in the Tunely app (Profile → Discord) controls
*whether* your playback is shared; this companion is what actually puts
it on your Discord profile.

One more rendering caveat: the companion requests Discord activity type
`2` (**Listening**) over IPC. Discord's desktop client may still render
third-party Rich Presence as "**Playing** Tunely" in some views — that
wording is chosen by Discord, and no client-side setting can force it.
The song, artist, album, artwork, and progress timestamps show either way.

## Setup

### 1. Create a Discord application (one time, ~2 minutes)

1. Go to <https://discord.com/developers/applications> and sign in.
2. **New Application** → name it exactly **Tunely** (this name is what
   Discord displays) → Create.
3. On **General Information**, copy the **Application ID**. That's your
   client ID. It's a public identifier, not a secret — you do **not**
   need the client secret or a bot token for Rich Presence, and you
   should never put those in this folder.
4. Optional but recommended: **Rich Presence → Art Assets** → upload a
   square Tunely logo (≥1024×1024) and name the asset **`tunely`**. It's
   used whenever a track has no album-art URL. Asset uploads can take a
   few minutes to become available.

### 2. Configure the companion

```bash
cd discord-presence
cp .env.example .env
```

Edit `.env` and set `DISCORD_CLIENT_ID=` to the Application ID from
step 1. Everything else has working defaults (backend
`https://tunely-henna.vercel.app`, poll every 5 seconds).
Alternatively copy `config.example.json` to `config.json` and fill that
in — environment variables / `.env` win over `config.json`. Both `.env`
and `config.json` are git-ignored.

### 3. Run it

Requires Node.js 18+ and the **Discord desktop app** running and logged
in on the same machine (the browser version of Discord has no IPC
socket).

```bash
npm install
npm start
```

You should see:

```
[tunely-discord] source=auto backend=https://tunely-henna.vercel.app poll=5000ms
[tunely-discord] connected to Discord as yourname
[tunely-discord] Listening to Kesariya — Pritam, Arijit Singh
```

Play a song in Tunely (with Discord sharing enabled in Profile) and
check your Discord profile. Pause/stop, disable sharing, or press
**Ctrl+C** and the presence clears. If Discord isn't running yet, the
companion keeps retrying with backoff — just open Discord.

Also make sure Discord itself allows it: **User Settings → Activity
Privacy → "Share your activity status with others"** must be on.

### Try it without Discord / without the backend

```bash
npm run dry-run   # poll once, print the activity JSON, exit
npm test          # unit tests for the parsing/activity logic
```

Manual/local mode (no backend endpoint needed): copy
`now-playing.example.json` to `now-playing.json`, edit it to whatever
you're playing, and run with `TUNELY_PRESENCE_SOURCE=file npm start`.
In the default `auto` mode that file is only a fallback when the
backend can't be reached or has no presence endpoint yet.

## How it works

- Polls `GET {TUNELY_BACKEND_URL}/api/discord/presence` every
  `TUNELY_POLL_MS` (default 5000, minimum 2000). If
  `TUNELY_PRESENCE_TOKEN` is set it's sent as a bearer token.
- The Tunely backend answers with
  `{ "presence": <Discord activity>|null, "nowPlaying": <raw>|null }`
  (see `backend/app/discord.py`); the companion prefers `nowPlaying`
  and also understands the activity payload alone. Presence is stored
  per backend session cookie, so if polling comes back empty while a
  song plays, set `TUNELY_BACKEND_COOKIE=tunely_session=…` to the
  session the app reports under. The parser additionally accepts this
  canonical shape (and flat/nested variants, `artists[]`,
  `durationMs`/`progressMs`, ISO timestamps, etc.):

  ```json
  {
    "enabled": true,
    "linked": true,
    "playing": true,
    "track": {
      "title": "Kesariya",
      "artist": "Pritam, Arijit Singh",
      "album": "Brahmastra",
      "thumbnailUrl": "https://…/album-art.jpg",
      "durationSeconds": 268,
      "positionSeconds": 30,
      "videoId": "BddP6PYo2gs"
    }
  }
  ```

  `playing: false`, `enabled: false`, `linked: false`, or a missing
  track clears the presence. A track whose end time is long past is
  treated as stale and cleared too.
- Connects to Discord over local IPC with the
  [`discord-rpc`](https://www.npmjs.com/package/discord-rpc) package
  (`transport: 'ipc'`, `login({ clientId })` — no OAuth, no token).
- Sets the activity: `details` = song title, `state` = "by *artist* •
  *album*", start/end timestamps from position + duration (so Discord
  shows the progress bar), large image = album-art URL when it's https
  (Discord proxies external images), otherwise the uploaded `tunely`
  asset; optional "Listen on YouTube Music" button.
  `discord-rpc@4`'s `setActivity()` drops the activity `type`, so the
  companion sends the raw IPC `SET_ACTIVITY` request with `type: 2`
  (Listening) and falls back to `setActivity()` if Discord rejects it.
- Only re-sends when something actually changes (track, seek, pause),
  reconnects automatically if Discord restarts, and clears the presence
  on Ctrl+C / SIGTERM.

## Configuration reference

| Variable | Default | Meaning |
| --- | --- | --- |
| `DISCORD_CLIENT_ID` | — (required) | Discord Application ID from step 1 |
| `TUNELY_BACKEND_URL` | `https://tunely-henna.vercel.app` | Backend to poll |
| `TUNELY_PRESENCE_SOURCE` | `auto` | `auto` \| `backend` \| `file` |
| `TUNELY_NOW_PLAYING_FILE` | `now-playing.json` | Local fallback/manual file |
| `TUNELY_POLL_MS` | `5000` | Poll interval (min 2000) |
| `TUNELY_LARGE_IMAGE_KEY` | `tunely` | Uploaded art-asset key fallback |
| `TUNELY_SMALL_IMAGE_KEY` | — | Optional small badge asset key |
| `TUNELY_SHOW_BUTTON` | `true` | "Listen on YouTube Music" button |
| `TUNELY_PRESENCE_TOKEN` | — | Bearer token, only if your backend requires one |
| `TUNELY_BACKEND_COOKIE` | — | e.g. `tunely_session=…` if presence is session-scoped |

## Troubleshooting

- **"DISCORD_CLIENT_ID is not set"** — you skipped step 2, or `.env`
  isn't in this folder.
- **"couldn't reach Discord"** — Discord desktop isn't running/logged
  in, or you're using Discord in a browser. Open the desktop app; the
  companion reconnects on its own.
- **Connected, but nothing on my profile** — check Discord's Activity
  Privacy toggle (above), that sharing is enabled in Tunely Profile →
  Discord, and that a song is actually playing. Run `npm run dry-run`
  to see exactly what the backend is reporting.
- **Presence shows but with a blank/generic image** — the track had no
  https artwork and the `tunely` art asset isn't uploaded yet (step 1.4),
  or Discord hasn't finished processing the upload.
- **"Playing Tunely" instead of "Listening to Tunely"** — see the
  rendering caveat at the top; the song/artist/progress still show.
