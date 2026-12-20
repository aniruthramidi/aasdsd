# Tunely music search providers

## Current provider

Search uses Tunely's existing `/api/free-music` catalog, which aggregates Creative Commons/public-domain sources and (when partnership credentials are configured) licensed Napster/7digital previews. Full tracks are playable only when the result includes an audio URL, license information, and a source page; partner previews remain preview-only. The app displays the rights and attribution details before enabling playback. A listing without enough playback/rights metadata is browse-only.

If the backend URL is unset, or the connected catalog returns no matching results, the app shows clearly labeled demo metadata. Demo rows intentionally contain no audio URLs and cannot be played. A backend/network failure is shown as an error with retry rather than silently presenting demos as real results.

The deprecated MusicAPI service is not used for discovery or audio. Spotify23/RapidAPI is also not used: it is an unofficial metadata wrapper, not a licensed playback source. Spotify's official Web API preview URL field is deprecated and cannot be relied on for streaming.

## Configure the existing catalog

Set credentials on the **backend service** (never in the mobile app bundle), then restart/redeploy the backend:

- `NAPSTER_API_KEY` — enables Napster search and licensed preview playback.
- `SEVENDIGITAL_API_KEY` and `SEVENDIGITAL_API_SECRET` — enables 7digital partner search/previews. Configure the partner account/country as required by the 7digital agreement.
- `FREESOUND_API_KEY` — enables Freesound search; review the returned license/attribution on each result.
- Openverse and Internet Archive sources can be used without credentials. Openverse may be rate-limited; its optional client credentials are `OPENVERSE_CLIENT_ID` and `OPENVERSE_CLIENT_SECRET`.

The backend already reads these variables (see `backend/.env.example`) and reports provider availability at `/api/free-music/status`. Never put partner keys in Expo `EXPO_PUBLIC_*` variables, source files, or the mobile app.

## Adding a different commercial catalog

Use a provider contract like `MusicSearchProvider` in `src/services/musicSearchProvider.ts`, with credentials and provider API calls implemented server-side. For Spotify, create an app in the Spotify Developer Dashboard and configure `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` only on the backend; use Spotify's currently supported OAuth flow and official Web API for catalog search/details. Do not use RapidAPI wrappers or `preview_url` as a playback source. Full Spotify playback requires an eligible Spotify account and an authorized Spotify playback SDK/device flow; it should be enabled only after that account/device authorization succeeds. Verify the current Spotify developer terms, endpoint access, and playback restrictions before shipping, since Spotify can change API access policies.

Official references:

- [Spotify Web API: Search](https://developer.spotify.com/documentation/web-api/reference/search)
- [Spotify Web Playback SDK](https://developer.spotify.com/documentation/web-playback-sdk)
- [Spotify Developer Terms](https://developer.spotify.com/terms)
