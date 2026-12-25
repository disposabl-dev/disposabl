import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import schema, { v2Convex, v2Github } from "../../schema";

export const V2_CONNECTION_FLOW_TTL_MS = 10 * 60_000;

export const v2ConnectionFlow = defineMachine(
  schema,
  {
    name: "v2ConnectionFlow",
    table: "v2ConnectionFlows",
    description: "Short-lived v2 GitHub or Convex OAuth handshake from link generation through one-time claim and persistence.",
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
          START: { to: "pending", effect: "start", description: "Creates a new private v2 OAuth connection link valid for 10 minutes." },
        },
      },
      pending: {
        description: "Awaiting the one-time OAuth callback with the matching state hash.",
        timers: { EXPIRE: { at: "expiresAt", after: V2_CONNECTION_FLOW_TTL_MS, description: "Expires an unused v2 connection link after 10 minutes." } },
        on: {
          CLAIM: { to: "claimed", guard: "notExpired", effect: "claim", description: "Consumes the one-time state hash when the OAuth callback arrives." },
          SUPERSEDE: { to: "superseded", description: "Invalidates an older pending link when a fresh flow starts or disconnects." },
          EXPIRE: { to: "expired", description: "Marks the pending link expired after 10 minutes." },
        },
      },
      claimed: {
        description: "Callback claimed the state hash and is exchanging the authorization code.",
        timers: { EXPIRE: { at: "expiresAt", description: "Expires a claimed flow if credential exchange misses the original deadline." } },
        on: {
          COMPLETE: { to: "completed", guard: ["notExpired", "providerMatches"], effect: "complete", description: "Persists the verified connection on v2Connections." },
          SUPERSEDE: { to: "superseded", description: "Invalidates an in-flight claimed flow when superseded or disconnected." },
          EXPIRE: { to: "expired", description: "Marks a claimed flow expired if persistence did not complete in time." },
        },
      },
      completed: { description: "Verified credentials were saved to v2Connections." },
      superseded: { description: "Replaced by a newer flow or explicit disconnect." },
      expired: { description: "Expired after the 10-minute connection window elapsed." },
    },
  },
  {
    guards: {
      notExpired: (_ctx, { state }) => state.expiresAt > Date.now(),
      providerMatches: (_ctx, { row, event }) => row.provider === ("github" in event.connection ? "github" : "convex"),
    },
    effects: {
      start: async (_ctx, { event }) => ({ kind: "pending", stateHash: event.stateHash }),
      claim: async (_ctx, { state }) => ({ kind: "claimed", claimedAt: Date.now(), expiresAt: state.expiresAt }),
      complete: async (ctx, { row, event }) => {
        const existing = await ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", row.userId)).unique();
        if (existing) await ctx.db.patch("v2Connections", existing._id, event.connection);
        else await ctx.db.insert("v2Connections", { userId: row.userId, ...event.connection });
        return { kind: "completed", completedAt: Date.now() };
      },
    },
  },
);
