import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import schema from "../schema";
import { publishDryRunSummary } from "../states";

const PUSH_TIMEOUT_MS = 10 * 60_000;

const SUBMISSION_POLL_DELAYS_MS: Record<string, readonly number[]> = {
  submitted: [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 4 * 60 * 60_000],
  reviewing: [3 * 60_000, 10 * 60_000, 20 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000],
  approved: [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000],
  rolling_out: [15 * 60_000, 30 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000],
};

export function nextSubmissionPollAt(
  kind: "submitted" | "reviewing" | "approved" | "rolling_out",
  pollCount: number,
): number {
  const schedule = SUBMISSION_POLL_DELAYS_MS[kind] ?? SUBMISSION_POLL_DELAYS_MS.submitted;
  const delay = schedule[Math.min(Math.max(0, pollCount), schedule.length - 1)] ?? 30 * 60_000;
  return Date.now() + delay;
}

/**
 * Machine #1: Store link & live snapshot mirror (`publishStores`, 3 states).
 * Keeps pre-submission apps cleanly separated from connected live stores.
 */
export const publishStoreMachine = defineMachine(
  schema,
  {
    name: "publishStore",
    table: "publishStores",
    description:
      "Tracks whether an app is linked to Apple App Store or Google Play and holds its latest cached store snapshot.",
    events: {
      server: {
        INIT_UNLINKED: { identifier: v.string() },
        CONNECT: {
          identifier: v.string(),
          externalId: v.string(),
          snapshotJson: v.string(),
          syncedAt: v.number(),
        },
        SYNC_OK: {
          externalId: v.string(),
          snapshotJson: v.string(),
          syncedAt: v.number(),
        },
        SYNC_ERROR: { errorMessage: v.string() },
        UNLINK: {},
      },
    },
    states: {
      start: {
        on: {
          INIT_UNLINKED: {
            to: "unlinked",
            effect: "enterUnlinked",
            description: "Initialize an unlinked store record so local metadata can be staged before first submission.",
          },
          CONNECT: {
            to: "connected",
            effect: "enterConnected",
            description: "Connect directly to an existing App Store or Google Play listing with an initial live snapshot.",
          },
        },
      },
      unlinked: {
        description:
          "App is not yet created or linked on this store; listing metadata and screenshots can still be staged locally.",
        on: {
          INIT_UNLINKED: {
            effect: "enterUnlinked",
            description: "Update the target bundle ID or package name while unlinked.",
          },
          CONNECT: {
            to: "connected",
            effect: "enterConnected",
            description: "Link to the live store app and save its first snapshot.",
          },
          SYNC_ERROR: {
            to: "error",
            effect: "enterErrorFromUnlinked",
            description: "Record a connection or permission error while trying to link.",
          },
        },
      },
      connected: {
        description: "Linked to a live Apple App Store or Google Play app with a synced snapshot.",
        on: {
          CONNECT: {
            effect: "enterConnected",
            description: "Update store linkage and refresh the cached live snapshot.",
          },
          SYNC_OK: {
            effect: "refreshConnected",
            description: "Replace the cached snapshot after a successful store sync.",
          },
          SYNC_ERROR: {
            to: "error",
            effect: "enterErrorFromConnected",
            description: "Record a sync error while keeping the last known live snapshot.",
          },
          UNLINK: {
            to: "unlinked",
            effect: "unlinkFromConnected",
            description: "Disconnect from the remote store listing while keeping the app identifier.",
          },
        },
      },
      error: {
        description: "Last store sync or link attempt failed; preserves any previous live snapshot until retried.",
        on: {
          CONNECT: {
            to: "connected",
            effect: "enterConnected",
            description: "Reconnect and replace the snapshot after fixing credentials or permissions.",
          },
          SYNC_OK: {
            to: "connected",
            effect: "recoverConnected",
            description: "Recover to connected once a sync succeeds.",
          },
          SYNC_ERROR: {
            effect: "updateError",
            description: "Record an updated sync error message.",
          },
          UNLINK: {
            to: "unlinked",
            effect: "unlinkFromError",
            description: "Reset back to unlinked.",
          },
        },
      },
    },
  },
  {
    effects: {
      enterUnlinked: async (_ctx, { event }) => ({
        kind: "unlinked",
        identifier: event.identifier,
      }),
      enterConnected: async (_ctx, { event }) => ({
        kind: "connected",
        identifier: event.identifier,
        externalId: event.externalId,
        snapshotJson: event.snapshotJson,
        syncedAt: event.syncedAt,
      }),
      refreshConnected: async (_ctx, { state, event }) => ({
        kind: "connected",
        identifier: state.identifier,
        externalId: event.externalId,
        snapshotJson: event.snapshotJson,
        syncedAt: event.syncedAt,
      }),
      recoverConnected: async (_ctx, { state, event }) => ({
        kind: "connected",
        identifier: state.identifier,
        externalId: event.externalId,
        snapshotJson: event.snapshotJson,
        syncedAt: event.syncedAt,
      }),
      enterErrorFromUnlinked: async (_ctx, { state, event }) => ({
        kind: "error",
        identifier: state.identifier,
        errorMessage: event.errorMessage,
        failedAt: Date.now(),
      }),
      enterErrorFromConnected: async (_ctx, { state, event }) => ({
        kind: "error",
        identifier: state.identifier,
        externalId: state.externalId,
        snapshotJson: state.snapshotJson,
        syncedAt: state.syncedAt,
        errorMessage: event.errorMessage,
        failedAt: Date.now(),
      }),
      updateError: async (_ctx, { state, event }) => ({
        kind: "error",
        identifier: state.identifier,
        ...(state.externalId ? { externalId: state.externalId } : {}),
        ...(state.snapshotJson ? { snapshotJson: state.snapshotJson } : {}),
        ...(state.syncedAt !== undefined ? { syncedAt: state.syncedAt } : {}),
        errorMessage: event.errorMessage,
        failedAt: Date.now(),
      }),
      unlinkFromConnected: async (_ctx, { state }) => ({
        kind: "unlinked",
        identifier: state.identifier,
      }),
      unlinkFromError: async (_ctx, { state }) => ({
        kind: "unlinked",
        identifier: state.identifier,
      }),
    },
  },
);

