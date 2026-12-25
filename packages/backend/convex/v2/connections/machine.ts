import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import schema, { v2Convex, v2Github } from "../../schema";

export const V2_CONNECTION_FLOW_TTL_MS = 10 * 60_000;

export const v2ConnectionFlow = defineMachine(
  schema,
  {
    name: "v2ConnectionFlow",
    table: "v2ConnectionFlows",
    description:
      "A short-lived v2 GitHub or Convex OAuth connection handshake, from link generation through one-time callback claim and v2Connections persistence.",
    events: {
      server: {
        START: { stateHash: v.string() },
        CLAIM: {},
        COMPLETE: { connection: v.union(v.object({ github: v2Github }), v.object({ convex: v2Convex })) },
        SUPERSEDE: {},
      },
    },
    guards: {
      notExpired: "Connection link has expired.",
      providerMatches: "Connection payload does not match the flow provider.",
    },
    states: {
      start: {
        on: {
          START: {
            to: "pending",
            effect: "start",
            description: "Creates a new private v2 OAuth connection link valid for 10 minutes.",
          },
        },
      },
      pending: {
        description: "Awaiting the one-time OAuth callback with the matching state hash.",
        timers: {
          EXPIRE: {
            at: "expiresAt",
            after: V2_CONNECTION_FLOW_TTL_MS,
            description: "Expires an unused v2 connection link after 10 minutes.",
          },
        },
        on: {
          CLAIM: {
            to: "claimed",
            guard: "notExpired",
            effect: "claim",
            description: "Consumes the one-time state hash when the OAuth callback arrives.",
          },
          SUPERSEDE: {
            to: "superseded",
            description: "Invalidates an older pending link when the user starts a fresh v2 flow for the same provider.",
          },
          EXPIRE: {
            to: "expired",
            description: "Marks the pending connection link expired once its 10-minute window elapses.",
          },
        },
      },
      claimed: {
        description: "OAuth callback claimed the state hash and is exchanging the authorization code for credentials.",
        timers: {
          EXPIRE: {
            at: "expiresAt",
            description: "Expires a claimed flow if credential exchange never completes before the original deadline.",
          },
        },
        on: {
          COMPLETE: {
            to: "completed",
            guard: ["notExpired", "providerMatches"],
            effect: "complete",
            description: "Persists the verified GitHub or Convex connection on the user's v2Connections record and finishes the flow.",
          },
          SUPERSEDE: {
            to: "superseded",
            description: "Invalidates an in-flight claimed flow when a newer v2 connection flow is started.",
          },
          EXPIRE: {
            to: "expired",
            description: "Marks a claimed flow expired if credential persistence never completed in time.",
          },
        },
      },
      completed: {
        description: "Verified credentials were saved to the user's v2Connections record.",
      },
      superseded: {
        description: "Replaced by a newer v2 connection flow for the same user and provider.",
      },
      expired: {
        description: "Expired after the 10-minute connection window elapsed.",
      },
    },
  },
  {
    guards: {
      notExpired: (_ctx, { state }) => state.expiresAt > Date.now(),
      providerMatches: (_ctx, { row, event }) =>
        row.provider === ("github" in event.connection ? "github" : "convex"),
    },
    effects: {
      start: async (_ctx, { event }) => ({
        kind: "pending",
        stateHash: event.stateHash,
      }),
      claim: async (_ctx, { state }) => ({
        kind: "claimed",
        claimedAt: Date.now(),
        expiresAt: state.expiresAt,
      }),
      complete: async (ctx, { row, event }) => {
        const existing = await ctx.db
          .query("v2Connections")
          .withIndex("by_userId", (q) => q.eq("userId", row.userId))
          .unique();
        if (existing) {
          await ctx.db.patch("v2Connections", existing._id, event.connection);
        } else {
          await ctx.db.insert("v2Connections", { userId: row.userId, ...event.connection });
        }
        return { kind: "completed", completedAt: Date.now() };
      },
    },
  },
);
