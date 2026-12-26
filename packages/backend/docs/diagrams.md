# State Machine Diagrams

Generated from `convex/machines.ts` by `bun run diagrams`. Do not edit by hand.

## Overview

```mermaid
flowchart LR
  desktopRequest["desktopRequest<br/>desktopRequests.state"]
  preview["preview<br/>previews.state"]
  deployment["deployment<br/>deployments.state"]
  appDomain["appDomain<br/>appDomains.state"]
  v2ConnectionFlow["v2ConnectionFlow<br/>v2ConnectionFlows.state"]
  v2App["v2App<br/>v2Apps.state"]
  v2Preview["v2Preview<br/>v2Previews.state"]
  v2Deployment["v2Deployment<br/>v2Deployments.state"]
  deployment -.->|"WEB_PENDING (ignore)"| preview
  deployment -.->|"WEB_PUBLISHED (ignore)"| preview
```

## desktopRequest

A desktop or CLI sign-in request, from key exchange through browser approval and one-time session collection.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  pending : attempts, expiresAt
  note right of pending
Waiting for a signed-in browser to
verify the 8-character code and seal a
session.
  end note
  state "approved" as approved
  approved : userId, sealed, expiresAt
  note right of approved
Approved in the browser with an
encrypted session waiting for one-time
desktop collection.
  end note
  state "collected" as collected
  note right of collected
The desktop client collected the
encrypted session and the secret was
cleared.
  end note
  state "cancelled" as cancelled
  note right of cancelled
The desktop client cancelled the sign-in
request before completion.
  end note
  state "locked" as locked
  note right of locked
Locked after five incorrect approval
code attempts.
  end note
  state "expired" as expired
  note right of expired
Expired after the 5-minute sign-in
window elapsed.
  end note
  [*] --> pending : START (client) / start
  pending --> approved : APPROVE(userId, sealed) (user) [notExpired] / approve
  pending --> pending : FAIL_ATTEMPT (user) [1. notExpired, attemptsRemain] / recordFailedAttempt
  pending --> locked : FAIL_ATTEMPT (user) [2. notExpired]
  pending --> cancelled : CANCEL (client) [notExpired]
  pending --> expired : EXPIRE after 5 minutes
  approved --> collected : COLLECT (client) [notExpired]
  approved --> cancelled : CANCEL (client) [notExpired]
  approved --> expired : EXPIRE at expiresAt
  collected --> [*]
  cancelled --> [*]
  locked --> [*]
  expired --> [*]
```

How a row is born:

- `START (client)` → `pending`. A desktop or CLI client opens a new sign-in request with a temporary public key.

From `pending`:

- The clock sends `EXPIRE` after 5 minutes. Expires an unapproved desktop sign-in request after 5 minutes.
- `APPROVE(userId, sealed) (user)` [notExpired] → `approved`. The signed-in browser verifies the code and seals a fresh session for the desktop client.
- `FAIL_ATTEMPT (user)` [1. notExpired, attemptsRemain] stays put. Counts an incorrect code attempt while keeping the original expiration deadline.
- `FAIL_ATTEMPT (user)` [2. notExpired] → `locked`. Locks the request after five incorrect approval code attempts.
- `CANCEL (client)` [notExpired] → `cancelled`. The requesting desktop client cancels the pending sign-in request.
- `EXPIRE after 5 minutes` → `expired`. Marks the pending request expired once its 5-minute window elapses.

From `approved`:

- The clock sends `EXPIRE` at expiresAt. Expires an uncollected approved session once the original 5-minute window elapses.
- `COLLECT (client)` [notExpired] → `collected`. The desktop client proves possession of its secret and collects the encrypted session once.
- `CANCEL (client)` [notExpired] → `cancelled`. The desktop client discards the approved session without collecting it.
- `EXPIRE at expiresAt` → `expired`. Erases an approved session that was never collected before the deadline.

## preview

A branch or pull request preview environment, moving between pending and published as its latest web deployment finishes until archived.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  note right of pending
Preview exists and is waiting for a
successful web deployment.
  end note
  state "published" as published
  published : publishedAt
  note right of published
Preview has a live published web build.
  end note
  state "archived" as archived
  archived : archivedAt
  note right of archived
Archived preview environment; later
deployment updates are ignored.
  end note
  [*] --> pending : CREATE (server)
  pending --> published : WEB_PUBLISHED from deployment / publish
  pending --> published : SYNC_PUBLISHED (server) / publish
  pending --> pending : WEB_PENDING from deployment
  pending --> pending : SYNC_PENDING (server)
  pending --> archived : ARCHIVE (server) / archive
  published --> published : WEB_PUBLISHED from deployment / publish
  published --> published : SYNC_PUBLISHED (server) / publish
  published --> pending : WEB_PENDING from deployment
  published --> pending : SYNC_PENDING (server)
  published --> archived : ARCHIVE (server) / archive
  archived --> [*]
```

How a row is born:

- `CREATE (server)` → `pending`. Registers a preview environment waiting for its first successful web build.

From `pending`:

- `WEB_PUBLISHED from deployment` → `published`. Marks the preview live when its latest web deployment succeeds.
- `SYNC_PUBLISHED (server)` → `published`. Marks the preview live when its latest web deployment succeeds.
- `WEB_PENDING from deployment` stays put. Keeps the preview pending when a newer web deployment run starts or fails.
- `SYNC_PENDING (server)` stays put. Keeps the preview pending when a newer web deployment run starts or fails.
- `ARCHIVE (server)` → `archived`. Archives the preview environment permanently.

From `published`:

- `WEB_PUBLISHED from deployment` stays put. Refreshes the publish timestamp when a subsequent latest web deployment succeeds.
- `SYNC_PUBLISHED (server)` stays put. Refreshes the publish timestamp when a subsequent latest web deployment succeeds.
- `WEB_PENDING from deployment` → `pending`. Moves the preview back to pending when a newer web deployment run starts or fails.
- `SYNC_PENDING (server)` → `pending`. Moves the preview back to pending when a newer web deployment run starts or fails.
- `ARCHIVE (server)` → `archived`. Archives the published preview environment permanently.

