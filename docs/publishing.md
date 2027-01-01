---
title: App Store & Google Play Publishing
description: Stage store listings, inspect live App Store and Google Play previews, run dry-run checks, submit via CLI or MCP, and track review status and comments.
---

# App Store & Google Play Publishing

Disposabl manages **Apple App Store (ASC API 4.6.1)** and **Google Play (Developer API v3)** natively through your existing account connections (`connections.apple` and `connections.play`) and per-app store links (`appConnections`).

All edits, dry runs, and submissions are driven via the **CLI** (`disposabl publish ...`), **MCP** (`/mcp`), or **REST API** (`/api/publish/*`). The web studio provides read-only **App Store Preview** (`/apps/:appId/stores/app-store`) and **Play Store Preview** (`/apps/:appId/stores/play-store`) pages so you can verify every field and screenshot before pushing live.

---

## 1. One-Time Store Setup (Before First TestFlight / Play Delivery & Submission)

Connecting your Apple Developer or Google Play credentials in **Disposabl → Connections** authorizes your developer account, not each individual app. Neither Apple nor Google allows creating a brand-new app record purely through their REST APIs — **first-time app creation is never auto-triggered by CI**.

- **Store secrets stay opt-in per app until linked:** Disposabl does not sync TestFlight (`IOS_DISTRIBUTION_P12_*`, iOS `APP_STORE_CONNECT_*`) or Google Play (`GOOGLE_PLAY_SERVICE_ACCOUNT`) GitHub Actions secrets to a new app until you link that app with `disposabl publish connect`. Brand-new apps skip store delivery cleanly in CI with zero store API calls, and linking via `disposabl publish connect` automatically syncs all relevant GitHub Actions secrets for that store. (If store secrets are configured manually on a repo before first-time store creation, Disposabl CI also preflights readiness and marks delivery **Setup required** without failing the build.)
- **Guided setup CLI (copy-paste or browser auto-fill):** Run `disposabl publish setup` to print the exact app name, Bundle ID / Package Name, suggested SKU, store creation URLs, Disposabl Store Preview link, and step-by-step checklist (works with `--app <slug>` or directly inside a local app directory containing `disposabl.json`). Pass `--open` to launch the store creation pages in your browser, or hand the JSON `fields` and `urls` to a browser-assisted session to fill out the Apple / Google forms:
  ```sh
  disposabl publish setup --app <slug>
  disposabl publish setup --app <slug> --store apple --open
  disposabl publish setup --app <slug> --store play --open
  ```

Prepare all of your listing text and screenshots in Disposabl first, then complete this one-time setup per store:

