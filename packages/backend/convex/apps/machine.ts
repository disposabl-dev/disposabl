import { defineMachine } from "@convex-dev/state-machines";
import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import { appGithubOwner } from "../lib/github";
import schema from "../schema";
import { appConvexInfo, appErrorCode, type appStage, type appState } from "../states";

export const APP_STEP_TIMEOUT_MS = 2 * 60_000;
export const APP_RETRY_DELAYS_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000, 15 * 60_000] as const;

type Stage = Infer<typeof appStage>;
type AppState = Infer<typeof appState>;
type ActiveState = Extract<AppState, { kind: Stage }>;
type ErrorCode = Infer<typeof appErrorCode>;
type RestoreState = Extract<AppState, { kind: "ready" | "retry_wait" | "needs_attention" }>;

const deadline = () => Date.now() + APP_STEP_TIMEOUT_MS;
const retryDelay = (count: number) =>
  APP_RETRY_DELAYS_MS[count] ?? APP_RETRY_DELAYS_MS[APP_RETRY_DELAYS_MS.length - 1];
const snapshot = (s: ActiveState, keepConvexAttempt = true) => ({
  slug: s.slug,
  resumeStage: s.kind,
  opSeq: s.opSeq,
  ...(s.kind === "creating_github"
    ? {
        slugAttempt: s.slugAttempt,
        githubOwner: s.githubOwner,
        githubInstallationId: s.githubInstallationId,
        convexTeamId: s.convexTeamId,
      }
    : {
        slugAttempt: 1,
        githubOwner: s.github.owner,
        githubInstallationId: s.github.installationId,
        convexTeamId: s.kind === "creating_convex" ? s.convexTeamId : s.convex.teamId,
        github: s.github,
      }),
  ...(s.kind === "syncing_secrets" && { convex: s.convex }),
  ...(s.kind === "creating_convex" &&
    keepConvexAttempt &&
    s.convexAttemptedAt !== undefined && { convexAttemptedAt: s.convexAttemptedAt }),
  ...(s.kind === "creating_convex" &&
    s.convexPendingProjectId !== undefined && { convexPendingProjectId: s.convexPendingProjectId }),
});
const toRetryWait = (s: ActiveState, errorCode: ErrorCode, errorMessage: string) => ({
  kind: "retry_wait" as const,
  ...snapshot(s, true),
  retryCount: s.retryCount + 1,
  errorCode,
  errorMessage,
  nextRetryAt: Date.now() + retryDelay(s.retryCount),
});
const toNeedsAttention = (
  s: ActiveState,
  errorCode: ErrorCode,
  errorMessage: string,
  keepConvexAttempt: boolean,
) => ({
  kind: "needs_attention" as const,
  ...snapshot(s, keepConvexAttempt),
  errorCode,
  errorMessage,
  pausedAt: Date.now(),
});
const nextRetryCount = (state: { kind: string; retryCount?: number }, manual: boolean) =>
  manual ? 0 : state.kind === "retry_wait" ? (state.retryCount ?? 0) : 0;
const restoreKind =
  <K extends RestoreState["kind"]>(kind: K) =>
  async (_ctx: unknown, { state }: { state: { restore?: RestoreState } }) => {
    if (state.restore?.kind !== kind) throw new Error(`Missing ${kind} restore checkpoint.`);
    return state.restore as Extract<RestoreState, { kind: K }>;
  };
const resumeTransitions = (label: string) =>
  [
    {
      to: "creating_github" as const,
      guard: "resumeGithub" as const,
      effect: "resumeGithub" as const,
      job: "enqueueStep" as const,
      description: `${label} from GitHub repository provisioning.`,
    },
    {
      to: "creating_convex" as const,
      guard: "resumeConvex" as const,
      effect: "resumeConvex" as const,
      job: "enqueueStep" as const,
      description: `${label} from Convex project provisioning using the saved GitHub repo.`,
    },
    {
      to: "syncing_secrets" as const,
      guard: "resumeSecrets" as const,
      effect: "resumeSecrets" as const,
      job: "enqueueStep" as const,
      description: `${label} from key generation and secret sync using saved resources.`,
    },
  ] as const;
