import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import schema from "../../schema";
import { v2PublishMissingRequirement } from "../../states";

export const v2AppPublish = defineMachine(
  schema,
  {
    name: "v2AppPublish",
    table: "v2AppPublishes",
    description:
      "Per-store mobile publishing readiness and lifecycle for a v2 app, gating on required App Store Connect / TestFlight and Google Play / Play Testing credentials.",
    events: {
      server: {
        BLOCK_MISSING_CREDENTIALS: {
          missing: v.array(v2PublishMissingRequirement),
          message: v.string(),
          checkedAt: v.number(),
        },
        MARK_READY: {
          checkedAt: v.number(),
        },
      },
    },
    states: {
      start: {
        on: {
          BLOCK_MISSING_CREDENTIALS: {
            to: "missing_credentials",
            effect: "enterMissingCredentials",
            description:
              "Creates a publishing record blocked on missing store credentials or TestFlight / Play Testing signing keys.",
          },
          MARK_READY: {
            to: "ready",
            effect: "enterReady",
            description:
              "Creates a publishing record marked ready once required store and testing credentials are present.",
          },
        },
      },
      missing_credentials: {
        description:
          "Publishing cannot proceed until the user connects the required App Store Connect / TestFlight or Google Play / Play Testing credentials.",
        on: {
          BLOCK_MISSING_CREDENTIALS: {
            effect: "enterMissingCredentials",
            description:
              "Refreshes the list of missing store credentials and user guidance after another readiness check.",
          },
          MARK_READY: {
            to: "ready",
            effect: "enterReady",
            description:
              "Marks the store ready for publishing once all required store and testing credentials are connected.",
          },
        },
      },
      ready: {
        description:
          "Required store credentials and TestFlight / Play Testing signing keys are connected and valid.",
        on: {
          MARK_READY: {
            effect: "enterReady",
            description: "Records a fresh credential check while remaining ready to publish.",
          },
          BLOCK_MISSING_CREDENTIALS: {
            to: "missing_credentials",
            effect: "enterMissingCredentials",
            description:
              "Moves back to missing_credentials if store credentials were disconnected or the iOS signing certificate expired.",
          },
        },
      },
    },
  },
  {
    effects: {
      enterMissingCredentials: async (_ctx, { event }) => ({
        kind: "missing_credentials",
        missing: event.missing,
        message: event.message,
        checkedAt: event.checkedAt,
      }),
      enterReady: async (_ctx, { event }) => ({
        kind: "ready",
        checkedAt: event.checkedAt,
      }),
    },
  },
);