## deployment

A platform build or OTA deployment for a commit, tracking GitHub Actions run/job webhooks, native artifact uploads, and build timeouts.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  pending : runId, runCreatedAt, updatedAt, staleAt
  note right of pending
Queued for a GitHub Actions runner;
auto-fails if no webhook arrives before
staleAt.
  end note
  state "building" as building
  building : runId, runCreatedAt, updatedAt, artifacts, staleAt
  note right of building
Actively running in GitHub Actions;
native builds may attach upload
artifacts before completion.
  end note
  state "success" as success
  success : runId, runCreatedAt, updatedAt, artifacts, url?
  note right of success
Deployment succeeded and is ready for
users.
  end note
  state "error" as error
  error : runId, runCreatedAt, updatedAt, errorMessage
  note right of error
CI job failed with a captured error
message.
  end note
  state "failed" as failed
  failed : runId, runCreatedAt, updatedAt, errorMessage
  note right of failed
Deployment timed out waiting for CI;
still accepts a late result or a newer
run.
  end note
  state "skipped" as skipped
  skipped : runId, runCreatedAt, updatedAt
  note right of skipped
Skipped or cancelled in CI; accepts a
late terminal result or a newer job.
  end note
  [*] --> pending : START_PENDING(runId, runCreatedAt, updatedAt) (server) / enterPending
  [*] --> skipped : START_SKIPPED(runId, runCreatedAt, updatedAt) (server) / enterSkipped
  [*] --> building : START_BUILDING(runId, runCreatedAt, createdAt, updatedAt) (server) / enterBuilding
  [*] --> success : START_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server) / enterSuccess
  [*] --> error : START_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server) / enterError
  [*] --> skipped : START_JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server) / enterSkipped
  pending --> skipped : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [1. isNewerRun, isNewerRunSkipped] / enterSkipped, sends WEB_PENDING to preview (ignore)
  pending --> pending : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [2. isNewerRun] / enterPending, sends WEB_PENDING to preview (ignore)
  pending --> building : JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server) [isFreshOrNewerJob] / enterBuilding, sends WEB_PENDING to preview (ignore)
  pending --> success : JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server) [isFreshOrNewerJob] / enterSuccess, sends WEB_PUBLISHED to preview (ignore)
  pending --> error : JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewerJob] / enterError, sends WEB_PENDING to preview (ignore)
  pending --> skipped : JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server) [isFreshOrNewerJob] / enterSkipped, sends WEB_PENDING to preview (ignore)
  pending --> skipped : FINISH_RUN(runId, updatedAt) (server) [matchesRunForFinish] / skipOnRunFinish, sends WEB_PENDING to preview (ignore)
  pending --> failed : TIMEOUT at staleAt / timeoutPending, sends WEB_PENDING to preview (ignore)
  building --> building : REGISTER_ARTIFACTS(runId, artifacts) (githubActions) [matchesActiveRun, noArtifactsYet] / registerArtifacts
  building --> skipped : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [1. isNewerRun, isNewerRunSkipped] / enterSkipped, sends WEB_PENDING to preview (ignore)
  building --> pending : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [2. isNewerRun] / enterPending, sends WEB_PENDING to preview (ignore)
  building --> building : JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server) [isNewerJobOnly] / enterBuilding, sends WEB_PENDING to preview (ignore)
  building --> success : JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server) [isFreshOrNewerJob] / succeedFromBuilding, sends WEB_PUBLISHED to preview (ignore)
  building --> error : JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewerJob] / enterError, sends WEB_PENDING to preview (ignore)
  building --> skipped : JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server) [isFreshOrNewerJob] / enterSkipped, sends WEB_PENDING to preview (ignore)
  building --> failed : TIMEOUT at staleAt / timeoutBuilding, sends WEB_PENDING to preview (ignore)
  success --> skipped : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [1. isNewerRun, isNewerRunSkipped] / enterSkipped, sends WEB_PENDING to preview (ignore)
  success --> pending : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [2. isNewerRun] / enterPending, sends WEB_PENDING to preview (ignore)
  success --> building : JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server) [isNewerJobOnly] / enterBuilding, sends WEB_PENDING to preview (ignore)
  success --> success : JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server) [isNewerJobOnly] / enterSuccess, sends WEB_PUBLISHED to preview (ignore)
  success --> error : JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server) [isNewerJobOnly] / enterError, sends WEB_PENDING to preview (ignore)
  success --> skipped : JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server) [isNewerJobOnly] / enterSkipped, sends WEB_PENDING to preview (ignore)
  error --> skipped : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [1. isNewerRun, isNewerRunSkipped] / enterSkipped, sends WEB_PENDING to preview (ignore)
  error --> pending : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [2. isNewerRun] / enterPending, sends WEB_PENDING to preview (ignore)
  error --> building : JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server) [isNewerJobOnly] / enterBuilding, sends WEB_PENDING to preview (ignore)
  error --> success : JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server) [isNewerJobOnly] / enterSuccess, sends WEB_PUBLISHED to preview (ignore)
  error --> error : JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server) [isNewerJobOnly] / enterError, sends WEB_PENDING to preview (ignore)
  error --> skipped : JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server) [isNewerJobOnly] / enterSkipped, sends WEB_PENDING to preview (ignore)
  failed --> skipped : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [1. isNewerRun, isNewerRunSkipped] / enterSkipped, sends WEB_PENDING to preview (ignore)
  failed --> pending : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [2. isNewerRun] / enterPending, sends WEB_PENDING to preview (ignore)
  failed --> building : JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server) [isLateOrNewerJob] / enterBuilding, sends WEB_PENDING to preview (ignore)
  failed --> success : JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server) [isLateOrNewerJob] / enterSuccess, sends WEB_PUBLISHED to preview (ignore)
  failed --> error : JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server) [isLateOrNewerJob] / enterError, sends WEB_PENDING to preview (ignore)
  failed --> skipped : JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server) [isLateOrNewerJob] / enterSkipped, sends WEB_PENDING to preview (ignore)
  failed --> skipped : FINISH_RUN(runId, updatedAt) (server) [matchesRunForFinish] / skipOnRunFinish, sends WEB_PENDING to preview (ignore)
  skipped --> skipped : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [1. isNewerRun, isNewerRunSkipped] / enterSkipped, sends WEB_PENDING to preview (ignore)
  skipped --> pending : RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server) [2. isNewerRun] / enterPending, sends WEB_PENDING to preview (ignore)
  skipped --> building : JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server) [isNewerJobOnly] / enterBuilding, sends WEB_PENDING to preview (ignore)
  skipped --> success : JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server) [isLateOrNewerJob] / enterSuccess, sends WEB_PUBLISHED to preview (ignore)
  skipped --> error : JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server) [isLateOrNewerJob] / enterError, sends WEB_PENDING to preview (ignore)