/**
 * Machine #2: Staged publishing draft (`publishDrafts`, 4 states).
 * Enforces dry-run validation before pushing changes to Apple 4.6.1 or Google Play v3.
 */
export const publishDraftMachine = defineMachine(
  schema,
  {
    name: "publishDraft",
    table: "publishDrafts",
    description:
      "Lifecycle of staged store listing, media, and release edits before and during API submission.",
    events: {
      server: {
        OPEN: {},
        EDIT: {},
        RECORD_DRY_RUN: { dryRun: publishDryRunSummary },
        SUBMIT: {
          targetExternalId: v.string(),
          submitForReview: v.boolean(),
          createNewVersionString: v.optional(v.string()),
          attachBuildId: v.optional(v.string()),
          changesNotSentForReview: v.optional(v.boolean()),
        },
        SUCCEEDED: {
          submissionId: v.optional(v.id("publishSubmissions")),
          summary: v.string(),
        },
        FAILED: { error: v.string() },
        RETRY: {
          targetExternalId: v.string(),
          submitForReview: v.boolean(),
          createNewVersionString: v.optional(v.string()),
          attachBuildId: v.optional(v.string()),
          changesNotSentForReview: v.optional(v.boolean()),
        },
        REOPEN: {},
      },
    },
    guards: {
      hasChanges: "Draft has no staged changes to submit.",
      dryRunCurrent: "Run dry-run validation on the latest staged edits before submitting.",
    },
    states: {
      start: {
        on: {
          OPEN: {
            to: "draft",
            effect: "openDraft",
            description: "Open a new staged publishing draft for an app and store.",
          },
        },
      },
      draft: {
        description:
          "Collecting staged edits locally; edits invalidate prior dry-run results until re-validated.",
        on: {
          EDIT: {
            effect: "bumpRevision",
            description: "Increment draft revision and clear stale dry-run state after staging an edit.",
          },
          RECORD_DRY_RUN: {
            effect: "saveDryRun",
            description: "Attach dry-run validation results for the current revision.",
          },
          SUBMIT: {
            to: "pushing",
            guard: ["hasChanges", "dryRunCurrent"],
            effect: "startPush",
            job: "enqueuePush",
            description: "Begin pushing validated edits to App Store Connect or Google Play.",
          },
        },
      },
      pushing: {
        description: "Actively applying staged changes via the store API; times out cleanly if stalled.",
        timers: {
          TIMEOUT: {
            at: "deadlineAt",
            description: "Marks a stalled push failed if the store API action never completes.",
          },
        },
        on: {
          SUCCEEDED: {
            to: "pushed",
            effect: "markPushed",
            description: "Store API accepted the changes.",
          },
          FAILED: {
            to: "failed",
            effect: "markFailed",
            description: "Store API rejected or failed the push.",
          },
          TIMEOUT: {
            to: "failed",
            effect: "markTimedOut",
            description: "Push timed out before receiving a store API response.",
          },
        },
      },
      pushed: {
        description: "Changes were accepted by the store API and handed off to submission tracking.",
      },
      failed: {
        description: "Store API push failed; can be retried directly or reopened into draft.",
        on: {
          RETRY: {
            to: "pushing",
            guard: "hasChanges",
            effect: "startPush",
            job: "enqueuePush",
            description: "Retry pushing a failed draft.",
          },
          REOPEN: {
            to: "draft",
            effect: "reopenDraft",
            description: "Reopen a failed draft so edits can be adjusted and re-validated.",
          },
        },
      },
    },
  },
  {
    guards: {
      hasChanges: (_ctx, { row }) => row.changes.length > 0,
      dryRunCurrent: (_ctx, { state }) =>
        Boolean(state.dryRun && state.dryRun.ok && state.dryRun.revision === state.revision),
    },
    effects: {
      openDraft: async () => ({ kind: "draft", revision: 1 }),
      bumpRevision: async (_ctx, { state }) => ({
        kind: "draft",
        revision: state.revision + 1,
      }),
      saveDryRun: async (_ctx, { state, event }) => ({
        kind: "draft",
        revision: state.revision,
        dryRun: event.dryRun,
      }),
      startPush: async (_ctx, { state, event }) => {
        const now = Date.now();
        return {
          kind: "pushing",
          revision: state.revision,
          attemptId: crypto.randomUUID(),
          targetExternalId: event.targetExternalId,
          startedAt: now,
          deadlineAt: now + PUSH_TIMEOUT_MS,
          submitForReview: event.submitForReview,
          ...(event.createNewVersionString
            ? { createNewVersionString: event.createNewVersionString }
            : {}),
          ...(event.attachBuildId ? { attachBuildId: event.attachBuildId } : {}),
          ...(event.changesNotSentForReview !== undefined
            ? { changesNotSentForReview: event.changesNotSentForReview }
            : {}),
        };
      },
      markPushed: async (_ctx, { state, event }) => ({
        kind: "pushed",
        revision: state.revision,
        pushedAt: Date.now(),
        ...(event.submissionId ? { submissionId: event.submissionId } : {}),
        summary: event.summary,
      }),
      markFailed: async (_ctx, { state, event }) => ({
        kind: "failed",
        revision: state.revision,
        ...(state.targetExternalId ? { targetExternalId: state.targetExternalId } : {}),
        failedAt: Date.now(),
        error: event.error,
      }),
      markTimedOut: async (_ctx, { state }) => ({
        kind: "failed",
        revision: state.revision,
        ...(state.targetExternalId ? { targetExternalId: state.targetExternalId } : {}),
        failedAt: Date.now(),
        error: "Timed out waiting for store API push to finish.",
      }),
      reopenDraft: async (_ctx, { state }) => ({
        kind: "draft",
        revision: state.revision + 1,
      }),
    },
    jobs: {
      enqueuePush: async (ctx, { id, next }) => {
        await ctx.scheduler.runAfter(0, internal.publish.actions.pushDraft, {
          draftId: id,
          attemptId: next.attemptId,
        });
      },
    },
  },
);

