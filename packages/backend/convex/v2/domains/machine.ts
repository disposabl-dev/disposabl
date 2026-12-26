import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import schema from "../../schema";

export const V2_DOMAIN_RECHECK_DELAYS_MS = [
  2 * 60_000,
  4 * 60_000,
  5 * 60_000,
  10 * 60_000,
  15 * 60_000,
  30 * 60_000,
  60 * 60_000,
  6 * 60 * 60_000,
] as const;

const recheckDelay = (checkCount: number) =>
  V2_DOMAIN_RECHECK_DELAYS_MS[checkCount] ??
  V2_DOMAIN_RECHECK_DELAYS_MS[V2_DOMAIN_RECHECK_DELAYS_MS.length - 1];

export const v2Domain = defineMachine(
  schema,
  {
    name: "v2Domain",
    table: "v2Domains",
    description:
      "A custom domain attached to a Convex deployment, starting unverified with automatic DNS recheck backoff until Convex verifies it permanently.",
    events: {
      server: {
        LINK: {},
        LINK_VERIFIED: { verifiedAt: v.number() },
        SYNC_UNVERIFIED: {},
        MARK_VERIFIED: { verifiedAt: v.number() },
      },
    },
    states: {
      start: {
        on: {
          LINK: {
            to: "unverified",
            effect: "startUnverified",
            description: "Links a custom domain in the unverified state and schedules automatic DNS verification checks.",
          },
          LINK_VERIFIED: {
            to: "verified",
            effect: "startVerified",
            description: "Links a custom domain that Convex has already verified.",
          },
        },
      },
      unverified: {
        description:
          "Domain is registered on Convex and waiting for DNS records to propagate and pass Convex validation. Can still be removed while unverified.",
        timers: {
          RECHECK: {
            at: "nextCheckAt",
            description: "Triggers a background Convex custom domain revalidation check with exponential backoff.",
          },
        },
        on: {
          SYNC_UNVERIFIED: {
            effect: "refreshUnverified",
            description: "Records a live verification check that is still unverified and resets the recheck schedule.",
          },
          MARK_VERIFIED: {
            to: "verified",
            effect: "enterVerified",
            description: "Marks the domain verified once Convex confirms DNS ownership and routing.",
          },
          RECHECK: {
            effect: "bumpRecheck",
            job: "enqueueVerify",
            description: "Advances the backoff recheck deadline and schedules a background Convex verification check.",
          },
        },
      },
      verified: {
        description:
          "Domain has been verified by Convex and is permanently locked against modification or removal.",
      },
    },
  },
  {
    effects: {
      startUnverified: async () => {
        const now = Date.now();
        return {
          kind: "unverified",
          lastCheckedAt: now,
          nextCheckAt: now + recheckDelay(0),
          checkCount: 0,
        };
      },
      startVerified: async (_ctx, { event }) => {
        const now = Date.now();
        return {
          kind: "verified",
          verifiedAt: event.verifiedAt,
          lastCheckedAt: now,
        };
      },
      refreshUnverified: async () => {
        const now = Date.now();
        return {
          kind: "unverified",
          lastCheckedAt: now,
          nextCheckAt: now + recheckDelay(0),
          checkCount: 0,
        };
      },
      bumpRecheck: async (_ctx, { state }) => {
        const now = Date.now();
        const nextCount = state.checkCount + 1;
        return {
          kind: "unverified",
          lastCheckedAt: now,
          nextCheckAt: now + recheckDelay(nextCount),
          checkCount: nextCount,
        };
      },
      enterVerified: async (_ctx, { event }) => ({
        kind: "verified",
        verifiedAt: event.verifiedAt,
        lastCheckedAt: Date.now(),
      }),
    },
    jobs: {
      enqueueVerify: async (ctx, { id }) => {
        await ctx.scheduler.runAfter(0, internal.v2.domains.internal.verifyScheduled, { domainId: id });
      },
    },
  },
);
