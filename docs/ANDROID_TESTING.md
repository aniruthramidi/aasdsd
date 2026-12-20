# Testing Tunely on Android

Tunely is an Expo (SDK 58) / React Native app with a FastAPI + ytmusicapi
backend in `backend/`. The app works in **demo mode** with no backend.
Connect a backend in **Profile → Backend** to get live YouTube Music
search, charts, your playlists/liked songs, and account linking.

## 0. Get the code

```bash
git clone https://github.com/aniruthramidi/tunely.git
cd tunely
npm install --legacy-peer-deps   # plain npm install hits a known peer conflict
```

## Option A — Expo Go (fastest, no build)

1. Install **Expo Go** from the Play Store on your Android phone.
2. On your computer:
   ```bash
   npx expo start
   ```
3. Scan the QR code with Expo Go. Phone and computer must be on the
   **same Wi-Fi**. If the QR won't connect, try `npx expo start --tunnel`.
4. Tap **Continue with Demo Library** to look around immediately.

### Connect the backend from the app

Profile tab → **Backend** → paste a URL → **Save & test**. No rebuild needed;
the URL is saved on the phone.

- **Render (public):** deploy once from
  <https://render.com/deploy?repo=https://github.com/aniruthramidi/tunely>,
  then paste your `https://tunely-backend.onrender.com` URL.
  Free tier sleeps when idle — first request can take ~30 s.
- **Your computer (LAN):** run the backend, then use your computer's LAN IP:
  ```bash
  cd backend
  python3 -m venv .venv && source .venv/bin/activate
  pip install -r requirements.txt
  uvicorn app.main:app --host 0.0.0.0 --port 8000
  ```
  Backend URL in the app: `http://192.168.x.x:8000` (your LAN IP).
  `http://localhost:8000` will **not** work on a real phone — localhost
  means the phone itself.

### Link your YouTube account

Needs `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` set on the backend
(see `backend/README.md`). Then in the app: Profile → **Link YouTube
account** → open the Google link → enter the code shown. Your playlists
and liked songs appear in Library.

## Option B — EAS preview APK (installable app)

Needs a free Expo account. This builds in Expo's cloud — no Android
Studio or Java needed on your machine.

```bash
npx eas-cli@latest login
npx eas-cli@latest build -p android --profile preview
```

- First run asks to create/link an EAS project and generate a keystore —
  accept the defaults.
- When the build finishes, open the build page link/QR on your phone and
  install the **APK** (allow "install from unknown sources" if asked).
- The preview APK has no backend URL baked in: set it in
  Profile → Backend after installing, same as Expo Go.
- `production` profile builds an **AAB** for Play Store:
  `npx eas-cli@latest build -p android --profile production`

## Option C — Android Studio (native project)

The repo includes a generated `android/` folder (Expo prebuild output).

1. Open **Android Studio** → **Open** → select the **`android/`** folder
   inside the project (not the project root).
2. Let Gradle sync finish (first sync downloads dependencies; needs
   Android SDK 36/37 platform + build tools — Android Studio will offer
   to install what's missing).
3. `local.properties` (with your `sdk.dir`) is created by Android Studio
   on your machine — it's machine-specific and not committed.
4. Start Metro in a terminal at the project root: `npx expo start`
5. In Android Studio, run the `app` configuration on an emulator or a
   USB-connected phone (USB debugging on). Debug builds load JS from Metro,
   so keep Metro running and the phone/emulator able to reach your computer.
6. For a standalone release APK from Android Studio:
   Build → Build App Bundle(s)/APK(s) → Build APK(s), or
   `cd android && ./gradlew assembleRelease`.
   Release builds bundle the JS, so Metro isn't needed at runtime.

**Regenerating `android/`:** it's generated from `app.json` + config
plugins (Continuous Native Generation). After changing `app.json`, plugins,
or native dependencies, run:

```bash
npx expo prebuild --platform android --clean
```

Don't hand-edit generated files — changes get wiped on the next prebuild.
Put native config in `app.json` / config plugins instead.

## Updating after new code

```bash
git pull
npm install --legacy-peer-deps   # if package.json changed
npx expo start                   # restart Metro; shake phone → Reload
```

- JS-only changes: Expo Go / Metro reload is enough. For an installed
  preview APK, rebuild with EAS, or set up EAS Update later for OTA JS updates.
- Native changes (new native library, app.json/plugin changes): rebuild
  the APK (EAS) or re-run prebuild + Android Studio build.
- Backend changes: Render redeploys automatically on push if connected;
  locally, restart uvicorn.

## Checks before committing

```bash
npx tsc --noEmit
npx expo lint
cd backend && .venv/bin/python -m pytest tests -q   # if backend touched
```

## Known limitations

- **No audio playback yet** — the player is a preview timeline. YouTube
  stream URLs are intentionally not ripped; real playback needs a legal
  source (e.g. your own audio files / licensed API).
- YouTube linking needs your own Google OAuth client on the backend.
- While Google consent is in Testing mode, only listed test users can
  link, and refresh tokens may expire after 7 days.
