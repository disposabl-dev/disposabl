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

## Offline tests

From the repository root, use Bun 1.4.5, Node 24.8+ or 26, Bash and `jq`.
Install the locked dependencies once. The test command then works without
internet access. The OTA test uses an ephemeral IPv4 loopback port.

```sh
bun install --frozen-lockfile
bun run test:offline
```

The Disposabl repository runs this command before deploying a preview or production.
The command uses disposable keys, local data and simulated identities. It requires
no provider credentials. E2E telemetry, replay caching and retries are off.

| Coverage | What runs locally |
| --- | --- |
| [Agent](tests/agent.test.js) | Convex Agent, Workflow and Boat process simulated Gateway streams, bash tool calls, sandbox lifecycle, attachments, retries and cancellation. |
| [Connections](tests/connections.test.js) | Real callbacks and token encryption with controlled provider replies. Tests cover cancellation, expiry, replay, owner checks, revoked access and outages. |
| [Provisioning](tests/provisioning.e2e.ts) | The public create action, OAuth redirects, repository creation, project creation, name collisions and recovery after a partial failure. A branch, PR, follow-up commit, merge and direct push supply commit IDs for signed workflow deliveries. |
| [Deployments](tests/deployments.test.js) | Webhook signature checks, out-of-order jobs, retries, force-pushes, preview ownership, production isolation, upload eligibility and private download links. |
| [Pipeline](tests/pipeline.test.js) | Shell steps from the actual workflow with stubbed deploy commands, preview names, production key checks, platform selection and public key derivation. |
| [OTA](tests/ota.test.js) | The publisher runs against the Convex static hosting component with signed fixture bundles. It verifies release identity, asset integrity, interrupted publishing, retry and retention of older runtimes. |

The [E2E service](tests/providers.ts) resets its in-memory state before every
case. Emulate handles GitHub OAuth, app JWT verification, installation tokens,
repositories and PRs. The adapter supplies missing user installation and
membership routes, maps verified organization grants to an actor, normalizes
name conflicts and updates the PR head after a commit. It also implements the
Convex team OAuth and project management endpoints. Provider requests use
runner IPC with no network fallback. `convex-test` runs the backend handlers.

For a repeatability check or an isolated failure, run these from the repository root.

```sh
bun run --cwd packages/backend test:e2e --repeat-each 5
bun test --randomize --seed 1412 packages/backend/tests
bun test packages/backend/tests/deployments.test.js
```

To check a local starter branch before publishing it, install One 3.9.1 and cache
the starter dependencies once with Bun. Run from the Disposabl root with the
path to the trusted starter checkout. This uses its committed `HEAD`.

```sh
bun run test:starter ../create-disposabl-app
```

The [starter test](../../scripts/test-starter.sh) packs the CLI, generates a web
and Android app without authentication and pushes two changes through a branch
and merge in a temporary file-only Git remote. It checks the web export, exercises
the upload client against loopback, signs a real One bundle with the workflow
step and serves it through the local Convex hosting component. It reads back the
signature, app ID, merge commit, runtime and asset hashes. No publish token or
deployment key is required.

The suite uses simulated consent, GitHub's REST model of commits, signed event
fixtures and test OIDC identities. A live smoke test is still needed to verify
provider configuration and quotas, Git transport, hosted runners, actual B2
transfers and activation on an installed Android release.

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

## Tracking GitHub Actions deployments