```

How a row is born:

- `START_PENDING(runId, runCreatedAt, updatedAt) (server)` → `pending`. Creates a pending deployment when a new GitHub Actions workflow run starts.
- `START_SKIPPED(runId, runCreatedAt, updatedAt) (server)` → `skipped`. Creates an already-skipped deployment when a completed workflow run arrives first.
- `START_BUILDING(runId, runCreatedAt, createdAt, updatedAt) (server)` → `building`. Creates a building deployment when an OTA or platform job starts.
- `START_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server)` → `success`. Creates a succeeded deployment when a completed success job arrives first.
- `START_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server)` → `error`. Creates an errored deployment when a failed job arrives first.
- `START_JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server)` → `skipped`. Creates a skipped deployment when a skipped job arrives first.

From `pending`:

- The clock sends `TIMEOUT` at staleAt. Fails a pending deployment if GitHub Actions never reports progress within 2 hours.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [1. isNewerRun, isNewerRunSkipped] → `skipped`. Supersedes the deployment with a newer already-completed workflow run.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [2. isNewerRun] stays put. Resets the deployment to pending for a newer workflow run.
- `JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server)` [isFreshOrNewerJob] → `building`. Moves into building when its CI job starts.
- `JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server)` [isFreshOrNewerJob] → `success`. Completes directly when the CI job succeeds.
- `JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewerJob] → `error`. Records a CI job error directly from pending.
- `JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server)` [isFreshOrNewerJob] → `skipped`. Marks skipped when the CI job is skipped or cancelled.
- `FINISH_RUN(runId, updatedAt) (server)` [matchesRunForFinish] → `skipped`. Marks remaining pending platform deployments skipped when the workflow run finishes.
- `TIMEOUT at staleAt` → `failed`. Fails after waiting 2 hours with no CI update.

From `building`:

- The clock sends `TIMEOUT` at staleAt. Fails a building deployment if CI never reports completion within 2 hours.
- `REGISTER_ARTIFACTS(runId, artifacts) (githubActions)` [matchesActiveRun, noArtifactsYet] stays put. Attaches signed Backblaze B2 download metadata for native build artifacts.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [1. isNewerRun, isNewerRunSkipped] → `skipped`. Supersedes the deployment with a newer already-completed workflow run.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [2. isNewerRun] → `pending`. Resets the deployment to pending for a newer workflow run.
- `JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server)` [isNewerJobOnly] stays put. Resets artifacts and deadline when a re-run job starts.
- `JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server)` [isFreshOrNewerJob] → `success`. Publishes the build with its uploaded artifacts and live URL.
- `JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewerJob] → `error`. Records the failed step and drops incomplete artifacts.
- `JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server)` [isFreshOrNewerJob] → `skipped`. Marks an interrupted build skipped and drops incomplete artifacts.
- `TIMEOUT at staleAt` → `failed`. Fails a build stuck in progress for over 2 hours.

From `success`:

- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [1. isNewerRun, isNewerRunSkipped] → `skipped`. Supersedes the deployment with a newer already-completed workflow run.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [2. isNewerRun] → `pending`. Resets the deployment to pending for a newer workflow run.
- `JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server)` [isNewerJobOnly] → `building`. Re-enters building for a newer CI job.
- `JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server)` [isNewerJobOnly] stays put. Updates the deployment when a newer CI job succeeds.
- `JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server)` [isNewerJobOnly] → `error`. Records an error from a newer CI job.
- `JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server)` [isNewerJobOnly] → `skipped`. Marks skipped for a newer CI job.

From `error`:

- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [1. isNewerRun, isNewerRunSkipped] → `skipped`. Supersedes the deployment with a newer already-completed workflow run.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [2. isNewerRun] → `pending`. Resets the deployment to pending for a newer workflow run.
- `JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server)` [isNewerJobOnly] → `building`. Moves into building when a re-run job starts.
- `JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server)` [isNewerJobOnly] → `success`. Recovers to success when a re-run job succeeds.
- `JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server)` [isNewerJobOnly] stays put. Updates the error when a re-run job fails again.
- `JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server)` [isNewerJobOnly] → `skipped`. Marks skipped when a re-run job is skipped.

From `failed`:

- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [1. isNewerRun, isNewerRunSkipped] → `skipped`. Supersedes the deployment with a newer already-completed workflow run.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [2. isNewerRun] → `pending`. Resets the deployment to pending for a newer workflow run.
- `JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server)` [isLateOrNewerJob] → `building`. Resumes building if a delayed or newer job starts.
- `JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server)` [isLateOrNewerJob] → `success`. Recovers to success if a long-running CI job finishes after timeout.
- `JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server)` [isLateOrNewerJob] → `error`. Records the real CI error if a job fails after timeout.
- `JOB_SKIPPED(runId, runCreatedAt, createdAt, updatedAt) (server)` [isLateOrNewerJob] → `skipped`. Marks skipped if CI reports it skipped after timeout.
- `FINISH_RUN(runId, updatedAt) (server)` [matchesRunForFinish] → `skipped`. Marks remaining pending platform deployments skipped when the workflow run finishes.

From `skipped`:

- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [1. isNewerRun, isNewerRunSkipped] stays put. Supersedes the deployment with a newer already-completed workflow run.
- `RESTART_RUN(runId, runCreatedAt, updatedAt, skipped) (server)` [2. isNewerRun] → `pending`. Resets the deployment to pending for a newer workflow run.
- `JOB_PROGRESS(runId, runCreatedAt, createdAt, updatedAt) (server)` [isNewerJobOnly] → `building`. Moves into building when a newer CI job runs.
- `JOB_SUCCEEDED(runId, runCreatedAt, createdAt, updatedAt, url?) (server)` [isLateOrNewerJob] → `success`. Accepts a late success result or a newer successful job.
- `JOB_ERRORED(runId, runCreatedAt, createdAt, updatedAt, errorMessage) (server)` [isLateOrNewerJob] → `error`. Accepts a late error result or a newer failed job.

## appDomain

A custom domain attached to a Disposabl app, progressing from DNS setup through Convex or Free Disposabl Edge verification to active HTTPS routing.

```mermaid
stateDiagram-v2
  direction LR
  state "pending_dns" as pending_dns
  pending_dns : dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, lastCheckedAt, nextCheckAt, checkoutUrl?
  note right of pending_dns
