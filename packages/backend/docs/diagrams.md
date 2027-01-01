# State Machine Diagrams

Generated from `convex/machines.ts` by `bun run diagrams`. Do not edit by hand.

## Overview

```mermaid
flowchart LR
  desktopRequest["desktopRequest<br/>desktopRequests.state"]
  connectionFlow["connectionFlow<br/>connectionFlows.state"]
  app["app<br/>apps.state"]
  preview["preview<br/>previews.state"]
  deployment["deployment<br/>deployments.state"]
  domain["domain<br/>domains.state"]
  notificationProvider["notificationProvider<br/>notificationProviders.state"]
  publishStore["publishStore<br/>publishStores.state"]
  publishDraft["publishDraft<br/>publishDrafts.state"]
  publishSubmission["publishSubmission<br/>publishSubmissions.state"]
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

## connectionFlow

Short-lived GitHub, Convex, Cloudflare, Google Cloud, or PostHog OAuth handshake from link generation through one-time claim and persistence.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  pending : stateHash, codeVerifier?, expiresAt
  note right of pending
Awaiting the one-time OAuth callback
with the matching state hash.
  end note
  state "claimed" as claimed
  claimed : codeVerifier?, claimedAt, expiresAt
  note right of claimed
Callback claimed the state hash and is
exchanging the authorization code.
  end note
  state "completed" as completed
  completed : completedAt
  note right of completed
Verified credentials were saved to
connections.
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
  [*] --> pending : START(stateHash, codeVerifier?) (server) / start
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

- `START(stateHash, codeVerifier?) (server)` → `pending`. Creates a private OAuth link valid for 10 minutes.

From `pending`:

- The clock sends `EXPIRE` after 10 minutes. Expires an unused link after 10 minutes.
- `CLAIM (server)` [notExpired] → `claimed`. Consumes the one-time state hash on callback.
- `SUPERSEDE (server)` → `superseded`. Invalidates an older pending link on restart or disconnect.
- `EXPIRE after 10 minutes` → `expired`. Marks the pending link expired after 10 minutes.

From `claimed`:

- The clock sends `EXPIRE` at expiresAt. Expires a claimed flow if exchange misses the deadline.
- `COMPLETE(connection) (server)` [notExpired, providerMatches] → `completed`. Saves verified credentials on connections and auto-resumes paused app creations.
- `SUPERSEDE (server)` → `superseded`. Invalidates an in-flight claimed flow on restart or disconnect.
- `EXPIRE at expiresAt` → `expired`. Marks a claimed flow expired if persistence missed the deadline.

## app

Resumable app creation lifecycle: provisions GitHub, Convex, and write-ahead keys/secrets without ever recreating completed resources.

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

## preview

A branch or pull request preview environment for an app, auto-archiving after 14 days of inactivity with one-step Convex resume.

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
  pending --> archiving : ARCHIVE_STALE_PUBLISH(siteUrl) (server) / archiveStalePublish, starts job pauseRemote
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
  archiving --> archiving : ARCHIVE_STALE_PUBLISH(siteUrl) (server) [siteUrlChanged] / archiveStalePublish, starts job pauseRemote
  archived --> published : RESUME (server) / resume
  archived --> published : PUBLISH(siteUrl) (server) / publish
  archived --> archiving : ARCHIVE_STALE_PUBLISH(siteUrl) (server) [siteUrlChanged] / archiveStalePublish, starts job pauseRemote
```

How a row is born:

- `CREATE (server)` → `pending`. Registers a preview environment waiting for its first successful web build.

From `pending`:

- `PUBLISH(siteUrl) (server)` → `published`. Marks the preview published, records its live Convex site origin, and schedules 14-day archival.
- `ARCHIVE_STALE_PUBLISH(siteUrl) (server)` → `archiving`. Immediately archives and pauses a preview deployment from a build started before the PR closed or branch was deleted.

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
- `ARCHIVE_STALE_PUBLISH(siteUrl) (server)` [siteUrlChanged] stays put. Pauses a different Convex deployment URL if a stale pre-close build finished with a new origin.

From `archived`:

- `RESUME (server)` → `published`. Restores the archived preview to published with a fresh 14-day window after unpausing Convex.
- `PUBLISH(siteUrl) (server)` → `published`. Republishes the archived preview when a new web build succeeds.
- `ARCHIVE_STALE_PUBLISH(siteUrl) (server)` [siteUrlChanged] → `archiving`. Pauses a different Convex deployment URL if a stale pre-close build finished with a new origin.

## deployment

