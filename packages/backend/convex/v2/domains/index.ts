import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { action, query } from "../../_generated/server";
import { v2AppId } from "../../schema";
import {
  buyDomainImpl,
  buyResultValidator,
  linkDomainImpl,
  listAppDomainsView,
  listResultValidator,
  presentedDomainValidator,
  removeDomainImpl,
  removeResultValidator,
  searchDomainsImpl,
  searchResultValidator,
} from "./internal";

export const list = query({
  args: { appId: v2AppId },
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

export const link = action({
  args: { appId: v2AppId, domain: v.string() },
  returns: presentedDomainValidator,
  handler: async (ctx, { appId, domain }) =>
    linkDomainImpl(ctx, await requireUserId(ctx), appId, domain),
});

export const buy = action({
  args: {
    appId: v2AppId,
    domain: v.string(),
    maxPriceCents: v.optional(v.number()),
    autoRenew: v.optional(v.boolean()),
  },
  returns: buyResultValidator,
  handler: async (ctx, { appId, domain, maxPriceCents, autoRenew }) =>
    buyDomainImpl(ctx, await requireUserId(ctx), appId, domain, { maxPriceCents, autoRenew }),
});

export const remove = action({
  args: {
    appId: v2AppId,
    domain: v.optional(v.string()),
    domainId: v.optional(v.id("v2Domains")),
  },
  returns: removeResultValidator,
  handler: async (ctx, { appId, domain, domainId }) =>
    removeDomainImpl(ctx, await requireUserId(ctx), appId, { domain, domainId }),
});