Domain is connected to the app and
waiting for DNS records, ownership
verification, or Convex custom domain
validation.
  end note
  state "active" as active
  active : dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, verifiedAt, lastCheckedAt, convexVerifiedAt?
  note right of active
Domain DNS and ownership checks passed
and HTTPS traffic is actively routed to
the app.
  end note
  state "error" as error
  error : errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, failedAt, lastCheckedAt, checkoutUrl?
  note right of error
Domain setup encountered a recoverable
error and can be retried or refreshed.
  end note
  [*] --> pending_dns : START_CONNECT(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server) / enterPendingDns
  pending_dns --> pending_dns : MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server) / enterPendingDns
  pending_dns --> active : MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?) (server) / enterActive
  pending_dns --> error : MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, checkoutUrl?) (server) / enterError
  pending_dns --> pending_dns : SET_PRIMARY(isPrimary) (server) / setPrimaryPending
  active --> active : MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?) (server) / refreshActive
  active --> pending_dns : MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server) / enterPendingDns
  active --> error : MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, checkoutUrl?) (server) / enterError
  active --> active : SET_PRIMARY(isPrimary) (server) / setPrimaryActive
  error --> pending_dns : MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server) / enterPendingDns
  error --> active : MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?) (server) / enterActive
  error --> error : MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, checkoutUrl?) (server) / enterError
  error --> error : SET_PRIMARY(isPrimary) (server) / setPrimaryError
```

How a row is born:

- `START_CONNECT(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server)` → `pending_dns`. Connects a custom domain and records the DNS entries required for verification.

From `pending_dns`:

- `MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server)` stays put. Refreshes DNS verification diagnostics while remaining in pending DNS verification.
- `MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?) (server)` → `active`. Marks the custom domain verified and actively routing traffic over HTTPS.
- `MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, checkoutUrl?) (server)` → `error`. Records a recoverable Convex or DNS verification error.
- `SET_PRIMARY(isPrimary) (server)` stays put. Updates whether this pending domain is marked as primary.

From `active`:

- `MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?) (server)` stays put. Refreshes verification timestamps, routing mode, and Convex custom domain sync details on an active domain.
- `MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server)` → `pending_dns`. Updates DNS verification diagnostics while waiting for records and SSL to finish propagating.
- `MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, checkoutUrl?) (server)` → `error`. Records a recoverable Convex or DNS verification error.
- `SET_PRIMARY(isPrimary) (server)` stays put. Updates whether this active domain is marked as primary.

From `error`:

- `MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, checkoutUrl?) (server)` → `pending_dns`. Updates DNS verification diagnostics while waiting for records and SSL to finish propagating.
- `MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?) (server)` → `active`. Marks the custom domain verified and actively routing traffic over HTTPS.
- `MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, checkoutUrl?) (server)` stays put. Updates the error message and DNS diagnostics while remaining in the error state.
- `SET_PRIMARY(isPrimary) (server)` stays put. Updates whether this errored domain is marked as primary.

## v2ConnectionFlow

Short-lived v2 GitHub or Convex OAuth handshake from link generation through one-time claim and persistence.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  pending : stateHash, expiresAt
  note right of pending
Awaiting the one-time OAuth callback
with the matching state hash.
  end note
  state "claimed" as claimed
  claimed : claimedAt, expiresAt
  note right of claimed
Callback claimed the state hash and is
exchanging the authorization code.
  end note
  state "completed" as completed
  completed : completedAt
  note right of completed
Verified credentials were saved to
v2Connections.
  end note
  state "superseded" as superseded
  note right of superseded
Replaced by a newer flow or explicit
disconnect.
  end note
  state "expired" as expired
  note right of expired
Expired after the 10-minute connection
window elapsed.
  end note
  [*] --> pending : START(stateHash) (server) / start
  pending --> claimed : CLAIM (server) [notExpired] / claim
  pending --> superseded : SUPERSEDE (server)
  pending --> expired : EXPIRE after 10 minutes
  claimed --> completed : COMPLETE(connection) (server) [notExpired, providerMatches] / complete, starts job resumePausedApps
  claimed --> superseded : SUPERSEDE (server)
  claimed --> expired : EXPIRE at expiresAt
  completed --> [*]
  superseded --> [*]
  expired --> [*]
```

How a row is born:

- `START(stateHash) (server)` → `pending`. Creates a private v2 OAuth link valid for 10 minutes.

From `pending`:

- The clock sends `EXPIRE` after 10 minutes. Expires an unused link after 10 minutes.
- `CLAIM (server)` [notExpired] → `claimed`. Consumes the one-time state hash on callback.
- `SUPERSEDE (server)` → `superseded`. Invalidates an older pending link on restart or disconnect.
- `EXPIRE after 10 minutes` → `expired`. Marks the pending link expired after 10 minutes.

From `claimed`:

- The clock sends `EXPIRE` at expiresAt. Expires a claimed flow if exchange misses the deadline.
- `COMPLETE(connection) (server)` [notExpired, providerMatches] → `completed`. Saves verified credentials on v2Connections and auto-resumes paused v2 app creations.
- `SUPERSEDE (server)` → `superseded`. Invalidates an in-flight claimed flow on restart or disconnect.
- `EXPIRE at expiresAt` → `expired`. Marks a claimed flow expired if persistence missed the deadline.