A platform build or OTA deployment for an app commit, tracking GitHub Actions job webhooks, native artifact uploads, and build timeouts.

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
  [*] --> success : START_SUCCEEDED(runId, updatedAt, url?) (server) / enterSuccess, starts job scheduleArtifactRetention
  [*] --> error : START_ERRORED(runId, updatedAt, errorMessage) (server) / enterError
  [*] --> skipped : START_SKIPPED(runId, updatedAt) (server) / enterSkipped
  pending --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterBuilding
  pending --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / enterSuccess, starts job scheduleArtifactRetention
  pending --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewer] / enterError
  pending --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterSkipped
  pending --> error : TIMEOUT at staleAt / timeoutPending
  building --> building : REGISTER_ARTIFACTS(runId, artifacts) (githubActions) [matchesActiveRun, noArtifactsYet] / registerArtifacts
  building --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isNewerJob] / enterBuilding
  building --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / succeedFromBuilding, starts job scheduleArtifactRetention
  building --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewer] / enterError
  building --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterSkipped
  building --> error : TIMEOUT at staleAt / timeoutBuilding
  success --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isNewerJob] / enterBuilding
  success --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isNewerJob] / enterSuccess, starts job scheduleArtifactRetention
  success --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isNewerJob] / enterError
  success --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isNewerJob] / enterSkipped
  success --> success : PRUNE_ARTIFACTS (server) [hasArtifacts] / pruneArtifacts
  error --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterBuilding
  error --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / enterSuccess, starts job scheduleArtifactRetention
  error --> error : JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server) [isFreshOrNewer] / enterError
  error --> skipped : JOB_SKIPPED(runId, createdAt, updatedAt) (server) [isFreshOrNewer] / enterSkipped
  skipped --> building : JOB_PROGRESS(runId, createdAt, updatedAt) (server) [isNewerJob] / enterBuilding
  skipped --> success : JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server) [isFreshOrNewer] / enterSuccess, starts job scheduleArtifactRetention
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
- `PRUNE_ARTIFACTS (server)` [hasArtifacts] stays put. Prunes superseded native build artifacts from Backblaze B2 while keeping the deployment history row.

From `error`:

- `JOB_PROGRESS(runId, createdAt, updatedAt) (server)` [isFreshOrNewer] → `building`. Moves into building when a delayed or re-run job starts.
- `JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server)` [isFreshOrNewer] → `success`. Recovers to success if a late completion or re-run succeeds.
- `JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewer] stays put. Updates the error message from a newer or late CI webhook.
- `JOB_SKIPPED(runId, createdAt, updatedAt) (server)` [isFreshOrNewer] → `skipped`. Marks skipped if CI reports skipped after timeout or re-run.

From `skipped`:

- `JOB_PROGRESS(runId, createdAt, updatedAt) (server)` [isNewerJob] → `building`. Moves into building when a newer CI job runs.
- `JOB_SUCCEEDED(runId, createdAt, updatedAt, url?) (server)` [isFreshOrNewer] → `success`. Accepts a late success result or a newer successful job.
- `JOB_ERRORED(runId, createdAt, updatedAt, errorMessage) (server)` [isFreshOrNewer] → `error`. Accepts a late error result or a newer failed job.

## domain

A custom domain attached to a Convex deployment, starting unverified with automatic DNS recheck backoff until Convex verifies it permanently.

```mermaid
stateDiagram-v2
  direction LR
  state "unverified" as unverified
  unverified : lastCheckedAt, nextCheckAt, checkCount
  note right of unverified
Domain is registered on Convex and
waiting for DNS records to propagate and
pass Convex validation. Can still be
removed while unverified.
  end note
  state "verified" as verified
  verified : verifiedAt, lastCheckedAt
  note right of verified
Domain has been verified by Convex and
is permanently locked against
modification or removal.
  end note
  [*] --> unverified : LINK (server) / startUnverified
  [*] --> verified : LINK_VERIFIED(verifiedAt) (server) / startVerified
  unverified --> unverified : SYNC_UNVERIFIED (server) / refreshUnverified
  unverified --> verified : MARK_VERIFIED(verifiedAt) (server) / enterVerified
  unverified --> unverified : RECHECK at nextCheckAt / bumpRecheck, starts job enqueueVerify
  verified --> [*]
