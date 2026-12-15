# Noop Mobile

React Native companion app for Noop Desktop. Follow and reply to your agent threads from your phone. The phone shows each agent thread as a chat tab; Noop Desktop has no terminals, so there is no terminal view.

This app started from the MIT-licensed Orca mobile client (Copyright (c) 2026 Lovecast Inc.). See NOTICE.

Local development uses two processes:

- Noop Desktop from the repo root. This hosts the mobile companion listener on port `6769`.
- Expo Metro from `mobile/`. This serves the React Native app on port `8081`.

Unless a command says otherwise, run mobile app commands from the `mobile/` directory.

The Node commands `pnpm rpc:diff` and `pnpm rpc:record` use a development dependency linked to `../src/packages/process-host`. Mobile's install supplies the link, and `tsx` runs its source with the `orca-source` condition, so these command wrappers do not require a desktop install or package build. Keep that source directory in sparse checkouts. The recording suites still need root dependencies when they exercise desktop modules. The React Native app does not import this host package.

## Prerequisites

- Node.js 24+
- pnpm
- Xcode and/or Android Studio tooling for simulator or device builds
- Expo Go on your phone, or a development client build when native modules are needed
- Phone and desktop on the same LAN when testing a physical phone

## Start Noop Desktop

From the repository root:

```bash
pnpm install
pnpm dev
```

The companion listener does not start with the app. It starts once a phone is paired, or once you mint a pairing code in Settings → Mobile. After that, confirm it is listening:

```bash
lsof -nP -iTCP:6769 -sTCP:LISTEN
```

The mobile chat embeds the shared `@noop-build/unified-chat-ui` workspace in a local WebView. Install the root dependencies first. Mobile postinstall builds the document. Run `pnpm build:chat` in `mobile/` after editing the shared chat components or styles.

Restart `pnpm dev` after changing Electron main-process code. Metro hot reload only applies to the mobile JavaScript bundle.

## Start The Mobile App

```bash
cd mobile
pnpm install
pnpm start
```

Scan the Expo QR code with your phone's camera on iOS, or Expo Go on Android.

For a native dev-client build:

```bash
pnpm native ensure ios       # or: pnpm native ensure android [--device <name|udid|serial>]
pnpm start --dev-client
```

`ensure` computes the Expo fingerprint of the native inputs (native dependencies, config plugins,
`modules/`, `patches/`, and the Expo config). On a **HIT** it installs the cached build on the booted
simulator or the running emulator in a few seconds. On a **MISS** it regenerates `ios/` or `android/`,
runs `expo run:<platform>`, and caches the result. `--rebuild` forces a fresh build.

Builds are cached per fingerprint in the user cache directory (`~/Library/Caches/orca-mobile/native-builds`
on macOS, `$XDG_CACHE_HOME/orca-mobile/native-builds` on Linux, `%LOCALAPPDATA%\orca-mobile\native-builds`
on Windows, or `ORCA_MOBILE_NATIVE_BUILD_CACHE_DIR`), so every worktree reuses them. The newest three
per platform are kept. `app.config.js` also registers the cache as Expo's `buildCacheProvider`, so a
plain `pnpm ios` / `pnpm android` installs a cached build instead of compiling. Only `ensure` writes to
the cache, because `expo run` reuses an existing `ios/` or `android/` directory even when it was
generated from older inputs. Expo caches iOS Simulator builds only, not physical devices.

`pnpm native fingerprint` prints the current hashes. On pull requests, the `Mobile native fingerprint`
job reports in its summary whether the PR changes them, which means dev clients need a native rebuild.

## Pair With Noop Desktop

1. Open Noop Desktop.
2. Go to Settings → Mobile and mint a pairing code. This starts the listener on port `6769`.
3. Scan the QR code from the mobile app, or open the `noop://pair?code=…` link on the phone.

The connection is direct over the local network only. There is no relay, so the phone and the desktop must be on the same LAN (or the simulator on the same machine).

If the phone has a stale host entry, remove it from the app and pair again.

## Development Paths

### Android Phone

1. Install Expo Go from Google Play
2. Run `pnpm start`, scan QR with Expo Go
3. For native modules: `pnpm exec expo run:android`
4. Run with `pnpm start --dev-client`

### iOS Simulator

1. Install Xcode from the App Store
2. Run `pnpm start --ios` to open in iOS Simulator

## Orca-only tooling (not applicable to Noop Desktop)

These parts of the original Orca client are still in the tree but do not work against Noop Desktop:

- `orca snapshot` / `orca click` / `orca fill` / `orca screenshot` device tooling.
- `scripts/test-subscribe.ts` and `scripts/repro-terminal-colors.ts`. They stream PTY terminal output; Noop Desktop has no terminals.
- `pnpm mock-server`. It listens on port `6768` and speaks the legacy handshake, which the current client rejects.
- Relay connections. Noop Desktop supports direct LAN connections only.

## Validation

Run these checks before committing mobile terminal changes:

```bash
cd mobile
pnpm exec tsc --noEmit
pnpm run check:tests-typecheck
pnpm lint
cd ..
pnpm typecheck:node
```

`tsc --noEmit` reads `tsconfig.json`, which excludes test files so Metro never bundles them.
`tsconfig.test.json` puts them back, and `pnpm run typecheck:tests` shows their errors in full.
`check:tests-typecheck` is the gate over it: a ratchet against `tests-typecheck-baseline.txt`, the
127 test files that do not typecheck yet. It fails when a file that checks today stops checking,
and when a baseline entry starts checking (prune it with
`node scripts/check-tests-typecheck-ratchet.mjs --prune`). The list may only shrink.

