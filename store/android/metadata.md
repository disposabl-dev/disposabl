# Disposabl — Google Play Store Listing Metadata (v1.2.0 · Holiday & Foldable Edition)

- **Application ID (Package Name)**: `com.yastai.disposabl`
- **Google Play Store URL**: `https://play.google.com/store/apps/details?id=com.yastai.disposabl`
- **Version Name**: `1.2.0`
- **Release Track (CI Default)**: `internal` (Google Play Internal Testing — never auto-promoted to production)
- **Category**: Productivity / Tools

---

## App Title (max 30 chars)
`Disposabl: AI App Builder` *(25 chars)*

## Short Description (max 80 chars)
`Build custom holiday apps, games & tools with AI. Sync across Android & Web.` *(76 chars)*

---

## Full Description (max 4,000 chars)

Build real apps and custom holiday games right from your Android phone, tablet, or foldable — just by typing or speaking what you want.

Whether you want a Secret Santa gift exchange app for Christmas Eve, a family trivia game with live team scores, a holiday dinner potluck planner, or your next startup idea, Disposabl turns everyday language into working apps with instant live previews and real code you own.

### MAKE THIS CHRISTMAS UNFORGETTABLE WITH CUSTOM APPS
Skip generic party templates and build something made just for your family and friends in minutes:
• **Secret Santa Exchange** — Private match reveals, wishlists, and gift budgets everyone can open with one link.
• **Christmas Trivia Night** — Live buzzer rounds, team scoreboards, and festive questions.
• **Holiday Dinner Planner** — Shared dish sign-ups, kitchen timers, and grocery lists.
• **Weekend & Everyday Micro-Apps** — Habit trackers, trip splitters, workout timers, and personal dashboards.

### CRAFTED FOR ANDROID & FOLDABLES
• **Material 3 Native Craft**: Smooth 60fps interface tuned for Pixel, Galaxy, tablets, and dual-screen foldables with edge-to-edge navigation and OLED Dark Mode.
• **Voice-First Building**: Tap the mic to dictate features, layouts, or game rules hands-free.
• **Human-Readable Build Progress**: Watch every edit and preview update clearly — zero messy logs.
• **100% Your Code**: Connect GitHub and Convex so every repo, backend, and deployment belongs completely to you.
• **Seamless Cross-Device Sync**: Build on Android, open on the web, or continue on Mac and iPhone — your projects and credits stay synced automatically.

### SIMPLE, HONEST CREDITS
• **Lite — $5/month**: 750 monthly credits for holiday projects and everyday apps.
• **Factory — $49/month**: 10,000 monthly credits (13× more capacity) for power creators.
• **One-Time Top-Up — $5 once**: 500 non-expiring credits anytime — no monthly plan required.

Manage or cancel subscriptions anytime in Google Play → Payments & subscriptions.
Privacy Policy: https://www.disposabl.dev/legal/privacy
Terms of Use: https://www.disposabl.dev/legal/terms-of-use

---

## Release Notes (max 500 chars)
`• Redesigned Material 3 Studio with 3 focused tabs (Chat, Apps, Guides)
• Expandable voice-first composer, live previews, and custom domains
• Simple Google Play Billing: Lite ($5/mo · 750 cr), Factory ($49/mo · 10k cr), or $5 Top-Up (500 cr)
• 1-tap AI response reporting & in-app account deletion` *(307 chars)*

---

## Google Play Review Login (App Access Instructions)

- **Username**: `disposabl_android_review` (password supplied in Google Play Console → App content → App access)
- **Active Plan**: Factory (`10,000` credits pre-enabled) — reviewers can test Chat, AI building, Apps & Live Previews, Guides, Settings, and Plans & Credits immediately after signing in.

---

## Google Play Compliance & Policy Checklist

- **Google Play Billing Policy**: Uses `com.android.billingclient:billing:9.1.0` exclusively on Android (`credits_500_monthly`, `disposabl_factory`, `credits_500_topup`). Zero external payment links or web billing redirects on Android.
- **Malicious Behavior / Device & Network Abuse**: Android builds NEVER show `.apk`/`.ipa` download buttons, sideloading prompts, AppDrop links, or browser install handoffs — only official Google Play / TestFlight store links or Store Publishing setup.
- **AI-Generated Content Policy**: Every assistant response includes an in-app **Report AI response** button wired to moderation reporting.
- **Account Deletion Policy**: Signed-in users can permanently delete their account and workspace data directly inside **Settings → Delete account** (and web privacy policy documents deletion steps).
- **Target API & Bundle Format**: CI compiles signed `.aab` bundles via `one build --target android` and uploads exclusively to the `internal` testing track via Google Play Android Publisher API v3.
