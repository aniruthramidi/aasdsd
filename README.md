# Tunely 🎵

A Spotify-style music app for Android and iOS, built with Expo / React Native,
a native SwiftUI iOS app, and a FastAPI backend.

**Live backend:** https://tunely-henna.vercel.app

Tunely plays music the legal way: 30-second previews by default, the official
visible YouTube player for full songs, and full playback for Creative
Commons / public-domain tracks and AI-generated songs. It does not extract
or download audio streams from YouTube, Spotify, TIDAL, or any other service.

## Features

- **Spotify-style Home** — greeting, quick picks, Made For You, December
  Movie Hits, Top Trending playlist, popular albums. Square artwork everywhere.
- **Onboarding** — Get Started → favourite artists → preferred languages →
  straight to Home. Home is personalised from your picks.
- **Search** — empty until you type; live songs, albums, artists and
  playlists with real covers.
- **Player** — square artwork, seek bar, shuffle/queue, tap-anywhere volume
  slider, grab-bar-only close, and MusicBrainz "About this track" info
  (release date, genres, credits).
- **Full song** — one tap mounts the official YouTube embed player.
- **Lyrics tab** — synced lyrics with auto-scroll and tap-a-line-to-seek
  (LRCLIB / LrcApi chain).
- **Free Music** — full-length Creative Commons and public-domain tracks
  from Openverse, Internet Archive, ccMixter and Musopen, with the licence
  shown on every track. Freesound, Napster and 7digital plug in with keys.
- **Create AI Song** — generate songs with MusicAPI.ai and save them to
  your library (needs your own `MUSICAPI_KEY`).
- **Library** — playlists, albums and liked songs, saved on-device.
- **TIDAL** — link your own TIDAL account in Profile to see your playlists
  and search; tapping a track opens it in TIDAL. Metadata and deep links
  only — no stream extraction.
- **Spotify (iOS)** — optional Connect Spotify in the Swift app via the
  SpotifyAPI Swift package (PKCE; needs your Spotify Client ID).
- **Discord Rich Presence** — link Discord in Profile and run the desktop
  companion in [`discord-presence/`](discord-presence/README.md) to show
  "Listening to Tunely" on your profile.

## Tech stack

| Part | Stack |
| --- | --- |
| Mobile app | Expo SDK 58, React Native 0.88, React 19, Expo Router, expo-audio |
| Native iOS | SwiftUI (`ios-native/`), AVPlayer, SpotifyAPI Swift package |
| Backend | Python FastAPI, ytmusicapi, Verome-API (metadata), MusicBrainz, LRCLIB |
| Hosting | Vercel (backend, root directory `backend`) |
| Android | `android/` project for Android Studio, EAS builds (`eas.json`) |

## Quick start

### Run the app (Expo Go)

```bash
git clone https://github.com/aniruthramidi/tunely.git
cd tunely
npm install --legacy-peer-deps
npx expo start -c --port 8082
```

Scan the QR code with Expo Go on your phone (same Wi-Fi as your computer).
No `.env` file is needed — the app uses the hosted backend by default, and
you can point it at your own backend under Profile → Backend.

### Run the backend locally

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Open http://localhost:8000 for the web testing page, or
http://localhost:8000/api/health to check the service. See
[`backend/README.md`](backend/README.md) for the full API list.

### Native iOS (Xcode)

Open `ios-native/TunelySwift.xcodeproj`, select your team, and run on a
simulator or iPhone. See [`ios-native/README.md`](ios-native/README.md),
including optional Spotify setup.

### Android Studio / APK

See [`docs/ANDROID_TESTING.md`](docs/ANDROID_TESTING.md). After a fresh
clone, run `npx expo prebuild --platform android` once to regenerate the
binary assets before opening `android/` in Android Studio. EAS profiles in
`eas.json` build an internal APK (`preview`) or a Play Store bundle
(`production`).

## Project structure

```text
tunely/
├── src/
│   ├── app/            # Expo Router screens (tabs, player, album, …)
│   ├── components/     # MiniPlayer, LyricsView, TidalCard, …
│   └── services/       # API client, audio, storage
├── backend/
│   ├── app/            # FastAPI app + integrations
│   │   ├── main.py         # routes
│   │   ├── verome.py       # Verome metadata (stream/proxy blocked)
│   │   ├── musicbrainz.py  # track/artist metadata
│   │   ├── free_music.py   # Openverse / Archive / ccMixter / …
│   │   ├── tidal.py        # TIDAL linking (metadata + deep links)
│   │   ├── spotify23.py    # optional Spotify23 metadata
│   │   ├── musicapi.py     # AI song generation
│   │   ├── lyrics.py       # synced lyrics chain
│   │   └── discord.py      # Discord account linking
│   ├── tests/          # backend test suite (pytest)
│   └── static/         # web testing page
├── ios-native/         # SwiftUI app (TunelySwift)
├── android/            # Android Studio project (text/config)
├── discord-presence/   # Discord Rich Presence desktop companion
└── docs/               # Android testing guide
```

## Optional API keys

Everything works without keys. These unlock extra features — set them as
environment variables on your backend host (e.g. Vercel → Settings →
Environment Variables), never commit them:

| Variable | Unlocks |
| --- | --- |
| `RAPIDAPI_KEY` | Spotify23 search / metadata / lyrics |
| `MUSICAPI_KEY` | Create AI Song (MusicAPI.ai) |
| `FREESOUND_API_KEY` | Freesound in Free Music |
| `OPENVERSE_CLIENT_ID` / `OPENVERSE_CLIENT_SECRET` | Higher Openverse limits |
| `NAPSTER_API_KEY` | Napster search / previews |
| `SEVENDIGITAL_API_KEY` / `SEVENDIGITAL_API_SECRET` | 7digital search / previews |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `DISCORD_REDIRECT_URI` | Discord linking |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Legacy Google linking endpoints |

Check what's configured at `GET /api/health`.

## Deploying the backend

The backend deploys on Vercel with **Root Directory = `backend`** and
native FastAPI routing (no rewrites). Pushing to `main` auto-deploys.

## Development

```bash
npx tsc --noEmit        # typecheck
npx expo lint           # lint
cd backend && python -m pytest   # backend tests
```

## Playback policy

- Catalog songs: 30-second preview by default; full song only through the
  official, visible YouTube embed.
- Free Music and AI-generated songs: full direct playback, with licences
  shown for Free Music tracks.
- TIDAL / Spotify: account linking, metadata and deep links only.
- No audio stream extraction, downloading, or proxying from any service.

## Licence

MIT — see [LICENSE](LICENSE). Music, artwork and lyrics belong to their
respective owners; Free Music tracks carry their own Creative Commons /
public-domain licences as shown in the app.
