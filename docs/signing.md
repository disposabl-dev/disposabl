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
  `one test`, release-gating tests, web deploy — production on `main`,
  preview on PRs) runs the decide step
  (`.github/scripts/decide-release.sh`), which sets `native` / `ota` /
  `macos` outputs from the current-push diff, verified-release
  evidence (below), and any `workflow_dispatch` mode (see the CI
  trigger matrix). The separate `ota` job (macOS — `one updates
  publish` must run on an Apple Silicon Mac) publishes whole-app
  signed bundles to the production deployment's `/ota/` prefix
  (second static-hosting instance in
  `packages/backend/convex/convex.config.ts` — no custom schema) only
  when `ota=true`. iOS/Android native jobs run only when
  `native=true`; the macOS desktop build (same job as iOS, reusing its
  warmed runtime) runs only when `macos=true` — desktop-specific
  changes, a full native release, or an explicit desktop dispatch,
  never ordinary shared-JS OTA pushes. Production is the prod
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
and no OTA-manifest lookup gates anything: a published manifest
would not prove a native binary embedding that runtime was ever
released, and a missing one proves nothing either. What gates OTA is
verified-release evidence from the public GitHub Actions API (¹).

| Event / diff | Prod OTA (Mac) | iOS + Android native | macOS desktop |
| --- | --- | --- | --- |
| PR (any diff) | — | — | — (web preview only) |
| `main` push, backend-only / docs-only / web-only (`*.web.*`) / CI-only (this workflow) | — | — | — (zero Mac, also after a held change¹) |
| `main` push, app JS/CSS/assets, compatible with verified release¹ | ✓ | — | — (shared JS ships to desktop on its next desktop release) |
| `main` push, desktop-specific (`*.macos.*`, `routes/_desktop.ts`) | per rows above⁴ | — | ✓ |
| `main` push, binary-affecting since a shipped platform binary¹, no runtime bump | held | held (no same-runtime rebuild) | only if desktop-specific⁴ |
| `main` push, platform JS (`*.ios.*`/`*.android.*`/`*.native.*`)² | ✓ | — | — |
| `main` push, runtimeVersion bump | ✓³ | ✓ | ✓ |
| `workflow_dispatch` `mode=web-only` | — | — | — |
| `workflow_dispatch` `mode=production-ota` (from `main`, verified & compatible¹) | ✓ | — | — |
| `workflow_dispatch` `mode=production-native` (from `main`; refused if a bump is required¹) | ✓³ | ✓ | ✓ |
| `workflow_dispatch` `mode=production-macos` (from `main`) | — | — | ✓ |

¹ **Verified release & incompatibility.** Binary-affecting =
`one.config.ts`, `apps/app/package.json`, `apps/app/bun.lock`,
`apps/app/scripts/patch-native-deps.mjs`, `apps/app/public/`,
`*.swift`/`*.kt`, `routes/_desktop.ts`, `routes/_commands.ts`. A
runtimeVersion counts as released only when each mobile platform has
a completed non-PR `main` run at a commit carrying that
runtimeVersion with its AppDrop upload step successful — `Package
IPA and upload to AppDrop` (iOS) and `Upload APK to AppDrop`
(Android), checked independently at step level (they need not be the
same run). Evidence comes from bounded, targeted public Actions REST
lookups with curl timeouts: previews and docs/backend/web/CI-only
diffs skip the API entirely, and jobs are fetched only for relevant
candidates (dispatch/root/binary-affecting commits with a matching
runtimeVersion, at most 6), never by scanning every recent run. Git
history alone never counts: a bump commit whose native release
failed, was skipped or was cancelled leaves the new runtime
unreleased, and later JS pushes must not OTA to it. The bootstrap
floor is `aab90aa` (main run 48378713517, both upload steps
successful) for the runtime it carries. Missing/unavailable evidence
fails closed (OTA held; same-runtime native refused — a
runtimeVersion introduced by the very push being released is the
exception). Successful uploads are tracked **per platform**: if only
one platform shipped a runtime (e.g. iOS succeeded, Android failed
on a bump) and binary-affecting inputs changed since that platform's
shipped commit, reusing the runtime is incompatible with the binary
in the field, so OTA and same-runtime native rebuild are held until
a bump — computed from evidence, so a dispatch with no diff base
cannot bypass it and neither `production-ota` nor
`production-native` overrides it (`production-macos` publishes
neither OTA nor mobile native). With binary inputs unchanged since
the shipped platform commit, `production-native` may still recover a
partial release (it rebuilds both platforms; OTA only after both
succeed). Holds never trigger rebuilds by themselves: rebuilds come
only from the current push (or an explicit dispatch), so
docs/backend/web-only/CI-only pushes after a held change still
allocate zero Mac. Recovery: bump `runtimeVersion` for drift (the
bump push, or a `production-native` dispatch after it, releases
native + conditional OTA), or dispatch `production-native` from
`main` to make the first verified release of an unreleased runtime
after fixing why its release failed.

