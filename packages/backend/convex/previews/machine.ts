import { defineMachine } from "@convex-dev/state-machines";
import schema from "../schema";

const publishTransition = {
  to: "published" as const,
  effect: "publish" as const,
  description: "Marks the preview live when its latest web deployment succeeds.",
};

const refreshPublishedTransition = {
  effect: "publish" as const,
  description: "Refreshes the publish timestamp when a subsequent latest web deployment succeeds.",
};

const stayPendingTransition = {
  description: "Keeps the preview pending when a newer web deployment run starts or fails.",
};

const moveToPendingTransition = {
  to: "pending" as const,
  description: "Moves the preview back to pending when a newer web deployment run starts or fails.",
};

export const preview = defineMachine(
  schema,
  {
    name: "preview",
    table: "previews",
    description:
      "A branch or pull request preview environment, moving between pending and published as its latest web deployment finishes until archived.",
    events: {
      server: {
        CREATE: {},
        SYNC_PUBLISHED: {},
        SYNC_PENDING: {},
        ARCHIVE: {},
      },
      deployment: {
        WEB_PUBLISHED: {},
        WEB_PENDING: {},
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
        description: "Preview exists and is waiting for a successful web deployment.",
        on: {
          WEB_PUBLISHED: publishTransition,
          SYNC_PUBLISHED: publishTransition,
          WEB_PENDING: stayPendingTransition,
          SYNC_PENDING: stayPendingTransition,
          ARCHIVE: {
            to: "archived",
            effect: "archive",
            description: "Archives the preview environment permanently.",
          },
        },
      },
      published: {
        description: "Preview has a live published web build.",
        on: {
          WEB_PUBLISHED: refreshPublishedTransition,
          SYNC_PUBLISHED: refreshPublishedTransition,
          WEB_PENDING: moveToPendingTransition,
          SYNC_PENDING: moveToPendingTransition,
          ARCHIVE: {
            to: "archived",
            effect: "archive",
            description: "Archives the published preview environment permanently.",
          },
        },
      },
      archived: {
        description: "Archived preview environment; later deployment updates are ignored.",
      },
    },
  },
  {
    effects: {
      publish: async () => ({ kind: "published", publishedAt: Date.now() }),
      archive: async () => ({ kind: "archived", archivedAt: Date.now() }),
    },
  },
);
