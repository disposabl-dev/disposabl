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
  `by_agentThreadId`. `apps.create` requires a name with at least three
  characters after trimming. It uses `slugify` to derive the slug, with
  `app` as a fallback for names that yield no ASCII slug,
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

Use the reusable report job after the deploy job has published the web URL.
The job requests a fresh GitHub OIDC token and sends the report to the central
Disposabl backend. Its audience is the central backend's Convex site URL.
The deployed app's URL comes from the deploy job output and is recorded
in the report.

```yaml
jobs:
  # The existing deploy job publishes outputs.site_url.
  report:
    needs: deploy
    permissions:
      id-token: write
    uses: disposabl-dev/disposabl-one/.github/workflows/report-deployment.yml@main
    with:
      deployment_url: ${{ needs.deploy.outputs.site_url }}
```

The job reports default-branch and pull-request deployments. It records
`GITHUB_SHA`, which is the merge commit for runs triggered by `pull_request`.
The Disposabl repo passes its own discovered site URL as the receiver so
its PRs test report authentication against their Convex previews. An
unlinked repository is reported as an error for customer workflows.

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