```

How a row is born:

- `LINK (server)` → `unverified`. Links a custom domain in the unverified state and schedules automatic DNS verification checks.
- `LINK_VERIFIED(verifiedAt) (server)` → `verified`. Links a custom domain that Convex has already verified.

From `unverified`:

- The clock sends `RECHECK` at nextCheckAt. Triggers a background Convex custom domain revalidation check with exponential backoff.
- `SYNC_UNVERIFIED (server)` stays put. Records a live verification check that is still unverified and resets the recheck schedule.
- `MARK_VERIFIED(verifiedAt) (server)` → `verified`. Marks the domain verified once Convex confirms DNS ownership and routing.
- `RECHECK at nextCheckAt` stays put. Advances the backoff recheck deadline and schedules a background Convex verification check.

## notificationProvider

Per-app push provider provisioning lifecycle (web, androidPush, applePush) with opSeq fencing, checkpointed resource reuse, and backoff retries.

```mermaid
stateDiagram-v2
  direction LR
  state "disabled" as disabled
  disabled : opSeq, targetId?, checkpoint?
  note right of disabled
Push notifications are disabled for this
platform.
  end note
  state "awaiting_connection" as awaiting_connection
  awaiting_connection : opSeq, targetId?, checkpoint?, errorCode, errorMessage, updatedAt
  note right of awaiting_connection
Waiting for Google Cloud OAuth, APNs, or
App Store Connect credentials.
  end note
  state "provisioning" as provisioning
  provisioning : targetId, opSeq, checkpoint?, retryCount, staleWrite?, deadlineAt
  note right of provisioning
Provisioning remote Firebase/FCM or App
Store Connect push resources with
checkpointed progress.
  end note
  state "retry_wait" as retry_wait
  retry_wait : targetId, opSeq, checkpoint?, retryCount, errorCode, errorMessage, nextRetryAt
  note right of retry_wait
Waiting on exponential backoff before
automatically resuming provisioning from
its saved checkpoint.
  end note
  state "needs_attention" as needs_attention
  needs_attention : targetId, opSeq, checkpoint?, errorCode, errorMessage, pausedAt
  note right of needs_attention
Paused on an actionable provider error
(terms, quota, bundle conflict) with
checkpoint preserved.
  end note
  state "ready" as ready
  ready : opSeq, targetId, verifiedAt
  note right of ready
Push notifications are provisioned and
ready for this platform.
  end note
  [*] --> ready : MARK_READY(targetId) (server) / enterReady
  [*] --> awaiting_connection : AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server) / enterAwaiting
  [*] --> provisioning : BEGIN_PROVISION(targetId) (server) / enterProvisioning
  [*] --> provisioning : SCHEDULE_PROVISION(targetId) (server) / enterProvisioning, starts job enqueueProvision
  [*] --> disabled : DISABLE (server) / enterDisabled
  disabled --> ready : MARK_READY(targetId) (server) / enterReady
  disabled --> awaiting_connection : AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server) / enterAwaiting
  disabled --> provisioning : BEGIN_PROVISION(targetId) (server) / enterProvisioning
  disabled --> provisioning : SCHEDULE_PROVISION(targetId) (server) / enterProvisioning, starts job enqueueProvision
  disabled --> disabled : DISABLE (server) / enterDisabled
  awaiting_connection --> ready : MARK_READY(targetId) (server) / enterReady
  awaiting_connection --> awaiting_connection : AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server) / enterAwaiting
  awaiting_connection --> provisioning : BEGIN_PROVISION(targetId) (server) / enterProvisioning
  awaiting_connection --> provisioning : SCHEDULE_PROVISION(targetId) (server) / enterProvisioning, starts job enqueueProvision
  awaiting_connection --> disabled : DISABLE (server) / enterDisabled
  provisioning --> provisioning : CHECKPOINT(opSeq, checkpoint) (server) [matchesOp] / saveCheckpoint
  provisioning --> provisioning : MARK_STALE_WRITE (server) / markStaleWrite
  provisioning --> provisioning : CLEAR_STALE_WRITE(opSeq) (server) [matchesOp] / clearStaleWrite
  provisioning --> ready : SUCCEED(opSeq, targetId) (server) [matchesOp, cleanWrite] / enterReady
  provisioning --> awaiting_connection : FAIL(opSeq, retryable, errorCode, errorMessage) (server) [1. matchesOp, needsConnection] / failToAwaiting
  provisioning --> retry_wait : FAIL(opSeq, retryable, errorCode, errorMessage) (server) [2. matchesOp, canAutoRetry] / enterRetryWait
  provisioning --> needs_attention : FAIL(opSeq, retryable, errorCode, errorMessage) (server) [3. matchesOp] / enterNeedsAttention
  provisioning --> retry_wait : TIMEOUT at deadlineAt [1. hasRetriesLeft] / timeoutToRetryWait
  provisioning --> needs_attention : TIMEOUT at deadlineAt [else] / timeoutToNeedsAttention
  provisioning --> provisioning : BEGIN_PROVISION(targetId) (server) / enterProvisioning
  provisioning --> awaiting_connection : AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server) / enterAwaiting
  provisioning --> disabled : DISABLE (server) / enterDisabled
  retry_wait --> provisioning : AUTO_RETRY at nextRetryAt / resumeAutoRetry, starts job enqueueProvision
  retry_wait --> ready : MARK_READY(targetId) (server) / enterReady
  retry_wait --> awaiting_connection : AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server) / enterAwaiting
  retry_wait --> provisioning : BEGIN_PROVISION(targetId) (server) / enterProvisioning
  retry_wait --> provisioning : SCHEDULE_PROVISION(targetId) (server) / enterProvisioning, starts job enqueueProvision
  retry_wait --> disabled : DISABLE (server) / enterDisabled
  needs_attention --> ready : MARK_READY(targetId) (server) / enterReady
  needs_attention --> awaiting_connection : AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server) / enterAwaiting
  needs_attention --> provisioning : BEGIN_PROVISION(targetId) (server) / enterProvisioning
  needs_attention --> provisioning : SCHEDULE_PROVISION(targetId) (server) / enterProvisioning, starts job enqueueProvision
  needs_attention --> disabled : DISABLE (server) / enterDisabled
  ready --> ready : MARK_READY(targetId) (server) / enterReady
  ready --> awaiting_connection : AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server) / enterAwaiting
  ready --> provisioning : BEGIN_PROVISION(targetId) (server) / enterProvisioning
  ready --> provisioning : SCHEDULE_PROVISION(targetId) (server) / enterProvisioning, starts job enqueueProvision
  ready --> disabled : DISABLE (server) / enterDisabled
  ready --> retry_wait : FAIL(opSeq, retryable, errorCode, errorMessage) (server) [1. matchesOp, canAutoRetry] / readyFailToRetry
  ready --> needs_attention : FAIL(opSeq, retryable, errorCode, errorMessage) (server) [2. matchesOp] / enterNeedsAttention