### Apple App Store Connect
1. Register the exact `id` (Bundle ID) from your app's `disposabl.json` in [Apple Developer → Identifiers](https://developer.apple.com/account/resources/identifiers/add/bundleId) as an Explicit App ID.
2. Open [App Store Connect → Apps](https://appstoreconnect.apple.com/apps) and click **`+` → New App** using that Bundle ID, your app name, primary language, and a unique SKU ([Apple guide](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app)).
3. Link your app in Disposabl:
   ```sh
   disposabl publish connect --app <slug> --store apple
   ```
   Disposabl looks up your app by Bundle ID, registers an **App Store Connect webhook** (`/webhooks/apple`) for real-time version and build status updates, syncs the live listing snapshot, and pushes your Apple App Store Connect, iOS distribution certificate, and `APPLE_APP_ID` Smart App Banner secrets to the app's GitHub Actions repository (so future web deploys automatically emit `<meta name="apple-itunes-app" content="app-id=...">`).
4. Deliver your first TestFlight build: once both the Bundle ID and App Store Connect app record exist, future native builds pass CI preflight and automatically sign and upload to TestFlight internal testing whenever your Apple API key and iOS distribution certificate are saved in **Disposabl → Connections**. Because frontend-only merges to `main` ship via OTA updates when a native baseline already exists, trigger **Actions → Pipeline → Run workflow** (`force_native: true`) or merge a native change to send the first TestFlight build right away.
5. *(Optional for Resolution Center messages)* Apple's API reports rejection states (`REJECTED`, `METADATA_REJECTED`, `UNRESOLVED_ISSUES`) but does not expose reviewer prose. Forward App Store Connect notification emails to the `publish+<token>@...` address shown by `disposabl publish connect` to capture reviewer messages automatically in your status log.

### Google Play Console
1. Open [Google Play Console](https://play.google.com/console) and click **Create app**.
2. Upload your **first signed `.aab`** manually in Play Console (**Testing → Internal testing → Create new release**) matching the `androidId` (or `id`) in `disposabl.json`. Google's Android Publisher API returns `404 Package not found` until this initial manual upload registers the package ([Google Android Publisher docs](https://developers.google.com/android-publisher/edits)).
3. Ensure your Google Play Service Account JSON is saved in **Disposabl → Connections** and has **Manage store presence** + **Release apps to testing/production tracks** permissions in Play Console → **Users and permissions**.
4. Link your app in Disposabl:
   ```sh
   disposabl publish connect --app <slug> --store play
   ```
   Disposabl verifies Play Console access and automatically syncs your Google Play Service Account (and upload keystore) to the app's GitHub Actions secrets. After that first manual Play Console upload, future native builds automatically upload signed `.aab` builds to Google Play Internal Testing (trigger **Actions → Pipeline → Run workflow** with `force_native: true`, or merge a native change, to send an immediate Play build instead of an OTA-only update).
5. **Connect Resend inbound review emails (recommended for Play):** Google Play has no review-status webhook or REST status for *"In review"* or policy rejection text. Add the unique `publish+<token>@...` address printed by `connect` as a notification recipient (or forwarding target) for Play Console alerts so Disposabl automatically updates your submission state (`reviewing`, `approved` / Managed Publishing ready, `rejected`, `live`) and saves the full policy comment in your review log.

---

## 2. CLI & MCP Publishing Workflow

### Stage metadata & media (works before or after store creation)
```sh
# Stage a single field
disposabl publish stage --app <slug> --store apple \
  --field versionLocalization.promotionalText \
  --value "Fresh release with faster offline sync." \
  --locale en-US

# Stage a full listing batch from JSON
disposabl publish stage --app <slug> --store play --batch ./play-listing.json

# Upload screenshots, icons, or feature graphics
disposabl publish upload-media upload --app <slug> --store apple \
  --slot APP_IPHONE_67 --locale en-US ./screenshots/iphone-1.png
disposabl publish upload-media upload --app <slug> --store play \
  --slot phoneScreenshots --locale en-US ./screenshots/android-1.png
```

### Open the Store Preview URLs
```sh
disposabl publish preview --app <slug>
```
- **Unsubmitted apps** render the full listing as if published, with a caution callout below the app name (*"This app needs to be submitted to make it live"*) and copy buttons on every field for first-time setup.
- **Live apps** render the live listing with an **`!`** badge beside any field or screenshot that has a pending change — hover or click **`!`** to inspect the before → after diff, policy, and draft status.

### Dry run (required before every submit)
```sh
disposabl publish dry-run --app <slug> --store apple
disposabl publish dry-run --app <slug> --store play --remote-validate
```
Dry runs check required fields, character limits, URL/email formats, cross-store compliance rules, rate-limit cooldowns, and (on Google Play) run `edits.validate` remotely without committing.

### Submit, monitor, and manage live releases
```sh
# Submit validated changes
disposabl publish submit --app <slug> --store apple --submit-for-review
disposabl publish submit --app <slug> --store play

# Inspect submissions & chronological review log
disposabl publish status --app <slug>
disposabl publish check --submission <submissionId>

# Log manual review notes or Resolution Center responses
disposabl publish comment --app <slug> --store apple \
  --title "Resolution Center reply" \
  --body "Added demo credentials and screen recording."

# Post-approval controls & customer review replies
disposabl publish action --app <slug> --store apple --type release_now --version-id <id>
disposabl publish action --app <slug> --store apple --type phased_release --version-id <id> --state ACTIVE
disposabl publish action --app <slug> --store play --type play_rollout --track production --status inProgress --fraction 0.25
disposabl publish action --app <slug> --store play --type reply_review --review-id <id> --reply "Thanks for the feedback!"
```

---

## 3. Store Compliance Rules

- **Keep store copy platform-specific:** Never mention Android or Google Play in Apple App Store copy/screenshots (Apple Guideline 2.3.10), and never mention iOS, iPhone, iPad, or App Store in Google Play copy/screenshots. `dry-run` warns automatically if detected.
- **Never submit preview URLs as public app URLs:** `/apps/:appId/stores/app-store` and `/apps/:appId/stores/play-store` are private, authenticated, `noindex` developer previews — always use your app's own public website for Support, Marketing, and Privacy Policy URLs.
