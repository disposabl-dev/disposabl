# Backend schema: disposabl → disposabl-one

Source: `disposabl-dev/disposabl` `packages/backend/convex/schema.ts`
(13 tables). Target: `packages/backend/convex/schema.ts` in this repo.

Step 1 of the backend migration — schema only, no functions. The bar
for keeping a field: it identifies or links a row, or a lookup needs
an index on it. Everything derivable at read time, pure bookkeeping,
or belonging to a feature that has not landed yet is cut, and comes
back additively (new optional fields/indexes) with that feature.

Existing tables stay untouched: `users` (`{}`), and threads/messages/
files live in the `@convex-dev/agent` component as before.

## Kept

| Table | Fields | Why each survives |
| --- | --- | --- |
| `users` | `{}` (unchanged) | Names come from `@convex-dev/auth` username component (`convex/users.ts` `viewer`). |
| `apps` | `userId`, `slug`, `name`, `githubOwner`, `githubRepoName`, `githubRepositoryId?`, `convexProjectId`, `agentThreadId?` | Owner + public identity; the GitHub repo and Convex project the app is provisioned as; `githubRepositoryId` is the CI join key (OIDC deploy reports carry `repository_id`); `agentThreadId` links the chat thread that built it. Indexes: `by_userId`, `by_slug`, `by_githubRepositoryId`, `by_agentThreadId` — one per real lookup. |
| `previews` | `appSlug`, `previewName`, `previewSlug`, `githubPullRequest?`, `status?`, `platforms: { web }` | Keyed by `appSlug` (string) as in disposabl — CI reports in with slug/repo identity, not our ids. `status` is the one lifecycle field. `platforms.web` is the latest reported result (url + build state + run identity for dedup). Indexes: `by_appSlug`, `by_githubPullRequest_and_appSlug`, `by_previewSlug`. |
| `connections` | `userId`, `github?` (`owner`, `installationId`), `convex?` (`teamId`, `accessToken`) | One row per user; the two provider accounts provisioning needs. Index: `by_userId`. |

Shared validators kept (inlined at the top of `schema.ts`):
`releaseStatus`, `releaseMode`, `releaseRun`, `optionalResult`,
`githubAccount`, `convexAccount`.

## Cut (and where each comes back)

**Derivable at read time — never store:**

- `previews.publicOrigin` — equals `appOrigin(appSlug)` (source
  validation proves the equality); derive via the domains helper.
- `previews.githubPrUrl` — `github.com/{owner}/{repo}/pull/{n}` from
  the joined `apps` row + `githubPullRequest`.
- `apps.convexSiteUrl` — derivable from `convexProjectId` via the
  Convex API (source derives the deployment name back out of it in
  `apps/actions/data.ts`); store only if a hot path needs it.

**Bookkeeping timestamps/flags — written alongside real state,
read only for sync jobs and stats pages:**

- `previews.statusUpdatedAt`, `refreshedAt`, `metadataSyncedAt`,
  `autoPublished`; `apps.lastPromptAt`.

**Deferred features — add back additively with the feature:**

- `apps.prod`/`live` platform matrix (publishing channels) — comes
  with the deployments step, as fields or its own table. The other 9
  preview platforms (`api`, `mcp`, `android`, `ios`, `macos`,
  `linux`, `windows`, `claudePlugin`, `codexPlugin`, plus `cli`/
  `sdk`) likewise arrive as optional `platforms` keys per platform.
- `connections.githubFlow`/`convexFlow` + `by_github_state`/
  `by_convex_state` indexes — OAuth handshake state, with the
  connections functions step.
- `previews.title`/`summary`/`verificationMedia` — PR-metadata sync
  and QA proof media, with the sync step.
- `agentWorkspaces` table (thread↔app workspace, active-turn and
  sandbox-session state) — only link for now is `apps.agentThreadId`.
- `apps.icon`, `publishKeyId`, `feedbackKeyId`, `playDelivery`;
  `appleUploads`, `playUploads`, Apple/Play connections;
  `desktopAuthRequests`, `billingCheckouts`, `deviceSessions`,
  `turnTimings`, `chatAttachmentUploads`, `chatAttachments`.

All tables are new and empty, so deploying needs no data migration.
Note: the first cut of this PR was briefly codegen-pushed to the dev
deployment; this slimmer schema is **not** deployed yet — it applies
additively on the next `npx convex dev`/deploy.

## Next steps (not in this PR)

Port the function modules behind these tables, in dependency order:
`connections/*` (OAuth — brings back the flow fields) → `apps/*`
(create/list/get/remove, GitHub + Convex provisioning) →
`previews/*` (list/get/publish/discard) → `deployments/*` (GitHub
OIDC report endpoints writing `previews.platforms`, and prod/live).