```

How a row is born:

- `MARK_READY(targetId) (server)` → `ready`. Marks the push provider ready when no remote setup is needed.
- `AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server)` → `awaiting_connection`. Waits for a missing Google Cloud, APNs, or App Store Connect connection.
- `BEGIN_PROVISION(targetId) (server)` → `provisioning`. Starts foreground push provisioning with a fresh fenced opSeq.
- `SCHEDULE_PROVISION(targetId) (server)` → `provisioning`. Starts background push provisioning automatically after credentials connect.
- `DISABLE (server)` → `disabled`. Disables push notifications while keeping any saved cloud checkpoint.

From `disabled`:

- `MARK_READY(targetId) (server)` → `ready`. Marks the push provider ready when no remote setup is needed.
- `AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server)` → `awaiting_connection`. Waits for a missing Google Cloud, APNs, or App Store Connect connection.
- `BEGIN_PROVISION(targetId) (server)` → `provisioning`. Starts foreground push provisioning with a fresh fenced opSeq.
- `SCHEDULE_PROVISION(targetId) (server)` → `provisioning`. Starts background push provisioning automatically after credentials connect.
- `DISABLE (server)` stays put. Disables push notifications while keeping any saved cloud checkpoint.

From `awaiting_connection`:

- `MARK_READY(targetId) (server)` → `ready`. Marks the push provider ready when no remote setup is needed.
- `AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server)` stays put. Waits for a missing Google Cloud, APNs, or App Store Connect connection.
- `BEGIN_PROVISION(targetId) (server)` → `provisioning`. Starts foreground push provisioning with a fresh fenced opSeq.
- `SCHEDULE_PROVISION(targetId) (server)` → `provisioning`. Starts background push provisioning automatically after credentials connect.
- `DISABLE (server)` → `disabled`. Disables push notifications while keeping any saved cloud checkpoint.

From `provisioning`:

- The clock sends `TIMEOUT` at deadlineAt. Moves stalled provisioning into retry_wait or needs_attention after 2 minutes.
- `CHECKPOINT(opSeq, checkpoint) (server)` [matchesOp] stays put. Persists created GCP project or Apple bundle IDs for reuse across retries.
- `MARK_STALE_WRITE (server)` stays put. Flags an active attempt to re-sync GitHub after a superseded attempt wrote late.
- `CLEAR_STALE_WRITE(opSeq) (server)` [matchesOp] stays put. Clears the stale-write flag right before re-syncing the authoritative config.
- `SUCCEED(opSeq, targetId) (server)` [matchesOp, cleanWrite] → `ready`. Marks the push provider ready once resources and secrets are consistent.
- `FAIL(opSeq, retryable, errorCode, errorMessage) (server)` [1. matchesOp, needsConnection] → `awaiting_connection`. Returns to awaiting_connection when an account prerequisite is missing.
- `FAIL(opSeq, retryable, errorCode, errorMessage) (server)` [2. matchesOp, canAutoRetry] → `retry_wait`. Schedules an exponential backoff retry on a transient provider error.
- `FAIL(opSeq, retryable, errorCode, errorMessage) (server)` [3. matchesOp] → `needs_attention`. Pauses with checkpoint preserved on an actionable error or exhausted retries.
- `TIMEOUT at deadlineAt` [1. hasRetriesLeft] → `retry_wait`. Schedules an automatic backoff retry after a provisioning timeout.
- `TIMEOUT at deadlineAt` [else] → `needs_attention`. Pauses provisioning after repeated timeouts.
- `BEGIN_PROVISION(targetId) (server)` stays put. Restarts provisioning with a bumped opSeq when target settings change mid-flight.
- `AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server)` → `awaiting_connection`. Waits for a missing Google Cloud, APNs, or App Store Connect connection.
- `DISABLE (server)` → `disabled`. Disables push notifications while keeping any saved cloud checkpoint.

From `retry_wait`:

- The clock sends `AUTO_RETRY` at nextRetryAt. Automatically resumes provisioning when the backoff delay elapses.
- `AUTO_RETRY at nextRetryAt` → `provisioning`. Resumes push provisioning from the saved checkpoint.
- `MARK_READY(targetId) (server)` → `ready`. Marks the push provider ready when no remote setup is needed.
- `AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server)` → `awaiting_connection`. Waits for a missing Google Cloud, APNs, or App Store Connect connection.
- `BEGIN_PROVISION(targetId) (server)` → `provisioning`. Starts foreground push provisioning with a fresh fenced opSeq.
- `SCHEDULE_PROVISION(targetId) (server)` → `provisioning`. Starts background push provisioning automatically after credentials connect.
- `DISABLE (server)` → `disabled`. Disables push notifications while keeping any saved cloud checkpoint.

From `needs_attention`:

- `MARK_READY(targetId) (server)` → `ready`. Marks the push provider ready when no remote setup is needed.
- `AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server)` → `awaiting_connection`. Waits for a missing Google Cloud, APNs, or App Store Connect connection.
- `BEGIN_PROVISION(targetId) (server)` → `provisioning`. Starts foreground push provisioning with a fresh fenced opSeq.
- `SCHEDULE_PROVISION(targetId) (server)` → `provisioning`. Starts background push provisioning automatically after credentials connect.
- `DISABLE (server)` → `disabled`. Disables push notifications while keeping any saved cloud checkpoint.

From `ready`:

- `MARK_READY(targetId) (server)` stays put. Marks the push provider ready when no remote setup is needed.
- `AWAIT_CONNECTION(targetId?, errorCode, errorMessage) (server)` → `awaiting_connection`. Waits for a missing Google Cloud, APNs, or App Store Connect connection.
- `BEGIN_PROVISION(targetId) (server)` → `provisioning`. Starts foreground push provisioning with a fresh fenced opSeq.
- `SCHEDULE_PROVISION(targetId) (server)` → `provisioning`. Starts background push provisioning automatically after credentials connect.
- `DISABLE (server)` → `disabled`. Disables push notifications while keeping any saved cloud checkpoint.
- `FAIL(opSeq, retryable, errorCode, errorMessage) (server)` [1. matchesOp, canAutoRetry] → `retry_wait`. Schedules an automatic retry if post-race GitHub secret reconciliation fails transiently.
- `FAIL(opSeq, retryable, errorCode, errorMessage) (server)` [2. matchesOp] → `needs_attention`. Pauses with attention needed if post-race GitHub secret reconciliation fails permanently.

## publishStore

Tracks whether an app is linked to Apple App Store or Google Play and holds its latest cached store snapshot.

```mermaid
stateDiagram-v2
  direction LR
  state "unlinked" as unlinked
  unlinked : identifier
  note right of unlinked
