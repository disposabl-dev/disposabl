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
`Build native apps, 3D games & AI agents with voice. Sync across Android & Web.` *(78 chars)*

---

## Full Description (max 4,000 chars)

Build real native apps, playable 3D games, and autonomous AI agents right from your Android phone, tablet, or foldable — just by typing or speaking what you want.

Disposabl turns everyday ideas into complete cross-platform products with custom app icons, instant live previews, and real source code you own 100%.

### BUILD APPS, 3D GAMES & AI AGENTS
Go beyond static templates or throwaway prototypes:
• **Real Apps (like RunClub)** — Fitness trackers, group planners, habit tools, and dashboards with persistent data, dark mode, and shareable links.
• **Playable 3D Games (like Neon Drift)** — Real physics, stylized PBR lighting, glowing night circuits, audio, and ergonomic thumb controls running at 60 fps.
• **Autonomous AI Agents (like Scout)** — Personal flight monitors, daily inbox briefs, deal watchers, and scheduled cloud workflows that work while you sleep.

### CRAFTED FOR ANDROID & FOLDABLES
• **Material 3 Native Craft**: Smooth interface tuned for Pixel, Galaxy, tablets, and foldables with edge-to-edge navigation and pure OLED Dark Mode.
• **Voice-First Building**: Tap the mic to describe features, game physics, or layouts hands-free.
• **Live Previews & Custom Icons**: Every creation ships with its own bespoke icon and live interactive preview you can share with a link.
• **100% Your Code**: Connect GitHub and Convex so every repo, backend, and custom domain belongs completely to you.
• **Cross-Device Sync**: Build on Android, open on the web, or continue on Mac, iPhone, and iPhone Duo.

### SIMPLE, HONEST CREDITS
• **Lite — $5/month**: 750 monthly credits for apps, games, and agents.
• **Factory — $49/month**: 10,000 monthly credits (13× more capacity) for studios and power builders.
• **One-Time Top-Up — $5 once**: 500 non-expiring credits anytime — no monthly plan required.

Manage or cancel subscriptions anytime in Google Play → Payments & subscriptions.
Privacy Policy: https://www.disposabl.dev/legal/privacy
Terms of Use: https://www.disposabl.dev/legal/terms-of-use

---

## Release Notes (max 500 chars)
`• Build real native apps, 60 fps 3D games & 24/7 AI agents with bespoke icons
• Redesigned Material 3 Studio with 3 focused tabs (Chat, Apps, Guides)
• Voice-first composer, live previews, OLED dark mode & custom domains
• Simple Google Play Billing: Lite ($5/mo · 750 cr), Factory ($49/mo · 10k cr), or $5 Top-Up (500 cr)
• 1-tap AI response reporting & in-app account deletion` *(384 chars)*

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
