# Backend schema (ground-up)

Built one piece at a time from first principles, taking proven
mechanics from `disposabl-dev/disposabl` where they earn it. Current
scope: `users`, provider `connections` + resumable
`connectionFlows`, basic `apps`/`previews`, and per-platform
`deployments`. Functions so far: owner-only `apps.create`/`apps.get`,
`previews.get`, `deployments.get` (null when signed out, missing, or
not the caller's), trusted repository linking, and GitHub OIDC deployment reports.

Target: `packages/backend/convex/schema.ts`.

## `connections` — one record per user

| Field | Meaning |
| --- | --- |
| `userId` | Owner. `by_userId` is the only index; app code treats it as unique per user. |
| `github?` | `{owner, installationId}` — a GitHub App installation. No secret stored; installation tokens are minted later from the app key. |
| `convex?` | `{teamId, sealedAccessToken}` — Convex OAuth access token, sealed (AES‑256‑GCM, AAD-bound to user/provider/team) at the functions step. |
| `apple?` | `{issuerId, sealedCredentials, macos?}` — App Store Connect API key plus generated distribution identity, sealed as one bundle. `macos` is the optional Developer ID signing identity (`sealedIdentity` + `expiresAt`): it belongs to the same issuer connection but is set up in a second stage and expires independently. |
| `play?` | `{clientEmail, sealedCredentials}` — Google Play service-account credentials, sealed. |

Connected = field present. Disconnect = clear the field. Status
labels derive from the stored public ids (`owner`, `teamId`,
`issuerId`, `clientEmail`); Apple's status additionally surfaces
`macos.expiresAt`. Secrets never leave server-side functions.

## `connectionFlows` — resumable handshakes

Flows are the pending half of connecting. A flow lets a user stop
midway — close the tab during OAuth, pause before pasting Apple/Play
credentials on the hosted setup page, defer choosing between GitHub
installations, or stop between Apple's credentials stage and its
macOS certificate stage — and finish later by returning with the
same state, until the flow expires.

Common fields for every provider: `userId` (binds the flow to its
starter), `provider`, `stateHash` (hash of the random state in the
link/callback; plaintext never stored), `expiresAt`, `consumed?`
(single-use marker checked at finish).

Provider extras, present only when that handshake needs them:

- `verifier?` — PKCE verifier (GitHub/Convex OAuth redirects).
- `githubCandidates?` — installations awaiting the user's choice.
- `appleStage?` — `"credentials"` | `"macos"` for Apple's two stages.
- `macosRequest?` — `{csr, sealedKey}` parked between generating the
  CSR and accepting the issued certificate.

Indexes: `by_stateHash` (callback/active lookups), `by_userId_and_provider`
(find or invalidate a user's pending flow, cleanup on disconnect),
`by_expiresAt` (sweep abandoned flows).

Lifecycle: start → flow pending → resume/finish anytime before
expiry → flow consumed, connection written. Starting a new flow for
the same user+provider supersedes the old one.

## `apps` / `previews` — basic identity

- `apps`: `userId`, `slug`, `name`, optional `icon`, linkage
  `githubOwner?` / `githubRepoName?` / `githubRepositoryId?` /
  `convexProjectId?` (set when the repo/project is linked;
  `githubRepositoryId` is the OIDC join key — deploy reports arrive
  authenticated by repository id, so it must be set before reports
  resolve), optional `agentThreadId` (the chat thread that built
  it), `live?` (published web/store links + review status).
  Indexes: `by_userId`, `by_slug`, `by_githubRepositoryId`,
  `by_agentThreadId`. `apps.create` takes only `name`; the slug is
  derived from it, using `app` for names that yield no ASCII slug,
  and checked through suffix `-99` when the base is taken. The
  display name keeps its original characters. `githubOwner` copies
  from the caller's GitHub connection when present.
- `previews`: `appId`, `previewSlug`, `prNumber`, `status`
  (`pending` | `published` | `archived` — created `pending`, the
  default, and moved by product actions only; deploy reports never
  change it), and optional `proofs`
  (Convex storage file references — screenshots/videos/webp captured
  by CI or visual QA, served via `getUrl` at read time). Indexes:
  `by_appId_and_previewSlug`. Builds live in `deployments` with
  `environment: "preview"` and `previewId` set.

## `deployments` — current result per platform

Written only by GitHub Actions OIDC reports from the app repo's own
deploy workflow — no polling, no bearer keys. Deliberately light:
one current row per platform per channel, overwritten in place by
newer reports. Each row keeps the last accepted workflow run and attempt for ordering.
Production rows key by
app + environment + platform; preview rows carry `previewId` and
key by preview + platform, so simultaneous PR previews don't
overwrite each other.

Fields: `appId`, `previewId?`, `environment` (`preview` |
`production`), `platform` (`web`, `ios`, `android`, `macos`, `api`,
`mcp`, `cli`, `sdk`, `claude-plugin`, `codex-plugin`), `commitSha`,
`status` (`building` | `success` | `error` | `failed`), `url?`, and
for ios/android `type?` (`ota` | `native`), plus `updatedAt` (last
report apply time, server-set) and optional `reportOrder` (verified workflow
identity, run number, attempt, and token issue time).

Indexes: `by_appId_and_environment_and_platform` (latest production
result per platform), `by_previewId_and_platform` (latest result
per preview+platform).

### Reporting from a GitHub Actions workflow

Create the app with `apps.create`, then use verified GitHub repository metadata
to link it. Trusted provisioning code or a Convex deployment administrator can
call `apps.linkGitHubRepository` with `{appId, repositoryId, owner, repo}`.
The numeric repository ID uniquely identifies the app for future reports.
The same ID can be linked again to update the repository name or owner after
a rename or transfer.

Send a JSON report to `POST /api/github/deployment-report` on the Convex
deployment's site URL. Request a GitHub Actions OIDC token with that URL as
the audience, or use the deployment's `GITHUB_OIDC_AUDIENCE` override.
The workflow needs GitHub's `id-token: write` permission. Any workflow in
the linked repository that can mint a token for the audience can report.

```sh
# DISPOSABL_SITE_URL is the receiving deployment's https://…convex.site URL.
audience=${GITHUB_OIDC_AUDIENCE:-$DISPOSABL_SITE_URL}
token=$(curl -fsS --get "$ACTIONS_ID_TOKEN_REQUEST_URL" \
  --data-urlencode "audience=$audience" \
  -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" | jq -er .value)
report=$(jq -n --arg sha "$GITHUB_SHA" \
  '{environment:"production", platform:"web", commitSha:$sha, status:"success"}')
curl -fsS "$DISPOSABL_SITE_URL/api/github/deployment-report" \
  -H "Authorization: Bearer $token" -H "Content-Type: application/json" \
  --data "$report"
```

Preview reports use `environment: "preview"` and include `previewSlug` and
`prNumber`. Reports create pending previews and preserve the current status
of existing previews. A slug already assigned to a different PR returns 409.
For each workflow, later runs and attempts take precedence. A run can move
from building to a terminal result with the same token. Reports from
different workflows are ordered by token issue time.

The endpoint returns 200 with `{deploymentId, previewId?}`, 400 for invalid
payloads, 401 for invalid or missing credentials, 404 for an unlinked
repository, and 413 for payloads over 32 KiB.

## Deliberately not yet

- Per-app store upload bookkeeping (source's `appleUploads` /
  `playUploads`) — belongs with apps/deployments, consuming the
  sealed credentials above.
- `CONNECTIONS_ENCRYPTION_KEY` env typing in `convex.config.ts` —
  arrives with the connections functions step that seals secrets.

The schema additions are compatible with existing records.
