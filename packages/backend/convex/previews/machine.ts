import { defineMachine } from "@convex-dev/state-machines";
import schema from "../schema";

export const preview = defineMachine(
  schema,
  {
    name: "preview",
    table: "previews",
    description:
      "A branch or pull request preview environment, moving between pending and published as web deployments finish until archived.",
    events: {
      server: {
        CREATE: {},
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
          WEB_PUBLISHED: {
            to: "published",
            effect: "publish",
            description: "Marks the preview live when its web deployment succeeds.",
          },
          WEB_PENDING: {
            description: "Keeps the preview pending when a newer web deployment run begins.",
          },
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
          WEB_PUBLISHED: {
            effect: "publish",
            description: "Refreshes the publish timestamp when a subsequent web deployment succeeds.",
          },
          WEB_PENDING: {
            to: "pending",
            description: "Moves the preview back to pending when a newer web deployment run starts.",
          },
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
