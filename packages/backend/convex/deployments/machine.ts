import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { GITHUB_ACTIONS_ISSUER } from "../constants";
import schema from "../schema";
import { deploymentArtifact } from "../states";

export const DEPLOYMENT_STALE_TIMEOUT_MS = 2 * 60 * 60_000;
const startArgs = { runId: v.number(), updatedAt: v.number() };
const jobArgs = { runId: v.number(), createdAt: v.number(), updatedAt: v.number() };
const meta = ({ runId, updatedAt }: { runId: number; updatedAt: number }) => ({ runId, updatedAt });
const isNewerJob = (
  s: { runId: number; updatedAt: number },
  e: { runId: number; createdAt: number },
) => e.runId > s.runId || (e.runId === s.runId && e.createdAt > s.updatedAt);
const isFreshOrNewer = (
  s: { runId: number; updatedAt: number },
  e: { runId: number; createdAt: number; updatedAt: number },
) => isNewerJob(s, e) || (e.runId === s.runId && e.updatedAt >= s.updatedAt);

async function dropArtifacts(
  ctx: {
    db: { get: (table: "apps", id: Id<"apps">) => Promise<{ userId: string } | null> };
    scheduler: {
      runAfter: (
        delayMs: number,
        fn: typeof components.files.lib.deleteFiles,
        args: { fileIds: string[]; userId: string },
      ) => Promise<unknown>;
    };
  },
  appId: Id<"apps">,
  state: unknown,
) {
  const artifacts =
    state && typeof state === "object" && "artifacts" in state
      ? (state as { artifacts?: Array<{ fileId: string }> }).artifacts
      : undefined;
  if (!artifacts?.length) return;
  const app = await ctx.db.get("apps", appId);
  if (app)
    await ctx.scheduler.runAfter(0, components.files.lib.deleteFiles, {
      fileIds: artifacts.map((a) => a.fileId),
      userId: app.userId,
    });
}