App is not yet created or linked on this
store; listing metadata and screenshots
can still be staged locally.
  end note
  state "connected" as connected
  connected : identifier, externalId, snapshotJson, syncedAt
  note right of connected
Linked to a live Apple App Store or
Google Play app with a synced snapshot.
  end note
  state "error" as error
  error : identifier, externalId?, snapshotJson?, syncedAt?, errorMessage, failedAt
  note right of error
Last store sync or link attempt failed;
preserves any previous live snapshot
until retried.
  end note
  [*] --> unlinked : INIT_UNLINKED(identifier) (server) / enterUnlinked
  [*] --> connected : CONNECT(identifier, externalId, snapshotJson, syncedAt) (server) / enterConnected
  unlinked --> unlinked : INIT_UNLINKED(identifier) (server) / enterUnlinked
  unlinked --> connected : CONNECT(identifier, externalId, snapshotJson, syncedAt) (server) / enterConnected
  unlinked --> error : SYNC_ERROR(errorMessage) (server) / enterErrorFromUnlinked
  connected --> connected : CONNECT(identifier, externalId, snapshotJson, syncedAt) (server) / enterConnected
  connected --> connected : SYNC_OK(externalId, snapshotJson, syncedAt) (server) / refreshConnected
  connected --> error : SYNC_ERROR(errorMessage) (server) / enterErrorFromConnected
  connected --> unlinked : UNLINK (server) / unlinkFromConnected
  error --> connected : CONNECT(identifier, externalId, snapshotJson, syncedAt) (server) / enterConnected
  error --> connected : SYNC_OK(externalId, snapshotJson, syncedAt) (server) / recoverConnected
  error --> error : SYNC_ERROR(errorMessage) (server) / updateError
  error --> unlinked : UNLINK (server) / unlinkFromError
