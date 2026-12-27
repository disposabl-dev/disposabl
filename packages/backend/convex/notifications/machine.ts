import { defineMachine } from "@convex-dev/state-machines";
import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import schema from "../schema";
import { pushCheckpoint, pushErrorCode, type notificationProviderState } from "../states";

export const PUSH_TIMEOUT_MS = 2 * 60_000;
export const PUSH_RETRY_DELAYS_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000] as const;

type ProviderState = Infer<typeof notificationProviderState>;
type Checkpoint = Infer<typeof pushCheckpoint>;
type PushErr = Infer<typeof pushErrorCode>;

const CONNECTION_ERRORS = new Set<PushErr>([
  "google_cloud_not_connected",
  "apns_not_connected",
  "apple_push_asc_required",
]);
const deadline = () => Date.now() + PUSH_TIMEOUT_MS;
const retryDelay = (n: number) =>
  PUSH_RETRY_DELAYS_MS[n] ?? PUSH_RETRY_DELAYS_MS[PUSH_RETRY_DELAYS_MS.length - 1];
const prevOpSeq = (s?: ProviderState) => s?.opSeq ?? 0;
const prevTarget = (s?: ProviderState) => (s && "targetId" in s ? s.targetId : undefined);
const prevCp = (s?: ProviderState): Checkpoint | undefined =>
  s && "checkpoint" in s ? s.checkpoint : undefined;
const optCp = (cp?: Checkpoint) =>
  cp && Object.values(cp).some(Boolean) ? { checkpoint: cp } : {};

const mergeCp = (prev: Checkpoint | undefined, next: Checkpoint): Checkpoint => {
  const base =
    next.accountKey && prev?.accountKey && next.accountKey !== prev.accountKey ? undefined : prev;
  const sameProj = !next.projectId || !base?.projectId || next.projectId === base.projectId;
  return {
    ...((next.accountKey ?? base?.accountKey)
      ? { accountKey: next.accountKey ?? base?.accountKey }
      : {}),
    ...((next.projectId ?? base?.projectId)
      ? { projectId: next.projectId ?? base?.projectId }
      : {}),
    ...((next.projectNumber ?? (sameProj ? base?.projectNumber : undefined))
      ? { projectNumber: next.projectNumber ?? (sameProj ? base?.projectNumber : undefined) }
      : {}),
    ...((next.androidAppId ?? (sameProj ? base?.androidAppId : undefined))
      ? { androidAppId: next.androidAppId ?? (sameProj ? base?.androidAppId : undefined) }
      : {}),
    ...((next.bundleResourceId ?? base?.bundleResourceId)
      ? { bundleResourceId: next.bundleResourceId ?? base?.bundleResourceId }
      : {}),
  };
};

function carryCp(state: ProviderState | undefined, nextTarget?: string): Checkpoint | undefined {
  const cp = prevCp(state);
  if (!cp) return undefined;
  const prev = prevTarget(state);
  if (prev && nextTarget && prev === nextTarget) return cp;
  const kept = {
    ...(cp.accountKey ? { accountKey: cp.accountKey } : {}),
    ...(cp.projectId ? { projectId: cp.projectId } : {}),
    ...(cp.projectNumber ? { projectNumber: cp.projectNumber } : {}),
  };
  return Object.keys(kept).length ? kept : undefined;
}

const toRetry = (
  s: { targetId: string; opSeq: number; retryCount: number; checkpoint?: Checkpoint },
  errorCode: PushErr,
  errorMessage: string,
) => ({
  kind: "retry_wait" as const,
  targetId: s.targetId,
  opSeq: s.opSeq,
  retryCount: s.retryCount + 1,
  ...optCp(s.checkpoint),
  errorCode,
  errorMessage,
  nextRetryAt: Date.now() + retryDelay(s.retryCount),
});
const toPaused = (
  s: { targetId: string; opSeq: number; checkpoint?: Checkpoint },
  errorCode: PushErr,
  errorMessage: string,
) => ({
  kind: "needs_attention" as const,
  targetId: s.targetId,
  opSeq: s.opSeq,
  ...optCp(s.checkpoint),
  errorCode,
  errorMessage,
  pausedAt: Date.now(),
});

const base = {
  MARK_READY: {
    to: "ready" as const,
    effect: "enterReady" as const,
    description: "Marks the push provider ready when no remote setup is needed.",
  },
  AWAIT_CONNECTION: {
    to: "awaiting_connection" as const,
    effect: "enterAwaiting" as const,
    description: "Waits for a missing Google Cloud, APNs, or App Store Connect connection.",
  },
  BEGIN_PROVISION: {
    to: "provisioning" as const,
    effect: "enterProvisioning" as const,
    description: "Starts foreground push provisioning with a fresh fenced opSeq.",
  },
  SCHEDULE_PROVISION: {
    to: "provisioning" as const,
    effect: "enterProvisioning" as const,
    job: "enqueueProvision" as const,
    description: "Starts background push provisioning automatically after credentials connect.",
  },
  DISABLE: {
    to: "disabled" as const,
    effect: "enterDisabled" as const,
    description: "Disables push notifications while keeping any saved cloud checkpoint.",
  },
} as const;