export const deploymentMachine = defineMachine(
  schema,
  {
    name: "deployment",
    table: "deployments",
    description:
      "A platform build or OTA deployment for an app commit, tracking GitHub Actions job webhooks, native artifact uploads, and build timeouts.",
    callers: {
      githubActions: "A GitHub Actions OIDC token is required to attach native build artifacts.",
    },
    events: {
      githubActions: {
        REGISTER_ARTIFACTS: { runId: v.number(), artifacts: v.array(deploymentArtifact) },
      },
      server: {
        START_PENDING: startArgs,
        START_BUILDING: startArgs,
        START_SUCCEEDED: { ...startArgs, url: v.optional(v.string()) },
        START_ERRORED: { ...startArgs, errorMessage: v.string() },
        START_SKIPPED: startArgs,
        JOB_PROGRESS: jobArgs,
        JOB_SUCCEEDED: { ...jobArgs, url: v.optional(v.string()) },
        JOB_ERRORED: { ...jobArgs, errorMessage: v.string() },
        JOB_SKIPPED: jobArgs,
        PRUNE_ARTIFACTS: {},
      },
    },
    guards: {
      isFreshOrNewer: "Ignoring stale or out-of-order GitHub Actions webhook.",
      isNewerJob: "Deployment already reached a terminal state for this job.",
      matchesActiveRun: "Upload request does not match the active workflow run.",
      noArtifactsYet: "Upload URLs were already issued for this build.",
      hasArtifacts: "Deployment has no uploaded artifacts to prune.",
    },
    states: {
      start: {
        on: {
          START_PENDING: {
            to: "pending",
            effect: "enterPending",
            description: "Creates a pending deployment when a GitHub Actions job queues.",
          },
          START_BUILDING: {
            to: "building",
            effect: "enterBuilding",
            description: "Creates a building deployment when an active CI job starts.",
          },
          START_SUCCEEDED: {
            to: "success",
            effect: "enterSuccess",
            job: "scheduleArtifactRetention",
            description:
              "Creates a succeeded deployment when a completed success webhook arrives first.",
          },
          START_ERRORED: {
            to: "error",
            effect: "enterError",
            description: "Creates an errored deployment when a failed webhook arrives first.",
          },
          START_SKIPPED: {
            to: "skipped",
            effect: "enterSkipped",
            description: "Creates a skipped deployment when a skipped webhook arrives first.",
          },
        },
      },
      pending: {
        description:
          "Queued for a GitHub Actions runner; auto-errors if no progress arrives within 2 hours.",
        timers: {
          TIMEOUT: {
            at: "staleAt",
            description:
              "Marks a queued deployment errored if GitHub Actions never reports progress within 2 hours.",
          },
        },
        on: {
          JOB_PROGRESS: {
            to: "building",
            guard: "isFreshOrNewer",
            effect: "enterBuilding",
            description: "Moves into building when its CI job starts.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isFreshOrNewer",
            effect: "enterSuccess",
            job: "scheduleArtifactRetention",
            description: "Completes directly when the CI job succeeds.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isFreshOrNewer",
            effect: "enterError",
            description: "Records a CI job error directly from pending.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isFreshOrNewer",
            effect: "enterSkipped",
            description: "Marks skipped when the CI job is skipped or cancelled.",
          },
          TIMEOUT: {
            to: "error",
            effect: "timeoutPending",
            description: "Marks errored after waiting 2 hours with no CI update.",
          },
        },
      },
      building: {
        description:
          "Actively running in GitHub Actions; native builds may attach Backblaze B2 upload artifacts before completion.",
        timers: {
          TIMEOUT: {
            at: "staleAt",
            description:
              "Marks a building deployment errored if CI never reports completion within 2 hours.",
          },
        },
        on: {
          REGISTER_ARTIFACTS: {
            guard: ["matchesActiveRun", "noArtifactsYet"],
            effect: "registerArtifacts",
            description: "Attaches Backblaze B2 artifact metadata for native builds.",
          },
          JOB_PROGRESS: {
            guard: "isNewerJob",
            effect: "enterBuilding",
            description: "Resets artifacts and deadline when a re-run job starts.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isFreshOrNewer",
            effect: "succeedFromBuilding",
            job: "scheduleArtifactRetention",
            description: "Publishes the build with its uploaded artifacts or live web URL.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isFreshOrNewer",
            effect: "enterError",
            description: "Records the failed step and drops incomplete artifacts.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isFreshOrNewer",
            effect: "enterSkipped",
            description: "Marks an interrupted build skipped and drops incomplete artifacts.",
          },
          TIMEOUT: {
            to: "error",
            effect: "timeoutBuilding",
            description: "Marks errored when a build is stuck in progress for over 2 hours.",
          },
        },
      },
      success: {
        description: "Deployment succeeded and is ready for users.",
        on: {
          JOB_PROGRESS: {
            to: "building",
            guard: "isNewerJob",
            effect: "enterBuilding",
            description: "Re-enters building for a re-run or newer CI job.",
          },
          JOB_SUCCEEDED: {
            guard: "isNewerJob",
            effect: "enterSuccess",
            job: "scheduleArtifactRetention",
            description: "Updates the deployment when a newer CI job succeeds.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isNewerJob",
            effect: "enterError",
            description: "Records an error from a newer CI job.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isNewerJob",
            effect: "enterSkipped",
            description: "Marks skipped for a newer CI job.",
          },
          PRUNE_ARTIFACTS: {
            guard: "hasArtifacts",
            effect: "pruneArtifacts",
            description:
              "Prunes superseded native build artifacts from Backblaze B2 while keeping the deployment history row.",
          },
        },
      },
      error: {
        description:
          "CI job failed or timed out; still accepts a late result from the same run or a newer re-run.",
        on: {
          JOB_PROGRESS: {
            to: "building",
            guard: "isFreshOrNewer",
            effect: "enterBuilding",
            description: "Moves into building when a delayed or re-run job starts.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isFreshOrNewer",
            effect: "enterSuccess",
            job: "scheduleArtifactRetention",
            description: "Recovers to success if a late completion or re-run succeeds.",
          },
          JOB_ERRORED: {
            guard: "isFreshOrNewer",
            effect: "enterError",
            description: "Updates the error message from a newer or late CI webhook.",
          },
          JOB_SKIPPED: {
            to: "skipped",
            guard: "isFreshOrNewer",
            effect: "enterSkipped",
            description: "Marks skipped if CI reports skipped after timeout or re-run.",
          },
        },
      },
      skipped: {
        description: "Skipped or cancelled in CI; accepts a late terminal result or a newer job.",
        on: {
          JOB_PROGRESS: {
            to: "building",
            guard: "isNewerJob",
            effect: "enterBuilding",
            description: "Moves into building when a newer CI job runs.",
          },
          JOB_SUCCEEDED: {
            to: "success",
            guard: "isFreshOrNewer",
            effect: "enterSuccess",
            job: "scheduleArtifactRetention",
            description: "Accepts a late success result or a newer successful job.",
          },
          JOB_ERRORED: {
            to: "error",
            guard: "isFreshOrNewer",
            effect: "enterError",
            description: "Accepts a late error result or a newer failed job.",
          },
        },
      },
    },
  },
  {
    callers: {
      githubActions: async (ctx) =>
        (await ctx.auth.getUserIdentity())?.issuer === GITHUB_ACTIONS_ISSUER,
    },
    guards: {
      isFreshOrNewer: (_ctx, { state, event }) => isFreshOrNewer(state, event),
      isNewerJob: (_ctx, { state, event }) => isNewerJob(state, event),
      matchesActiveRun: (_ctx, { state, event }) => state.runId === event.runId,
      noArtifactsYet: (_ctx, { state }) => !state.artifacts?.length,
      hasArtifacts: (_ctx, { state }) => Boolean(state.artifacts?.length),
    },
    effects: {
      enterPending: async (_ctx, { event }) => ({
        kind: "pending",
        ...meta(event),
        staleAt: Date.now() + DEPLOYMENT_STALE_TIMEOUT_MS,
      }),
      enterBuilding: async (ctx, { row, state, event }) => {
        if (state) await dropArtifacts(ctx, row.appId, state);
        return {
          kind: "building",
          ...meta(event),
          staleAt: Date.now() + DEPLOYMENT_STALE_TIMEOUT_MS,
        };
      },
      registerArtifacts: async (_ctx, { state, event }) => ({
        ...state,
        artifacts: event.artifacts,
      }),
      succeedFromBuilding: async (ctx, { row, state, event }) => {
        const newer = isNewerJob(state, event);
        if (newer) await dropArtifacts(ctx, row.appId, state);
        const artifacts = newer ? undefined : state.artifacts;
        return {
          kind: "success",
          ...meta(event),
          ...(event.url !== undefined && { url: event.url }),
          ...(artifacts?.length && { artifacts }),
        };
      },
      enterSuccess: async (ctx, { row, state, event }) => {
        if (state) await dropArtifacts(ctx, row.appId, state);
        return {
          kind: "success",
          ...meta(event),
          ...(event.url !== undefined && { url: event.url }),
        };
      },
      enterError: async (ctx, { row, state, event }) => {
        if (state) await dropArtifacts(ctx, row.appId, state);
        return { kind: "error", ...meta(event), errorMessage: event.errorMessage };
      },
      enterSkipped: async (ctx, { row, state, event }) => {
        if (state) await dropArtifacts(ctx, row.appId, state);
        return { kind: "skipped", ...meta(event) };
      },
      timeoutPending: async (_ctx, { state }) => ({
        kind: "error",
        ...meta(state),
        errorMessage: "Timed out waiting for GitHub Actions job to start.",
      }),
      timeoutBuilding: async (ctx, { row, state }) => {
        await dropArtifacts(ctx, row.appId, state);
        return {
          kind: "error",
          ...meta(state),
          errorMessage: "Timed out waiting for GitHub Actions job to complete.",
        };
      },
      pruneArtifacts: async (ctx, { row, state }) => {
        await dropArtifacts(ctx, row.appId, state);
        return {
          kind: "success",
          ...meta(state),
          ...(state.url !== undefined && { url: state.url }),
        };
      },
    },
    jobs: {
      scheduleArtifactRetention: async (ctx, { row, next }) => {
        if (
          next.kind === "success" &&
          row.type === "native" &&
          (row.platform === "ios" || row.platform === "android" || row.platform === "macos") &&
          next.artifacts?.length
        ) {
          await ctx.scheduler.runAfter(0, internal.deployments.retention.pruneForTarget, {
            appId: row.appId,
            ...(row.previewId !== undefined ? { previewId: row.previewId } : {}),
            platform: row.platform,
          });
        }
      },
    },
  },
);
