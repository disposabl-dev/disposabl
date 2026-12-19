import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import type { GenericDatabaseReader } from "convex/server";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { GITHUB_ACTIONS_ISSUER } from "../constants";
import schema from "../schema";
import { deploymentArtifact } from "../states";

export const DEPLOYMENT_STALE_TIMEOUT_MS = 2 * 60 * 60_000;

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

type RunMeta = { runId: number; runCreatedAt: number; updatedAt: number };
const runMeta = ({ runId, runCreatedAt, updatedAt }: RunMeta): RunMeta => ({ runId, runCreatedAt, updatedAt });

const restartRun = (state: "pending" | "skipped" | "other") =>
  [
    {
      ...(state === "skipped" ? {} : { to: "skipped" as const }),
      guard: ["isNewerRun", "isNewerRunSkipped"] as const,
      effect: "enterSkipped" as const,
      sends: webPendingLink,
      description: "Supersedes the deployment with a newer already-completed workflow run.",
    },
    {
      ...(state === "pending" ? {} : { to: "pending" as const }),
      guard: "isNewerRun" as const,
      effect: "enterPending" as const,
      sends: webPendingLink,
      description: "Resets the deployment to pending for a newer workflow run.",
    },
  ] as const;

const finishRunTransition = {
  to: "skipped",
  guard: "matchesRunForFinish",
  effect: "skipOnRunFinish",
  sends: webPendingLink,
  description: "Marks remaining pending platform deployments skipped when the workflow run finishes.",
} as const;

const isNewerJob = (
  state: { runId: number; updatedAt: number },
  event: { runId: number; createdAt: number },
) => event.runId > state.runId || (event.runId === state.runId && event.createdAt > state.updatedAt);

const isFreshSameRun = (
  state: { runId: number; updatedAt: number },
  event: { runId: number; updatedAt: number },
) => event.runId === state.runId && event.updatedAt >= state.updatedAt;

