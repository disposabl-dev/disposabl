import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { mutation } from "../functions";
import { domainRoutingMode, presentedAppDomain } from "../states";
import {
  buyDomainImpl,
  buyResultValidator,
  connectDomainImpl,
  listAppDomainsView,
  listResultValidator,
  refreshDomainsImpl,
  refreshResultValidator,
  removeDomainImpl,
  searchDomainsImpl,
  searchResultValidator,
  type PresentedAppDomain,
} from "./internal";

export const list = query({
  args: { appId: v.id("v2Apps") },
  returns: v.union(listResultValidator, v.null()),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    return userId ? listAppDomainsView(ctx, userId, appId) : null;
  },
});

export const search = action({
  args: { query: v.string(), tlds: v.optional(v.array(v.string())) },
  returns: searchResultValidator,
  handler: async (ctx, { query: q, tlds }) => searchDomainsImpl(ctx, await requireUserId(ctx), q, tlds),
});

export const connect = action({
  args: {
    appId: v.id("v2Apps"),
    domain: v.string(),
    routingMode: v.optional(domainRoutingMode),
  },
  returns: presentedAppDomain,
  handler: async (ctx, { appId, domain, routingMode }) =>
    connectDomainImpl(ctx, await requireUserId(ctx), appId, domain, routingMode),
});

export const buy = action({
  args: {
    appId: v.id("v2Apps"),
    domain: v.string(),
    maxPriceCents: v.optional(v.number()),
    routingMode: v.optional(domainRoutingMode),
  },
  returns: buyResultValidator,
  handler: async (ctx, { appId, domain, maxPriceCents, routingMode }) =>
    buyDomainImpl(ctx, await requireUserId(ctx), appId, domain, maxPriceCents, routingMode),
});

export const refresh = action({
  args: {
    appId: v.id("v2Apps"),
    domainId: v.optional(v.id("appDomains")),
    syncConvex: v.optional(v.boolean()),
  },
  returns: refreshResultValidator,
  handler: async (ctx, { appId, domainId, syncConvex }) =>
    refreshDomainsImpl(ctx, await requireUserId(ctx), appId, domainId, syncConvex ?? false),
});

export const setPrimary = mutation({
  args: { appId: v.id("v2Apps"), domainId: v.id("appDomains") },
  returns: presentedAppDomain,
  handler: async (ctx, { appId, domainId }): Promise<PresentedAppDomain> =>
    ctx.runMutation(internal.domains.internal.setPrimary, {
      userId: await requireUserId(ctx),
      appId,
      domainId,
    }),
});

export const remove = action({
  args: { appId: v.id("v2Apps"), domainId: v.id("appDomains") },
  returns: v.object({ removed: v.boolean(), hostname: v.optional(v.string()) }),
  handler: async (ctx, { appId, domainId }) =>
    removeDomainImpl(ctx, await requireUserId(ctx), appId, domainId),
});