## v2App

Resumable v2 app creation lifecycle: provisions GitHub, Convex, and write-ahead keys/secrets without ever recreating completed resources.

```mermaid
stateDiagram-v2
  direction LR
  state "creating_github" as creating_github
  creating_github : slug, slugAttempt, githubOwner, githubInstallationId, convexTeamId, retryCount, opSeq, deadlineAt
  note right of creating_github
Slug is reserved; verifying GitHub and
Convex access and creating the private
GitHub repository.
  end note
  state "creating_convex" as creating_convex
  creating_convex : slug, github, convexTeamId, convexAttemptedAt?, convexPendingProjectId?, retryCount, opSeq, deadlineAt
  note right of creating_convex
GitHub repository is saved permanently;
creating the Convex production project.
  end note
  state "syncing_secrets" as syncing_secrets
  syncing_secrets : slug, github, convex, retryCount, opSeq, deadlineAt
  note right of syncing_secrets
GitHub repository and Convex project are
saved; minting deploy keys, generating
OTA/Android keys write-ahead, and
syncing all secrets.
  end note
  state "retry_wait" as retry_wait
  retry_wait : slug, slugAttempt, githubOwner, githubInstallationId, convexTeamId, resumeStage, github?, convex?, convexAttemptedAt?, convexPendingProjectId?, retryCount, opSeq, errorCode, errorMessage, nextRetryAt
  note right of retry_wait
Waiting on an automatic exponential
backoff timer before resuming the exact
failed provisioning step.
  end note
  state "needs_attention" as needs_attention
  needs_attention : slug, slugAttempt, githubOwner, githubInstallationId, convexTeamId, resumeStage, github?, convex?, convexAttemptedAt?, convexPendingProjectId?, opSeq, errorCode, errorMessage, pausedAt
  note right of needs_attention
Paused on an actionable provider error
(e.g. revoked OAuth, permissions, or
Convex 40-project limit) with its
checkpoint preserved for resume.
  end note
  state "ready" as ready
  ready : slug, github, convex, readyAt
  note right of ready
App is fully provisioned with its GitHub
repository, Convex project, and synced
secrets.
  end note
  state "deleting" as deleting
  deleting : slug, githubOwner, githubDeleted, github?, convexProjectId?, convexTeamId?, deleteSeq, restore?, deletingAt
  note right of deleting
App deletion is in progress; holds the
deletion lock, restores pre-delete
checkpoints on pre-delete rejection, and
checkpoints confirmed GitHub deletion
before Convex cleanup.
  end note
  [*] --> creating_github : START(slug, githubOwner, githubInstallationId, convexTeamId) (server) / start, starts job enqueueStep
  creating_github --> creating_github : GITHUB_SLUG_TAKEN(opSeq, nextSlug, nextAttempt) (server) [matchesOp] / bumpSlug, starts job enqueueStep
  creating_github --> creating_convex : GITHUB_CREATED(opSeq, repositoryId) (server) [matchesOp] / enterConvex, starts job enqueueStep
  creating_github --> retry_wait : STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server) [1. matchesOp, canAutoRetry] / enterRetryWait
  creating_github --> needs_attention : STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server) [2. matchesOp] / enterNeedsAttention
  creating_github --> retry_wait : TIMEOUT at deadlineAt [1. hasRetriesLeft] / timeoutToRetryWait
  creating_github --> needs_attention : TIMEOUT at deadlineAt [else] / timeoutToNeedsAttention
  creating_convex --> creating_convex : MARK_CONVEX_PROGRESS(opSeq, attemptedAt?, pendingProjectId?, clearPendingProject?) (server) [matchesOp] / markConvexProgress
  creating_convex --> syncing_secrets : CONVEX_CREATED(opSeq, convex) (server) [matchesOp] / enterSecrets, starts job enqueueStep
  creating_convex --> retry_wait : STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server) [1. matchesOp, canAutoRetry] / enterRetryWait
  creating_convex --> needs_attention : STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server) [2. matchesOp] / enterNeedsAttention
  creating_convex --> retry_wait : TIMEOUT at deadlineAt [1. hasRetriesLeft] / timeoutToRetryWait
  creating_convex --> needs_attention : TIMEOUT at deadlineAt [else] / timeoutToNeedsAttention
  syncing_secrets --> ready : SECRETS_SYNCED(opSeq) (server) [matchesOp] / enterReady
  syncing_secrets --> retry_wait : STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server) [1. matchesOp, canAutoRetry] / enterRetryWait
  syncing_secrets --> needs_attention : STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server) [2. matchesOp] / enterNeedsAttention
  syncing_secrets --> retry_wait : TIMEOUT at deadlineAt [1. hasRetriesLeft] / timeoutToRetryWait
  syncing_secrets --> needs_attention : TIMEOUT at deadlineAt [else] / timeoutToNeedsAttention
  retry_wait --> creating_github : AUTO_RETRY at nextRetryAt [1. resumeGithub] / resumeGithub, starts job enqueueStep
  retry_wait --> creating_convex : AUTO_RETRY at nextRetryAt [2. resumeConvex] / resumeConvex, starts job enqueueStep
  retry_wait --> syncing_secrets : AUTO_RETRY at nextRetryAt [3. resumeSecrets] / resumeSecrets, starts job enqueueStep
  retry_wait --> needs_attention : AUTO_RETRY at nextRetryAt [else] / fallbackToNeedsAttention
  retry_wait --> creating_github : RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server) [1. resumeGithub] / resumeGithub, starts job enqueueStep
  retry_wait --> creating_convex : RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server) [2. resumeConvex] / resumeConvex, starts job enqueueStep
  retry_wait --> syncing_secrets : RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server) [3. resumeSecrets] / resumeSecrets, starts job enqueueStep
  retry_wait --> deleting : START_DELETE (server) / enterDeleting
  needs_attention --> creating_github : RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server) [1. resumeGithub] / resumeGithub, starts job enqueueStep
  needs_attention --> creating_convex : RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server) [2. resumeConvex] / resumeConvex, starts job enqueueStep
  needs_attention --> syncing_secrets : RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server) [3. resumeSecrets] / resumeSecrets, starts job enqueueStep
  needs_attention --> deleting : START_DELETE (server) / enterDeleting
  ready --> deleting : START_DELETE (server) / enterDeleting
  deleting --> deleting : CLAIM_DELETE (server) / claimDelete
  deleting --> deleting : COMMIT_DELETE(deleteSeq) (server) [matchesDeleteSeq] / commitDelete
  deleting --> deleting : MARK_GITHUB_DELETED (server) / markGithubDeleted
  deleting --> ready : ABORT_DELETE(deleteSeq) (server) [1. matchesDeleteSeq, restoreReady] / restoreReady
  deleting --> retry_wait : ABORT_DELETE(deleteSeq) (server) [2. matchesDeleteSeq, restoreRetryWait] / restoreRetryWait
  deleting --> needs_attention : ABORT_DELETE(deleteSeq) (server) [3. matchesDeleteSeq, restoreNeedsAttention] / restoreNeedsAttention
```