/**
 * Machine #3: Store submission & review tracker (`publishSubmissions`, 6 states).
 * Tracks app versions, listing updates, in-app events, custom product pages, IAPs, and rollouts.
 */
export const publishSubmissionMachine = defineMachine(
  schema,
  {
    name: "publishSubmission",
    table: "publishSubmissions",
    description:
      "Tracks any Apple App Store or Google Play submission through review, approval, rollout, and live states.",
    events: {
      server: {
        START: { rawStoreState: v.optional(v.string()) },
        ENTER_REVIEWING: { rawStoreState: v.optional(v.string()) },
        MARK_APPROVED: { rawStoreState: v.optional(v.string()) },
        START_ROLLOUT: {
          rolloutPercent: v.optional(v.number()),
          rawStoreState: v.optional(v.string()),
        },
        MARK_LIVE: { rawStoreState: v.optional(v.string()) },
        MARK_REJECTED: { reason: v.string(), rawStoreState: v.optional(v.string()) },
        RESUBMIT: { rawStoreState: v.optional(v.string()) },
      },
    },
    states: {
      start: {
        on: {
          START: {
            to: "submitted",
            effect: "enterSubmitted",
            description: "Start tracking a newly submitted change or release.",
          },
          ENTER_REVIEWING: {
            to: "reviewing",
            effect: "enterReviewing",
            description: "Start tracking a submission discovered already in review.",
          },
          MARK_APPROVED: {
            to: "approved",
            effect: "enterApproved",
            description: "Start tracking a submission discovered already approved.",
          },
          START_ROLLOUT: {
            to: "rolling_out",
            effect: "enterRollingOut",
            description: "Start tracking a release discovered already rolling out.",
          },
          MARK_LIVE: {
            to: "live",
            effect: "enterLive",
            description: "Record a submission discovered already live.",
          },
          MARK_REJECTED: {
            to: "rejected",
            effect: "enterRejected",
            description: "Record a submission discovered rejected.",
          },
        },
      },
      submitted: {
        description: "Submitted to the store and waiting for review or propagation.",
        timers: {
          POLL_DUE: {
            at: "pollAt",
            description: "Run a contextual backoff status poll against the store API.",
          },
        },
        on: {
          POLL_DUE: {
            effect: "bumpSubmittedPoll",
            job: "enqueuePoll",
            description: "Advance backoff deadline and schedule a store status check.",
          },
          ENTER_REVIEWING: {
            to: "reviewing",
            effect: "enterReviewing",
            description: "Store reviewers began reviewing this submission.",
          },
          MARK_APPROVED: {
            to: "approved",
            effect: "enterApproved",
            description: "Store approved this submission.",
          },
          START_ROLLOUT: {
            to: "rolling_out",
            effect: "enterRollingOut",
            description: "Submission entered phased or staged rollout.",
          },
          MARK_LIVE: {
            to: "live",
            effect: "enterLive",
            description: "Confirmed live on the store.",
          },
          MARK_REJECTED: {
            to: "rejected",
            effect: "enterRejected",
            description: "Rejected during store screening or review.",
          },
        },
      },
      reviewing: {
        description: "Actively under Apple App Review or Google Play policy review.",
        timers: {
          POLL_DUE: {
            at: "pollAt",
            description: "Check whether active store review has completed.",
          },
        },
        on: {
          POLL_DUE: {
            effect: "bumpReviewingPoll",
            job: "enqueuePoll",
            description: "Advance backoff deadline and schedule a store review status check.",
          },
          MARK_APPROVED: {
            to: "approved",
            effect: "enterApproved",
            description: "Passed store review and pending release.",
          },
          START_ROLLOUT: {
            to: "rolling_out",
            effect: "enterRollingOut",
            description: "Passed store review and started phased/staged rollout.",
          },
          MARK_LIVE: {
            to: "live",
            effect: "enterLive",
            description: "Passed store review and confirmed live.",
          },
          MARK_REJECTED: {
            to: "rejected",
            effect: "enterRejected",
            description: "Rejected during store review.",
          },
          RESUBMIT: {
            to: "submitted",
            effect: "enterSubmitted",
            description: "Reset review tracking after committing new changes before publication.",
          },
        },
      },
      approved: {
        description: "Approved by store review and waiting for developer or scheduled release.",
        timers: {
          POLL_DUE: {
            at: "pollAt",
            description: "Check whether an approved release has begun rolling out or gone live.",
          },
        },
        on: {
          POLL_DUE: {
            effect: "bumpApprovedPoll",
            job: "enqueuePoll",
            description: "Advance backoff deadline and schedule an approval status check.",
          },
          START_ROLLOUT: {
            to: "rolling_out",
            effect: "enterRollingOut",
            description: "Approved release entered phased or staged rollout.",
          },
          MARK_LIVE: {
            to: "live",
            effect: "enterLive",
            description: "Approved release is now live for all users.",
          },
          RESUBMIT: {
            to: "submitted",
            effect: "enterSubmitted",
            description: "Reset review tracking after committing new changes before publication.",
          },
        },
      },
      rolling_out: {
        description: "Gradually rolling out to users via Apple Phased Release or Google Play staged rollout.",
        timers: {
          POLL_DUE: {
            at: "pollAt",
            description: "Check phased or staged rollout progress until 100% live.",
          },
        },
        on: {
          POLL_DUE: {
            effect: "bumpRollingOutPoll",
            job: "enqueuePoll",
            description: "Advance backoff deadline and schedule a rollout progress check.",
          },
          START_ROLLOUT: {
            effect: "updateRollout",
            description: "Update rollout percentage or raw store status while rolling out.",
          },
          MARK_LIVE: {
            to: "live",
            effect: "enterLive",
            description: "Rollout reached 100% and is live.",
          },
        },
      },
      live: {
        description: "Confirmed live on the public App Store or Google Play storefront.",
      },
      rejected: {
        description: "Rejected by store review; can be resubmitted once issues are fixed.",
        on: {
          RESUBMIT: {
            to: "submitted",
            effect: "enterSubmitted",
            description: "Resubmit after addressing reviewer feedback.",
          },
        },
      },
    },
  },
  {
    effects: {
      enterSubmitted: async (_ctx, { event }) => ({
        kind: "submitted",
        submittedAt: Date.now(),
        pollAt: nextSubmissionPollAt("submitted", 0),
        pollCount: 0,
        rawStoreState: event.rawStoreState ?? "",
      }),
      bumpSubmittedPoll: async (_ctx, { state }) => ({
        ...state,
        pollCount: state.pollCount + 1,
        pollAt: nextSubmissionPollAt("submitted", state.pollCount + 1),
      }),
      enterReviewing: async (_ctx, { event }) => ({
        kind: "reviewing",
        startedAt: Date.now(),
        pollAt: nextSubmissionPollAt("reviewing", 0),
        pollCount: 0,
        rawStoreState: event.rawStoreState ?? "",
      }),
      bumpReviewingPoll: async (_ctx, { state }) => ({
        ...state,
        pollCount: state.pollCount + 1,
        pollAt: nextSubmissionPollAt("reviewing", state.pollCount + 1),
      }),
      enterApproved: async (_ctx, { event }) => ({
        kind: "approved",
        approvedAt: Date.now(),
        pollAt: nextSubmissionPollAt("approved", 0),
        pollCount: 0,
        rawStoreState: event.rawStoreState ?? "",
      }),
      bumpApprovedPoll: async (_ctx, { state }) => ({
        ...state,
        pollCount: state.pollCount + 1,
        pollAt: nextSubmissionPollAt("approved", state.pollCount + 1),
      }),
      enterRollingOut: async (_ctx, { event }) => ({
        kind: "rolling_out",
        startedAt: Date.now(),
        pollAt: nextSubmissionPollAt("rolling_out", 0),
        pollCount: 0,
        ...(event.rolloutPercent !== undefined ? { rolloutPercent: event.rolloutPercent } : {}),
        rawStoreState: event.rawStoreState ?? "",
      }),
      updateRollout: async (_ctx, { state, event }) => ({
        ...state,
        ...(event.rolloutPercent !== undefined ? { rolloutPercent: event.rolloutPercent } : {}),
        rawStoreState: event.rawStoreState ?? state.rawStoreState,
      }),
      bumpRollingOutPoll: async (_ctx, { state }) => ({
        ...state,
        pollCount: state.pollCount + 1,
        pollAt: nextSubmissionPollAt("rolling_out", state.pollCount + 1),
      }),
      enterLive: async (_ctx, { event }) => ({
        kind: "live",
        liveAt: Date.now(),
        rawStoreState: event.rawStoreState ?? "",
      }),
      enterRejected: async (_ctx, { event }) => ({
        kind: "rejected",
        rejectedAt: Date.now(),
        reason: event.reason,
        rawStoreState: event.rawStoreState ?? "",
      }),
    },
    jobs: {
      enqueuePoll: async (ctx, { id }) => {
        await ctx.scheduler.runAfter(0, internal.publish.actions.pollSubmission, {
          submissionId: id,
        });
      },
    },
  },
);
