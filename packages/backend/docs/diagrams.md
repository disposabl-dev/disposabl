# State Machine Diagrams

Generated from `convex/machines.ts` by `bun run diagrams`. Do not edit by hand.

## Overview

```mermaid
flowchart LR
  desktopRequest["desktopRequest<br/>desktopRequests.state"]
  connectionFlow["connectionFlow<br/>connectionFlows.state"]
  agentThread["agentThread<br/>agentThreads.state"]
  preview["preview<br/>previews.state"]
  deployment["deployment<br/>deployments.state"]
  appDomain["appDomain<br/>appDomains.state"]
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

## connectionFlow

A short-lived GitHub or Convex OAuth connection handshake, from link generation through one-time callback claim and credential persistence.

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
OAuth callback claimed the state hash
and is exchanging the authorization code
for credentials.
  end note
  state "completed" as completed
  completed : completedAt
  note right of completed
Verified credentials were saved to the
user's connections record.
  end note
  state "superseded" as superseded
  note right of superseded
Replaced by a newer connection flow for
the same user and provider.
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
  claimed --> completed : COMPLETE(connection) (server) [notExpired, providerMatches] / complete
  claimed --> superseded : SUPERSEDE (server)
  claimed --> expired : EXPIRE at expiresAt
  completed --> [*]
  superseded --> [*]
  expired --> [*]
```

How a row is born:

- `START(stateHash) (server)` → `pending`. Creates a new private OAuth connection link valid for 10 minutes.

From `pending`:

- The clock sends `EXPIRE` after 10 minutes. Expires an unused connection link after 10 minutes.
- `CLAIM (server)` [notExpired] → `claimed`. Consumes the one-time state hash when the OAuth callback arrives.
- `SUPERSEDE (server)` → `superseded`. Invalidates an older pending link when the user starts a fresh flow for the same provider.
- `EXPIRE after 10 minutes` → `expired`. Marks the pending connection link expired once its 10-minute window elapses.

From `claimed`:

- The clock sends `EXPIRE` at expiresAt. Expires a claimed flow if credential exchange never completes before the original deadline.
- `COMPLETE(connection) (server)` [notExpired, providerMatches] → `completed`. Persists the verified GitHub or Convex connection on the user account and finishes the flow.
- `SUPERSEDE (server)` → `superseded`. Invalidates an in-flight claimed flow when a newer connection flow is started.
- `EXPIRE at expiresAt` → `expired`. Marks a claimed flow expired if credential persistence never completed in time.

## agentThread

A user's persistent Disposabl agent chat thread, coordinating active workflow runs, mid-run steering, and explicit user stops.

```mermaid
stateDiagram-v2
  direction LR
  state "idle" as idle
  idle : stoppedThroughOrder
  note right of idle
No agent workflow is currently running
on this thread.
  end note
  state "running" as running
  running : workflowId, activeOrder, stoppedThroughOrder
  note right of running
An agent workflow is actively executing
and streaming replies for the thread.
  end note
  state "stopping" as stopping
  stopping : workflowId, activeOrder, stoppedThroughOrder
  note right of stopping
The user requested a stop; waiting for
the active workflow to wind down and
release the sandbox.
  end note
  [*] --> idle : CREATE (server) / create
  idle --> running : START_TURN(workflowId, activeOrder) (server) / startTurn
  idle --> idle : REQUEST_STOP(stoppedThroughOrder) (server) / recordStopIdle
  running --> running : ADVANCE_ORDER(activeOrder) (server) [orderAdvances] / advanceOrder
  running --> stopping : REQUEST_STOP(stoppedThroughOrder) (server) / requestStop
  running --> running : HANDOFF_STEERED(workflowId, nextWorkflowId, activeOrder) (server) [matchesWorkflow] / handoffSteered
  running --> idle : COMPLETE_TURN(workflowId) (server) [matchesWorkflow] / finishToIdle
  running --> idle : FAIL_TURN(workflowId) (server) [matchesWorkflow] / finishToIdle
  stopping --> stopping : REQUEST_STOP(stoppedThroughOrder) (server) / extendStop
  stopping --> running : HANDOFF_STEERED(workflowId, nextWorkflowId, activeOrder) (server) [matchesWorkflow] / handoffSteered
  stopping --> idle : COMPLETE_TURN(workflowId) (server) [matchesWorkflow] / finishToIdle
  stopping --> idle : FAIL_TURN(workflowId) (server) [matchesWorkflow] / finishToIdle
```

How a row is born:

- `CREATE (server)` → `idle`. Initializes a user's persistent chat thread in the idle state.

From `idle`:

- `START_TURN(workflowId, activeOrder) (server)` → `running`. Starts a durable agent workflow run for a newly submitted user message.
- `REQUEST_STOP(stoppedThroughOrder) (server)` stays put. Records a stop boundary through the latest message order while idle.

From `running`:

- `ADVANCE_ORDER(activeOrder) (server)` [orderAdvances] stays put. Advances the active message order when a steered follow-up message is absorbed mid-run.
- `REQUEST_STOP(stoppedThroughOrder) (server)` → `stopping`. Marks the active run as stopping so the worker aborts cleanly.
- `HANDOFF_STEERED(workflowId, nextWorkflowId, activeOrder) (server)` [matchesWorkflow] stays put. Hands off directly to a follow-up workflow run for a queued steered user message.
- `COMPLETE_TURN(workflowId) (server)` [matchesWorkflow] → `idle`. Returns the thread to idle once the active workflow finishes.
- `FAIL_TURN(workflowId) (server)` [matchesWorkflow] → `idle`. Returns the thread to idle after an active workflow fails.

