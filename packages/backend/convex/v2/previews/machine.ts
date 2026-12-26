import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import schema from "../../schema";

export const V2_PREVIEW_ARCHIVE_MS = 14 * 24 * 60 * 60 * 1000;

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
        RESUME: {},
      },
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
            to: "archived",
            effect: "archive",
            job: "pauseRemote",
            description: "Archives the preview and pauses its Convex preview deployment.",
          },
          ARCHIVE_DUE: {
            to: "archived",
            effect: "archive",
            job: "pauseRemote",
            description: "Automatically archives the preview and pauses its Convex preview deployment after 14 days.",
          },
        },
      },
      archived: {
        description: "Archived preview older than 14 days; can be resumed via Convex unpause or republished by a new commit.",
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
        },
      },
    },
  },
  {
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
      archive: async (_ctx, { state }) => ({
        kind: "archived",
        siteUrl: state.siteUrl,
        archivedAt: Date.now(),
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
        if (next.kind === "archived") {
          await ctx.scheduler.runAfter(0, internal.v2.previews.internal.pauseRemote, { previewId: id });
        }
      },
    },
  },
);
