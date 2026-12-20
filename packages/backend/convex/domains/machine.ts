import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import schema from "../schema";
import { convexDomainSyncStatus, domainDnsRecord, domainRoutingMode } from "../states";

export const DOMAIN_RECHECK_INTERVAL_MS = 10 * 60 * 1000;

const pendingDnsPayload = {
  routingMode: v.optional(domainRoutingMode),
  dnsRecords: v.array(domainDnsRecord),
  convexSyncStatus: convexDomainSyncStatus,
  convexPlanNote: v.optional(v.string()),
  statusSummary: v.string(),
  cloudflareHostnameId: v.optional(v.string()),
  checkoutUrl: v.optional(v.string()),
};

const activePayload = {
  routingMode: v.optional(domainRoutingMode),
  dnsRecords: v.array(domainDnsRecord),
  convexSyncStatus: convexDomainSyncStatus,
  convexPlanNote: v.optional(v.string()),
  statusSummary: v.string(),
  convexVerifiedAt: v.optional(v.number()),
  cloudflareHostnameId: v.optional(v.string()),
};

const errorPayload = {
  routingMode: v.optional(domainRoutingMode),
  errorMessage: v.string(),
  dnsRecords: v.array(domainDnsRecord),
  convexSyncStatus: convexDomainSyncStatus,
  convexPlanNote: v.optional(v.string()),
  cloudflareHostnameId: v.optional(v.string()),
  checkoutUrl: v.optional(v.string()),
};

const markPendingTransition = {
  to: "pending_dns" as const,
  effect: "enterPendingDns" as const,
  description: "Updates DNS verification diagnostics while waiting for records and SSL to finish propagating.",
};

const stayPendingTransition = {
  effect: "enterPendingDns" as const,
  description: "Refreshes DNS verification diagnostics while remaining in pending DNS verification.",
};

const markActiveTransition = {
  to: "active" as const,
  effect: "enterActive" as const,
  description: "Marks the custom domain verified and actively routing traffic over HTTPS.",
};

const markErrorTransition = {
  to: "error" as const,
  effect: "enterError" as const,
  description: "Records a recoverable registrar, Convex, or DNS verification error.",
};

const stayErrorTransition = {
  effect: "enterError" as const,
  description: "Updates the error message and DNS diagnostics while remaining in the error state.",
};

const setPrimaryPurchasing = {
  effect: "setPrimaryPurchasing" as const,
  description: "Updates whether this purchasing domain is marked as primary.",
};

const setPrimaryPending = {
  effect: "setPrimaryPending" as const,
  description: "Updates whether this pending domain is marked as primary.",
};

const setPrimaryActive = {
  effect: "setPrimaryActive" as const,
  description: "Updates whether this active domain is marked as primary.",
};

const setPrimaryError = {
  effect: "setPrimaryError" as const,
  description: "Updates whether this errored domain is marked as primary.",
};

