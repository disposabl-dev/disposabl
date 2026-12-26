import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import schema from "../../schema";

export const v2Preview = defineMachine(
  schema,
  {
    name: "v2Preview",
    table: "v2Previews",
    description: "A branch or pull request preview environment for a v2 app, moving from pending to published once its web build succeeds.",
    events: {
      server: {
        CREATE: {},
        PUBLISH: { siteUrl: v.string() },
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
            description: "Marks the preview published and records its live Convex site origin.",
          },
        },
      },
      published: {
        description: "Preview has a live web deployment and retains its site origin while newer commits build.",
        on: {
          PUBLISH: {
            effect: "publish",
            description: "Refreshes the live site origin and publish timestamp when a newer web build succeeds.",
          },
        },
      },
    },
  },
  {
    effects: {
      publish: async (_ctx, { event }) => ({
        kind: "published",
        siteUrl: event.siteUrl,
        publishedAt: Date.now(),
      }),
    },
  },
);
