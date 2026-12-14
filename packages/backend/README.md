# Convex backend

Run `bun install` at the repository root. From `packages/backend`, run the
following commands to select a development deployment and refresh `convex/_generated/`.

```sh
bun run generate:platforms
bunx convex dev --once
```

Commit the generated API types and keep `.env.local` private. Convex agent
skills are local to your checkout. Run `bunx convex ai-files install` in this
package to refresh them. For local development,
use the [root environment file](../../.env.example). Copy the deployment name
from Convex’s `CONVEX_DEPLOYMENT` and use its `CONVEX_URL` value for
`VITE_CONVEX_URL`. Run `bun run dev` from the project root.

To check the backend
without creating an account, run the auth query. It should return `false`.

```sh
bunx convex run auth:isAuthenticated '{}'
```

## Authentication

The app and Convex read the same [disposabl.json](../../disposabl.json).

```json
{
  "name": "Disposabl",
  "id": "dev.disposabl.mobile",
  "androidId": "com.yastai.disposabl",
  "macosId": "dev.disposabl.one",
  "version": "1.2.0",
  "scheme": "disposabl",
  "features": ["authentication", "payments"]
}
```

Remove both `"authentication"` and `"payments"` or omit `features` to hide the account UI and stop
sign-in, refresh, desktop approvals and the authenticated HTTP API and MCP
routes. Protected functions still require a user. The component registrations
and tables stay in place so adding the feature again preserves existing accounts.
Disabling the feature does not delete credentials or revoke existing sessions.
Still-valid sessions and keys may work again when the feature returns.
After either change, push the backend and rebuild the web and native apps.

