# Backend schema: disposabl → disposabl-one

Source: `disposabl-dev/disposabl` `packages/backend/convex/schema.ts`
(13 tables). Target: `packages/backend/convex/schema.ts` in this repo.

This is step 1 of the backend migration — schema only, no functions.
Existing tables stay untouched: `users` (`{}`), and threads/messages/
files live in the `@convex-dev/agent` component as before (no
self-hosted thread, attachment, or sandbox tables needed).

## Kept (ported)

| Table | Notes |
| --- | --- |
| `users` | Unchanged (`{}`). Source also has optional `name`/`email`/`image`; here names come from `@convex-dev/auth` username component (`convex/users.ts` `viewer`). |
| `apps` | `userId`, `slug`, `name`, `githubOwner`, `githubRepoName`, `githubRepositoryId?`, `convexProjectId`, `convexSiteUrl?`, `prod`/`live`, `agentThreadId?`, `lastPromptAt?`. Indexes: `by_userId`, `by_slug`, `by_githubRepositoryId`, `by_agentThreadId`. |
| `previews` | Ported verbatim: `appSlug` (string, not app id), `previewName`, `previewSlug`, PR fields, `verificationMedia[]`, lifecycle `status`/`autoPublished`, `platforms`. Indexes unchanged. |
| `connections` | `userId`, `github?` (`owner`, `installationId`), `convex?` (`teamId`, `accessToken`), `githubFlow?`, `convexFlow?`. Indexes: `by_userId`, `by_github_state`, `by_convex_state`. |

Shared validators inlined at the top of `schema.ts` (from
`deployments/validation.ts` and `connections/validators.ts` in the
source): `releaseStatus` (`building`/`updating`/`done`/`error`),
`releaseMode` (`build`/`update`), `releaseRun` (`{id, number,
attempt}`), plus the `githubAccount`/`convexAccount`/`flow` objects.

## Dropped for now (add back when the feature lands)

Source tables not ported:

- `agentWorkspaces` — thread↔app workspace state (`activeTurn`,
  `sandboxSession`). For now the only thread↔app link is
  `apps.agentThreadId`. **Open question** (below).
- `appleUploads`, `playUploads`, and the `apple`/`play`/
  `appleFlow`/`playFlow` fields + state indexes on `connections` —
  App Store / Play delivery. Also dropped from `apps`:
  `playDelivery`.
- `apps.icon`, `apps.publishKeyId`, `apps.feedbackKeyId` (and their
  indexes) — icon publishing, publish/feedback HTTP keys.
- `desktopAuthRequests`, `billingCheckouts`, `deviceSessions`,
  `turnTimings`, `chatAttachmentUploads`, `chatAttachments` —
  desktop sign-in, billing, device sessions, and chat bookkeeping
  that disposabl-one already covers via the agent component files.

All tables are new and empty, so deploying this schema needs no data
migration (`npx convex dev` / deploy applies it additively).

## Open questions for review

1. **Workspace table?** Port `agentWorkspaces` now (thread↔app link,
   active-turn and sandbox-session state), or keep just
   `apps.agentThreadId` until the agent send path needs it?
2. **Apple/Play?** Keep connections GitHub+Convex only, or port the
   Apple/Play accounts and upload tables in the same pass?
3. **Platform matrix fidelity.** `apps.prod`/`live` and
   `previews.platforms` keep the full 10-platform result shape
   (`web`, `api`, `mcp`, `android`, `ios`, `macos`, `linux`,
   `windows`, `claudePlugin`, `codexPlugin`, plus `cli`/`sdk` on
   apps) and stay required-but-nullable, exactly as in disposabl.
   Alternative: start with `web` only and widen later (additive
   optional fields make this safe either way).
4. **Required vs optional.** `prod`/`live`/`platforms` are required
   (platform object itself) in the source; ported as-is here.
   Making them `v.optional(...)` instead would let app/preview
   creation omit them until the first deploy report.

## Next steps (not in this PR)

Port the function modules behind these tables, in dependency order:
`connections/*` (OAuth, status query) → `apps/*` (create/list/get/
remove, GitHub + Convex provisioning) → `previews/*` (list/get/
publish/discard, metadata sync) → `deployments/*` (GitHub OIDC
report endpoints that write `prod`/`live`/`platforms`).