How a row is born:

- `START(slug, githubOwner, githubInstallationId, convexTeamId) (server)` → `creating_github`. Reserves a unique slug and starts GitHub repository provisioning.

From `creating_github`:

- The clock sends `TIMEOUT` at deadlineAt. Moves stalled GitHub provisioning into retry_wait or needs_attention after 2 minutes.
- `GITHUB_SLUG_TAKEN(opSeq, nextSlug, nextAttempt) (server)` [matchesOp] stays put. Allocates the next available slug when GitHub reports the repo name already exists.
- `GITHUB_CREATED(opSeq, repositoryId) (server)` [matchesOp] → `creating_convex`. Persists the created GitHub repository and advances to Convex project provisioning.
- `STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server)` [1. matchesOp, canAutoRetry] → `retry_wait`. Schedules an automatic backoff retry after a transient failure during GitHub repository creation.
- `STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server)` [2. matchesOp] → `needs_attention`. Pauses with checkpoint intact when GitHub repository creation hits an actionable error or exhausts retries.
- `TIMEOUT at deadlineAt` [1. hasRetriesLeft] → `retry_wait`. Schedules an automatic backoff retry after GitHub repository creation timed out.
- `TIMEOUT at deadlineAt` [else] → `needs_attention`. Pauses provisioning after GitHub repository creation timed out and exhausted auto-retries.

From `creating_convex`:

- The clock sends `TIMEOUT` at deadlineAt. Moves stalled Convex provisioning into retry_wait or needs_attention after 2 minutes.
- `MARK_CONVEX_PROGRESS(opSeq, attemptedAt?, pendingProjectId?, clearPendingProject?) (server)` [matchesOp] stays put. Records the Convex create attempt timestamp or pending project ID for exact retry recovery.
- `CONVEX_CREATED(opSeq, convex) (server)` [matchesOp] → `syncing_secrets`. Persists the created Convex project and advances to key generation and secret sync.
- `STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server)` [1. matchesOp, canAutoRetry] → `retry_wait`. Schedules an automatic backoff retry after a transient failure during Convex project creation.
- `STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server)` [2. matchesOp] → `needs_attention`. Pauses with checkpoint intact when Convex project creation hits an actionable error or exhausts retries.
- `TIMEOUT at deadlineAt` [1. hasRetriesLeft] → `retry_wait`. Schedules an automatic backoff retry after Convex project creation timed out.
- `TIMEOUT at deadlineAt` [else] → `needs_attention`. Pauses provisioning after Convex project creation timed out and exhausted auto-retries.

From `syncing_secrets`:

- The clock sends `TIMEOUT` at deadlineAt. Moves stalled secret sync into retry_wait or needs_attention after 2 minutes.
- `SECRETS_SYNCED(opSeq) (server)` [matchesOp] → `ready`. Marks the app ready once all deploy keys, signing keys, and connection secrets are synced.
- `STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server)` [1. matchesOp, canAutoRetry] → `retry_wait`. Schedules an automatic backoff retry after a transient failure during key generation and secret sync.
- `STEP_FAILED(opSeq, retryable, errorCode, errorMessage) (server)` [2. matchesOp] → `needs_attention`. Pauses with checkpoint intact when key generation and secret sync hits an actionable error or exhausts retries.
- `TIMEOUT at deadlineAt` [1. hasRetriesLeft] → `retry_wait`. Schedules an automatic backoff retry after key generation and secret sync timed out.
- `TIMEOUT at deadlineAt` [else] → `needs_attention`. Pauses provisioning after key generation and secret sync timed out and exhausted auto-retries.

From `retry_wait`:

- The clock sends `AUTO_RETRY` at nextRetryAt. Automatically resumes provisioning from the saved checkpoint when the backoff window elapses.
- `AUTO_RETRY at nextRetryAt` [1. resumeGithub] → `creating_github`. Automatically resumes from GitHub repository provisioning.
- `AUTO_RETRY at nextRetryAt` [2. resumeConvex] → `creating_convex`. Automatically resumes from Convex project provisioning using the saved GitHub repo.
- `AUTO_RETRY at nextRetryAt` [3. resumeSecrets] → `syncing_secrets`. Automatically resumes from key generation and secret sync using saved resources.
- `AUTO_RETRY at nextRetryAt` [else] → `needs_attention`. Falls back to needs_attention if the saved checkpoint cannot be resumed automatically.
- `RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server)` [1. resumeGithub] → `creating_github`. Resumes immediately from GitHub repository provisioning.
- `RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server)` [2. resumeConvex] → `creating_convex`. Resumes immediately from Convex project provisioning using the saved GitHub repo.
- `RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server)` [3. resumeSecrets] → `syncing_secrets`. Resumes immediately from key generation and secret sync using saved resources.
- `START_DELETE (server)` → `deleting`. Starts resumable deletion and freezes automatic retry timers.

From `needs_attention`:

