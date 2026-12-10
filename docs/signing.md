# Signing, OTA updates, and release secrets

This starter is provisioned per user (GitHub repo + Convex project + GitHub
Actions secrets). Signing material is generated once per repo and stored in
that repo’s Actions secrets/variables. **Back up the Android upload keystore
and the OTA private key somewhere durable (password manager) — losing either
has consequences below.** For this repo’s own keys, a local backup also
exists on the maintainer machine at `~/.config/disposabl-one/signing/`
(keystore, its password, OTA PEM, public key, fingerprints).

## Secrets and variables

| Name | Kind | Purpose |
| --- | --- | --- |
| `CONVEX_DEPLOY_KEY` | secret | Prod Convex deploy (backend + web + OTA hosting) |
| `CONVEX_DEPLOY_KEY_PREVIEW` | secret | Preview Convex deploy for PR branches |
| `ANDROID_KEYSTORE_BASE64` | secret | Stable Android upload keystore (base64 `.jks`) |
| `ANDROID_KEYSTORE_PASSWORD` | secret | Keystore + key password (same password both) |
| `ANDROID_KEY_ALIAS` | secret | Key alias (`upload`) |
| `OTA_SIGNING_KEY_PEM` | secret | Ed25519 private key signing OTA manifests (PEM) |
| `ONE_UPDATES_PUBLIC_KEY` | variable | Base64 raw Ed25519 public key embedded in iOS/Android builds (public — safe to commit as a variable) |
| `APPDROP_MANAGE_KEY_IOS` | secret | Update key for the stable iOS AppDrop link |
| `APPDROP_MANAGE_KEY_MACOS` | secret | Update key for the stable macOS AppDrop link |
| `APPDROP_LINK_IOS` / `APPDROP_LINK_MACOS` | variables | Stable AppDrop share URLs updated by CI when keys are set |

If `ANDROID_KEYSTORE_BASE64` is unset, CI falls back to an ephemeral
per-run keystore (builds installable, but not updatable in place and not
Play-uploadable). If the AppDrop keys/links are unset, CI creates fresh
links per run.

## One-time setup (per repo)

```sh
# Android upload keystore (keep the file + password backed up!)
keytool -genkeypair -keystore upload-keystore.jks -storepass <password> \
  -keypass <password> -alias upload -keyalg RSA -keysize 2048 \
  -validity 10000 -dname "CN=Disposabl"
keytool -list -v -keystore upload-keystore.jks -storepass <password> -alias upload # note SHA256 fingerprint for Play Console

# OTA Ed25519 pair
bun -e '
import { generateKeyPairSync } from "node:crypto"
import { writeFileSync } from "node:fs"
const { privateKey, publicKey } = generateKeyPairSync("ed25519")
writeFileSync("ota-signing-key.pem", privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 })
const spki = publicKey.export({ type: "spki", format: "der" })
console.log("ONE_UPDATES_PUBLIC_KEY=" + spki.subarray(spki.length - 32).toString("base64"))
'

# Store in GitHub (values read from files, never typed into chat/history)
base64 -w0 upload-keystore.jks | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD < keystore-password.txt
gh secret set ANDROID_KEY_ALIAS --body upload
gh secret set OTA_SIGNING_KEY_PEM < ota-signing-key.pem
gh variable set ONE_UPDATES_PUBLIC_KEY --body <base64-public-key>
```

AppDrop continuity: upload a first iOS/macOS build with `bunx appdrop …`
from your machine, then copy that drop’s manage key from
`~/.appdrop/drops.json` (or `bunx appdrop links`) into
`APPDROP_MANAGE_KEY_*` and the share URL into `APPDROP_LINK_*`. CI then
updates the same links (`bunx appdrop <file> --update <link> --key …`).

Losing keys: Android upload key loss requires Google’s upload-key reset
(identity verification in Play Console). Losing the OTA private key means
installed binaries can’t verify new manifests — ship a new native binary
embedding a new public key. Losing an AppDrop manage key means starting a
new drop link.

## OTA updates (iOS/Android)

- Binaries embed `ONE_UPDATES_PUBLIC_KEY` + `native.app.updates.url`
  (`https://<deployment>.convex.site/ota`) + `runtimeVersion` from
  `one.config.ts`. Builds without the public key have updates disabled.
- OTA-first flow: one Linux `main` job (backend lint, `one check` /
  `one test`, web deploy — production on `main`, preview on PRs) runs
  the decide step, which sets `native` / `ota` / `macos` outputs from
  the incremental diff, the successful-native baseline, and any
  `workflow_dispatch` mode (see the CI trigger matrix below). The
  separate `ota` job (macOS — `one updates publish` must run on an
  Apple Silicon Mac) publishes whole-app signed bundles to the
  production deployment's `/ota/` prefix (second static-hosting
  instance in `packages/backend/convex/convex.config.ts` — no custom
  schema) only when `ota=true`. iOS/Android native jobs run only when
  `native=true`; the macOS desktop build (same job as iOS, reusing its
  warmed runtime) runs only when `macos=true`. Production is the prod
  deployment with the configured `runtimeVersion` (bump it in
  `one.config.ts` on native changes). PRs preview on their own branch
  preview deployment **web-only**: the old per-PR `pr-<number>`
  baked-in runtime channels are gone, because no installed binary
  carries them, so automatic PR native/OTA builds bought nothing.
  The app checks via `hooks/useAppUpdates.ts`.
- Bump `runtimeVersion` in `one.config.ts` whenever native code changes.

## CI trigger matrix