export const appDomain = defineMachine(
  schema,
  {
    name: "appDomain",
    table: "appDomains",
    description:
      "A custom domain attached to a Disposabl app, progressing from registrar purchase or external connection through DNS and Convex verification to active HTTPS routing.",
    events: {
      server: {
        START_PURCHASE: {
          registrar: v.string(),
          priceCents: v.optional(v.number()),
        },
        START_CONNECT: pendingDnsPayload,
        MARK_PENDING_DNS: pendingDnsPayload,
        MARK_ACTIVE: activePayload,
        MARK_ERROR: errorPayload,
        SET_PRIMARY: {
          isPrimary: v.boolean(),
        },
      },
    },
    states: {
      start: {
        on: {
          START_PURCHASE: {
            to: "purchasing",
            effect: "startPurchase",
            description: "Starts buying a domain through a registrar before automatically configuring DNS and routing.",
          },
          START_CONNECT: {
            to: "pending_dns",
            effect: "enterPendingDns",
            description: "Connects an existing domain and records the DNS entries required for verification.",
          },
        },
      },
      purchasing: {
        description: "Domain purchase and automated DNS setup are in progress with the registrar.",
        on: {
          MARK_PENDING_DNS: markPendingTransition,
          MARK_ACTIVE: markActiveTransition,
          MARK_ERROR: markErrorTransition,
          SET_PRIMARY: setPrimaryPurchasing,
        },
      },
      pending_dns: {
        description: "Domain is connected to the app and waiting for DNS records, ownership verification, or Convex custom domain validation.",
        on: {
          MARK_PENDING_DNS: stayPendingTransition,
          MARK_ACTIVE: markActiveTransition,
          MARK_ERROR: markErrorTransition,
          SET_PRIMARY: setPrimaryPending,
        },
      },
      active: {
        description: "Domain DNS and ownership checks passed and HTTPS traffic is actively routed to the app.",
        on: {
          MARK_ACTIVE: {
            effect: "refreshActive",
            description: "Refreshes verification timestamps, routing mode, and Convex custom domain sync details on an active domain.",
          },
          MARK_PENDING_DNS: markPendingTransition,
          MARK_ERROR: markErrorTransition,
          SET_PRIMARY: setPrimaryActive,
        },
      },
      error: {
        description: "Domain setup encountered a recoverable error and can be retried or refreshed.",
        on: {
          MARK_PENDING_DNS: markPendingTransition,
          MARK_ACTIVE: markActiveTransition,
          MARK_ERROR: stayErrorTransition,
          SET_PRIMARY: setPrimaryError,
        },
      },
    },
  },
  {
    effects: {
      startPurchase: async (_ctx, { event }) => ({
        kind: "purchasing",
        startedAt: Date.now(),
        registrar: event.registrar,
        ...(event.priceCents !== undefined ? { priceCents: event.priceCents } : {}),
      }),
      enterPendingDns: async (ctx, { row, event }) => {
        const now = Date.now();
        if ("_id" in row) {
          await ctx.db.patch("appDomains", row._id, {
            updatedAt: now,
            ...(event.routingMode ? { routingMode: event.routingMode } : {}),
          });
        }
        return {
          kind: "pending_dns",
          dnsRecords: event.dnsRecords,
          convexSyncStatus: event.convexSyncStatus,
          ...(event.convexPlanNote ? { convexPlanNote: event.convexPlanNote } : {}),
          statusSummary: event.statusSummary,
          lastCheckedAt: now,
          nextCheckAt: now + DOMAIN_RECHECK_INTERVAL_MS,
          ...(event.cloudflareHostnameId ? { cloudflareHostnameId: event.cloudflareHostnameId } : {}),
          ...(event.checkoutUrl ? { checkoutUrl: event.checkoutUrl } : {}),
        };
      },
      enterActive: async (ctx, { row, event }) => {
        const now = Date.now();
        await ctx.db.patch("appDomains", row._id, {
          updatedAt: now,
          ...(event.routingMode ? { routingMode: event.routingMode } : {}),
        });
        return {
          kind: "active",
          dnsRecords: event.dnsRecords,
          convexSyncStatus: event.convexSyncStatus,
          ...(event.convexPlanNote ? { convexPlanNote: event.convexPlanNote } : {}),
          statusSummary: event.statusSummary,
          verifiedAt: now,
          lastCheckedAt: now,
          ...(event.convexVerifiedAt !== undefined ? { convexVerifiedAt: event.convexVerifiedAt } : {}),
          ...(event.cloudflareHostnameId ? { cloudflareHostnameId: event.cloudflareHostnameId } : {}),
        };
      },
      refreshActive: async (ctx, { row, state, event }) => {
        const now = Date.now();
        await ctx.db.patch("appDomains", row._id, {
          updatedAt: now,
          ...(event.routingMode ? { routingMode: event.routingMode } : {}),
        });
        return {
          kind: "active",
          dnsRecords: event.dnsRecords,
          convexSyncStatus: event.convexSyncStatus,
          ...(event.convexPlanNote ? { convexPlanNote: event.convexPlanNote } : {}),
          statusSummary: event.statusSummary,
          verifiedAt: state.verifiedAt,
          lastCheckedAt: now,
          ...(event.convexVerifiedAt !== undefined ? { convexVerifiedAt: event.convexVerifiedAt } : {}),
          ...(event.cloudflareHostnameId ? { cloudflareHostnameId: event.cloudflareHostnameId } : {}),
        };
      },
      enterError: async (ctx, { row, event }) => {
        const now = Date.now();
        await ctx.db.patch("appDomains", row._id, {
          updatedAt: now,
          ...(event.routingMode ? { routingMode: event.routingMode } : {}),
        });
        return {
          kind: "error",
          errorMessage: event.errorMessage,
          dnsRecords: event.dnsRecords,
          convexSyncStatus: event.convexSyncStatus,
          ...(event.convexPlanNote ? { convexPlanNote: event.convexPlanNote } : {}),
          failedAt: now,
          lastCheckedAt: now,
          ...(event.cloudflareHostnameId ? { cloudflareHostnameId: event.cloudflareHostnameId } : {}),
          ...(event.checkoutUrl ? { checkoutUrl: event.checkoutUrl } : {}),
        };
      },
      setPrimaryPurchasing: async (ctx, { row, state, event }) => {
        await ctx.db.patch("appDomains", row._id, { isPrimary: event.isPrimary, updatedAt: Date.now() });
        return state;
      },
      setPrimaryPending: async (ctx, { row, state, event }) => {
        await ctx.db.patch("appDomains", row._id, { isPrimary: event.isPrimary, updatedAt: Date.now() });
        return state;
      },
      setPrimaryActive: async (ctx, { row, state, event }) => {
        await ctx.db.patch("appDomains", row._id, { isPrimary: event.isPrimary, updatedAt: Date.now() });
        return state;
      },
      setPrimaryError: async (ctx, { row, state, event }) => {
        await ctx.db.patch("appDomains", row._id, { isPrimary: event.isPrimary, updatedAt: Date.now() });
        return state;
      },
    },
  },
);