- `RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server)` [1. resumeGithub] → `creating_github`. Resumes from GitHub repository provisioning.
- `RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server)` [2. resumeConvex] → `creating_convex`. Resumes from Convex project provisioning using the saved GitHub repo.
- `RETRY(githubOwner?, githubInstallationId?, convexTeamId?) (server)` [3. resumeSecrets] → `syncing_secrets`. Resumes from key generation and secret sync using saved resources.
- `START_DELETE (server)` → `deleting`. Starts resumable deletion of a paused app.

From `ready`:

- `START_DELETE (server)` → `deleting`. Starts resumable deletion of a ready app.

From `deleting`:

- `CLAIM_DELETE (server)` stays put. Claims an in-progress deletion for retry with a fresh sequence token and clears rollback state.
- `COMMIT_DELETE(deleteSeq) (server)` [matchesDeleteSeq] stays put. Marks deletion irreversible immediately before issuing a remote provider delete.
- `MARK_GITHUB_DELETED (server)` stays put. Records confirmed GitHub repository deletion so retries skip GitHub and finish Convex and local cleanup.
- `ABORT_DELETE(deleteSeq) (server)` [1. matchesDeleteSeq, restoreReady] → `ready`. Restores ready state when deletion fails before any remote delete is sent.
- `ABORT_DELETE(deleteSeq) (server)` [2. matchesDeleteSeq, restoreRetryWait] → `retry_wait`. Restores retry_wait checkpoint when deletion fails before any remote delete is sent.
- `ABORT_DELETE(deleteSeq) (server)` [3. matchesDeleteSeq, restoreNeedsAttention] → `needs_attention`. Restores needs_attention checkpoint when deletion fails before any remote delete is sent.

## v2Preview

A branch or pull request preview environment for a v2 app, auto-archiving after 14 days of inactivity with one-step Convex resume.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  note right of pending
Preview is registered and waiting for
its first successful web deployment.
  end note
  state "published" as published
  published : siteUrl, publishedAt, archiveAt
  note right of published
Preview has a live web deployment;
automatically archives after 14 days
without a new web publish.
  end note
  state "archiving" as archiving
  archiving : siteUrl, archivedAt, pauseAttempts, pauseRetryAt
  note right of archiving
Preview is archived and pausing its
remote Convex preview deployment with
automatic backoff retries on transient
provider errors.
  end note
  state "archived" as archived
  archived : siteUrl, archivedAt
  note right of archived
Archived preview older than 14 days with
its Convex preview deployment paused;
can be resumed via Convex unpause or
republished by a new commit.
  end note
  [*] --> pending : CREATE (server)
  pending --> published : PUBLISH(siteUrl) (server) / publish
  published --> published : PUBLISH(siteUrl) (server) / publish
  published --> archiving : ARCHIVE (server) / archive, starts job pauseRemote
  published --> archiving : ARCHIVE_DUE at archiveAt / archive, starts job pauseRemote
  archiving --> archived : PAUSE_SUCCEEDED(archivedAt) (server) [matchesArchival] / completeArchive
  archiving --> archiving : PAUSE_FAILED(archivedAt, attempt) (server) [1. matchesPauseAttempt, hasPauseRetriesLeft] / schedulePauseRetry
  archiving --> archived : PAUSE_FAILED(archivedAt, attempt) (server) [2. matchesPauseAttempt] / completeArchive
  archiving --> archiving : PAUSE_RETRY_DUE at pauseRetryAt [1. hasPauseRetriesLeft] / retryPause, starts job pauseRemote
  archiving --> archived : PAUSE_RETRY_DUE at pauseRetryAt [else] / completeArchive
  archiving --> published : RESUME (server) / resume
  archiving --> published : PUBLISH(siteUrl) (server) / publish
  archived --> published : RESUME (server) / resume
  archived --> published : PUBLISH(siteUrl) (server) / publish
```

How a row is born:

- `CREATE (server)` → `pending`. Registers a preview environment waiting for its first successful web build.

From `pending`:

- `PUBLISH(siteUrl) (server)` → `published`. Marks the preview published, records its live Convex site origin, and schedules 14-day archival.

From `published`:

- The clock sends `ARCHIVE_DUE` at archiveAt. Archives the preview and pauses its Convex deployment after 14 days.
- `PUBLISH(siteUrl) (server)` stays put. Refreshes the live site origin and resets the 14-day archival deadline when a newer web build succeeds.
- `ARCHIVE (server)` → `archiving`. Starts archiving the preview and pausing its Convex preview deployment.
- `ARCHIVE_DUE at archiveAt` → `archiving`. Automatically archives the preview and starts pausing its Convex preview deployment after 14 days.

From `archiving`:

- The clock sends `PAUSE_RETRY_DUE` at pauseRetryAt. Retries pausing the remote Convex preview deployment after a transient failure or watchdog timeout.
- `PAUSE_SUCCEEDED(archivedAt) (server)` [matchesArchival] → `archived`. Finalizes archival once Convex confirms the preview deployment is paused (or no longer present).
- `PAUSE_FAILED(archivedAt, attempt) (server)` [1. matchesPauseAttempt, hasPauseRetriesLeft] stays put. Schedules a backoff retry after a transient Convex pause failure.
- `PAUSE_FAILED(archivedAt, attempt) (server)` [2. matchesPauseAttempt] → `archived`. Stops retrying once the pause retry budget is exhausted.
- `PAUSE_RETRY_DUE at pauseRetryAt` [1. hasPauseRetriesLeft] stays put. Dispatches the next Convex pause attempt while this archival is still current.
- `PAUSE_RETRY_DUE at pauseRetryAt` [else] → `archived`. Stops retrying once the pause retry budget is exhausted.
- `RESUME (server)` → `published`. Restores the preview to published with a fresh 14-day window after unpausing Convex.
- `PUBLISH(siteUrl) (server)` → `published`. Republishes the preview when a new web build succeeds.

From `archived`:

- `RESUME (server)` → `published`. Restores the archived preview to published with a fresh 14-day window after unpausing Convex.
- `PUBLISH(siteUrl) (server)` → `published`. Republishes the archived preview when a new web build succeeds.

## v2Deployment

A platform build or OTA deployment for a v2 app commit, tracking GitHub Actions job webhooks, native artifact uploads, and build timeouts.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  pending : runId, updatedAt, staleAt
  note right of pending
Queued for a GitHub Actions runner;
auto-errors if no progress arrives
within 2 hours.
  end note
  state "building" as building
  building : runId, updatedAt, artifacts?, staleAt
  note right of building
Actively running in GitHub Actions;
native builds may attach Backblaze B2
upload artifacts before completion.
  end note
  state "success" as success
  success : runId, updatedAt, url?, artifacts?
  note right of success
Deployment succeeded and is ready for
users.
  end note
  state "error" as error
  error : runId, updatedAt, errorMessage
  note right of error
CI job failed or timed out; still
accepts a late result from the same run
or a newer re-run.
  end note
  state "skipped" as skipped
  skipped : runId, updatedAt
  note right of skipped
Skipped or cancelled in CI; accepts a
late terminal result or a newer job.
  end note
  [*] --> pending : START_PENDING(runId, updatedAt) (server) / enterPending
  [*] --> building : START_BUILDING(runId, updatedAt) (server) / enterBuilding
  [*] --> success : START_SUCCEEDED(runId, updatedAt, url?) (server) / enterSuccess
  [*] --> error : START_ERRORED(runId, updatedAt, errorMessage) (server) / enterError
  [*] --> skipped : START_SKIPPED(runId, updatedAt) (server) / enterSkipped
  pending --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterBuilding
  pending --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / enterSuccess
  pending --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewer] / enterError
  pending --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterSkipped
  pending --> error : TIMEOUT at staleAt / timeoutPending
  building --> building : REGISTER_ARTIFACTS(runId, artifacts) (githubActions) [matchesActiveRun, noArtifactsYet] / registerArtifacts
  building --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isNewerJob] / enterBuilding
  building --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / succeedFromBuilding
  building --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewer] / enterError
  building --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterSkipped
  building --> error : TIMEOUT at staleAt / timeoutBuilding
  success --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isNewerJob] / enterBuilding
  success --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isNewerJob] / enterSuccess
  success --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isNewerJob] / enterError
  success --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isNewerJob] / enterSkipped
  error --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterBuilding
  error --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / enterSuccess
  error --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewer] / enterError
  error --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterSkipped
  skipped --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isNewerJob] / enterBuilding
  skipped --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / enterSuccess
  skipped --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewer] / enterError
```