² Platform-specific mobile JS (`*.ios.*`/`*.android.*`/`*.native.*`)
is ordinary JS: it bundles per platform at OTA publish time, so it
rides OTA under a released runtime and never triggers a native
rebuild by itself (`*.macos.*` is desktop-only, row above). App
dependency changes **do** count as binary-affecting (¹); backend
`package.json`/`bun.lock` bumps do **not** (backend-only row). The
workflow file itself is deliberately excluded: CI-only merges
allocate zero Mac; dispatch `production-native` if a workflow change
altered native build steps.

³ When `native=true` in the same run, the OTA job needs both native
jobs and publishes only after they succeed (a failed, cancelled or
skipped native job blocks it), so OTA for a changed runtime can
never go live ahead of a matching successful native release in that
run. The job gate additionally requires `!cancelled()` and main-job
success, while tolerating skipped native jobs when `native=false`
(released-runtime OTA). `production-*` modes dispatched from a non-`main` ref are
ignored with a step-summary notice (web-only preview still deploys).
A dispatch with no diff base is gated by the same verified-release
evidence (¹): a released compatible runtime may `production-ota`, an
unreleased runtime recovers via `production-native` (first verified
release, same-run conditional OTA), and a required bump is never
bypassed.

⁴ Desktop-specific = `*.macos.*` or `routes/_desktop.ts` in the
current push. Those build the macOS desktop automatically; shared JS
also in such a push ships to desktop with that build, while shared
JS pushed alone rides OTA to mobile and reaches desktop on its next
desktop release. `mode=production-macos` builds desktop on demand
(main only, no mobile native, no OTA). The One 3.2.3 iOS-runtime
warm-up build in the `ios` job runs only when a desktop build
actually runs without a preceding iOS build in the same job.

Why the split is safe on the pinned One 3.2.3: the installer ships a
standalone Linux x64/arm64 binary, and `one check` (all-platform
source/type checks), default headless `one test` (this repo's tests
declare no iOS-specific targets), and `one export` (SPA web bundle)
need no Apple tooling. Only `one updates publish`, iOS/macOS native
builds, and the iOS-runtime warm-up stay on Mac jobs, and each is
gated as above. Android native builds already run on Linux. Validate
workflow edits locally with `actionlint` (`.github/actionlint.yaml`
declares the Blacksmith runner labels) and
`bash .github/scripts/decide-release.test.sh` (the same synthetic
regression tests run in the Linux `main` job on every run).

## Google Play (when a ready account exists)

CI already produces a signed `.aab` next to the APK. To release: register
the upload keystore fingerprint (above) in Play Console, upload the AAB
(manually, or automate later with a Play service-account key secret), and
complete the listing/declarations. Play requires target API 36+ for new
apps (Aug 2026+). Starter users without an account simply skip this —
AppDrop sideload links still work.

## macOS updates

Ad-hoc builds (produced on `main` only for desktop-specific changes
or a full native release, or by a `production-native` /
`production-macos` dispatch — never automatically for PRs, and not
for ordinary shared-JS OTA pushes: shared JS reaches desktop on its
next desktop release) update by replacing the app through the same
AppDrop link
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
