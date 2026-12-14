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
  "id": "dev.disposabl.starter",
  "scheme": "disposabl-starter",
  "features": ["authentication"]
}
```

Remove `"authentication"` or omit `features` to hide the account UI and stop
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

## Reporting deployments from GitHub Actions

Use the Convex cloud URL of the Disposabl backend that owns the app record.
The app's `githubRepositoryId` must match the reporting repository. Give the
reporting job `id-token: write` and request a [GitHub Actions OIDC token](https://docs.github.com/en/actions/reference/security/oidc)
with that URL as its audience. Supply the token to `ConvexHttpClient.setAuth`.
Convex verifies the token. The mutation checks the repository and ref and
reads the commit SHA from the token.

For a pull request, use the [pipeline's](../../.github/workflows/pipeline.yml)
`CONVEX_PREVIEW_NAME` as `branchName` (for example `feat-search-42`). For a
push to `main`, use `main` to record a production build without a preview.

```js
const deploymentId = await client.mutation(api.deployments.create, {
  githubRepoId: Number(process.env.GITHUB_REPOSITORY_ID),
  branchId: process.env.GITHUB_REF,
  branchName: process.env.CONVEX_PREVIEW_NAME ?? "main",
  platform: "web",
});
```

Each call creates a new pending deployment, defaulting to `native`. Save the
ID and call `api.deployments.update` from the same workflow run and attempt.
Request a fresh token if the build outlasts the original one. Pass
`{ deploymentId, status: "success", url }` or
`{ deploymentId, status: "error", errorMessage }`. The HTTPS URL and error
message are optional. Keep secrets out of the message. Only the first 4,096
characters are stored, and success clears the previous error. Either mutation
accepts `type` (`native` or `ota`).

The signed-in owner can call `client.query(api.previews.get, { previewId })`
or `client.query(api.apps.index.get, { appId })`. Each result contains
the `preview` or `app` and up to 50 `deployments`, newest first. App history
contains production deployments only. Pass `nextCursor` as `cursor` to read
another page until `nextCursor` is null.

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