export const notificationProviderMachine = defineMachine(
  schema,
  {
    name: "notificationProvider",
    table: "notificationProviders",
    description:
      "Per-app push provider provisioning lifecycle (web, androidPush, applePush) with opSeq fencing, checkpointed resource reuse, and backoff retries.",
    events: {
      server: {
        MARK_READY: { targetId: v.string() },
        AWAIT_CONNECTION: {
          targetId: v.optional(v.string()),
          errorCode: pushErrorCode,
          errorMessage: v.string(),
        },
        BEGIN_PROVISION: { targetId: v.string() },
        SCHEDULE_PROVISION: { targetId: v.string() },
        CHECKPOINT: { opSeq: v.number(), checkpoint: pushCheckpoint },
        MARK_STALE_WRITE: {},
        CLEAR_STALE_WRITE: { opSeq: v.number() },
        SUCCEED: { opSeq: v.number(), targetId: v.string() },
        FAIL: {
          opSeq: v.number(),
          retryable: v.boolean(),
          errorCode: pushErrorCode,
          errorMessage: v.string(),
        },
        DISABLE: {},
      },
    },
    guards: {
      matchesOp: "Ignoring stale provisioning callback from an earlier operation.",
      cleanWrite:
        "A stale attempt wrote to GitHub while this attempt ran; re-sync before marking ready.",
      needsConnection: "Error does not indicate a missing account connection.",
      canAutoRetry: "Error is not retryable or auto-retry budget is exhausted.",
      hasRetriesLeft: "Auto-retry budget is exhausted.",
    },
    states: {
      start: { on: base },
      disabled: {
        description: "Push notifications are disabled for this platform.",
        on: {
          ...base,
          DISABLE: { effect: "enterDisabled", description: base.DISABLE.description },
        },
      },
      awaiting_connection: {
        description: "Waiting for Google Cloud OAuth, APNs, or App Store Connect credentials.",
        on: {
          ...base,
          AWAIT_CONNECTION: {
            effect: "enterAwaiting",
            description: base.AWAIT_CONNECTION.description,
          },
        },
      },
      provisioning: {
        description:
          "Provisioning remote Firebase/FCM or App Store Connect push resources with checkpointed progress.",
        timers: {
          TIMEOUT: {
            at: "deadlineAt",
            description:
              "Moves stalled provisioning into retry_wait or needs_attention after 2 minutes.",
          },
        },
        on: {
          CHECKPOINT: {
            guard: "matchesOp",
            effect: "saveCheckpoint",
            description:
              "Persists created GCP project or Apple bundle IDs for reuse across retries.",
          },
          MARK_STALE_WRITE: {
            effect: "markStaleWrite",
            description:
              "Flags an active attempt to re-sync GitHub after a superseded attempt wrote late.",
          },
          CLEAR_STALE_WRITE: {
            guard: "matchesOp",
            effect: "clearStaleWrite",
            description:
              "Clears the stale-write flag right before re-syncing the authoritative config.",
          },
          SUCCEED: {
            to: "ready",
            guard: ["matchesOp", "cleanWrite"],
            effect: "enterReady",
            description: "Marks the push provider ready once resources and secrets are consistent.",
          },
          FAIL: [
            {
              to: "awaiting_connection",
              guard: ["matchesOp", "needsConnection"],
              effect: "failToAwaiting",
              description:
                "Returns to awaiting_connection when an account prerequisite is missing.",
            },
            {
              to: "retry_wait",
              guard: ["matchesOp", "canAutoRetry"],
              effect: "enterRetryWait",
              description: "Schedules an exponential backoff retry on a transient provider error.",
            },
            {
              to: "needs_attention",
              guard: "matchesOp",
              effect: "enterNeedsAttention",
              description:
                "Pauses with checkpoint preserved on an actionable error or exhausted retries.",
            },
          ],
          TIMEOUT: [
            {
              to: "retry_wait",
              guard: "hasRetriesLeft",
              effect: "timeoutToRetryWait",
              description: "Schedules an automatic backoff retry after a provisioning timeout.",
            },
            {
              to: "needs_attention",
              effect: "timeoutToNeedsAttention",
              description: "Pauses provisioning after repeated timeouts.",
            },
          ],
          BEGIN_PROVISION: {
            effect: "enterProvisioning",
            description:
              "Restarts provisioning with a bumped opSeq when target settings change mid-flight.",
          },
          AWAIT_CONNECTION: base.AWAIT_CONNECTION,
          DISABLE: base.DISABLE,
        },
      },
      retry_wait: {
        description:
          "Waiting on exponential backoff before automatically resuming provisioning from its saved checkpoint.",
        timers: {
          AUTO_RETRY: {
            at: "nextRetryAt",
            description: "Automatically resumes provisioning when the backoff delay elapses.",
          },
        },
        on: {
          AUTO_RETRY: {
            to: "provisioning",
            effect: "resumeAutoRetry",
            job: "enqueueProvision",
            description: "Resumes push provisioning from the saved checkpoint.",
          },
          ...base,
        },
      },
      needs_attention: {
        description:
          "Paused on an actionable provider error (terms, quota, bundle conflict) with checkpoint preserved.",
        on: base,
      },
      ready: {
        description: "Push notifications are provisioned and ready for this platform.",
        on: {
          ...base,
          MARK_READY: { effect: "enterReady", description: base.MARK_READY.description },
          FAIL: [
            {
              to: "retry_wait",
              guard: ["matchesOp", "canAutoRetry"],
              effect: "readyFailToRetry",
              description:
                "Schedules an automatic retry if post-race GitHub secret reconciliation fails transiently.",
            },
            {
              to: "needs_attention",
              guard: "matchesOp",
              effect: "enterNeedsAttention",
              description:
                "Pauses with attention needed if post-race GitHub secret reconciliation fails permanently.",
            },
          ],
        },
      },
    },
  },
  {
    guards: {
      matchesOp: (_ctx, { state, event }) => state.opSeq === event.opSeq,
      cleanWrite: (_ctx, { state }) => !state.staleWrite,
      needsConnection: (_ctx, { event }) => CONNECTION_ERRORS.has(event.errorCode),
      canAutoRetry: (_ctx, { state, event }) =>
        event.retryable &&
        ("retryCount" in state ? state.retryCount : 0) < PUSH_RETRY_DELAYS_MS.length,
      hasRetriesLeft: (_ctx, { state }) => state.retryCount < PUSH_RETRY_DELAYS_MS.length,
    },
    effects: {
      enterDisabled: async (_ctx, { state }) => ({
        kind: "disabled",
        opSeq: prevOpSeq(state),
        ...(prevTarget(state) ? { targetId: prevTarget(state) } : {}),
        ...optCp(prevCp(state)),
      }),
      enterAwaiting: async (_ctx, { state, event }) => ({
        kind: "awaiting_connection",
        opSeq: prevOpSeq(state),
        ...(event.targetId ? { targetId: event.targetId } : {}),
        ...optCp(carryCp(state, event.targetId)),
        errorCode: event.errorCode,
        errorMessage: event.errorMessage,
        updatedAt: Date.now(),
      }),
      failToAwaiting: async (_ctx, { state, event }) => ({
        kind: "awaiting_connection",
        opSeq: state.opSeq,
        targetId: state.targetId,
        ...optCp(state.checkpoint),
        errorCode: event.errorCode,
        errorMessage: event.errorMessage,
        updatedAt: Date.now(),
      }),
      enterProvisioning: async (_ctx, { state, event }) => ({
        kind: "provisioning",
        targetId: event.targetId,
        opSeq: prevOpSeq(state) + 1,
        retryCount: 0,
        ...optCp(carryCp(state, event.targetId)),
        deadlineAt: deadline(),
      }),
      resumeAutoRetry: async (_ctx, { state }) => ({
        kind: "provisioning",
        targetId: state.targetId,
        opSeq: state.opSeq + 1,
        retryCount: state.retryCount,
        ...optCp(state.checkpoint),
        deadlineAt: deadline(),
      }),
      saveCheckpoint: async (_ctx, { state, event }) => ({
        ...state,
        checkpoint: mergeCp(state.checkpoint, event.checkpoint),
        deadlineAt: deadline(),
      }),
      markStaleWrite: async (_ctx, { state }) => ({ ...state, staleWrite: true }),
      clearStaleWrite: async (_ctx, { state }) => ({
        ...state,
        staleWrite: undefined,
        deadlineAt: deadline(),
      }),
      enterReady: async (_ctx, { state, event }) => ({
        kind: "ready",
        opSeq: "opSeq" in event ? event.opSeq : prevOpSeq(state),
        targetId: event.targetId,
        verifiedAt: Date.now(),
      }),
      enterRetryWait: async (_ctx, { state, event }) =>
        toRetry(state, event.errorCode, event.errorMessage),
      readyFailToRetry: async (_ctx, { state, event }) =>
        toRetry(
          { targetId: state.targetId, opSeq: state.opSeq, retryCount: 0 },
          event.errorCode,
          event.errorMessage,
        ),
      enterNeedsAttention: async (_ctx, { state, event }) =>
        toPaused(
          { targetId: state.targetId, opSeq: state.opSeq, checkpoint: prevCp(state) },
          event.errorCode,
          event.errorMessage,
        ),
      timeoutToRetryWait: async (_ctx, { state }) =>
        toRetry(
          state,
          "timeout",
          "Push provisioning timed out waiting for the provider. Retrying automatically.",
        ),
      timeoutToNeedsAttention: async (_ctx, { state }) =>
        toPaused(
          state,
          "timeout",
          "Push provisioning timed out repeatedly. Retry enabling notifications.",
        ),
    },
    jobs: {
      enqueueProvision: async (ctx, { id, next }) => {
        if (next.kind === "provisioning")
          await ctx.scheduler.runAfter(0, internal.notifications.internal.runProvisionJob, {
            providerId: id,
            opSeq: next.opSeq,
          });
      },
    },
  },
);
