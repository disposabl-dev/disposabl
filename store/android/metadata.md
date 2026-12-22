# Disposabl — Google Play Store Listing Metadata (v1.2.0 · Apps, Games & AI Agents)

- **Application ID (Package Name)**: `com.yastai.disposabl`
- **Google Play Store URL**: `https://play.google.com/store/apps/details?id=com.yastai.disposabl`
- **Version Name**: `1.2.0`
- **Release Track (CI Default)**: `internal` (Google Play Internal Testing — never auto-promoted to production)
- **Category**: Productivity / Tools

---

## App Title (max 30 chars)
`Disposabl: AI App Builder` *(25 chars)*

## Short Description (max 80 chars)
`Turn ideas into real apps, games & helpful AI assistants — no coding.` *(69 chars)*

---

## Full Description (max 4,000 chars)

Have an idea for an app, a fun game, or a personal helper? Just say it — Disposabl builds it for you.

No coding. No confusing setup. Simply type what you want or talk out loud, and watch your idea come to life in minutes on your Android phone, tablet, foldable, or computer.

WHAT YOU CAN MAKE
• Everyday Apps — Like RunClub, a running tracker that keeps your routes, goals, and group challenges in one clean place.
• Playable 3D Games — Like Neon Drift, a smooth night-racing game with real steering, lights, and sound.
• Personal AI Assistants — Like Scout, a helper that plans trips, watches prices, summarizes your day, and keeps things organized.

Every app you create gets its own custom icon, light and dark mode, and a simple link you can share with friends or family right away.

EASY AS HAVING A CHAT
• Talk or type — Change colors, add features, or tweak how a game feels just by asking.
• Made for Android & foldables — Smooth, clean layout on phones, tablets, and big screens.
• Syncs everywhere — Start on your phone and keep going on your computer, tablet, or web.

SIMPLE, HONEST PRICING
• Lite — $5/month for 750 credits each month.
• Factory — $49/month for 10,000 credits each month (for big ideas and busy creators).
• One-Time Top-Up — $5 once for 500 credits that never expire (no monthly plan needed).

Manage or cancel subscriptions anytime in Google Play → Payments & subscriptions.
Privacy Policy: https://www.disposabl.dev/legal/privacy
Terms of Use: https://www.disposabl.dev/legal/terms-of-use
Account Deletion: https://www.disposabl.dev/legal/delete-account
Support: https://www.disposabl.dev/legal/support

---

## Release Notes (max 500 chars)
`• Make everyday apps, playable 3D games & helpful AI assistants just by chatting or speaking
• Fresh custom app icons, dark mode & instant shareable links
• Simple, easy layout for phones, tablets & foldables
• Clear plans: Lite ($5/mo), Factory ($49/mo), or $5 credit pack that never expires
• One-tap feedback reporting & easy account deletion in Settings` *(349 chars)*

---

## Google Play Review Login (App Access Instructions)

- **Username**: `disposabl_android_review` (password supplied in Google Play Console → App content → App access)
- **Active Plan**: Factory (`10,000` credits pre-enabled) — reviewers can test Chat, AI generation, Apps & Live Previews, Guides, Settings, and Plans & Credits immediately after signing in.

---

## Google Play Compliance & Policy Checklist

- **Google Play Billing Policy**: Uses `com.android.billingclient:billing:9.1.0` exclusively on Android (`credits_500_monthly`, `disposabl_factory`, `credits_500_topup`). Zero external payment links or web billing redirects on Android.
- **Malicious Behavior / Device & Network Abuse**: Android builds never show `.apk`/`.ipa` download buttons or sideloading prompts — only official store links or Store Publishing setup.
- **AI-Generated Content Policy**: Every assistant response includes an in-app **Report AI response** button wired to moderation reporting.
- **Account Deletion Policy**: Signed-in users can permanently delete their account and workspace data directly inside **Settings → Delete account**.
- **Target API & Bundle Format**: CI compiles signed `.aab` bundles via `one build --target android` and uploads exclusively to the `internal` testing track via Google Play Android Publisher API v3.
