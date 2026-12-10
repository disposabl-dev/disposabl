# Optional authentication

Disposabl One can require username/password sign-in on web, iOS, macOS and
Android. Authentication is **off by default** and switches on only when a
deployment opts in — the app then behaves exactly as it did before auth
existed: no auth provider is mounted and no sign-in screen appears.

Sign-in with Google is planned but not implemented yet; this document covers
username/password only.

## The switch

Two settings must agree for sign-in to work end to end:

| Setting | Where | Purpose |
| --- | --- | --- |
| `DISPOSABL_AUTHENTICATION` | Convex deployment environment (`packages/backend`) | Canonical switch. Exactly `"true"` enables auth; unset or anything else disables it. Read in `convex/authSettings.ts`. |
| `VITE_DISPOSABL_AUTHENTICATION` | App bundle (`apps/app`) | Build-time mirror of the same setting. One only exposes `VITE_`-prefixed variables to client bundles, so CI mirrors the deployment switch into this variable. |

In CI, `VITE_DISPOSABL_AUTHENTICATION` comes from the GitHub repo variable
`DISPOSABL_AUTHENTICATION` (`vars.DISPOSABL_AUTHENTICATION` in
`.github/workflows/deploy.yml`) and is passed only to build/deploy steps —
never to the check/test step, so tests always run against the no-auth app.
The Linux main job builds the web bundle with it (production on `main`,
preview on PRs — see the CI trigger matrix in `docs/signing.md`); on
`main` app changes the gated OTA/native/macOS builds receive the same
variable, so every shipped bundle matches its deployment's switch.

For local development, set `VITE_DISPOSABL_AUTHENTICATION=true` in
`apps/app/.env.local` (see `apps/app/.env.example`) and make sure the Convex
deployment it points at has `DISPOSABL_AUTHENTICATION=true` too.

Mismatch behavior: an auth-enabled app against an auth-disabled deployment
cannot create or refresh a session. The backend leaves the sign-in mutations
inert while disabled (they throw a "not enabled" error the sign-in screen
surfaces), so nothing half-creates an account.

## Enabling auth on a deployment

1. **Generate JWT keys** (once per deployment; regenerating invalidates all
   existing sessions):

   ```sh
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out private.pem
   openssl rsa -pubout -in private.pem -out public.pem
   ```

2. **Set the deployment environment** (run from `packages/backend`; `--prod`
   for the production deployment):

   ```sh
   bunx convex env set JWT_PRIVATE_KEY < private.pem
   bunx convex env set JWT_PUBLIC_KEY < public.pem
   bunx convex env set SITE_URL https://<deployment-name>.convex.site
   bunx convex env set DISPOSABL_AUTHENTICATION true
   ```

   Never commit the key files. The dev deployment (`descriptive-swan-189`)
   and the production deployment both have `JWT_PRIVATE_KEY`,
   `JWT_PUBLIC_KEY`, `SITE_URL` and `DISPOSABL_AUTHENTICATION=true` set
   (auth is enabled on every real deployment; the GitHub repo variable
   mirrors it into CI builds). PR preview deployments start with no env
   vars at all, so the deploy workflow sets the switch plus fresh JWT
   keys and SITE_URL on the preview deployment after each deploy
   (preview sessions reset on every push).

3. **Flip the app-side switch**: set the GitHub repo variable
   `DISPOSABL_AUTHENTICATION` to `true` (CI then builds web everywhere
   and, on `main` app changes, the native/OTA platforms with sign-in),
   or `VITE_DISPOSABL_AUTHENTICATION=true` locally.

4. **Redeploy the backend** so it picks up the new environment
   (`bunx convex deploy`, or let CI do it).

Toggling the switch never touches stored users or sessions in the auth
components, so turning auth back on resumes where things left off.

## Sessions and storage

Session lifetimes mirror the disposabl repo: 60-second access tokens, a
refresh token that survives 7 days of inactivity, and a hard 30-day cap after
which the user signs in again (`convex/auth.ts`).

Tokens persist per platform via Convex Auth's `TokenStorage`
(`apps/app/lib/authStorage*.ts`): `localStorage` on web, One's `SecureStore`
(Keychain/encrypted storage) on native. Storage failures degrade to an
in-memory session instead of errors.

While auth is enabled, signed-out users on every platform see the sign-in
screen (`apps/app/components/AuthScreen.tsx`) and never reach the app;
signed-in users see their username and a sign-out button above the app
(`SignedInBar` in `apps/app/components/Home.tsx`).

Username/password rules (length limits, blocked common passwords, rate
limiting) come from `@convex-dev/auth`; the screen maps its error codes to
plain messages.

## Future: disposabl.json

Today the env var is the switch. When this repo grows a `disposabl.json`
(like the disposabl repo's `features.authentication` selection),
`convex/authSettings.ts` is the one place to change — everything else reads
auth state through it.