```

How a row is born:

- `INIT_UNLINKED(identifier) (server)` → `unlinked`. Initialize an unlinked store record so local metadata can be staged before first submission.
- `CONNECT(identifier, externalId, snapshotJson, syncedAt) (server)` → `connected`. Connect directly to an existing App Store or Google Play listing with an initial live snapshot.

From `unlinked`:

- `INIT_UNLINKED(identifier) (server)` stays put. Update the target bundle ID or package name while unlinked.
- `CONNECT(identifier, externalId, snapshotJson, syncedAt) (server)` → `connected`. Link to the live store app and save its first snapshot.
- `SYNC_ERROR(errorMessage) (server)` → `error`. Record a connection or permission error while trying to link.

From `connected`:

- `CONNECT(identifier, externalId, snapshotJson, syncedAt) (server)` stays put. Update store linkage and refresh the cached live snapshot.
- `SYNC_OK(externalId, snapshotJson, syncedAt) (server)` stays put. Replace the cached snapshot after a successful store sync.
- `SYNC_ERROR(errorMessage) (server)` → `error`. Record a sync error while keeping the last known live snapshot.
- `UNLINK (server)` → `unlinked`. Disconnect from the remote store listing while keeping the app identifier.

From `error`:

- `CONNECT(identifier, externalId, snapshotJson, syncedAt) (server)` → `connected`. Reconnect and replace the snapshot after fixing credentials or permissions.
- `SYNC_OK(externalId, snapshotJson, syncedAt) (server)` → `connected`. Recover to connected once a sync succeeds.
- `SYNC_ERROR(errorMessage) (server)` stays put. Record an updated sync error message.
- `UNLINK (server)` → `unlinked`. Reset back to unlinked.

## publishDraft

Lifecycle of staged store listing, media, and release edits before and during API submission.

```mermaid
stateDiagram-v2
  direction LR
  state "draft" as draft
  draft : revision, dryRun?
  note right of draft
Collecting staged edits locally; edits
invalidate prior dry-run results until
re-validated.
  end note
  state "pushing" as pushing
  pushing : revision, attemptId, targetExternalId?, startedAt, deadlineAt, submitForReview, createNewVersionString?, attachBuildId?, changesNotSentForReview?
  note right of pushing
Actively applying staged changes via the
store API; times out cleanly if stalled.
  end note
  state "pushed" as pushed
  pushed : revision, pushedAt, submissionId?, summary
  note right of pushed
Changes were accepted by the store API
and handed off to submission tracking.
  end note
  state "failed" as failed
  failed : revision, targetExternalId?, failedAt, error
  note right of failed
Store API push failed; can be retried
directly or reopened into draft.
  end note
  [*] --> draft : OPEN (server) / openDraft
  draft --> draft : EDIT (server) / bumpRevision
  draft --> draft : RECORD_DRY_RUN(dryRun) (server) / saveDryRun
  draft --> pushing : SUBMIT(targetExternalId, submitForReview, createNewVersionString?, attachBuildId?, changesNotSentForReview?) (server) [hasChanges, dryRunCurrent] / startPush, starts job enqueuePush
  pushing --> pushed : SUCCEEDED(submissionId?, summary) (server) / markPushed
  pushing --> failed : FAILED(error) (server) / markFailed
  pushing --> failed : TIMEOUT at deadlineAt / markTimedOut
  failed --> pushing : RETRY(targetExternalId, submitForReview, createNewVersionString?, attachBuildId?, changesNotSentForReview?) (server) [hasChanges] / startPush, starts job enqueuePush
  failed --> draft : REOPEN (server) / reopenDraft
  pushed --> [*]