From `stopping`:

- `REQUEST_STOP(stoppedThroughOrder) (server)` stays put. Advances the stop boundary if additional messages were queued before shutdown.
- `HANDOFF_STEERED(workflowId, nextWorkflowId, activeOrder) (server)` [matchesWorkflow] → `running`. Starts a follow-up workflow run for a new user message submitted after the stop request.
- `COMPLETE_TURN(workflowId) (server)` [matchesWorkflow] → `idle`. Returns the thread to idle once the stopped workflow completes teardown.
- `FAIL_TURN(workflowId) (server)` [matchesWorkflow] → `idle`. Returns the thread to idle once the stopped workflow terminates with failure.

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

A custom domain attached to a Disposabl app, progressing from registrar purchase or external connection through DNS and Convex verification to active HTTPS routing.

```mermaid
stateDiagram-v2
  direction LR
  state "purchasing" as purchasing
  purchasing : startedAt, registrar, priceCents?
  note right of purchasing
Domain purchase and automated DNS setup
are in progress with the registrar.
  end note
  state "pending_dns" as pending_dns
  pending_dns : dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, lastCheckedAt, nextCheckAt, cloudflareHostnameId?, checkoutUrl?
  note right of pending_dns
Domain is connected to the app and
waiting for DNS records, ownership
verification, or Convex custom domain
validation.
  end note
  state "active" as active
  active : dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, verifiedAt, lastCheckedAt, convexVerifiedAt?, cloudflareHostnameId?
  note right of active
Domain DNS and ownership checks passed
and HTTPS traffic is actively routed to
the app.
  end note
  state "error" as error
  error : errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, failedAt, lastCheckedAt, cloudflareHostnameId?, checkoutUrl?
  note right of error
Domain setup encountered a recoverable
error and can be retried or refreshed.
  end note
  [*] --> purchasing : START_PURCHASE(registrar, priceCents?) (server) / startPurchase
  [*] --> pending_dns : START_CONNECT(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server) / enterPendingDns
  purchasing --> pending_dns : MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server) / enterPendingDns
  purchasing --> active : MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server) / enterActive
  purchasing --> error : MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server) / enterError
  purchasing --> purchasing : SET_PRIMARY(isPrimary) (server) / setPrimaryPurchasing
  pending_dns --> pending_dns : MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server) / enterPendingDns
  pending_dns --> active : MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server) / enterActive
  pending_dns --> error : MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server) / enterError
  pending_dns --> pending_dns : SET_PRIMARY(isPrimary) (server) / setPrimaryPending
  active --> active : MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server) / refreshActive
  active --> pending_dns : MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server) / enterPendingDns
  active --> error : MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server) / enterError
  active --> active : SET_PRIMARY(isPrimary) (server) / setPrimaryActive
  error --> pending_dns : MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server) / enterPendingDns
  error --> active : MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server) / enterActive
  error --> error : MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server) / enterError
  error --> error : SET_PRIMARY(isPrimary) (server) / setPrimaryError
```

How a row is born:

- `START_PURCHASE(registrar, priceCents?) (server)` → `purchasing`. Starts buying a domain through a registrar before automatically configuring DNS and routing.
- `START_CONNECT(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server)` → `pending_dns`. Connects an existing domain and records the DNS entries required for verification.

From `purchasing`:

- `MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server)` → `pending_dns`. Updates DNS verification diagnostics while waiting for records and SSL to finish propagating.
- `MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server)` → `active`. Marks the custom domain verified and actively routing traffic over HTTPS.
- `MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server)` → `error`. Records a recoverable registrar, Convex, or DNS verification error.
- `SET_PRIMARY(isPrimary) (server)` stays put. Updates whether this purchasing domain is marked as primary.

From `pending_dns`:

- `MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server)` stays put. Refreshes DNS verification diagnostics while remaining in pending DNS verification.
- `MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server)` → `active`. Marks the custom domain verified and actively routing traffic over HTTPS.
- `MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server)` → `error`. Records a recoverable registrar, Convex, or DNS verification error.
- `SET_PRIMARY(isPrimary) (server)` stays put. Updates whether this pending domain is marked as primary.

From `active`:

- `MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server)` stays put. Refreshes verification timestamps, routing mode, and Convex custom domain sync details on an active domain.
- `MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server)` → `pending_dns`. Updates DNS verification diagnostics while waiting for records and SSL to finish propagating.
- `MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server)` → `error`. Records a recoverable registrar, Convex, or DNS verification error.
- `SET_PRIMARY(isPrimary) (server)` stays put. Updates whether this active domain is marked as primary.

From `error`:

- `MARK_PENDING_DNS(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, cloudflareHostnameId?, checkoutUrl?) (server)` → `pending_dns`. Updates DNS verification diagnostics while waiting for records and SSL to finish propagating.
- `MARK_ACTIVE(routingMode?, dnsRecords, convexSyncStatus, convexPlanNote?, statusSummary, convexVerifiedAt?, cloudflareHostnameId?) (server)` → `active`. Marks the custom domain verified and actively routing traffic over HTTPS.
- `MARK_ERROR(routingMode?, errorMessage, dnsRecords, convexSyncStatus, convexPlanNote?, cloudflareHostnameId?, checkoutUrl?) (server)` stays put. Updates the error message and DNS diagnostics while remaining in the error state.
- `SET_PRIMARY(isPrimary) (server)` stays put. Updates whether this errored domain is marked as primary.
