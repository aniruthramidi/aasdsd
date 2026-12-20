# Tunely

Android-first music app (Expo SDK 58 / React Native) with a FastAPI +
[ytmusicapi](https://github.com/sigma67/ytmusicapi) backend for live
YouTube Music search, charts, library playlists/liked songs, and
Google account linking.

- **Test on Android:** see [docs/ANDROID_TESTING.md](docs/ANDROID_TESTING.md)
  (Expo Go, EAS preview APK, or Android Studio with the `android/` folder).
- **Backend:** see [backend/README.md](backend/README.md). Public search
  needs no API key; account linking needs your own Google OAuth client.
- **Discord Rich Presence:** link Discord in Profile, then run the
  desktop companion in [discord-presence/](discord-presence/README.md)
  next to the Discord desktop app (a phone alone can't set presence).
- **Native iOS:** see [ios-native/README.md](ios-native/README.md)
  (includes optional Connect Spotify setup).
- **Deploy backend:** https://render.com/deploy?repo=https://github.com/aniruthramidi/tunely
  then paste the Render URL in the app under Profile → Backend.

Quick start:

```bash
npm install --legacy-peer-deps
npx expo start        # scan QR with Expo Go
```

The app uses the hosted Tunely backend by default; all music comes from the real backend.
No `.env` file is needed to launch the app.