Configure the [GitHub App registration](https://docs.github.com/en/apps/maintaining-github-apps/modifying-a-github-app-registration)
once for the Disposabl backend that owns the app records.

1. Give the app at least **Actions** read permission. Keep its existing permissions and events.
2. Set a strong random `GITHUB_WEBHOOK_SECRET` on that Convex deployment and enter the
   same value as the GitHub App webhook secret. Use the HTTPS URL
   `$CONVEX_SITE_URL/webhooks/github` and JSON payloads. Keep the OAuth callback above.
   If another handler already receives events, have it forward the original request
   body, `X-Hub-Signature-256` and `X-GitHub-Event` for the two workflow events.
3. Subscribe to **Workflow run** and **Workflow job**. Check recent deliveries for
   a signed request and a 204 response. After an outage, redeliver the affected
   run and job events from GitHub. Duplicate deliveries are safe.

Each app records its GitHub installation and repository ID. Switching accounts
for new apps keeps existing apps bound to their original installation. Older
apps and reinstalls can bind through a verified connection to the same owner.
The repository must run the [pipeline](../../.github/workflows/pipeline.yml).
Creating an empty repository does not provision that workflow or its deploy keys.
Tracking requires no additional repository secrets or reporting steps.

Same-repository pull requests reuse a web preview per app and slug (for example
`feat-search-42`). The web job includes the PR number in its name so two
previews can build the same commit independently. Pushes to `main` record
production deployments. Retrying a job updates the same deployment for that
commit, platform, type and preview or production environment.
The latest run is ordered by creation time and run ID. A late job for an older
commit cannot replace a newer preview. A new run for an earlier SHA reopens
its record. A preview is published when its latest web deployment succeeds.
Archived previews stay archived.

- Waiting for dependencies or a runner counts as `pending`. Each job becomes
  `building` when it starts. GitHub keeps the full timing and attempt history.
- Web and `native-<platform>` use type `native`. A shared `ota (ios android)`
  job creates one `ota` record per listed platform. Keep these job names in
  sync with [the event handler](convex/deployments/github.ts).
- A successful publish records `success`. Failures record `error` with the failed
  step name when available. Build-only web jobs, cancellations and blocked jobs
  are `skipped`. Native and OTA jobs require a production web deployment. On
  OTA-only pushes, unused native jobs are skipped while the latest OTA record
  resolves its download link from the most recent successful native build.

The signed-in owner can call `client.query(api.previews.index.get, { previewId })`
or `client.query(api.apps.index.get, { appId })`. Each result contains
the `preview` or `app` and one latest deployment per platform. App results
contain production deployments only.

### `.disposabl.xyz` app and preview domains

Each provisioned app stores its production `convexSiteUrl` (`https://<deployment>.convex.site`)
and exposes a branded `https://<slug>.disposabl.xyz` origin on `apps` queries and
production `web`/`api`/`mcp` deployments. Each preview records a deterministic
`hostname` (`<appSlug>--<previewSlug>.disposabl.xyz`, truncated with a hash when
the combined label exceeds 63 DNS characters) and brands `.convex.site` preview
deployment URLs to that origin.

The public `gateway/index:resolve` query accepts `{ hostname }` and returns
`{ origin: "https://<deployment>.convex.site" }` for matching apps and previews
(or `null` for unknown or non-`.convex.site` targets) so the `*.disposabl.xyz`
gateway can route traffic without exposing raw deployment URLs.

Mobile OTA jobs publish signed bundles for installed apps. When the latest
iOS or Android record is an OTA without a download, its returned `url` and
`artifacts` come from the latest successful native build for the same app,
platform and preview or production environment. Without a matching build,
there is no download link. The OTA keeps its own status, commit and update time.
The current PR pipeline builds web only. macOS uses a native DMG and Sparkle.

### Native build uploads

Set `B2_BUCKET`, `B2_ENDPOINT`, `B2_ACCESS_KEY_ID` and `B2_SECRET_ACCESS_KEY`
on the same Disposabl backend. Use a private bucket and its regional HTTPS
S3 endpoint. The [native upload script](../../.github/scripts/upload-native.mjs)
uses the Disposabl backend that owns the deployment records. Generated apps
need no upload URL, storage credentials or extra repository variables.

Only the native job has `id-token: write`. GitHub supplies the
[OIDC request credentials](https://docs.github.com/en/actions/reference/security/oidc#methods-for-requesting-the-oidc-token).
Convex verifies the token and matches the production pipeline, repository
and commit to an active native build. The files component issues
[presigned B2 uploads](https://www.backblaze.com/docs/cloud-storage-s3-compatible-api#pre-signed-urls)
owned by the app's user. Missing tracking or B2 configuration fails the job.

The runner sends the IPA, DMG, APK and optional signed AAB directly to B2.
Only a successful job exposes `artifacts`. Each entry has a `name`, a `fileId`
and a stable download link. The deployment's `url` opens the primary build
(APK on Android). Opening the link signs the owner in if needed and calls
`api.files.getFile` for a fresh, private B2 URL. Existing links keep pointing
to the original build.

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
`platforms.generated.ts` and `platforms.contract.json` with the Convex generated
files. `bun run deploy` refreshes them before deployment. If running the Convex
CLI directly, run `bun run generate:platforms` first. Keep exposed definitions
in the Convex runtime. For Node dependencies, call a separate Node action from
the handler.

### Breaking change guard

`generate:platforms` (also invoked by `bun run lint`, `bun run dev`, and
`bun run deploy`) compares the current exposed API/MCP/CLI operations against
the committed `platforms.contract.json` baseline. Any breaking change—such as
deleting/unexposing an operation, disabling `api`/`mcp`, changing HTTP method
or kind, marking an operation destructive, removing an argument or return field,
adding a required argument, making an optional argument required, making a
required return field optional, or narrowing input / widening output types—fails
with a structured report and leaves the committed contract untouched.

If a breaking change is intentional after reviewing its impact, override and
update the committed baseline once with:

```sh
bun run --cwd packages/backend generate:platforms --allow-breaking
# or
ALLOW_BREAKING_CHANGES=1 bun run --cwd packages/backend generate:platforms
```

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

## Agent messages

Each user has a single persistent chat thread (`agentThreads`) backed by `@convex-dev/agent`, so callers across web, mobile, MCP, and CLI never manage or pass a `threadId`. The agent uses `meta/muse-ember-1.1:free` through [Convex AI Gateway](https://docs.convex.dev/ai-gateway/setup)
and runs its `bash` tool inside a persistent per-user [Boat](https://boat.dev) sandbox via `@boatdev/convex`
(`ownerId` and `key` are both `userId`). Set `BOAT_API_KEY` on the Convex deployment and use a deployment with
Gateway access. The workflow starts or resumes the sandbox before `streamText` and stops it when the turn ends.
On every sandbox create or resume, the backend injects environment variables so the Disposabl CLI
(`DISPOSABL_API_KEY` and `DISPOSABL_API_ORIGIN`, using a managed per-turn API key that is revoked when the sandbox stops)
and, when connected, GitHub (`GH_TOKEN`, `GITHUB_TOKEN`, and HTTPS git credentials) and Convex
(`CONVEX_OVERRIDE_ACCESS_TOKEN`, `CONVEX_ACCESS_TOKEN`) are authenticated automatically.
The corresponding MCP tools and key scopes are `agent_sendMessage`, `agent_getMessages`, `agent_stopMessage` and `agent_getUsage`.

To exercise a tool call, send a message and read your persistent chat as it streams.

```sh
curl -fsS "$CONVEX_SITE_URL/api/agent/sendMessage" -H "Authorization: Bearer $API_KEY" \
  --json '{"message":"Run uname -a with bash and report the result."}'
curl -fsSG "$CONVEX_SITE_URL/api/agent/getMessages" -H "Authorization: Bearer $API_KEY" \
  --data-urlencode 'args={"paginationOpts":{"cursor":null,"numItems":20},"streamArgs":{"kind":"list"}}'
curl -fsSG "$CONVEX_SITE_URL/api/agent/getUsage" -H "Authorization: Bearer $API_KEY"
```

`sendMessage` returns `{ userMessageId, steered }`. If a turn is already running when another message arrives, the message is saved into the thread (`steered: true`) and picked up at the next workflow step boundary without restarting the sandbox or launching a competing workflow. Each model call, including continuations after a tool result, runs in a separate Workflow action. A turn can use up to eight model calls, with tools disabled on the last call.

Prompt prefixes stay strictly append-only across turns (disabling `@convex-dev/agent`'s default sliding window, pinning `session_id` / `prompt_cache_key`, and sending `cache_control: { type: "ephemeral" }`) so prompt caching hits continuously until provider-reported `inputTokens` reach 85% of the model's context window (`891,289` tokens for `meta/muse-ember-1.1:free`). At that threshold, the workflow runs a cache-hot summarization call on the same prefix and advances `compactedThroughOrder` while keeping the full unbroken history in `getMessages`. When an idle thread is already large (`>= 100,000` input tokens), the workflow also schedules an idle compaction 4 minutes after the last reply (canceled automatically if the user messages again) so large sessions compact while the provider cache is still warm instead of paying a huge cold rewrite after hours or days away. `getUsage` reports the latest and cumulative input, cached-input, and output token counts, cache hit rate, gateway cost, and compaction state.

To send files, use `api.files.generateUploadUrl` with the file's content type,
then upload using the returned method and exact `contentType` header. Pass
`attachments: [{ fileId, storageId, filename }]` with or without `message`.
Include the POST response's `storageId` on first use. Omit it for PUT uploads.
The filename is optional. [`sendMessage`](convex/agent/internal.ts)
checks the uploaded media type for images, PDFs, MP3/WAV audio and text files
supported by `@convex-dev/ai-sdk-provider`. Attachments can be up to 100 MB per
file and 500 MB combined per message.

Pass `continueCursor` as the next page's `paginationOpts.cursor`. For live
updates, pass `streamArgs: { kind: "deltas", cursors: [{ streamId, cursor: 0 }] }`
using an ID from `streams.messages`. Advance the cursor to the last delta's
`end`. POST `{}` to `/api/agent/stopMessage` to cancel the active reply and any
queued steered messages. Before a user's first message, reads return an empty
page and stop returns `false`.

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