async function latestPreviewWebTarget(
  db: GenericDatabaseReader<DataModel>,
  row: Readonly<Doc<"deployments">>,
): Promise<Id<"previews">[]> {
  if (row.platform !== "web" || !row.previewId) return [];
  const latest = await db
    .query("deployments")
    .withIndex("by_target", (q) =>
      q.eq("appId", row.appId).eq("environment", "preview").eq("previewId", row.previewId).eq("platform", "web"),
    )
    .order("desc")
    .first();
  return latest?._id === row._id ? [row.previewId] : [];
}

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
      isLateOrNewerJob: "Ignoring stale result for skipped or timed-out deployment.",
      matchesActiveRun: "Upload request does not match the active workflow run.",
      noArtifactsYet: "Upload URLs were already issued for this build.",
      matchesRunForFinish: "Workflow run finish event is stale or for another run.",
    },
    states: {
      start: {
        on: {
          START_PENDING: { to: "pending", effect: "enterPending", description: "Creates a pending deployment when a new GitHub Actions workflow run starts." },
          START_SKIPPED: { to: "skipped", effect: "enterSkipped", description: "Creates an already-skipped deployment when a completed workflow run arrives first." },
          START_BUILDING: { to: "building", effect: "enterBuilding", description: "Creates a building deployment when an OTA or platform job starts." },
          START_SUCCEEDED: { to: "success", effect: "enterSuccess", description: "Creates a succeeded deployment when a completed success job arrives first." },
          START_ERRORED: { to: "error", effect: "enterError", description: "Creates an errored deployment when a failed job arrives first." },
          START_JOB_SKIPPED: { to: "skipped", effect: "enterSkipped", description: "Creates a skipped deployment when a skipped job arrives first." },
        },
      },
      pending: {
        description: "Queued for a GitHub Actions runner; auto-fails if no webhook arrives before staleAt.",
        timers: { TIMEOUT: { at: "staleAt", description: "Fails a pending deployment if GitHub Actions never reports progress within 2 hours." } },
        on: {
          RESTART_RUN: restartRun("pending"),
          JOB_PROGRESS: { to: "building", guard: "isFreshOrNewerJob", effect: "enterBuilding", sends: webPendingLink, description: "Moves into building when its CI job starts." },
          JOB_SUCCEEDED: { to: "success", guard: "isFreshOrNewerJob", effect: "enterSuccess", sends: webPublishedLink, description: "Completes directly when the CI job succeeds." },
          JOB_ERRORED: { to: "error", guard: "isFreshOrNewerJob", effect: "enterError", sends: webPendingLink, description: "Records a CI job error directly from pending." },
          JOB_SKIPPED: { to: "skipped", guard: "isFreshOrNewerJob", effect: "enterSkipped", sends: webPendingLink, description: "Marks skipped when the CI job is skipped or cancelled." },
          FINISH_RUN: finishRunTransition,
          TIMEOUT: { to: "failed", effect: "timeoutPending", sends: webPendingLink, description: "Fails after waiting 2 hours with no CI update." },
        },
      },
      building: {
        description: "Actively running in GitHub Actions; native builds may attach upload artifacts before completion.",
        timers: { TIMEOUT: { at: "staleAt", description: "Fails a building deployment if CI never reports completion within 2 hours." } },
        on: {
          REGISTER_ARTIFACTS: { guard: ["matchesActiveRun", "noArtifactsYet"], effect: "registerArtifacts", description: "Attaches signed Backblaze B2 download metadata for native build artifacts." },
          RESTART_RUN: restartRun("other"),
          JOB_PROGRESS: { guard: "isNewerJobOnly", effect: "enterBuilding", sends: webPendingLink, description: "Resets artifacts and deadline when a re-run job starts." },
          JOB_SUCCEEDED: { to: "success", guard: "isFreshOrNewerJob", effect: "succeedFromBuilding", sends: webPublishedLink, description: "Publishes the build with its uploaded artifacts and live URL." },
          JOB_ERRORED: { to: "error", guard: "isFreshOrNewerJob", effect: "enterError", sends: webPendingLink, description: "Records the failed step and drops incomplete artifacts." },
          JOB_SKIPPED: { to: "skipped", guard: "isFreshOrNewerJob", effect: "enterSkipped", sends: webPendingLink, description: "Marks an interrupted build skipped and drops incomplete artifacts." },
          TIMEOUT: { to: "failed", effect: "timeoutBuilding", sends: webPendingLink, description: "Fails a build stuck in progress for over 2 hours." },
        },
      },
      success: {
        description: "Deployment succeeded and is ready for users.",
        on: {
          RESTART_RUN: restartRun("other"),
          JOB_PROGRESS: { to: "building", guard: "isNewerJobOnly", effect: "enterBuilding", sends: webPendingLink, description: "Re-enters building for a newer CI job." },
          JOB_SUCCEEDED: { guard: "isNewerJobOnly", effect: "enterSuccess", sends: webPublishedLink, description: "Updates the deployment when a newer CI job succeeds." },
          JOB_ERRORED: { to: "error", guard: "isNewerJobOnly", effect: "enterError", sends: webPendingLink, description: "Records an error from a newer CI job." },
          JOB_SKIPPED: { to: "skipped", guard: "isNewerJobOnly", effect: "enterSkipped", sends: webPendingLink, description: "Marks skipped for a newer CI job." },
        },
      },
      error: {
        description: "CI job failed with a captured error message.",
        on: {
          RESTART_RUN: restartRun("other"),
          JOB_PROGRESS: { to: "building", guard: "isNewerJobOnly", effect: "enterBuilding", sends: webPendingLink, description: "Moves into building when a re-run job starts." },
          JOB_SUCCEEDED: { to: "success", guard: "isNewerJobOnly", effect: "enterSuccess", sends: webPublishedLink, description: "Recovers to success when a re-run job succeeds." },
          JOB_ERRORED: { guard: "isNewerJobOnly", effect: "enterError", sends: webPendingLink, description: "Updates the error when a re-run job fails again." },
          JOB_SKIPPED: { to: "skipped", guard: "isNewerJobOnly", effect: "enterSkipped", sends: webPendingLink, description: "Marks skipped when a re-run job is skipped." },
        },
      },
      failed: {
        description: "Deployment timed out waiting for CI; still accepts a late result or a newer run.",
        on: {
          RESTART_RUN: restartRun("other"),
          JOB_PROGRESS: { to: "building", guard: "isLateOrNewerJob", effect: "enterBuilding", sends: webPendingLink, description: "Resumes building if a delayed or newer job starts." },
          JOB_SUCCEEDED: { to: "success", guard: "isLateOrNewerJob", effect: "enterSuccess", sends: webPublishedLink, description: "Recovers to success if a long-running CI job finishes after timeout." },
          JOB_ERRORED: { to: "error", guard: "isLateOrNewerJob", effect: "enterError", sends: webPendingLink, description: "Records the real CI error if a job fails after timeout." },
          JOB_SKIPPED: { to: "skipped", guard: "isLateOrNewerJob", effect: "enterSkipped", sends: webPendingLink, description: "Marks skipped if CI reports it skipped after timeout." },
          FINISH_RUN: finishRunTransition,
        },
      },
      skipped: {
        description: "Skipped or cancelled in CI; accepts a late terminal result or a newer job.",
        on: {
          RESTART_RUN: restartRun("skipped"),
          JOB_PROGRESS: { to: "building", guard: "isNewerJobOnly", effect: "enterBuilding", sends: webPendingLink, description: "Moves into building when a newer CI job runs." },
          JOB_SUCCEEDED: { to: "success", guard: "isLateOrNewerJob", effect: "enterSuccess", sends: webPublishedLink, description: "Accepts a late success result or a newer successful job." },
          JOB_ERRORED: { to: "error", guard: "isLateOrNewerJob", effect: "enterError", sends: webPendingLink, description: "Accepts a late error result or a newer failed job." },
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
      isFreshOrNewerJob: (_ctx, { state, event }) => isNewerJob(state, event) || isFreshSameRun(state, event),
      isNewerJobOnly: (_ctx, { state, event }) => isNewerJob(state, event),
      isLateOrNewerJob: (_ctx, { state, event }) => isNewerJob(state, event) || event.runId === state.runId,
      matchesActiveRun: (_ctx, { state, event }) => state.runId === event.runId,
      noArtifactsYet: (_ctx, { state }) => state.artifacts.length === 0,
      matchesRunForFinish: (_ctx, { state, event }) =>
        state.runId === event.runId && state.updatedAt <= event.updatedAt,
    },
    effects: {
      enterPending: async (_ctx, { event }) => ({
        kind: "pending",
        ...runMeta(event),
        staleAt: Date.now() + DEPLOYMENT_STALE_TIMEOUT_MS,
      }),
      enterSkipped: async (_ctx, { event }) => ({ kind: "skipped", ...runMeta(event) }),
      enterBuilding: async (_ctx, { event }) => ({
        kind: "building",
        ...runMeta(event),
        artifacts: [],
        staleAt: Date.now() + DEPLOYMENT_STALE_TIMEOUT_MS,
      }),
      registerArtifacts: async (_ctx, { state, event }) => ({ ...state, artifacts: event.artifacts }),
      succeedFromBuilding: async (_ctx, { state, event }) => {
        const artifacts = isNewerJob(state, event) ? [] : state.artifacts;
        const url = artifacts[0]?.url ?? event.url;
        return { kind: "success", ...runMeta(event), artifacts, ...(url !== undefined ? { url } : {}) };
      },
      enterSuccess: async (_ctx, { event }) => ({
        kind: "success",
        ...runMeta(event),
        artifacts: [],
        ...(event.url !== undefined ? { url: event.url } : {}),
      }),
      enterError: async (_ctx, { event }) => ({
        kind: "error",
        ...runMeta(event),
        errorMessage: event.errorMessage,
      }),
      skipOnRunFinish: async (_ctx, { state, event }) => ({
        kind: "skipped",
        runId: state.runId,
        runCreatedAt: state.runCreatedAt,
        updatedAt: event.updatedAt,
      }),
      timeoutPending: async (ctx, { row, state }) => {
        if (!row.previewId) await ctx.scheduler.runAfter(0, internal.deployments.internal.syncAppCache, { appId: row.appId });
        return {
          kind: "failed",
          ...runMeta(state),
          errorMessage: "Timed out waiting for GitHub Actions job to start.",
        };
      },
      timeoutBuilding: async (ctx, { row, state }) => {
        if (!row.previewId) await ctx.scheduler.runAfter(0, internal.deployments.internal.syncAppCache, { appId: row.appId });
        return {
          kind: "failed",
          ...runMeta(state),
          errorMessage: "Timed out waiting for GitHub Actions job to complete.",
        };
      },
    },
    links: {
      "preview.WEB_PUBLISHED": ({ db, row }) => latestPreviewWebTarget(db, row),
      "preview.WEB_PENDING": ({ db, row }) => latestPreviewWebTarget(db, row),
    },
  },
);
