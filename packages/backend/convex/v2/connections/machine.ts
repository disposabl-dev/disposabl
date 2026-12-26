import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import schema, { v2Cloudflare, v2Convex, v2Github } from "../../schema";

export const V2_CONNECTION_FLOW_TTL_MS = 10 * 60_000;

export const v2ConnectionFlow = defineMachine(
  schema,
  {
    name: "v2ConnectionFlow",
    table: "v2ConnectionFlows",
    description: "Short-lived v2 GitHub, Convex, or Cloudflare OAuth handshake from link generation through one-time claim and persistence.",
    events: {
      server: {
        START: { stateHash: v.string() },
        CLAIM: {},
        COMPLETE: {
          connection: v.union(
            v.object({ github: v2Github }),
            v.object({ convex: v2Convex }),
            v.object({ cloudflare: v2Cloudflare }),
          ),
        },
        SUPERSEDE: {},
      },
    },
    guards: { notExpired: "Connection link has expired.", providerMatches: "Connection payload does not match the flow provider." },
    states: {
      start: { on: { START: { to: "pending", effect: "start", description: "Creates a private v2 OAuth link valid for 10 minutes." } } },
      pending: {
        description: "Awaiting the one-time OAuth callback with the matching state hash.",
        timers: { EXPIRE: { at: "expiresAt", after: V2_CONNECTION_FLOW_TTL_MS, description: "Expires an unused link after 10 minutes." } },
        on: {
          CLAIM: { to: "claimed", guard: "notExpired", effect: "claim", description: "Consumes the one-time state hash on callback." },
          SUPERSEDE: { to: "superseded", description: "Invalidates an older pending link on restart or disconnect." },
          EXPIRE: { to: "expired", description: "Marks the pending link expired after 10 minutes." },
        },
      },
      claimed: {
        description: "Callback claimed the state hash and is exchanging the authorization code.",
        timers: { EXPIRE: { at: "expiresAt", description: "Expires a claimed flow if exchange misses the deadline." } },
        on: {
          COMPLETE: {
            to: "completed",
            guard: ["notExpired", "providerMatches"],
            effect: "complete",
            job: "resumePausedApps",
            description: "Saves verified credentials on v2Connections and auto-resumes paused v2 app creations.",
          },
          SUPERSEDE: { to: "superseded", description: "Invalidates an in-flight claimed flow on restart or disconnect." },
          EXPIRE: { to: "expired", description: "Marks a claimed flow expired if persistence missed the deadline." },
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
      providerMatches: (_ctx, { row, event }) =>
        row.provider ===
        ("github" in event.connection ? "github" : "convex" in event.connection ? "convex" : "cloudflare"),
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
    jobs: {
      resumePausedApps: async (ctx, { row }) => {
        await ctx.runMutation(internal.v2.apps.internal.resumePausedForUser, { userId: row.userId });
      },
    },
  },
);
