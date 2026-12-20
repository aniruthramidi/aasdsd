# TunelySwift — native iOS app

A native SwiftUI version of Tunely. It talks to the hosted Tunely backend
(`https://tunely-henna.vercel.app`) and plays full songs through YouTube's
official embed — no stream extraction, no secrets in the app.

> **Not compiled yet:** this project was written on a Linux machine with no
> Xcode, so it has not been built or run. The first build happens on your
> Mac (steps below). If Xcode flags a compile error, it's a small fix —
> the structure (project file, scheme, sources) is standard.

## Run it on your iPhone

1. **Open the project in Xcode** (Xcode 15 or newer):
   double-click `TunelySwift.xcodeproj`, or from Terminal:
   ```bash
   open ios-native/TunelySwift.xcodeproj
   ```
2. **Select your team:** click the blue **TunelySwift** project icon in the
   left sidebar → select the **TunelySwift** target → **Signing &
   Capabilities** tab → check **Automatically manage signing** → set
   **Team** to your personal Apple ID team (add it first under
   Xcode → Settings → Accounts if it isn't listed).
3. **Change the bundle identifier if signing complains:** the placeholder is
   `com.example.TunelySwift`. In the same Signing & Capabilities tab, change
   **Bundle Identifier** to something unique to you, e.g.
   `com.yourname.TunelySwift`. (With a free personal team, the bundle ID
   must not already be registered to someone else.)
4. **Connect your iPhone** with a cable (or use Wi-Fi pairing), unlock it,
   and tap **Trust** if asked. On the iPhone, enable
   **Settings → Privacy & Security → Developer Mode** if Xcode prompts you
   (the phone restarts once).
5. **Pick your iPhone** in Xcode's run-destination menu (top bar, next to
   the TunelySwift scheme — not a Simulator), then press **▶ Run**
   (⌘R).
6. First launch on the phone may say the developer isn't trusted:
   **Settings → General → VPN & Device Management** → your Apple ID →
   **Trust**. Then open TunelySwift again.

Notes for a free (personal) team: the app expires after 7 days and needs a
re-run from Xcode; that's an Apple limit, not a bug.

## What's in the app

| Screen | What it does |
| --- | --- |
| **Home** | **Movie Hits** carousel (`/api/movie-hits`), a **Top Trending** playlist card with a 2×2 artwork collage (tap to open the list, ▶ to play it), and **Featured Albums** (`/api/featured-albums`). Each section loads and fails independently, with retry. Pull to refresh. |
| **Search** | Completely empty until you type — no requests or suggestions before that. Debounced song search (`/api/search?filter=songs`). |
| **Player** | Square artwork, the **visible official YouTube embed** playing the full song, progress, previous / play-pause / next, a **volume slider** wired to the embed via JavaScript (`setVolume`), and **lyrics** from `/api/lyrics/{videoId}` (timed lines highlight as the song plays; missing lyrics show a calm "not available" note). Closing the player stops playback, since the embed lives in that sheet. |
| **Library** | Placeholder with a real empty state — no fake playlists. Songs you actually play this session appear under Recently Played. Account linking (playlists/liked) is not in the native app yet. |

## Backend endpoints used

Base URL is one line in `TunelySwift/APIClient.swift`
(`https://tunely-henna.vercel.app`; point it at `http://localhost:8000`
to use a local backend in the Simulator).

- `GET /api/search?q=…&filter=songs`
- `GET /api/trending?country=IN`
- `GET /api/featured-albums`
- `GET /api/movie-hits` — `{ sections: [{ language, albums, playlists }],
  albums, playlists }`, flattened/interleaved for the carousel (albums and
  playlists open their track lists). Other list shapes are also accepted,
  and if the endpoint isn't deployed yet (404) Home falls back to a
  "bollywood movie hits" search so the section is never blank.
- `GET /api/albums/{id}` — album / movie-album track lists
- `GET /api/lyrics/{videoId}?title=…&artist=…` — YouTube Music lyrics
  first, LRCLIB fallback (metadata hints passed along). Accepts
  `{available, lyrics, lines: [{text, timeMs}]}`, `{text: "…"}`, nested,
  or plain text; `available: false`/404/empty means "lyrics aren't
  available for this track yet"

All responses are parsed defensively (`id`/`videoId`/`browseId`,
`thumbnailUrl`/`thumbnails[]`, `durationSeconds`/`duration: "m:ss"`,
string-or-number `year`, null artists/artwork, …) so backend shape tweaks
don't blank a screen.

## Project layout

```
ios-native/
├── README.md
├── TunelySwift.xcodeproj/
│   ├── project.pbxproj                 (hand-written; iOS 17+, Swift 5)
│   └── xcshareddata/xcschemes/TunelySwift.xcscheme
└── TunelySwift/
    ├── TunelySwiftApp.swift            @main, tabs, player sheet
    ├── Models.swift                    Track, Lyrics
    ├── APIClient.swift                 backend client + defensive parsing
    ├── PlayerStore.swift               queue, volume, recently played
    ├── Components.swift                theme, artwork, rows, error/loading
    ├── HomeView.swift                  Movie Hits, Top Trending card, albums
    ├── SearchView.swift                empty until you type
    ├── PlayerView.swift                square art, YouTube embed, volume, lyrics
    ├── LibraryView.swift               real empty state + recently played
    └── Assets.xcassets/                AppIcon (empty slots), AccentColor
```

There is no `Info.plist` file: Xcode generates it from build settings
(`GENERATE_INFOPLIST_FILE`). The app icon slots are empty — drop a
1024×1024 PNG into `Assets.xcassets/AppIcon.appiconset` in Xcode when you
have artwork; the app runs fine without one.
