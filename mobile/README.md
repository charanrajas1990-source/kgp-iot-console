# KGP Console, the phone app

One React Native (Expo) app for Android and iPhone. It uses the same server, roles and password sealing as the
website, and reads the device types, formats and role rules from `packages/shared`.

```bash
cd mobile
pnpm install
pnpm start          # scan the code with a development build of the app on a phone
pnpm typecheck && pnpm test
pnpm bundle         # compiles the Android and iPhone code
```

Admins find **OTA Updates** under More: every device with its versions, Push for one device or for all eligible, and the
progress of each update. Firmware files are uploaded on the website.

Look at it in a browser on this computer, with `pnpm dev` running in the main folder:

```bash
pnpm preview && node tools/preview.mjs                              # http://localhost:8090
cd ../apps/web && npx playwright test -c app-preview.config.ts      # drives it at phone size
```

The app connects to `https://kgp-iot-console.vercel.app`; set `EXPO_PUBLIC_SERVER_URL` before a build to change it.

## Not done yet

- **Never run on a phone or simulator.** Tested: types, password sealing against the server's code, both phone
  bundles, and all screens in a browser. Fingerprint, face unlock and the phone's session storage need a real phone.
- **No push notifications.** They need KGP's own Firebase (Android) and Apple Developer accounts. Alerts and
  requests show in the app, with numbers on the menu, while it is open. The website can already send notifications.
- **Not in the stores.** Needs KGP's Google Play and Apple Developer accounts. The app ID `in.kgpinovation.console`
  in `app.json` is a placeholder: KGP must confirm it before the first upload, because it can never change afterwards.
- An iPhone build needs Xcode or Expo's cloud build; an Android build needs the Android SDK or the same service.
