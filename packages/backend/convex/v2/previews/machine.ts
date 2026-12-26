import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import schema from "../../schema";

export const V2_PREVIEW_ARCHIVE_MS = 14 * 24 * 60 * 60 * 1000;
export const V2_PREVIEW_PAUSE_WATCHDOG_MS = 2 * 60_000;
export const V2_PREVIEW_PAUSE_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000] as const;

export const v2Preview = defineMachine(
  schema,
  {
    name: "v2Preview",
    table: "v2Previews",
    description:
      "A branch or pull request preview environment for a v2 app, auto-archiving after 14 days of inactivity with one-step Convex resume.",
    events: {
      server: {
        CREATE: {},
        PUBLISH: { siteUrl: v.string() },
        ARCHIVE: {},
        ARCHIVE_STALE_PUBLISH: { siteUrl: v.string() },
        RESUME: {},
        PAUSE_SUCCEEDED: { archivedAt: v.number() },
        PAUSE_FAILED: { archivedAt: v.number(), attempt: v.number() },
      },
    },
    guards: {
      matchesArchival: "Ignoring stale pause completion from an earlier archival.",
      matchesPauseAttempt: "Ignoring stale pause failure from an earlier or superseded attempt.",
      hasPauseRetriesLeft: "Pause retry budget is exhausted.",
      siteUrlChanged: "Preview deployment URL is already being paused or archived.",
    },
    states: {
      start: {
        on: {
          CREATE: {
            to: "pending",
            description: "Registers a preview environment waiting for its first successful web build.",
          },
        },
      },
      pending: {
        description: "Preview is registered and waiting for its first successful web deployment.",
        on: {
          PUBLISH: {
            to: "published",
            effect: "publish",
            description: "Marks the preview published, records its live Convex site origin, and schedules 14-day archival.",
          },
          ARCHIVE_STALE_PUBLISH: {
            to: "archiving",
            effect: "archiveStalePublish",
            job: "pauseRemote",
            description: "Immediately archives and pauses a preview deployment from a build started before the PR closed or branch was deleted.",
          },
        },
      },
      published: {
        description: "Preview has a live web deployment; automatically archives after 14 days without a new web publish.",
        timers: {
          ARCHIVE_DUE: {
            at: "archiveAt",
            description: "Archives the preview and pauses its Convex deployment after 14 days.",
          },
        },
        on: {
          PUBLISH: {
            effect: "publish",
            description: "Refreshes the live site origin and resets the 14-day archival deadline when a newer web build succeeds.",
          },
          ARCHIVE: {
            to: "archiving",
            effect: "archive",
            job: "pauseRemote",
            description: "Starts archiving the preview and pausing its Convex preview deployment.",
          },
          ARCHIVE_STALE_PUBLISH: {
            to: "archiving",
            effect: "archiveStalePublish",
            job: "pauseRemote",
            description: "Immediately archives and pauses a preview deployment from a stale pre-close build.",
          },
          ARCHIVE_DUE: {
            to: "archiving",
            effect: "archive",
            job: "pauseRemote",
            description: "Automatically archives the preview and starts pausing its Convex preview deployment after 14 days.",
          },
        },
      },
      archiving: {
        description: "Preview is archived and pausing its remote Convex preview deployment with automatic backoff retries on transient provider errors.",
        timers: {
          PAUSE_RETRY_DUE: {
            at: "pauseRetryAt",
            description: "Retries pausing the remote Convex preview deployment after a transient failure or watchdog timeout.",
          },
        },
        on: {
          PAUSE_SUCCEEDED: {
            to: "archived",
            guard: "matchesArchival",
            effect: "completeArchive",
            description: "Finalizes archival once Convex confirms the preview deployment is paused (or no longer present).",
          },
          PAUSE_FAILED: [
            {
              guard: ["matchesPauseAttempt", "hasPauseRetriesLeft"],
              effect: "schedulePauseRetry",
              description: "Schedules a backoff retry after a transient Convex pause failure.",
            },
            {
              to: "archived",
              guard: "matchesPauseAttempt",
              effect: "completeArchive",
              description: "Stops retrying once the pause retry budget is exhausted.",
            },
          ],
          PAUSE_RETRY_DUE: [
            {
              guard: "hasPauseRetriesLeft",
              effect: "retryPause",
              job: "pauseRemote",
              description: "Dispatches the next Convex pause attempt while this archival is still current.",
            },
            {
              to: "archived",
              effect: "completeArchive",
              description: "Stops retrying once the pause retry budget is exhausted.",
            },
          ],
          RESUME: {
            to: "published",
            effect: "resume",
            description: "Restores the preview to published with a fresh 14-day window after unpausing Convex.",
          },
          PUBLISH: {
            to: "published",
            effect: "publish",
            description: "Republishes the preview when a new web build succeeds.",
          },
          ARCHIVE_STALE_PUBLISH: {
            guard: "siteUrlChanged",
            effect: "archiveStalePublish",
            job: "pauseRemote",
            description: "Pauses a different Convex deployment URL if a stale pre-close build finished with a new origin.",
          },
        },
      },
      archived: {
        description: "Archived preview older than 14 days with its Convex preview deployment paused; can be resumed via Convex unpause or republished by a new commit.",
        on: {
          RESUME: {
            to: "published",
            effect: "resume",
            description: "Restores the archived preview to published with a fresh 14-day window after unpausing Convex.",
          },
          PUBLISH: {
            to: "published",
            effect: "publish",
            description: "Republishes the archived preview when a new web build succeeds.",
          },
          ARCHIVE_STALE_PUBLISH: {
            to: "archiving",
            guard: "siteUrlChanged",
            effect: "archiveStalePublish",
            job: "pauseRemote",
            description: "Pauses a different Convex deployment URL if a stale pre-close build finished with a new origin.",
          },
        },
      },
    },
  },
  {
    guards: {
      matchesArchival: (_ctx, { state, event }) => state.archivedAt === event.archivedAt,
      matchesPauseAttempt: (_ctx, { state, event }) => state.archivedAt === event.archivedAt && state.pauseAttempts === event.attempt,
      hasPauseRetriesLeft: (_ctx, { state }) => state.pauseAttempts <= V2_PREVIEW_PAUSE_RETRY_DELAYS_MS.length,
      siteUrlChanged: (_ctx, { state, event }) => state.siteUrl !== event.siteUrl,
    },
    effects: {
      publish: async (_ctx, { event }) => {
        const now = Date.now();
        return {
          kind: "published",
          siteUrl: event.siteUrl,
          publishedAt: now,
          archiveAt: now + V2_PREVIEW_ARCHIVE_MS,
        };
      },
      archive: async (_ctx, { state }) => {
        const now = Date.now();
        return {
          kind: "archiving",
          siteUrl: state.siteUrl,
          archivedAt: now,
          pauseAttempts: 1,
          pauseRetryAt: now + V2_PREVIEW_PAUSE_WATCHDOG_MS,
        };
      },
      archiveStalePublish: async (_ctx, { event }) => {
        const now = Date.now();
        return {
          kind: "archiving",
          siteUrl: event.siteUrl,
          archivedAt: now,
          pauseAttempts: 1,
          pauseRetryAt: now + V2_PREVIEW_PAUSE_WATCHDOG_MS,
        };
      },
      completeArchive: async (_ctx, { state }) => ({
        kind: "archived",
        siteUrl: state.siteUrl,
        archivedAt: state.archivedAt,
      }),
      schedulePauseRetry: async (_ctx, { state }) => {
        const delay = V2_PREVIEW_PAUSE_RETRY_DELAYS_MS[state.pauseAttempts - 1] ?? V2_PREVIEW_PAUSE_WATCHDOG_MS;
        return {
          ...state,
          pauseRetryAt: Date.now() + delay,
        };
      },
      retryPause: async (_ctx, { state }) => ({
        ...state,
        pauseAttempts: state.pauseAttempts + 1,
        pauseRetryAt: Date.now() + V2_PREVIEW_PAUSE_WATCHDOG_MS,
      }),
      resume: async (_ctx, { state }) => {
        const now = Date.now();
        return {
          kind: "published",
          siteUrl: state.siteUrl,
          publishedAt: now,
          archiveAt: now + V2_PREVIEW_ARCHIVE_MS,
        };
      },
    },
    jobs: {
      pauseRemote: async (ctx, { id, next }) => {
        if (next.kind === "archiving") {
          await ctx.scheduler.runAfter(0, internal.v2.previews.internal.pauseRemote, {
            previewId: id,
            archivedAt: next.archivedAt,
            attempt: next.pauseAttempts,
          });
        }
      },
    },
  },
);
