# Disposabl v1.2.0 — Go-Live Checklist (TestFlight, Google Play Internal Testing, Mac, Web & Payments)

Merging this branch to `main` automatically deploys:
1. **Convex Backend** (`patient-giraffe-483` prod)
2. **Web App** (`www.disposabl.dev`, including `/pricing`, `/downloads`, `/changelog`, `/legal/*`)
3. **macOS App** (signed DMG + Sparkle appcast feed, bundle ID `dev.disposabl.one`)
4. **iOS App → TestFlight** (bundle ID `dev.disposabl.mobile`, Apple ID `6805446871`, **never** auto-submitted to App Review)
5. **Android App → Google Play Internal Testing** (application ID `com.yastai.disposabl`, **`internal` track only**, never `production`)

---

## 1. GitHub Repository Secrets (Needed for Automated TestFlight & Google Play Delivery)

Currently configured on `disposabl-dev/disposabl`:
- `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`
- `CONVEX_DEPLOY_KEY`, `CONVEX_DEPLOY_KEY_PREVIEW`, `OTA_SIGNING_KEY_PEM`
- `APPDROP_MANAGE_KEY_IOS`, `APPDROP_MANAGE_KEY_MACOS`

Add these secrets in **GitHub → Settings → Secrets and variables → Actions** to activate live TestFlight + Google Play Internal Testing uploads on every push to `main`:

| Secret Name | Purpose |
|---|---|
| `APP_STORE_CONNECT_ISSUER_ID` | App Store Connect API Issuer UUID (for TestFlight upload & auto-profile fetch) |
| `APP_STORE_CONNECT_KEY_ID` | App Store Connect API Key ID |
| `APP_STORE_CONNECT_PRIVATE_KEY` | App Store Connect API `.p8` key contents (App Manager role) |
| `IOS_DISTRIBUTION_P12_BASE64` | Base64-encoded Apple Distribution `.p12` certificate for `dev.disposabl.mobile` |
| `IOS_DISTRIBUTION_P12_PASSWORD` | Password for the `.p12` certificate |
| `IOS_APP_STORE_PROFILE_BASE64` | *(Optional)* Base64-encoded App Store `.mobileprovision` for `dev.disposabl.mobile` (auto-fetched/created via ASC API if omitted) |
| `GOOGLE_PLAY_SERVICE_ACCOUNT` | Google Play Console Service Account JSON (Release Manager permission on `com.yastai.disposabl`) |

---

## 2. Convex Production Environment Variables (`patient-giraffe-483`)

Set via `bunx convex env set --prod <KEY> <VALUE>`:

| Env Var | Purpose |
|---|---|
| `AUTUMN_SECRET_KEY` | Live Autumn API secret key (`am_live_...`) |
| `APP_STORE_ISSUER_ID` | Apple In-App Purchase API Issuer UUID |
| `APP_STORE_KEY_ID` | Apple In-App Purchase API Key ID |
| `APP_STORE_PRIVATE_KEY` | Apple In-App Purchase `.p8` key contents |
| `GOOGLE_PLAY_SERVICE_ACCOUNT` | Google Play Service Account JSON (Android Publisher API read/acknowledge) |
| `STORE_WEBHOOK_SECRET` | Random secret appended as `?token=<secret>` to webhook URLs |

---

## 3. Billing Catalog Alignment (Autumn, App Store Connect & Google Play Console)

Ensure the three products match the exact simple billing rules across all 3 platforms:

| Internal / Store Product ID | Autumn Product ID | Type | Price | Credits |
|---|---|---|---|---|
| `credits_500_monthly` | `disposabl_monthly` | Monthly Subscription | **$5 / month** | **750 credits / month** |
| `disposabl_factory` | `disposabl_factory` | Monthly Subscription | **$49 / month** *(update from legacy $99)* | **10,000 credits / month** |
| `credits_500_topup` | `disposabl_topup` | One-Time Consumable | **$5 once** | **500 credits (never expire)** |

### Webhook Endpoints to Register
- **Apple App Store Server Notifications V2** (Production & Sandbox):
  `https://patient-giraffe-483.convex.site/payments/store?store=apple&token=<STORE_WEBHOOK_SECRET>`
- **Google Play Real-Time Developer Notifications (Pub/Sub Push)**:
  `https://patient-giraffe-483.convex.site/payments/store?store=google&token=<STORE_WEBHOOK_SECRET>`

---

## 4. Store Submission Assets Included in This Repo
- Apple App Store copy & Review Notes: `store/ios/metadata.md`
- Google Play copy & Compliance Notes: `store/android/metadata.md`
- Framed Store Screenshots (iOS 6.9", iPhone Duo, Android, macOS): `store/screenshots/`
- H.264 Store Preview Videos (iOS App Preview, iPhone Duo Demo, Play Promo): `store/videos/`
