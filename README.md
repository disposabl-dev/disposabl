# Create a Disposabl app

Create a [Disposabl](https://github.com/disposabl-dev/disposabl) project with a One app and a Convex backend. Run any one of these commands.

```sh
bunx create-disposabl-app@latest my-app
bun create disposabl-app my-app
npx create-disposabl-app@latest my-app
npm create disposabl-app@latest my-app
```

The CLI copies the starter into a new or empty directory. Omit the directory to use `my-app`, or pass `.` to use the current directory. Each release includes the committed repository except the CLI and its publishing workflow.

Choose platforms and features at the prompts or pass them directly. For example, `bun create disposabl-app my-app --platforms ios,android --features authentication,billing` includes web and both mobile apps. Web is always included. Use `--features none` to start without accounts or billing. Unattended installs default to all supported platforms with authentication.

## Run the web app

Install [Bun](https://bun.com), then run these commands from your new project. `bun install` installs [One 3.9.1](https://github.com/onejs/one/releases/tag/v3.9.1) automatically.

```sh
bun install
bun run dev:web
```

Open the local URL printed by One. Edit [Home.tsx](apps/app/components/Home.tsx) and save to see your changes. The starter page works without Convex or an environment file.

## Mobile starter

On iOS and Android, Continue opens the sign-in sheet when accounts are configured. Tap the app name to explore as a guest. Without a backend or with authentication disabled, the app opens directly to Home. Replace [Home.tsx](apps/app/components/Home.tsx) with your content. Home is the only starter screen after onboarding. The [welcome screen and Settings sheet](packages/disposabl-kit/client/welcome) live in the kit.

The optional `billing` feature enables subscription management and purchase restoration on iOS through StoreKit. Configure products in App Store Connect before release. Android hides these controls because One 3.5 has no Android purchases implementation.

## Connect Convex (optional)

Copy [`.env.example`](.env.example) to `.env.local` at the project root. Set `CONVEX_DEPLOYMENT` and `VITE_CONVEX_URL` for the same development deployment. Run `bun run dev` from the root to start both workspaces. Bun loads the file and Turbo passes the values to the app and backend. Only the public URL goes into the app bundle.

See the [backend guide](packages/backend/README.md) to create a deployment. GitHub Actions gets the production URL from the deployment automatically.

For new static pages, list their clean URLs in [the HTTP router](packages/backend/convex/http.ts). For example, pass `["/about"]` as the third argument to `createHttpRouter` to serve `about.html` at `/about` on Convex.

## Accounts and API access

Set `name` in [disposabl.json](disposabl.json) to change the name shown in the app, on the login and consent pages, and in MCP clients. Replace [app-icon.png](apps/app/public/app-icon.png) to change the logo.

Include `"authentication"` in `features` for accounts, desktop browser sign-in and authenticated API access. Omit it to run the app without sign-in. See [authentication setup](packages/backend/README.md#authentication) for provider settings and how to change this later.

See the [backend guide](packages/backend/README.md) to expose internal functions through the HTTP API and MCP, create API keys, and configure browser consent.

Web and mobile sign-in link to `/legal/privacy` and `/legal/terms-of-use`. Before launch, adapt the [starter policies](packages/disposabl-kit/client/legal/Legal.web.tsx) to your app’s operator, contact information, data practices and terms.

## Changelog

The website serves a unified, static changelog automatically with no database tables and no CI API keys:

- **`/changelog`** (`/changelog.md`, `/changelog.json`) — Clean, non-technical **What’s new** updates built from root [CHANGELOG.md](CHANGELOG.md) (see [verify-and-ship.md](node_modules/@disposabl/kit/docs/verify-and-ship.md)), with a **Developer** switch next to search to reveal developer updates (`API`, `MCP`, `CLI`, `SDK`, plugins) and the full commit log.
- **`/changelog-full`** (`/changelog-full.md`, `/changelog-full.json`, `/changelog-full/<YYYY-MM-DD>.md`) — Opens with the **Developer** switch enabled and serves the full deterministic git commit log (`git log`) directly for agents and developers.

Both are regenerated automatically on `bun install`, `dev`, `lint`, `build`, and `deploy`.

## Platforms

Edit [disposabl.json](disposabl.json) to set the app name, ID, URL scheme, and platforms.
Web is always included. Remove any unwanted native targets from `"platforms": ["web", "android", "ios", "macos"]`.
Replace [app-icon.png](apps/app/public/app-icon.png) to update the logo on the home, account, consent and legal pages, the favicon and the native app icon.
Native builds and over-the-air updates use the same Convex deployment as the production website.

- `bun run dev` restarts One when you save the manifest. The config is read directly on startup.
- `bun run build` exports the website to `apps/app/dist/static` for every platform selection.

## Test app creation and releases offline

After `bun install --frozen-lockfile`, run `bun run test:offline` from the
repository root. The [backend test guide](packages/backend/README.md#offline-tests)
covers the simulated providers, deployment and preview checks, and signed Android updates.
No GitHub or Convex login, deployment key, or mobile device is needed.

## GitHub Actions

The [pipeline](.github/workflows/pipeline.yml) builds the web app without secrets. Pull requests can deploy a web preview. Merges and direct pushes to `main` deploy the production backend and website when a production key is configured. Only after that deployment succeeds do mobile and native releases run.

For Android and iOS, the pipeline is **OTA-first**: when OTA is configured, a live signed manifest already exists for the current `updates.runtimeVersion` and signing key, and no native-affecting files changed since the last deployed commit, the pipeline publishes a fast OTA update and skips `native-android` / `native-ios` builds. If OTA cannot be used or fails, it automatically builds native binaries instead (and publishes a baseline OTA manifest after required native builds succeed). macOS always builds natively for DMG and Sparkle delivery. Trigger the workflow manually (`workflow_dispatch`) to force native builds on `main`.

Add the secrets for the features you want under **Settings → Secrets and variables → Actions**. No repository variables are required.

| Repository secret | Purpose |
| --- | --- |
| `CONVEX_DEPLOY_KEY` | Deploy the production backend and website. The workflow reads the cloud and site URLs from Convex for the native builds. |
| `CONVEX_DEPLOY_KEY_PREVIEW` | Deploy same-repository PRs using a [Convex preview key](https://docs.convex.dev/production/multiple-deployments). Branch `feat/search` on PR #42 reuses `feat-search-42`. The workflow summary links to the preview. |
| `ANDROID_KEYSTORE_BASE64` | Base64 contents of a single-key Android keystore. |
| `ANDROID_KEYSTORE_PASSWORD` | Password shared by the keystore and its signing key. |
| `OTA_SIGNING_KEY_PEM` | Ed25519 private key in PEM format for signing mobile updates and deriving a separate macOS update key. |

### Native builds

- iOS produces an IPA for physical devices. Re-sign it with your Apple certificate and provisioning profile before installing.
- macOS produces a DMG containing the ad hoc signed Apple silicon app alongside an `Applications` shortcut so users can drag it into Applications for updates. The pipeline does not perform Developer ID signing or notarization.
- Android produces a debug APK by default. With both Android secrets, it produces a release-signed APK and a signed AAB for Google Play. For a multi-key store, select the key with `ANDROID_KEY_ALIAS`. It uses the workflow run number as the Android version code.

Each native job uses GitHub OIDC to upload its files to private Backblaze B2
storage. Disposabl itself follows the same rules as generated apps. Its repository
needs a registered owner and [deployment tracking](packages/backend/README.md#tracking-github-actions-deployments).
When a native build is required, failed uploads block the post-native OTA publish. The workflows never store binaries in GitHub Actions.

Keep the same [Android signing key](https://developer.android.com/studio/publish/app-signing) for future releases. For a new app, run the following outside the project and keep a secure backup of the keystore and password.

```sh
keytool -genkeypair -alias upload -keyalg RSA -keysize 3072 -validity 10000 -storetype PKCS12 -keystore upload.p12
```

Use `openssl base64 -A -in upload.p12` for `ANDROID_KEYSTORE_BASE64`. Set both Android secrets together. Switching from a debug APK to a release APK requires uninstalling the debug copy first, which removes its local data.

### Over-the-air updates

With `CONVEX_DEPLOY_KEY` and `OTA_SIGNING_KEY_PEM`, the pipeline enables iOS updates. Android updates also require both Android signing secrets. Debug APKs skip OTA. Generate a new OTA key once outside the repository. Store the entire `ota.pem` file as the PEM secret and keep a secure backup.

```sh
bun -e '
  const { privateKey } = require("node:crypto").generateKeyPairSync("ed25519")
  const pem = privateKey.export({ type: "pkcs8", format: "pem" })
  require("node:fs").writeFileSync("ota.pem", pem, { mode: 0o600, flag: "wx" })
'
```

The pipeline derives `ONE_UPDATES_PUBLIC_KEY` from that private key and sets the update URL to the production Convex site plus `/ota`. A separate `otaHosting` component serves [signed updates](https://onestack.dev/docs/guides-ota-updates) independently of website deployments. No public key variable or URL in `disposabl.json` is needed.

Install the first release build to receive updates. On the first deploy of a platform, after bumping `updates.runtimeVersion`, rotating `OTA_SIGNING_KEY_PEM`, changing native-affecting files (`apps/app/native/**`, `apps/app/public/app-icon.png`, `apps/app/one.config.ts`, `packages/disposabl-kit/one.ts`, native fields in `disposabl.json`, the `one` version in `package.json`, or native build settings in `.github/workflows/pipeline.yml`), or running `workflow_dispatch` with `force_native`, the pipeline builds new native binaries first and then publishes the baseline OTA manifest once native builds succeed. Subsequent JS-only pushes publish signed mobile bundles directly and skip native builds; if an OTA publish fails, the pipeline automatically falls back to native builds for those platforms. The app downloads updates on launch or return to the foreground and applies them on the next cold start. The job summary logs the exact OTA vs. native decision for each platform.

Each release replaces only the platform and runtime pairs it publishes. An iOS-only release keeps the last signed Android update, and older runtimes stay available to installed apps. Omitting `updates` from `disposabl.json` disables OTA for new builds and leaves published updates in place.

To retire unsupported versions, add a list such as `"retire": ["ios/1.0", "android/1.0"]` under `updates` in `disposabl.json`. Remove the list after the next successful mobile release. The pipeline rejects a path being published in the same release and stops if the combined manifest would exceed 1,800 files.

### macOS updates

Keep `macos` in `platforms` and `updates` in [disposabl.json](disposabl.json). With `CONVEX_DEPLOY_KEY` and `OTA_SIGNING_KEY_PEM` set, pushes to `main` publish the full app ZIP and a signed [Sparkle 2](https://sparkle-project.org/) feed at `/updates/macos/appcast.xml` on your production Convex site. The `macosHosting` component keeps these files separate from the website and mobile bundles. The build number uses the workflow run number and attempt. Convex can serve ZIPs up to 100 MiB through this component.

Open the first configured DMG and drag the app into Applications. In the app menu, **About** shows the installed version. Choose **Check for Updates…** to check immediately. Sparkle also checks periodically. Builds without update settings still run with **Check for Updates…** disabled.

Keep the app ID, production site and signing key stable. The [macOS build](packages/disposabl-kit/macos/build.mjs) uses HKDF with the app ID and a Sparkle-specific label to derive a separate Ed25519 key. Changing the ID or key requires installing a new build manually.
