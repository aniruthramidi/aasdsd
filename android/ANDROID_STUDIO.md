# Tunely in Android Studio

Open this `android/` folder in Android Studio, let Gradle sync, then run the
`app` configuration on an emulator or USB device. Start Metro first from the
repo root: `npx expo start`.

Note: binary files (launcher icons, splash images, gradle-wrapper.jar,
debug.keystore) are not in Git. Regenerate them any time from the repo root:

```bash
npx expo prebuild --platform android
```

Android Studio creates `local.properties` (sdk.dir) on first open; do not commit it.