All runs start with the Linux `main` job (checks + web deploy to
production on `main`, to a branch preview otherwise; the preview-auth
mirror in `docs/authentication.md` is unchanged). The decide step
then gates everything else. The configured `runtimeVersion` is always
parsed from `apps/app/one.config.ts` (old vs new), never hardcoded,
and no HTTP manifest lookup gates anything: a missing manifest is
normal before the first OTA for a runtimeVersion and never
auto-rebuilds (recover with `mode=production-ota`); a present
manifest would not prove a native binary embedding that runtime was
ever released.

| Event / diff | Prod OTA (Mac) | iOS + Android native | macOS desktop |
| --- | --- | --- | --- |
| PR (any diff) | — | — | — (web preview only) |
| `main` push, backend-only / docs-only / web-only (`*.web.*`) / CI-only (this workflow) | — | — | — (zero Mac) |
| `main` push, app JS/CSS/assets, compatible with baseline¹ | ✓ | — | ✓ |
| `main` push, binary-affecting since baseline¹, no runtime bump | held | ✓ | ✓ |
| `main` push, native-affecting build/platform JS², no runtime bump | ✓³ | ✓ | ✓ |
| `main` push, runtimeVersion bump | ✓³ | ✓ | ✓ |
| `workflow_dispatch` `mode=web-only` | — | — | — |
| `workflow_dispatch` `mode=production-ota` (from `main`, compatible) | ✓ | — | — |
| `workflow_dispatch` `mode=production-native` (from `main`) | ✓³ | ✓ | ✓ |

¹ **Baseline & incompatibility.** Binary-affecting = `one.config.ts`,
`apps/app/public/`, `*.swift`/`*.kt`, `routes/_desktop.ts`,
`routes/_commands.ts`. The baseline is the last *successful native
release* of the configured runtime: the newest commit that introduced
the current `runtimeVersion`, floored at `aab90aa` — main run
48378713517, where all jobs including iOS/Android AppDrop uploads and
the OTA upload succeeded for the existing runtime. If binary-affecting
files changed after the baseline (this push, an earlier push whose
native release failed or was skipped, or any push since — a manual
OTA publish does not move the git baseline) and the runtime was not
bumped in this push, OTA is **held**: JS matched to that native code
must not reach binaries not known to contain it. Native + macOS
rebuild now and on each later `main` push until a runtimeVersion bump
lands (the forcing function); the bump push then releases OTA and
native together. Recovery from a missed/failed release is a
`production-native` dispatch from `main` after bumping.

² Native-affecting build/platform JS: `apps/app/package.json`,
`apps/app/bun.lock`, `*.ios.*`/`*.android.*`/`*.macos.*` files,
`routes/_desktop.ts`/`_commands.ts` (also in ¹). Backend
`package.json`/`bun.lock` bumps do **not** count (backend-only row).
The workflow file itself is deliberately excluded: CI-only merges
allocate zero Mac; dispatch `production-native` if a workflow change
altered native build steps.

³ When `native=true` in the same run, the OTA job needs both native
jobs and publishes only after they succeed, so OTA for a changed
runtime can never go live ahead of a matching successful native
release in that run. `production-*` modes dispatched from a non-`main`
ref are ignored with a step-summary notice (web-only preview still
deploys). A dispatch with no diff base (`mode=auto` from `main`, or a
first run) conservatively assumes app + native affecting (full
release); `production-ota` respects the incompatibility hold above,
`production-native` bypasses it as the explicit recovery.

Why the split is safe on the pinned One 3.2.3: the installer ships a
standalone Linux x64/arm64 binary, and `one check` (all-platform
source/type checks), default headless `one test` (this repo's tests
declare no iOS-specific targets), and `one export` (SPA web bundle)
need no Apple tooling. Only `one updates publish`, iOS/macOS native
builds, and the iOS-runtime warm-up stay on Mac jobs, and each is
gated as above. Android native builds already run on Linux. Validate
workflow edits locally with `actionlint` (`.github/actionlint.yaml`
declares the Blacksmith runner labels).

## Google Play (when a ready account exists)

CI already produces a signed `.aab` next to the APK. To release: register
the upload keystore fingerprint (above) in Play Console, upload the AAB
(manually, or automate later with a Play service-account key secret), and
complete the listing/declarations. Play requires target API 36+ for new
apps (Aug 2026+). Starter users without an account simply skip this —
AppDrop sideload links still work.

## macOS updates

Ad-hoc builds (now produced only on `main` for app-affecting changes,
or by a forced `production-native` dispatch — never automatically for
PRs) update by replacing the app through the same AppDrop link
(manage key above). True Sparkle auto-updates with a “Check for Updates”
menu item require a paid Developer ID signing identity in One’s release
flow (`--update-feed` + `ONE_SPARKLE_DIR`/`ONE_SPARKLE_PUBLIC_KEY`; the
builder rejects ad-hoc builds for distribution with a feed). The sibling
`disposabl` app implements Sparkle with its appcast served from Convex at
`/api/updates/appcast.xml` — revisit here once a Developer ID cert exists.

## Provisioning automation (future)

The planned per-user provisioner should, after creating the GitHub repo and
Convex project and setting the Convex deploy-key secrets: generate a fresh
Android upload keystore + OTA Ed25519 pair for that user, set the secrets/
variables named above (same names used here), create initial AppDrop drops
or leave those unset, and print the keystore fingerprint + backup warning.
Nothing in this repo’s workflows needs to change for that — names are the
contract. This doc was added so the setup isn’t lost when that automation
is built.
