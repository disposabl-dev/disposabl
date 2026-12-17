import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { GITHUB_ACTIONS_ISSUER } from "../constants";
import schema from "../schema";
import { deploymentArtifact } from "../states";

export const DEPLOYMENT_STALE_TIMEOUT_MS = 60 * 60_000;

const runArgs = {
  runId: v.number(),
  runCreatedAt: v.number(),
  updatedAt: v.number(),
};

const jobArgs = {
  runId: v.number(),
  runCreatedAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
};

const webPublishedLink = [{ machine: "preview", event: "WEB_PUBLISHED", onRefused: "ignore" as const }] as const;
const webPendingLink = [{ machine: "preview", event: "WEB_PENDING", onRefused: "ignore" as const }] as const;

const isNewerJob = (
  state: { runId: number; updatedAt: number },
  event: { runId: number; createdAt: number },
) => event.runId > state.runId || (event.runId === state.runId && event.createdAt > state.updatedAt);

const isFreshSameRun = (
  state: { runId: number; updatedAt: number },
  event: { runId: number; updatedAt: number },
) => event.runId === state.runId && event.updatedAt >= state.updatedAt;

export const deployment = defineMachine(
  schema,
  {
    name: "deployment",
    table: "deployments",
    description:
      "A platform build or OTA deployment for a commit, tracking GitHub Actions run/job webhooks, native artifact uploads, and build timeouts.",
    callers: {
      githubActions: "A GitHub Actions OIDC token is required to attach build artifacts.",
    },
    events: {
      githubActions: {
        REGISTER_ARTIFACTS: {
          runId: v.number(),
          artifacts: v.array(deploymentArtifact),
        },
      },
      server: {
        START_PENDING: runArgs,
        START_SKIPPED: runArgs,
        START_BUILDING: jobArgs,
        START_SUCCEEDED: { ...jobArgs, url: v.optional(v.string()) },
        START_ERRORED: { ...jobArgs, errorMessage: v.string() },
        START_JOB_SKIPPED: jobArgs,
        RESTART_RUN: { ...runArgs, skipped: v.boolean() },
        JOB_PROGRESS: jobArgs,
        JOB_SUCCEEDED: { ...jobArgs, url: v.optional(v.string()) },
        JOB_ERRORED: { ...jobArgs, errorMessage: v.string() },
        JOB_SKIPPED: jobArgs,
        FINISH_RUN: { runId: v.number(), updatedAt: v.number() },
      },
    },
    guards: {
      isNewerRun: "Ignoring older or duplicate workflow run.",
      isNewerRunSkipped: "Run was not started as skipped.",
      isFreshOrNewerJob: "Ignoring stale or out-of-order job webhook.",
      isNewerJobOnly: "Deployment already reached a terminal state for this job.",
      isLateOrNewerJob: "Ignoring stale result for skipped deployment.",
      matchesActiveRun: "Upload request does not match the active workflow run.",
      noArtifactsYet: "Upload URLs were already issued for this build.",
      matchesRunForFinish: "Workflow run finish event is stale or for another run.",
    },
    states: {
      start: {
        on: {
          START_PENDING: {
            to: "pending",
            effect: "startPending",
            description: "Creates a pending deployment when a new GitHub Actions workflow run starts.",
          },
          START_SKIPPED: {
            to: "skipped",
            effect: "startSkipped",
            description: "Creates an already-skipped deployment when a completed workflow run arrives first.",
          },
          START_BUILDING: {
            to: "building",
            effect: "startBuilding",
            description: "Creates a building deployment when an OTA or platform job starts.",
          },
          START_SUCCEEDED: {
            to: "success",
            effect: "startSucceeded",
            description: "Creates a succeeded deployment when a completed success job arrives first.",
          },
          START_ERRORED: {
            to: "error",
            effect: "startErrored",
            description: "Creates an errored deployment when a failed job arrives first.",
          },
          START_JOB_SKIPPED: {
            to: "skipped",
            effect: "startJobSkipped",
            description: "Creates a skipped deployment when a skipped job arrives first.",
          },
        },
      },
      pending: {
        description: "Queued for a GitHub Actions runner; auto-fails if no webhook arrives within 60 minutes.",
        timers: {
          TIMEOUT: {
            at: "staleAt",
            after: DEPLOYMENT_STALE_TIMEOUT_MS,
            description: "Fails a pending deployment if GitHub Actions never reports progress within 60 minutes.",
          },
        },
        on: {
          RESTART_RUN: [
            {
              to: "skipped",
              guard: ["isNewerRun", "isNewerRunSkipped"],
              effect: "enterSkippedFromRun",
              description: "Supersedes a pending deployment with a newer already-completed workflow run.",
            },
            {
              guard: "isNewerRun",
              effect: "restartPending",
              sends: webPendingLink,
              description: "Resets a pending deployment for a newer workflow run on the same commit.",
            },
          ],
          JOB_PROGRESS: {
            to: "building",
            guard: "isFreshOrNewerJob",
            effect: "enterBuilding",
            description: "Moves the deployment into building when its GitHub Actions job starts executing.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isFreshOrNewerJob",
            effect: "enterSuccess",
            sends: webPublishedLink,
            description: "Completes the deployment directly when the job reports success.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isFreshOrNewerJob",
            effect: "enterError",
            description: "Records a CI job error directly from pending.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isFreshOrNewerJob",
            effect: "enterSkipped",
            description: "Marks the deployment skipped when the CI job is skipped or cancelled.",
          },
          FINISH_RUN: {
            to: "skipped",
            guard: "matchesRunForFinish",
            effect: "skipOnRunFinish",
            description: "Marks remaining pending platform deployments skipped when the workflow run finishes.",
          },
          TIMEOUT: {
            to: "failed",
            effect: "timeoutPending",
            description: "Marks the deployment failed after waiting 60 minutes with no CI update.",
          },
        },
      },
      building: {
        description: "Actively running in GitHub Actions; native builds may attach upload artifacts before completion.",
        timers: {
          TIMEOUT: {
            at: "staleAt",
            after: DEPLOYMENT_STALE_TIMEOUT_MS,
            description: "Fails a building deployment if CI never reports completion within 60 minutes.",
          },
        },
        on: {
          REGISTER_ARTIFACTS: {
            guard: ["matchesActiveRun", "noArtifactsYet"],
            effect: "registerArtifacts",
            description: "Attaches signed Backblaze B2 download metadata for native build artifacts.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isFreshOrNewerJob",
            effect: "succeedFromBuilding",
            sends: webPublishedLink,
            description: "Publishes the build with its uploaded artifacts and live URL.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isFreshOrNewerJob",
            effect: "enterError",
            description: "Records the failed step and drops any incomplete artifacts.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isFreshOrNewerJob",
            effect: "enterSkipped",
            description: "Marks an interrupted or cancelled build skipped and drops incomplete artifacts.",
          },
          RESTART_RUN: [
            {
              to: "skipped",
              guard: ["isNewerRun", "isNewerRunSkipped"],
              effect: "enterSkippedFromRun",
              description: "Replaces an older build with a newer completed workflow run.",
            },
            {
              to: "pending",
              guard: "isNewerRun",
              effect: "restartPending",
              sends: webPendingLink,
              description: "Restarts the deployment in pending for a newer workflow run.",
            },
          ],
          TIMEOUT: {
            to: "failed",
            effect: "timeoutBuilding",
            description: "Fails a build stuck in progress for over 60 minutes and drops incomplete artifacts.",
          },
        },
      },
      success: {
        description: "Deployment succeeded and is ready for users.",
        on: {
          RESTART_RUN: [
            {
              to: "skipped",
              guard: ["isNewerRun", "isNewerRunSkipped"],
              effect: "enterSkippedFromRun",
              description: "Replaces a completed build with a newer completed workflow run.",
            },
            {
              to: "pending",
              guard: "isNewerRun",
              effect: "restartPending",
              sends: webPendingLink,
              description: "Starts a newer workflow run for the same commit.",
            },
          ],
          JOB_PROGRESS: {
            to: "building",
            guard: "isNewerJobOnly",
            effect: "enterBuilding",
            description: "Re-enters building when a newer CI job runs for the same commit.",
          },
          JOB_SUCCEEDED: {
            guard: "isNewerJobOnly",
            effect: "enterSuccess",
            sends: webPublishedLink,
            description: "Updates the deployment when a newer CI job succeeds.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isNewerJobOnly",
            effect: "enterError",
            description: "Records an error from a newer CI job for the same commit.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isNewerJobOnly",
            effect: "enterSkipped",
            description: "Marks the deployment skipped for a newer CI job.",
          },
        },
      },
      error: {
        description: "CI job failed with a captured error message.",
        on: {
          RESTART_RUN: [
            {
              to: "skipped",
              guard: ["isNewerRun", "isNewerRunSkipped"],
              effect: "enterSkippedFromRun",
              description: "Replaces an errored deployment with a newer completed workflow run.",
            },
            {
              to: "pending",
              guard: "isNewerRun",
              effect: "restartPending",
              sends: webPendingLink,
              description: "Retries the deployment in pending for a newer workflow run.",
            },
          ],
          JOB_PROGRESS: {
            to: "building",
            guard: "isNewerJobOnly",
            effect: "enterBuilding",
            description: "Moves into building when a re-run job starts.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isNewerJobOnly",
            effect: "enterSuccess",
            sends: webPublishedLink,
            description: "Recovers to success when a re-run job succeeds.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isNewerJobOnly",
            effect: "enterSkipped",
            description: "Marks the deployment skipped when a re-run job is skipped.",
          },
        },
      },
      failed: {
        description: "Deployment timed out or failed outside CI job completion.",
        on: {
          RESTART_RUN: [
            {
              to: "skipped",
              guard: ["isNewerRun", "isNewerRunSkipped"],
              effect: "enterSkippedFromRun",
              description: "Replaces a timed-out deployment with a newer completed workflow run.",
            },
            {
              to: "pending",
              guard: "isNewerRun",
              effect: "restartPending",
              sends: webPendingLink,
              description: "Restarts a timed-out deployment for a newer workflow run.",
            },
          ],
          JOB_PROGRESS: {
            to: "building",
            guard: "isNewerJobOnly",
            effect: "enterBuilding",
            description: "Moves into building when a newer CI job begins.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isNewerJobOnly",
            effect: "enterSuccess",
            sends: webPublishedLink,
            description: "Moves to success when a newer CI job succeeds.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isNewerJobOnly",
            effect: "enterError",
            description: "Records an error from a newer CI job.",
          },
        },
      },
      skipped: {
        description: "Skipped or cancelled in CI; accepts a late terminal result or a newer job.",
        on: {
          RESTART_RUN: [
            {
              guard: ["isNewerRun", "isNewerRunSkipped"],
              effect: "enterSkippedFromRun",
              description: "Updates run metadata for a newer completed skipped workflow run.",
            },
            {
              to: "pending",
              guard: "isNewerRun",
              effect: "restartPending",
              sends: webPendingLink,
              description: "Moves back to pending for a newer workflow run.",
            },
          ],
          JOB_PROGRESS: {
            to: "building",
            guard: "isNewerJobOnly",
            effect: "enterBuilding",
            description: "Moves into building when a newer CI job runs.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isLateOrNewerJob",
            effect: "enterSuccess",
            sends: webPublishedLink,
            description: "Accepts a late success result or a newer successful job.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isLateOrNewerJob",
            effect: "enterError",
            description: "Accepts a late error result or a newer failed job.",
          },
        },
      },
    },
  },
  {
    callers: {
      githubActions: async (ctx) => {
        const identity = await ctx.auth.getUserIdentity();
        return identity?.issuer === GITHUB_ACTIONS_ISSUER;
      },
    },
    guards: {
      isNewerRun: (_ctx, { state, event }) => event.runId > state.runId,
      isNewerRunSkipped: (_ctx, { event }) => event.skipped,
      isFreshOrNewerJob: (_ctx, { state, event }) =>
        isNewerJob(state, event) || isFreshSameRun(state, event),
      isNewerJobOnly: (_ctx, { state, event }) => isNewerJob(state, event),
      isLateOrNewerJob: (_ctx, { state, event }) =>
        isNewerJob(state, event) || event.runId === state.runId,
      matchesActiveRun: (_ctx, { state, event }) => state.runId === event.runId,
      noArtifactsYet: (_ctx, { state }) => state.artifacts.length === 0,
      matchesRunForFinish: (_ctx, { state, event }) =>
        state.runId === event.runId && state.updatedAt <= event.updatedAt,
    },
    effects: {
      startPending: async (_ctx, { event }) => ({
        kind: "pending",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
      }),
      startSkipped: async (_ctx, { event }) => ({
        kind: "skipped",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
      }),
      startBuilding: async (_ctx, { event }) => ({
        kind: "building",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
        artifacts: [],
      }),
      startSucceeded: async (_ctx, { event }) => ({
        kind: "success",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
        artifacts: [],
        ...(event.url !== undefined ? { url: event.url } : {}),
      }),
      startErrored: async (_ctx, { event }) => ({
        kind: "error",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
        errorMessage: event.errorMessage,
      }),
      startJobSkipped: async (_ctx, { event }) => ({
        kind: "skipped",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
      }),
      restartPending: async (_ctx, { event }) => ({
        kind: "pending",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
        staleAt: Date.now() + DEPLOYMENT_STALE_TIMEOUT_MS,
      }),
      enterSkippedFromRun: async (_ctx, { event }) => ({
        kind: "skipped",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
      }),
      enterBuilding: async (_ctx, { event }) => ({
        kind: "building",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
        artifacts: [],
      }),
      registerArtifacts: async (_ctx, { state, event }) => ({
        ...state,
        artifacts: event.artifacts,
      }),
      succeedFromBuilding: async (_ctx, { state, event }) => {
        const freshJob = isNewerJob(state, event);
        const artifacts = freshJob ? [] : state.artifacts;
        const url = artifacts[0]?.url ?? event.url;
        return {
          kind: "success",
          runId: event.runId,
          runCreatedAt: event.runCreatedAt,
          updatedAt: event.updatedAt,
          artifacts,
          ...(url !== undefined ? { url } : {}),
        };
      },
      enterSuccess: async (_ctx, { event }) => ({
        kind: "success",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
        artifacts: [],
        ...(event.url !== undefined ? { url: event.url } : {}),
      }),
      enterError: async (_ctx, { event }) => ({
        kind: "error",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
        errorMessage: event.errorMessage,
      }),
      enterSkipped: async (_ctx, { event }) => ({
        kind: "skipped",
        runId: event.runId,
        runCreatedAt: event.runCreatedAt,
        updatedAt: event.updatedAt,
      }),
      skipOnRunFinish: async (_ctx, { state, event }) => ({
        kind: "skipped",
        runId: state.runId,
        runCreatedAt: state.runCreatedAt,
        updatedAt: event.updatedAt,
      }),
      timeoutPending: async (_ctx, { state }) => ({
        kind: "failed",
        runId: state.runId,
        runCreatedAt: state.runCreatedAt,
        updatedAt: Date.now(),
        errorMessage: "Timed out waiting for GitHub Actions job to start.",
      }),
      timeoutBuilding: async (_ctx, { state }) => ({
        kind: "failed",
        runId: state.runId,
        runCreatedAt: state.runCreatedAt,
        updatedAt: Date.now(),
        errorMessage: "Timed out waiting for GitHub Actions job to complete.",
      }),
    },
    links: {
      "preview.WEB_PUBLISHED": ({ row }) => (row.platform === "web" && row.previewId ? [row.previewId] : []),
      "preview.WEB_PENDING": ({ row }) => (row.platform === "web" && row.previewId ? [row.previewId] : []),
    },
  },
);