```

How a row is born:

- `OPEN (server)` → `draft`. Open a new staged publishing draft for an app and store.

From `draft`:

- `EDIT (server)` stays put. Increment draft revision and clear stale dry-run state after staging an edit.
- `RECORD_DRY_RUN(dryRun) (server)` stays put. Attach dry-run validation results for the current revision.
- `SUBMIT(targetExternalId, submitForReview, createNewVersionString?, attachBuildId?, changesNotSentForReview?) (server)` [hasChanges, dryRunCurrent] → `pushing`. Begin pushing validated edits to App Store Connect or Google Play.

From `pushing`:

- The clock sends `TIMEOUT` at deadlineAt. Marks a stalled push failed if the store API action never completes.
- `SUCCEEDED(submissionId?, summary) (server)` → `pushed`. Store API accepted the changes.
- `FAILED(error) (server)` → `failed`. Store API rejected or failed the push.
- `TIMEOUT at deadlineAt` → `failed`. Push timed out before receiving a store API response.

From `failed`:

- `RETRY(targetExternalId, submitForReview, createNewVersionString?, attachBuildId?, changesNotSentForReview?) (server)` [hasChanges] → `pushing`. Retry pushing a failed draft.
- `REOPEN (server)` → `draft`. Reopen a failed draft so edits can be adjusted and re-validated.

## publishSubmission

Tracks any Apple App Store or Google Play submission through review, approval, rollout, and live states.

```mermaid
stateDiagram-v2
  direction LR
  state "submitted" as submitted
  submitted : submittedAt, pollAt, pollCount, rawStoreState
  note right of submitted
Submitted to the store and waiting for
review or propagation.
  end note
  state "reviewing" as reviewing
  reviewing : startedAt, pollAt, pollCount, rawStoreState
  note right of reviewing
Actively under Apple App Review or
Google Play policy review.
  end note
  state "approved" as approved
  approved : approvedAt, pollAt, pollCount, rawStoreState
  note right of approved
Approved by store review and waiting for
developer or scheduled release.
  end note
  state "rolling_out" as rolling_out
  rolling_out : startedAt, pollAt, pollCount, rolloutPercent?, rawStoreState
  note right of rolling_out
Gradually rolling out to users via Apple
Phased Release or Google Play staged
rollout.
  end note
  state "live" as live
  live : liveAt, rawStoreState
  note right of live
Confirmed live on the public App Store
or Google Play storefront.
  end note
  state "rejected" as rejected
  rejected : rejectedAt, reason, rawStoreState
  note right of rejected
Rejected by store review; can be
resubmitted once issues are fixed.
  end note
  [*] --> submitted : START(rawStoreState?) (server) / enterSubmitted
  [*] --> reviewing : ENTER_REVIEWING(rawStoreState?) (server) / enterReviewing
  [*] --> approved : MARK_APPROVED(rawStoreState?) (server) / enterApproved
  [*] --> rolling_out : START_ROLLOUT(rolloutPercent?, rawStoreState?) (server) / enterRollingOut
  [*] --> live : MARK_LIVE(rawStoreState?) (server) / enterLive
  [*] --> rejected : MARK_REJECTED(reason, rawStoreState?) (server) / enterRejected
  submitted --> submitted : POLL_DUE at pollAt / bumpSubmittedPoll, starts job enqueuePoll
  submitted --> reviewing : ENTER_REVIEWING(rawStoreState?) (server) / enterReviewing
  submitted --> approved : MARK_APPROVED(rawStoreState?) (server) / enterApproved
  submitted --> rolling_out : START_ROLLOUT(rolloutPercent?, rawStoreState?) (server) / enterRollingOut
  submitted --> live : MARK_LIVE(rawStoreState?) (server) / enterLive
  submitted --> rejected : MARK_REJECTED(reason, rawStoreState?) (server) / enterRejected
  reviewing --> reviewing : POLL_DUE at pollAt / bumpReviewingPoll, starts job enqueuePoll
  reviewing --> approved : MARK_APPROVED(rawStoreState?) (server) / enterApproved
  reviewing --> rolling_out : START_ROLLOUT(rolloutPercent?, rawStoreState?) (server) / enterRollingOut
  reviewing --> live : MARK_LIVE(rawStoreState?) (server) / enterLive
  reviewing --> rejected : MARK_REJECTED(reason, rawStoreState?) (server) / enterRejected
  reviewing --> submitted : RESUBMIT(rawStoreState?) (server) / enterSubmitted
  approved --> approved : POLL_DUE at pollAt / bumpApprovedPoll, starts job enqueuePoll
  approved --> rolling_out : START_ROLLOUT(rolloutPercent?, rawStoreState?) (server) / enterRollingOut
  approved --> live : MARK_LIVE(rawStoreState?) (server) / enterLive
  approved --> submitted : RESUBMIT(rawStoreState?) (server) / enterSubmitted
  rolling_out --> rolling_out : POLL_DUE at pollAt / bumpRollingOutPoll, starts job enqueuePoll
  rolling_out --> rolling_out : START_ROLLOUT(rolloutPercent?, rawStoreState?) (server) / updateRollout
  rolling_out --> live : MARK_LIVE(rawStoreState?) (server) / enterLive
  rejected --> submitted : RESUBMIT(rawStoreState?) (server) / enterSubmitted
  live --> [*]
