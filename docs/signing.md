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
- OTA-first flow: one `main` job (lint, check/test, web deploy) then
  decides from the OTA channel + incremental diff whether a native
  rebuild is needed and publishes whole-app signed bundles from source to
  that deployment's `/ota/` prefix (second static-hosting instance in
  `packages/backend/convex/convex.config.ts` — no custom schema). iOS and
  Android native jobs run on their own optional machines only when the
  decide step says so; macOS always builds in parallel (no OTA there).
  Channels: `main` builds use the committed prod URL + `1.0` on the prod
  deployment. PR builds use ONE shared preview deployment (fixed preview
  name `preview`, claimed on first use) with runtimeVersion `preview`:
  the shared-preview binary is built once (first time the channel is
  missing or a native-affecting diff lands), and after that every PR —
  including new PRs branched from main — updates installs over OTA with
  no per-PR native build. Web previews remain per-branch; only the OTA
  channel is shared. The app checks via `hooks/useAppUpdates.ts`.
- Bump `runtimeVersion` in `one.config.ts` whenever native code changes.

## Google Play (when a ready account exists)

CI already produces a signed `.aab` next to the APK. To release: register
the upload keystore fingerprint (above) in Play Console, upload the AAB
(manually, or automate later with a Play service-account key secret), and
complete the listing/declarations. Play requires target API 36+ for new
apps (Aug 2026+). Starter users without an account simply skip this —
AppDrop sideload links still work.

## macOS updates

Ad-hoc PR builds update by replacing the app through the same AppDrop link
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