const failTransitions = (stage: string) =>
  [
    {
      to: "retry_wait" as const,
      guard: ["matchesOp", "canAutoRetry"] as const,
      effect: "enterRetryWait" as const,
      description: `Schedules an automatic backoff retry after a transient failure during ${stage}.`,
    },
    {
      to: "needs_attention" as const,
      guard: "matchesOp" as const,
      effect: "enterNeedsAttention" as const,
      description: `Pauses with checkpoint intact when ${stage} hits an actionable error or exhausts retries.`,
    },
  ] as const;
const timeoutTransitions = (stage: string) =>
  [
    {
      to: "retry_wait" as const,
      guard: "hasRetriesLeft" as const,
      effect: "timeoutToRetryWait" as const,
      description: `Schedules an automatic backoff retry after ${stage} timed out.`,
    },
    {
      to: "needs_attention" as const,
      effect: "timeoutToNeedsAttention" as const,
      description: `Pauses provisioning after ${stage} timed out and exhausted auto-retries.`,
    },
  ] as const;

export const appMachine = defineMachine(
  schema,
  {
    name: "app",
    table: "apps",
    description:
      "Resumable app creation lifecycle: provisions GitHub, Convex, and write-ahead keys/secrets without ever recreating completed resources.",
    events: {
      server: {
        START: {
          slug: v.string(),
          githubOwner: v.string(),
          githubInstallationId: v.string(),
          convexTeamId: v.number(),
        },
        GITHUB_SLUG_TAKEN: { opSeq: v.number(), nextSlug: v.string(), nextAttempt: v.number() },
        GITHUB_CREATED: { opSeq: v.number(), repositoryId: v.number() },
        MARK_CONVEX_PROGRESS: {
          opSeq: v.number(),
          attemptedAt: v.optional(v.number()),
          pendingProjectId: v.optional(v.number()),
          clearPendingProject: v.optional(v.boolean()),
        },
        CONVEX_CREATED: { opSeq: v.number(), convex: appConvexInfo },
        SECRETS_SYNCED: { opSeq: v.number() },
        STEP_FAILED: {
          opSeq: v.number(),
          retryable: v.boolean(),
          errorCode: appErrorCode,
          errorMessage: v.string(),
        },
        RETRY: {
          githubOwner: v.optional(v.string()),
          githubInstallationId: v.optional(v.string()),
          convexTeamId: v.optional(v.number()),
        },
        START_DELETE: {},
        CLAIM_DELETE: {},
        COMMIT_DELETE: { deleteSeq: v.number() },
        MARK_GITHUB_DELETED: {},
        ABORT_DELETE: { deleteSeq: v.number() },
      },
    },
    guards: {
      matchesOp: "Ignoring stale worker callback from an earlier operation.",
      canAutoRetry: "Error is not automatically retryable or auto-retry budget is exhausted.",
      hasRetriesLeft: "Auto-retry budget is exhausted.",
      resumeGithub: "App checkpoint is not at GitHub provisioning.",
      resumeConvex: "App checkpoint is missing its saved GitHub repository.",
      resumeSecrets: "App checkpoint is missing its saved GitHub or Convex resource.",
      matchesDeleteSeq: "Ignoring stale delete callback.",
      restoreReady: "Deletion cannot restore to ready.",
      restoreRetryWait: "Deletion cannot restore to retry_wait.",
      restoreNeedsAttention: "Deletion cannot restore to needs_attention.",
    },
    states: {
      start: {
        on: {
          START: {
            to: "creating_github",
            effect: "start",
            job: "enqueueStep",
            description: "Reserves a unique slug and starts GitHub repository provisioning.",
          },
        },
      },
      creating_github: {
        description:
          "Slug is reserved; verifying GitHub and Convex access and creating the private GitHub repository.",
        timers: {
          TIMEOUT: {
            at: "deadlineAt",
            description:
              "Moves stalled GitHub provisioning into retry_wait or needs_attention after 2 minutes.",
          },
        },
        on: {
          GITHUB_SLUG_TAKEN: {
            guard: "matchesOp",
            effect: "bumpSlug",
            job: "enqueueStep",
            description:
              "Allocates the next available slug when GitHub reports the repo name already exists.",
          },
          GITHUB_CREATED: {
            to: "creating_convex",
            guard: "matchesOp",
            effect: "enterConvex",
            job: "enqueueStep",
            description:
              "Persists the created GitHub repository and advances to Convex project provisioning.",
          },
          STEP_FAILED: failTransitions("GitHub repository creation"),
          TIMEOUT: timeoutTransitions("GitHub repository creation"),
        },
      },
      creating_convex: {
        description:
          "GitHub repository is saved permanently; creating the Convex production project.",
        timers: {
          TIMEOUT: {
            at: "deadlineAt",
            description:
              "Moves stalled Convex provisioning into retry_wait or needs_attention after 2 minutes.",
          },
        },
        on: {
          MARK_CONVEX_PROGRESS: {
            guard: "matchesOp",
            effect: "markConvexProgress",
            description:
              "Records the Convex create attempt timestamp or pending project ID for exact retry recovery.",
          },
          CONVEX_CREATED: {
            to: "syncing_secrets",
            guard: "matchesOp",
            effect: "enterSecrets",
            job: "enqueueStep",
            description:
              "Persists the created Convex project and advances to key generation and secret sync.",
          },
          STEP_FAILED: failTransitions("Convex project creation"),
          TIMEOUT: timeoutTransitions("Convex project creation"),
        },
      },
      syncing_secrets: {
        description:
          "GitHub repository and Convex project are saved; minting deploy keys, generating OTA/Android keys write-ahead, and syncing all secrets.",
        timers: {
          TIMEOUT: {
            at: "deadlineAt",
            description:
              "Moves stalled secret sync into retry_wait or needs_attention after 2 minutes.",
          },
        },
        on: {
          SECRETS_SYNCED: {
            to: "ready",
            guard: "matchesOp",
            effect: "enterReady",
            description:
              "Marks the app ready once all deploy keys, signing keys, and connection secrets are synced.",
          },
          STEP_FAILED: failTransitions("key generation and secret sync"),
          TIMEOUT: timeoutTransitions("key generation and secret sync"),
        },
      },
      retry_wait: {
        description:
          "Waiting on an automatic exponential backoff timer before resuming the exact failed provisioning step.",
        timers: {
          AUTO_RETRY: {
            at: "nextRetryAt",
            description:
              "Automatically resumes provisioning from the saved checkpoint when the backoff window elapses.",
          },
        },
        on: {
          AUTO_RETRY: [
            ...resumeTransitions("Automatically resumes"),
            {
              to: "needs_attention",
              effect: "fallbackToNeedsAttention",
              description:
                "Falls back to needs_attention if the saved checkpoint cannot be resumed automatically.",
            },
          ],
          RETRY: resumeTransitions("Resumes immediately"),
          START_DELETE: {
            to: "deleting",
            effect: "enterDeleting",
            description: "Starts resumable deletion and freezes automatic retry timers.",
          },
        },
      },
      needs_attention: {
        description:
          "Paused on an actionable provider error (e.g. revoked OAuth, permissions, or Convex 40-project limit) with its checkpoint preserved for resume.",
        on: {
          RETRY: resumeTransitions("Resumes"),
          START_DELETE: {
            to: "deleting",
            effect: "enterDeleting",
            description: "Starts resumable deletion of a paused app.",
          },
        },
      },
      ready: {
        description:
          "App is fully provisioned with its GitHub repository, Convex project, and synced secrets.",
        on: {
          START_DELETE: {
            to: "deleting",
            effect: "enterDeleting",
            description: "Starts resumable deletion of a ready app.",
          },
        },
      },
      deleting: {
        description:
          "App deletion is in progress; holds the deletion lock, restores pre-delete checkpoints on pre-delete rejection, and checkpoints confirmed GitHub deletion before Convex cleanup.",
        on: {
          CLAIM_DELETE: {
            effect: "claimDelete",
            description:
              "Claims an in-progress deletion for retry with a fresh sequence token and clears rollback state.",
          },
          COMMIT_DELETE: {
            guard: "matchesDeleteSeq",
            effect: "commitDelete",
            description:
              "Marks deletion irreversible immediately before issuing a remote provider delete.",
          },
          MARK_GITHUB_DELETED: {
            effect: "markGithubDeleted",
            description:
              "Records confirmed GitHub repository deletion so retries skip GitHub and finish Convex and local cleanup.",
          },
          ABORT_DELETE: [
            {
              to: "ready",
              guard: ["matchesDeleteSeq", "restoreReady"],
              effect: "restoreReady",
              description:
                "Restores ready state when deletion fails before any remote delete is sent.",
            },
            {
              to: "retry_wait",
              guard: ["matchesDeleteSeq", "restoreRetryWait"],
              effect: "restoreRetryWait",
              description:
                "Restores retry_wait checkpoint when deletion fails before any remote delete is sent.",
            },
            {
              to: "needs_attention",
              guard: ["matchesDeleteSeq", "restoreNeedsAttention"],
              effect: "restoreNeedsAttention",
              description:
                "Restores needs_attention checkpoint when deletion fails before any remote delete is sent.",
            },
          ],
        },
      },
    },
  },
  {
    guards: {
      matchesOp: (_ctx, { state, event }) => state.opSeq === event.opSeq,
      canAutoRetry: (_ctx, { state, event }) =>
        event.retryable && state.retryCount < APP_RETRY_DELAYS_MS.length,
      hasRetriesLeft: (_ctx, { state }) => state.retryCount < APP_RETRY_DELAYS_MS.length,
      resumeGithub: (_ctx, { state }) => state.resumeStage === "creating_github",
      resumeConvex: (_ctx, { state }) =>
        state.resumeStage === "creating_convex" && state.github !== undefined,
      resumeSecrets: (_ctx, { state }) =>
        state.resumeStage === "syncing_secrets" &&
        state.github !== undefined &&
        state.convex !== undefined,
      matchesDeleteSeq: (_ctx, { state, event }) => state.deleteSeq === event.deleteSeq,
      restoreReady: (_ctx, { state }) => state.restore?.kind === "ready",
      restoreRetryWait: (_ctx, { state }) => state.restore?.kind === "retry_wait",
      restoreNeedsAttention: (_ctx, { state }) => state.restore?.kind === "needs_attention",
    },
    effects: {
      start: async (_ctx, { event }) => ({
        kind: "creating_github",
        slug: event.slug,
        slugAttempt: 1,
        githubOwner: event.githubOwner,
        githubInstallationId: event.githubInstallationId,
        convexTeamId: event.convexTeamId,
        retryCount: 0,
        opSeq: 1,
        deadlineAt: deadline(),
      }),
      bumpSlug: async (_ctx, { state, event }) => ({
        ...state,
        slug: event.nextSlug,
        slugAttempt: event.nextAttempt,
        opSeq: state.opSeq + 1,
        deadlineAt: deadline(),
      }),
      enterConvex: async (_ctx, { state, event }) => ({
        kind: "creating_convex",
        slug: state.slug,
        convexTeamId: state.convexTeamId,
        retryCount: 0,
        opSeq: state.opSeq + 1,
        deadlineAt: deadline(),
        github: {
          owner: state.githubOwner,
          installationId: state.githubInstallationId,
          repoName: state.slug,
          repositoryId: event.repositoryId,
        },
      }),
      markConvexProgress: async (_ctx, { state, event }) => ({
        ...state,
        ...(event.clearPendingProject
          ? { convexPendingProjectId: undefined, convexAttemptedAt: event.attemptedAt }
          : event.attemptedAt !== undefined
            ? { convexAttemptedAt: state.convexAttemptedAt ?? event.attemptedAt }
            : {}),
        ...(event.pendingProjectId !== undefined && {
          convexPendingProjectId: event.pendingProjectId,
        }),
      }),
      enterSecrets: async (_ctx, { state, event }) => ({
        kind: "syncing_secrets",
        slug: state.slug,
        github: state.github,
        convex: event.convex,
        retryCount: 0,
        opSeq: state.opSeq + 1,
        deadlineAt: deadline(),
      }),
      enterReady: async (_ctx, { state }) => ({
        kind: "ready",
        slug: state.slug,
        github: state.github,
        convex: state.convex,
        readyAt: Date.now(),
      }),
      enterRetryWait: async (_ctx, { state, event }) =>
        toRetryWait(state, event.errorCode, event.errorMessage),
      enterNeedsAttention: async (_ctx, { state, event }) =>
        toNeedsAttention(state, event.errorCode, event.errorMessage, event.retryable),
      timeoutToRetryWait: async (_ctx, { state }) =>
        toRetryWait(
          state,
          "timeout",
          `Provisioning step "${state.kind}" timed out waiting for provider response. Retrying automatically.`,
        ),
      timeoutToNeedsAttention: async (_ctx, { state }) =>
        toNeedsAttention(
          state,
          "timeout",
          `Provisioning step "${state.kind}" timed out repeatedly. Call retryCreate to resume from this checkpoint.`,
          true,
        ),
      fallbackToNeedsAttention: async (_ctx, { state }) => {
        const { kind: _k, retryCount: _r, nextRetryAt: _n, ...rest } = state;
        return { kind: "needs_attention", ...rest, pausedAt: Date.now() };
      },
      resumeGithub: async (_ctx, { state, event }) => {
        const m = event.type === "RETRY";
        return {
          kind: "creating_github",
          slug: state.slug,
          slugAttempt: state.slugAttempt,
          githubOwner: (m && event.githubOwner) || state.githubOwner,
          githubInstallationId: (m && event.githubInstallationId) || state.githubInstallationId,
          convexTeamId: (m && event.convexTeamId) || state.convexTeamId,
          retryCount: nextRetryCount(state, m),
          opSeq: state.opSeq + 1,
          deadlineAt: deadline(),
        };
      },
      resumeConvex: async (_ctx, { state, event }) => {
        const m = event.type === "RETRY",
          nextTeamId = (m && event.convexTeamId) || state.convexTeamId,
          sameTeam = nextTeamId === state.convexTeamId;
        return {
          kind: "creating_convex",
          slug: state.slug,
          github: state.github!,
          convexTeamId: nextTeamId,
          ...(sameTeam &&
            state.convexAttemptedAt !== undefined && {
              convexAttemptedAt: state.convexAttemptedAt,
            }),
          ...(sameTeam &&
            state.convexPendingProjectId !== undefined && {
              convexPendingProjectId: state.convexPendingProjectId,
            }),
          retryCount: nextRetryCount(state, m),
          opSeq: state.opSeq + 1,
          deadlineAt: deadline(),
        };
      },
      resumeSecrets: async (_ctx, { state, event }) => ({
        kind: "syncing_secrets",
        slug: state.slug,
        github: state.github!,
        convex: state.convex!,
        retryCount: nextRetryCount(state, event.type === "RETRY"),
        opSeq: state.opSeq + 1,
        deadlineAt: deadline(),
      }),
      enterDeleting: async (_ctx, { state }) => {
        const github = "github" in state ? state.github : undefined;
        const convexProjectId =
          "convex" in state && state.convex
            ? state.convex.projectId
            : "convexPendingProjectId" in state
              ? state.convexPendingProjectId
              : undefined;
        const convexTeamId =
          "convex" in state && state.convex
            ? state.convex.teamId
            : "convexTeamId" in state
              ? state.convexTeamId
              : undefined;
        return {
          kind: "deleting",
          slug: state.slug,
          githubOwner: appGithubOwner({ state }),
          githubDeleted: github === undefined,
          ...(github && { github }),
          ...(convexProjectId !== undefined && { convexProjectId }),
          ...(convexTeamId !== undefined && { convexTeamId }),
          deleteSeq: 1,
          restore: state,
          deletingAt: Date.now(),
        };
      },
      claimDelete: async (_ctx, { state }) => ({
        ...state,
        deleteSeq: state.deleteSeq + 1,
        restore: undefined,
        deletingAt: Date.now(),
      }),
      commitDelete: async (_ctx, { state }) => ({ ...state, restore: undefined }),
      markGithubDeleted: async (_ctx, { state }) => ({
        ...state,
        githubDeleted: true,
        github: undefined,
        restore: undefined,
      }),
      restoreReady: restoreKind("ready"),
      restoreRetryWait: restoreKind("retry_wait"),
      restoreNeedsAttention: restoreKind("needs_attention"),
    },
    jobs: {
      enqueueStep: async (ctx, { id, next }) => {
        if (
          next.kind === "creating_github" ||
          next.kind === "creating_convex" ||
          next.kind === "syncing_secrets"
        )
          await ctx.scheduler.runAfter(0, internal.apps.workers.enqueueStep, {
            appId: id,
            stage: next.kind,
            opSeq: next.opSeq,
          });
      },
    },
  },
);
