import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import schema, {
  cloudflareConnection,
  convexConnection,
  githubConnection,
  googleCloudConnection,
  posthogConnection,
} from "../schema";

export const CONNECTION_FLOW_TTL_MS = 10 * 60_000;

export const connectionFlowMachine = defineMachine(
  schema,
  {
    name: "connectionFlow",
    table: "connectionFlows",
    description:
      "Short-lived GitHub, Convex, Cloudflare, Google Cloud, or PostHog OAuth handshake from link generation through one-time claim and persistence.",
    events: {
      server: {
        START: { stateHash: v.string(), codeVerifier: v.optional(v.string()) },
        CLAIM: {},
        COMPLETE: {
          connection: v.union(
            v.object({ github: githubConnection }),
            v.object({ convex: convexConnection }),
            v.object({ cloudflare: cloudflareConnection }),
            v.object({ googleCloud: googleCloudConnection }),
            v.object({ posthog: posthogConnection }),
          ),
        },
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
            description: "Creates a private OAuth link valid for 10 minutes.",
          },
        },
      },
      pending: {
        description: "Awaiting the one-time OAuth callback with the matching state hash.",
        timers: {
          EXPIRE: {
            at: "expiresAt",
            after: CONNECTION_FLOW_TTL_MS,
            description: "Expires an unused link after 10 minutes.",
          },
        },
        on: {
          CLAIM: {
            to: "claimed",
            guard: "notExpired",
            effect: "claim",
            description: "Consumes the one-time state hash on callback.",
          },
          SUPERSEDE: {
            to: "superseded",
            description: "Invalidates an older pending link on restart or disconnect.",
          },
          EXPIRE: {
            to: "expired",
            description: "Marks the pending link expired after 10 minutes.",
          },
        },
      },
      claimed: {
        description: "Callback claimed the state hash and is exchanging the authorization code.",
        timers: {
          EXPIRE: {
            at: "expiresAt",
            description: "Expires a claimed flow if exchange misses the deadline.",
          },
        },
        on: {
          COMPLETE: {
            to: "completed",
            guard: ["notExpired", "providerMatches"],
            effect: "complete",
            job: "resumePausedApps",
            description:
              "Saves verified credentials on connections and auto-resumes paused app creations.",
          },
          SUPERSEDE: {
            to: "superseded",
            description: "Invalidates an in-flight claimed flow on restart or disconnect.",
          },
          EXPIRE: {
            to: "expired",
            description: "Marks a claimed flow expired if persistence missed the deadline.",
          },
        },
      },
      completed: { description: "Verified credentials were saved to connections." },
      superseded: { description: "Replaced by a newer flow or explicit disconnect." },
      expired: { description: "Expired after the 10-minute connection window elapsed." },
    },
  },
  {
    guards: {
      notExpired: (_ctx, { state }) => state.expiresAt > Date.now(),
      providerMatches: (_ctx, { row, event }) =>
        row.provider ===
        ("github" in event.connection
          ? "github"
          : "convex" in event.connection
            ? "convex"
            : "cloudflare" in event.connection
              ? "cloudflare"
              : "googleCloud" in event.connection
                ? "googleCloud"
                : "posthog"),
    },
    effects: {
      start: async (_ctx, { event }) => ({
        kind: "pending",
        stateHash: event.stateHash,
        ...(event.codeVerifier ? { codeVerifier: event.codeVerifier } : {}),
      }),
      claim: async (_ctx, { state }) => ({
        kind: "claimed",
        ...(state.codeVerifier ? { codeVerifier: state.codeVerifier } : {}),
        claimedAt: Date.now(),
        expiresAt: state.expiresAt,
      }),
      complete: async (ctx, { row, event }) => {
        const existing = await ctx.db
          .query("connections")
          .withIndex("by_userId", (q) => q.eq("userId", row.userId))
          .unique();
        if (existing) await ctx.db.patch("connections", existing._id, event.connection);
        else await ctx.db.insert("connections", { userId: row.userId, ...event.connection });
        return { kind: "completed", completedAt: Date.now() };
      },
    },
    jobs: {
      resumePausedApps: async (ctx, { row }) => {
        if (row.provider === "googleCloud") {
          await ctx.runMutation(internal.notifications.internal.resumeAwaiting, {
            userId: row.userId,
            provider: "androidPush",
          });
          return;
        }
        if (row.provider === "posthog") {
          await ctx.scheduler.runAfter(0, internal.analytics.internal.resumePendingApps, {
            userId: row.userId,
          });
          return;
        }
        await ctx.runMutation(internal.apps.internal.resumePausedForUser, { userId: row.userId });
      },
    },
  },
);