```

How a row is born:

- `START(rawStoreState?) (server)` → `submitted`. Start tracking a newly submitted change or release.
- `ENTER_REVIEWING(rawStoreState?) (server)` → `reviewing`. Start tracking a submission discovered already in review.
- `MARK_APPROVED(rawStoreState?) (server)` → `approved`. Start tracking a submission discovered already approved.
- `START_ROLLOUT(rolloutPercent?, rawStoreState?) (server)` → `rolling_out`. Start tracking a release discovered already rolling out.
- `MARK_LIVE(rawStoreState?) (server)` → `live`. Record a submission discovered already live.
- `MARK_REJECTED(reason, rawStoreState?) (server)` → `rejected`. Record a submission discovered rejected.

From `submitted`:

- The clock sends `POLL_DUE` at pollAt. Run a contextual backoff status poll against the store API.
- `POLL_DUE at pollAt` stays put. Advance backoff deadline and schedule a store status check.
- `ENTER_REVIEWING(rawStoreState?) (server)` → `reviewing`. Store reviewers began reviewing this submission.
- `MARK_APPROVED(rawStoreState?) (server)` → `approved`. Store approved this submission.
- `START_ROLLOUT(rolloutPercent?, rawStoreState?) (server)` → `rolling_out`. Submission entered phased or staged rollout.
- `MARK_LIVE(rawStoreState?) (server)` → `live`. Confirmed live on the store.
- `MARK_REJECTED(reason, rawStoreState?) (server)` → `rejected`. Rejected during store screening or review.

From `reviewing`:

- The clock sends `POLL_DUE` at pollAt. Check whether active store review has completed.
- `POLL_DUE at pollAt` stays put. Advance backoff deadline and schedule a store review status check.
- `MARK_APPROVED(rawStoreState?) (server)` → `approved`. Passed store review and pending release.
- `START_ROLLOUT(rolloutPercent?, rawStoreState?) (server)` → `rolling_out`. Passed store review and started phased/staged rollout.
- `MARK_LIVE(rawStoreState?) (server)` → `live`. Passed store review and confirmed live.
- `MARK_REJECTED(reason, rawStoreState?) (server)` → `rejected`. Rejected during store review.
- `RESUBMIT(rawStoreState?) (server)` → `submitted`. Reset review tracking after committing new changes before publication.

From `approved`:

- The clock sends `POLL_DUE` at pollAt. Check whether an approved release has begun rolling out or gone live.
- `POLL_DUE at pollAt` stays put. Advance backoff deadline and schedule an approval status check.
- `START_ROLLOUT(rolloutPercent?, rawStoreState?) (server)` → `rolling_out`. Approved release entered phased or staged rollout.
- `MARK_LIVE(rawStoreState?) (server)` → `live`. Approved release is now live for all users.
- `RESUBMIT(rawStoreState?) (server)` → `submitted`. Reset review tracking after committing new changes before publication.

From `rolling_out`:

- The clock sends `POLL_DUE` at pollAt. Check phased or staged rollout progress until 100% live.
- `POLL_DUE at pollAt` stays put. Advance backoff deadline and schedule a rollout progress check.
- `START_ROLLOUT(rolloutPercent?, rawStoreState?) (server)` stays put. Update rollout percentage or raw store status while rolling out.
- `MARK_LIVE(rawStoreState?) (server)` → `live`. Rollout reached 100% and is live.

From `rejected`:

- `RESUBMIT(rawStoreState?) (server)` → `submitted`. Resubmit after addressing reviewer feedback.