How a row is born:

- `START_PENDING(runId, updatedAt) (server)` → `pending`. Creates a pending deployment when a GitHub Actions job queues.
- `START_BUILDING(runId, updatedAt) (server)` → `building`. Creates a building deployment when an active CI job starts.
- `START_SUCCEEDED(runId, updatedAt, url?) (server)` → `success`. Creates a succeeded deployment when a completed success webhook arrives first.
- `START_ERRORED(runId, updatedAt, errorMessage) (server)` → `error`. Creates an errored deployment when a failed webhook arrives first.
- `START_SKIPPED(runId, updatedAt) (server)` → `skipped`. Creates a skipped deployment when a skipped webhook arrives first.

From `pending`:

- The clock sends `TIMEOUT` at staleAt. Marks a queued deployment errored if GitHub Actions never reports progress within 2 hours.
- `JOB_PROGRESS(runId, createdAt, updatedAt) (server)` [isFreshOrNewer] → `building`. Moves into building when its CI job starts.
- `JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server)` [isFreshOrNewer] → `success`. Completes directly when the CI job succeeds.
- `JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewer] → `error`. Records a CI job error directly from pending.
- `JOB_SKIPPED(runId, createdAt, updatedAt) (server)` [isFreshOrNewer] → `skipped`. Marks skipped when the CI job is skipped or cancelled.
- `TIMEOUT at staleAt` → `error`. Marks errored after waiting 2 hours with no CI update.

From `building`:

- The clock sends `TIMEOUT` at staleAt. Marks a building deployment errored if CI never reports completion within 2 hours.
- `REGISTER_ARTIFACTS(runId, artifacts) (githubActions)` [matchesActiveRun, noArtifactsYet] stays put. Attaches Backblaze B2 artifact metadata for native builds.
- `JOB_PROGRESS(runId, createdAt, updatedAt) (server)` [isNewerJob] stays put. Resets artifacts and deadline when a re-run job starts.
- `JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server)` [isFreshOrNewer] → `success`. Publishes the build with its uploaded artifacts or live web URL.
- `JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewer] → `error`. Records the failed step and drops incomplete artifacts.
- `JOB_SKIPPED(runId, createdAt, updatedAt) (server)` [isFreshOrNewer] → `skipped`. Marks an interrupted build skipped and drops incomplete artifacts.
- `TIMEOUT at staleAt` → `error`. Marks errored when a build is stuck in progress for over 2 hours.

From `success`:

- `JOB_PROGRESS(runId, createdAt, updatedAt) (server)` [isNewerJob] → `building`. Re-enters building for a re-run or newer CI job.
- `JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server)` [isNewerJob] stays put. Updates the deployment when a newer CI job succeeds.
- `JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server)` [isNewerJob] → `error`. Records an error from a newer CI job.
- `JOB_SKIPPED(runId, createdAt, updatedAt) (server)` [isNewerJob] → `skipped`. Marks skipped for a newer CI job.

From `error`:

- `JOB_PROGRESS(runId, createdAt, updatedAt) (server)` [isFreshOrNewer] → `building`. Moves into building when a delayed or re-run job starts.
- `JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server)` [isFreshOrNewer] → `success`. Recovers to success if a late completion or re-run succeeds.
- `JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewer] stays put. Updates the error message from a newer or late CI webhook.
- `JOB_SKIPPED(runId, createdAt, updatedAt) (server)` [isFreshOrNewer] → `skipped`. Marks skipped if CI reports skipped after timeout or re-run.

From `skipped`:

- `JOB_PROGRESS(runId, createdAt, updatedAt) (server)` [isNewerJob] → `building`. Moves into building when a newer CI job runs.
- `JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server)` [isFreshOrNewer] → `success`. Accepts a late success result or a newer successful job.
- `JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewer] → `error`. Accepts a late error result or a newer failed job.