The same gate censuses the program first: every `*.test.ts(x)` on disk must be in it, or named in
the script's `TESTS_OUTSIDE_PROGRAM` with a reason. Without that, a test excluded from
`tsconfig.test.json` — or a `Foo.test.tsx` shadowed by a `Foo.test.ts` beside it, which a wildcard
`include` drops for the higher-priority extension — would leave the ratchet silently.

## Localization

UI copy goes through `src/i18n`, with the same call shape and languages as desktop:

- In components and hooks: `const t = useMobileTranslation()`, then `t('area.thing.label', 'English text')`.
  The function changes with the language, so list it in memo and callback dependencies.
- In helpers and imperative code (alerts, notifications): `translate(key, fallback, options)` from
  `src/i18n/mobile-i18n`, called when the text is shown, never at module scope.
- Counts: `count === 1 ? t('x.files_one', '{{count}} file', { count }) : t('x.files_other', '{{count}} files', { count })`.
- Dates and numbers: pass `getUiIntlLocale()` to `Intl` formatters instead of `undefined`.
- Keep identity separate from display text: never compare or key on a translated string.

Run `pnpm sync:mobile-localization` from the repo root to add new keys to `src/i18n/locales/en.json`;
other catalogs may lag and fall back to English. `pnpm verify:mobile-localization` and
`pnpm verify:mobile-localization-coverage` run in CI. iOS permission prompts live in `locales/<lang>.json`.

## Android Release Signing

`plugins/android-release-signing.js` adds a `release` signing config to the generated
`android/app/build.gradle`. It reads `ORCA_ANDROID_KEYSTORE_PATH`, `ORCA_ANDROID_KEYSTORE_PASSWORD`,
`ORCA_ANDROID_KEY_ALIAS` and `ORCA_ANDROID_KEY_PASSWORD` at build time; nothing is written into the
project. Without them, local release builds keep Expo's debug key.

`.github/workflows/mobile-android-release.yml` turns release signing on once the
`ORCA_ANDROID_RELEASE_CERT_SHA256` repository variable (or `ORCA_ANDROID_REQUIRE_RELEASE_SIGNING=true`)
is set. Until then it signs with the debug key as before and adds a warning to the run. Once it is
on, the workflow fails before building if any of these is missing:

| Name                               | Kind     | Value                                                   |
| ---------------------------------- | -------- | ------------------------------------------------------- |
| `ORCA_ANDROID_KEYSTORE_BASE64`     | secret   | the release keystore, base64-encoded                    |
| `ORCA_ANDROID_KEYSTORE_PASSWORD`   | secret   | keystore password                                       |
| `ORCA_ANDROID_KEY_ALIAS`           | secret   | key alias                                               |
| `ORCA_ANDROID_KEY_PASSWORD`        | secret   | key password (same as the keystore password for PKCS12) |
| `ORCA_ANDROID_RELEASE_CERT_SHA256` | variable | the key's certificate SHA-256 fingerprint               |

After a release-signed build, the workflow checks that the APK's signing certificate matches
`ORCA_ANDROID_RELEASE_CERT_SHA256` and is not the debug key, and publishes the fingerprint in the
release notes. Android only installs an update signed by the same key as the installed app, so
the keystore must be backed up: losing it means no existing install can be updated in place.

## Protocol Version Compatibility

Mobile and desktop talk over a versioned protocol. Because mobile updates lag desktop by 24-48h via the App Store, both sides exchange version numbers on `status.get` so a genuinely incompatible combo can hard-block instead of silently misbehaving.

Constants live in two files (Metro can't resolve outside `mobile/`):

- `src/shared/protocol-version.ts` — `DESKTOP_PROTOCOL_VERSION`, `MIN_COMPATIBLE_MOBILE_VERSION`
- `mobile/src/transport/connection/protocol-version.ts` — `MOBILE_PROTOCOL_VERSION`, `MIN_COMPATIBLE_DESKTOP_VERSION`

Today all four are set so `evaluateCompat` always returns `{ kind: 'ok' }` — nothing blocks. The wire format is in place to flip a switch when needed.

### When to bump

Bump `DESKTOP_PROTOCOL_VERSION` (and the mobile mirror `MOBILE_PROTOCOL_VERSION` when relevant) for **breaking** changes:

- Removed RPC method or required parameter that mobile uses
- Changed meaning (units, nullability) of an existing field mobile reads
- Changed encryption, framing, or auth handshake

Do **not** bump for additive changes:

- New RPC methods
- New optional fields on existing methods
- New event types in `terminal.subscribe`

Set `MIN_COMPATIBLE_MOBILE_VERSION` (kill-switch) when desktop ships a change that requires a minimum mobile version to function safely. Same for `MIN_COMPATIBLE_DESKTOP_VERSION` from the mobile side.

When a verdict is `blocked`, `mobile/src/components/ProtocolBlockScreen.tsx` renders a screen pointing the user at the update that clears it. When mobile is too old it opens the newest release if the installed app's update check knows one, otherwise the App Store (iOS) or GitHub Releases (Android). When desktop is too old it opens GitHub Releases.

To exercise the block screen locally: set `MIN_COMPATIBLE_DESKTOP_VERSION = 999` in `mobile/src/transport/connection/protocol-version.ts`, rebuild, pair to any desktop. Revert before merging.

## Project Structure

```
mobile/
├── app/                   # Expo Router screens (file-based routing)
│   ├── _layout.tsx        # Root layout with navigation stack
│   ├── index.tsx          # Home screen — paired hosts list
│   └── pair-scan.tsx      # QR code scanning screen
├── src/
│   ├── terminal/          # Terminal WebView and xterm bridge
│   └── transport/         # WebSocket RPC client
├── scripts/               # Dev tooling (native build cache, Expo start)
└── assets/                # App icons and splash screen
```