Convex hosting and the pipeline supply the deployment URL automatically
for web, native and over-the-air builds. Sign-in and consent use
the deployment’s built-in `CONVEX_SITE_URL`.
The local One server supports username and password sign-in. For social sign-in,
desktop approval and MCP consent, open the [hosted web app](#web-hosting).
A second device needs a reachable URL.

The homepage opens under the sign-up dialog at `/get-started`, `/signup` and
`/sign-up`. The sign-in dialog opens at `/login`, `/signin` and `/sign-in`,
including when returning to a pending MCP request.
Username and password work without extra provider credentials. Password
changes require the current password and sign out other sessions. There is
no email recovery or automatic linking of accounts by email.

### Optional providers

Set these variables only on the Convex deployment. Each button requires a
complete configuration and a supported browser or native system auth session.
For browser sign-in, the current origin must match `CONVEX_SITE_URL`. For a
[custom domain](https://docs.convex.dev/production/custom-domains), set it as
the default HTTP actions URL in Convex, redeploy and register the exact callback
below with the provider.

| Provider | Convex environment variables | Registered return URL |
| --- | --- | --- |
| Google web client | `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | `$CONVEX_SITE_URL/oauth/google/callback` |
| Apple Services ID | `AUTH_APPLE_CLIENT_ID`, `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID`, `AUTH_APPLE_PRIVATE_KEY` (PEM from the .p8 file) | `$CONVEX_SITE_URL/oauth/apple/callback` |

Apple requires a public HTTPS domain for its callback. iOS and Android use a
system browser session. The backend passes only a one-time code from
`/auth/mobile` to the fixed app callback. The initiating app keeps the matching
state. Before distributing an app, set a unique `scheme` and `id` in
[disposabl.json](../../disposabl.json). The app and backend both use
`<scheme>://auth/callback`. The Android application ID and Apple bundle ID
come from `id`. Rebuild and redeploy after changing either setting.

### Connecting an account during app creation

Call `api.apps.index.create`, `POST /api/apps/actions/create` or the
`apps_actions_create` MCP tool. Only open links from your own requests. Anyone who
completes a link connects their account to the Disposabl user who requested it.
Keep the error message and link private. Each link is single-use and expires after ten minutes
or when a new link for that provider is issued. After the plain-text
confirmation, retry the same request.

### GitHub connections

In the `disposabl-dev` GitHub App settings, enable **Request user authorization
(OAuth) during installation** and set the first **Callback URL** to
`$CONVEX_SITE_URL/webhooks/connections/github` using the deployment's HTTPS origin.
Grant repository administration write access. Organizations also need
read access to members. Set `GITHUB_CLIENT_ID`,
`GITHUB_CLIENT_SECRET` and `GITHUB_APP_PRIVATE_KEY` on Convex. The signing
key is the GitHub App RSA private key encoded as base64 PKCS#8 DER.

Install the app on your own GitHub account or an organization you own.
The **Already installed?** link uses your personal installation if present,
otherwise it uses your only organization installation. Select an organization
explicitly on GitHub to override this choice.

For personal accounts the callback verifies the signed-in user's ID against
the installation owner. Organizations require active owner membership.
Both flows discard the user token. Personal installations never request
organization member permissions.

### Convex team connections

Register `$CONVEX_SITE_URL/webhooks/connections/convex` as a redirect URI for
the [Convex OAuth application](https://docs.convex.dev/platform-apis/oauth-applications).
Set `CONVEX_OAUTH_CLIENT_ID`, `CONVEX_OAUTH_CLIENT_SECRET` and
`CONNECTIONS_ENCRYPTION_KEY` on the deployment. The encryption key must be
32 random bytes encoded as base64. Keep the same key to read saved tokens.

Choose your own Convex team or a shared team. A team of one works.
The callback verifies access and saves the team ID, team slug and
encrypted token in `connections.convex`.

App creation checks the saved installation and team token in parallel.
Revoked access returns a fresh link. Temporary errors leave the saved
connections unchanged and prompt a retry.

### Provisioning an app

Personal accounts and organization owners can create a private repository and a Convex project
with a production deployment. The backend skips slugs already used by apps
and tries the next suffix when GitHub reports a name collision. The private
repository name becomes the Convex project name. If another account
claims the same app slug during provisioning, the final transaction adds
a suffix to the local app slug and preserves both provider names.

Disposabl saves the app after both providers succeed. If a request fails
after creating a resource, check the GitHub account and Convex team
before retrying. Disposabl never adopts or deletes an existing repository.
A retry that encounters an existing repository uses a new slug.

### Desktop sign-in

Choose **Continue in browser** or copy the sign-in link to a trusted browser
on another device. Sign in, check the account, then enter the eight-character
code from the requesting computer. Only approve a computer you intend to give
account access to. Anyone controlling that computer can use the resulting session.

The link contains a request ID. A fresh browser session is encrypted to the
requesting app's temporary public key. The desktop proves possession of a
separate secret to collect the result once, decrypts it and rotates the refresh
token. The request expires after five minutes or five incorrect attempts.
Native clients use the OS secure store where available and memory otherwise.

Shared [client](../disposabl-kit/client/auth) and [server](../disposabl-kit/server/auth)
code lives in the kit. Convex entry points and component imports stay in the
backend for discovery and code generation. The [Bun patch](../../patches/convex-auth.patch)
for Convex Auth 2.1.0 makes the provider environment declarations optional so
password-only deployments can start. It also sets the shared minimum for new
passwords to 8 characters. Existing passwords still work for sign-in.
Check both settings when updating the dependency.

## Exposing an internal function

Use the kit builders in a TypeScript module under `convex/`. For example,
[`users.me`](convex/users.ts) is available at `GET /api/users/me` and as the
`users_me` MCP tool. Use `userId` as the stable identifier. Password accounts
have a username. Google and Apple accounts return `username: null` and a
provider label such as `"Apple account"`. Neither endpoint shares the email.

Use `auth.account` for the signed-in user's own profile. It returns `null` when
signed out. Its display label may include a verified email. Keep that label
private and use the user ID to identify the account.

Omit `platforms` or set it to `false` to keep a function private. Set it to
`true` for both platforms, or select them individually with
`{ api: true, mcp: false }` or `{ api: false, mcp: true }`. Exposed functions
must declare `userId: v.id("users")`. The kit supplies it from the credential.
Check ownership of each resource in the handler.

| Definition | HTTP method | Arguments |
| --- | --- | --- |
| `internalQuery` | GET | Query parameters or one URL-encoded JSON object in `?args=` |
| `internalMutation`, `internalAction` | POST | JSON object in the body |
| Any of these with `destructive: true` | DELETE | JSON object in the body |

Routes follow `/api/<module>/<export>`. A trailing `internal` module segment
is omitted, so `convex/items/internal.ts` exporting `save` becomes
`/api/items/save`. Tool and scope names use underscores, such as `items_save`.
Use `description` to explain the operation in the tool listing and consent page.

Run `bun run dev` in this package for automatic module discovery. Commit
`platforms.generated.ts` with the Convex generated files. `bun run deploy`
refreshes it before deployment. If running the Convex CLI directly, run
`bun run generate:platforms` first. Keep exposed definitions in the Convex
runtime. For Node dependencies, call a separate Node action from the handler.

## Keys and requests

From a signed-in Convex client, call
`client.action(api.platformKeys.createApiKey, { name: "CLI" })` and save the
returned `apiKey` once. The optional `scopes` array limits the key to named
operations. By default the key grants all currently exposed operations.
Use the `platformKeys.listConnections` query and `platformKeys.revokeConnection`
mutation with `{ id }` to manage access.

Use the HTTP actions origin (`CONVEX_SITE_URL`) with a bearer key. Send the
arguments directly. The kit validates them and handles Convex serialization.
The second example assumes a `save` mutation accepting `title` and `tags`.

```sh
curl "$CONVEX_SITE_URL/api/users/me" -H "Authorization: Bearer $API_KEY"
curl "$CONVEX_SITE_URL/api/items/save" -H "Authorization: Bearer $API_KEY" \
  --json '{"title":"Draft","tags":["work"]}'
```

## Web hosting

From `packages/backend`, `bun run deploy` deploys the backend and web app to
**production by default**. The hosting CLI sets `VITE_CONVEX_URL` for the build.

For a development site, first run `bunx convex dev --once` with a development
deployment selected and `CONVEX_DEPLOY_KEY` unset. From the same directory,
upload the web app to that development deployment and open the printed URL.

```sh
bun run static-hosting upload --dev --dist ../../apps/app/dist/static --no-spa --build-command "cd ../../apps/app && one export"
```

The [pipeline](../../.github/workflows/pipeline.yml) runs `bun run deploy` for
same-repository pull requests with a preview key and `CONVEX_PREVIEW_NAME`
set to `<branch>-<number>`. The [hosting patch](../../patches/convex-static-hosting-preview.patch)
targets that preview for the backend, URL lookups and uploads. Remove it when
the hosting CLI supports named previews. Production and OTA signing keys are
only used on pushes to `main`. Forks and builds without a deploy key still
build the web app so export errors surface without deployment credentials.

## MCP and browser consent

Point the MCP client at `$CONVEX_SITE_URL/mcp`. It accepts a personal
key or OAuth. OAuth grants apply only to the requested MCP tools.

On the [hosted web app](#web-hosting), consent opens at
`$CONVEX_SITE_URL/connect`. The backend serves `/connect` and `/login` with
framing disabled.

The consent page uses the app's name, theme, and current Convex Auth session.
For a pending request, signed-out users go to `/login` with the original
`/connect?request=…` path encoded in `redirectTo`. Signing in returns them to
that request for an explicit decision. Only local consent requests are accepted
as return paths. The agent receives the decision through its registered redirect URI.

## Payments

Disposabl includes `payments` in the app manifest. This enables accounts even if `authentication` is omitted. Deploy Convex and rebuild the clients together when changing the manifest. Removing the feature hides checkout, removes the HTTP and MCP operations and rejects payment actions. Existing subscriptions continue at the provider.

Set `AUTUMN_SECRET_KEY` only in Convex. Never put store credentials or the Autumn key in a client build. A test key (`am_sk_test_…`) accepts only sandbox transactions. A live key accepts only production transactions. An empty catalog or a missing key never switches a live account to test mode. Use a sandbox key for new preview deployments under **Convex → Project Settings → Default environment variables**. Set it separately on any previews already created.

### Catalog

Connect Stripe to Autumn for hosted checkout. The shared [catalog](../disposabl-kit/payments.ts) uses the metered feature `disposabl_credits` and these product IDs.

| Store ID and checkout `productId` | USD | Credits |
| --- | ---: | ---: |
| `disposabl_lite` | $5/month | 500 per month |
| `disposabl_factory` | $99/month | 10,000 per month |
| `credits_500_topup` | $5 | 500 |
| `disposabl_topup_10` | $10 | 1,000 |
| `disposabl_topup_25` | $25 | 2,500 |
| `disposabl_topup_50` | $50 | 5,000 |
| `disposabl_topup_100` | $100 | 10,000 |

The store product IDs are stable across environments. Autumn's original `disposabl_monthly` plan has different allowances in live and sandbox. Keep these mappings in [the server](../disposabl-kit/server/payments/autumn.ts).

| Subscription | Live Autumn plan | Sandbox Autumn plan |
| --- | --- | --- |
| Lite, 500 per month | `disposabl_lite` | `disposabl_monthly` |
| Factory, 10,000 per month | `disposabl_factory` | `disposabl_factory` |
| Existing subscribers, 750 per month | `disposabl_monthly` | `disposabl_legacy_monthly` |

Use monthly resets and keep automatic enrollment off. All five top-ups use one prepaid Autumn add-on, `disposabl_topup`, with a one-off reset and zero included credits. Live pricing is $5 per 500 credits. Sandbox pricing is $0.01 per credit. The server sets the quantity, requires an active subscription and checks the price and credit allowance before checkout or a new grant. The authenticated Convex user ID is the Autumn customer ID.

### Existing subscribers

Keep `credits_500_monthly` ($5 for 750 per month) available for existing renewals. Play uses the base plan `monthly`. Never change the live `disposabl_monthly` allowance to 500. Exclude the legacy offer from new sales and portal plan changes. The app accepts it only through the store verification path. Reuse the existing `credits_500_topup` consumable.

On the original store account, sign in to Disposabl and select **Settings → Plans & credits → Restore purchases**. The first restore verifies the active purchase with Apple or Google. Apple also requires the signed StoreKit transaction. Convex binds the original Apple transaction ID or hashed Play token to one user so future notifications can renew the same entitlement. New purchases instead use a server-generated account UUID.

Before switching the published clients over, reconcile any balances held under older customer IDs separately. Restoring a subscription verifies the current paid period. It cannot recover a consumed top-up or import previous usage from a different account. Keep just one fulfillment path active per transaction during cutover.

### Browser checkout

On web and macOS, open **Account → Plans & credits**. The web app redirects to checkout and the desktop app opens the system browser. API clients can POST `{"productId":"disposabl_lite"}` to `/api/payments/checkout` or call the `payments_checkout` MCP tool with the same argument. Open the returned `url` in a browser. The URL alone grants no credits. Use `POST /api/payments/balance` with `{}` or `payments_balance` for the current plan and credit balance. Grant these scopes to existing clients if needed.

### Test mobile purchases without developer accounts

Enable `payments` and use a development or preview deployment with the Autumn sandbox catalog above. Set `AUTUMN_SECRET_KEY` to the sandbox secret and `STORE_TEST_MODE` to `simulate` on that deployment. Keep store credentials unset for the platforms you want to simulate. Build the app with `VITE_CONVEX_URL` pointing at that deployment. The simulator uses One’s native confirmation sheet and requires no Apple or Google account.

1. Sign in, open **Settings → Plans & credits** and check for **Test Store**. Cancel a purchase or select **Simulate decline**. Neither grants credits.
2. Confirm Lite and check for 500 credits. Tap **Restore purchases** twice. The app reads the signed-in customer’s balance from Autumn without issuing another grant.
3. Buy a $10 top-up and check for 1,500 credits, including on web with the same account.
4. Select **End test subscription**. The unused top-up credits remain, and another top-up requires an active plan. Try Factory to add 10,000 monthly credits.

The test subscription lasts 30 days and does not auto-renew. Convex binds each pending order to the signed-in user for 15 minutes. Retrying confirmation uses the same Autumn ID. All signed-in users of this deployment can grant themselves sandbox credits. Keep simulation off on production deployments. Turning it off prevents new orders. End any test subscription before trying a store subscription with the same account.

The test sheet exercises the app, Convex and Autumn. It cannot test Apple or Google purchase signatures, store notifications or automatic renewals. Use the store sandboxes below for those. A live Autumn key always disables simulation. Adding even one Apple credential disables iOS simulation, and setting `GOOGLE_PLAY_SERVICE_ACCOUNT` disables Android simulation. Incomplete credentials, failed store requests and empty product lists never trigger a simulated purchase.

### Native stores

The published iOS bundle uses `dev.disposabl.mobile`. Android builds, Play verification and notifications use `androidId` (`com.yastai.disposabl`). macOS keeps `dev.disposabl.one`. The server rejects receipts for other apps. In both stores, configure the two new subscriptions and four additional consumables from the table. Keep the published $5 consumable. Local prices come from the store. Only subscribers see top-ups. Mobile never falls back to web checkout.

iOS uses [One.Purchases](../disposabl-kit/client/payments/Store.tsx). The [Android adapter](../disposabl-kit/client/payments/Store.android.tsx) calls Google Play Billing through a [Kotlin module](../../apps/app/native/PlayBilling.kt). Both use the same [store interface](../disposabl-kit/client/payments/types.ts). Once One supports Play Billing in standalone Android builds, replace the Android adapter and remove the Kotlin module and its `androidModules` entry in [the build configuration](../disposabl-kit/one.ts). Keep the server-side Play verification and acknowledgment steps.

- In App Store Connect, put the two new subscriptions in the same group as the existing subscription. Verify all five consumables. Set `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_ID` and `APP_STORE_PRIVATE_KEY` (In-App Purchase key in .p8 PEM format) on Convex.
- In Play Console, create two subscriptions with auto-renewing monthly base plans named `monthly` and verify all five single-quantity consumables. Enable the Android Publisher API and give a service account purchase read, acknowledgment and consumption access for the app. Store its JSON in `GOOGLE_PLAY_SERVICE_ACCOUNT` on Convex.
- Set a long random `STORE_WEBHOOK_SECRET`. Configure [App Store Server Notifications V2](https://developer.apple.com/documentation/appstoreservernotifications/enabling-app-store-server-notifications) and a [Play RTDN](https://developer.android.com/google/play/billing/getting-ready#configure-rtdn) Pub/Sub push subscription with wrapped delivery to `https://<deployment>.convex.site/payments/store?key=<URL-encoded secret>`. Keep this URL private. Choose the matching Apple sandbox or production destination. Enable one-time purchase and voided purchase events as well as subscriptions. Route test and live notifications to the correct deployments.

Convex uses the notification as a lookup hint. It fetches the purchase from the store, matches the store account token to the signed-in customer and mirrors the verified period or consumable to Autumn with billing disabled. Renewals have distinct order IDs. Replays reuse the same ID. Expiry or refund removes the matching grant. Store subscriptions remain managed in their original store. After adding Play Billing to an existing app, bump the OTA runtime version and ship a fresh binary.

### Test without live sales

Build signed test apps against a stable preview by setting `VITE_CONVEX_URL` to that deployment’s `.convex.cloud` URL. The usual pull request job builds only the website. Keep the same preview for the duration of the test so it can resolve the account tokens.

- [Apple sandbox and TestFlight](https://developer.apple.com/documentation/storekit/testing-in-app-purchases-with-sandbox) support free purchases with products configured in App Store Connect. With no product records, [StoreKit Testing in Xcode](https://developer.apple.com/documentation/xcode/setting-up-storekit-testing-in-xcode) can simulate the sheet locally. Those local transactions cannot grant backend credits.
- [Google Play license testers](https://developer.android.com/google/play/billing/test/setup) can use an internal test build or a sideloaded build with the registered package name. Use an active test catalog, a license tester account and a test payment method. **A test track by itself can charge real money.** Play Billing Lab can accelerate renewals. A Convex preview cannot change the payment method selected by Play.

Run `bun test packages/disposabl-kit/tests` from the repository root for the offline checks. In a store sandbox, buy Lite, restore twice and check that the balance stays at 500. Add a $10 top-up and check for 1,500. Refund the top-up and check for 500, then test renewal, cancellation and expiry. Verify the balance from the same account on web.
