import { checkValue } from "@convex-dev/mcp";
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { sha256Base64Url } from "@disposabl/kit/server/feedback";
import { validateContent, validateEndpoint, validateReceipt } from "@disposabl/kit/server/notifications/message";
import {
  notificationReceiptPath,
  pushRequest,
  relayUrl,
  result,
  type PushRequest,
  type Result,
} from "@disposabl/kit/server/notifications/schema";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import { internalMutation, internalQuery } from "../functions";
import {
  appVerifiedOrigins,
  resolveReadyAppBySiteUrl,
  siteUrlFromCloudIssuer,
  verifySignedRelayRequest,
} from "../lib/relay";

const limits = new RateLimiter(components.rateLimiter, {
  pushes: { kind: "token bucket", rate: 600, period: MINUTE, capacity: 120 },
});
const binding = { appId: v.id("apps"), userId: v.id("users") };
const receipt = v.id("pushReceipts");
// Strictly exceeds max bounded sender runtime (OAuth 10s + FCM 15s across up to 2 passes <= 60s)
// while staying under the starter's 90s delivery watchdog timeout.
const IN_FLIGHT_WINDOW_MS = 75_000;
const MAX_PUSH_BODY_BYTES = 12_000;

// Only registered root deployments can spend a team's push credentials. A PR
// preview can execute arbitrary branch code and is never a production sender.
export const lookup = internalQuery({
  args: { issuer: v.string() },
  returns: v.union(v.null(), v.object({ ...binding, receiptUrls: v.array(v.string()) })),
  handler: async (ctx, { issuer }) => {
    const site = siteUrlFromCloudIssuer(issuer);
    if (!site) return null;
    const app = await resolveReadyAppBySiteUrl(ctx, site);
    if (!app) return null;
    const origins = await appVerifiedOrigins(ctx, app, site);
    return { appId: app._id, userId: app.userId, receiptUrls: origins.map((o) => o + notificationReceiptPath) };
  },
});

export const reserve = internalMutation({
  args: { appId: binding.appId, site: v.optional(v.string()), deliveryId: v.string(), attempt: v.number(), digest: v.string() },
  returns: v.union(v.object({ receipt }), v.object({ result })),
  handler: async (ctx, { appId, site, deliveryId, attempt, digest }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.state.kind !== "ready" || (site && app.state.convex.siteUrl !== site)) {
      return { result: { status: "failed" as const, code: "provider_disabled" } };
    }
    const last = await ctx.db
      .query("pushReceipts")
      .withIndex("by_delivery", (q) => q.eq("appId", appId).eq("deliveryId", deliveryId))
      .order("desc")
      .first();
    if (last) {
      if (last.attempt === attempt && last.digest !== digest) {
        return { result: { status: "failed" as const, code: "delivery_conflict" } };
      }
      if (last.result && (last.result.status !== "retry" || last.attempt >= attempt)) {
        return { result: last.result };
      }
      const remaining = last._creationTime + IN_FLIGHT_WINDOW_MS - Date.now();
      if (last.attempt >= attempt || (!last.result && remaining > 0)) {
        return { result: { status: "retry" as const, code: "in_flight", retryAfterMs: Math.max(5_000, remaining) } };
      }
    }
    const limit = await limits.limit(ctx, "pushes", { key: appId });
    if (!limit.ok) {
      return { result: { status: "retry" as const, code: "rate_limited", retryAfterMs: limit.retryAfter } };
    }
    return { receipt: await ctx.db.insert("pushReceipts", { appId, deliveryId, attempt, digest }) };
  },
});

export const record = internalMutation({
  args: { receipt, result },
  returns: v.null(),
  handler: async (ctx, { receipt, result }) => {
    if (await ctx.db.get("pushReceipts", receipt)) await ctx.db.patch("pushReceipts", receipt, { result });
    return null;
  },
});

export const prune = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const rows = await ctx.db
      .query("pushReceipts")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", Date.now() - 86_400_000))
      .take(500);
    await Promise.all(rows.map((row) => ctx.db.delete("pushReceipts", row._id)));
    if (rows.length === 500) await ctx.scheduler.runAfter(0, internal.notifications.relay.prune, {});
    return null;
  },
});

export const purgeAppReceipts = internalMutation({
  args: { appId: binding.appId },
  returns: v.null(),
  handler: async (ctx, { appId }): Promise<null> => {
    const rows = await ctx.db
      .query("pushReceipts")
      .withIndex("by_delivery", (q) => q.eq("appId", appId))
      .take(500);
    await Promise.all(rows.map((row) => ctx.db.delete("pushReceipts", row._id)));
    if (rows.length === 500) {
      await ctx.scheduler.runAfter(0, internal.notifications.relay.purgeAppReceipts, { appId });
    }
    return null;
  },
});

const error = (status: number) =>
  Response.json({ error: status === 401 ? "unauthorized" : "invalid_request" }, { status });

export const relay = httpAction(async (ctx, request): Promise<Response> => {
  const auth = await verifySignedRelayRequest({
    request,
    maxBodyBytes: MAX_PUSH_BODY_BYTES,
    resolveTarget: (issuer) => ctx.runQuery(internal.notifications.relay.lookup, { issuer }),
    getExpectedAudiences: () => [relayUrl],
    maxExpWindowMs: 330_000,
    onError: (status) => error(status),
  });
  if (!auth.ok) return auth.response;

  let message: PushRequest;
  try {
    const parsed = checkValue(pushRequest, JSON.parse(auth.rawBody));
    if (!parsed.ok) return error(400);
    message = parsed.value as PushRequest;
    if (
      message.deliveryId !== auth.reportId ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(auth.reportId) ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(message.notificationId) ||
      !Number.isInteger(message.attempt) ||
      message.attempt < 1 ||
      message.attempt > 6 ||
      message.endpoint.platform === "web"
    ) {
      return error(400);
    }
    validateEndpoint(message.endpoint);
    validateContent(message.content);
    validateReceipt(message.receiptToken, message.receiptUrl);
    if (message.receiptUrl !== undefined || message.receiptToken !== undefined) {
      if (
        !message.receiptToken ||
        !message.receiptUrl ||
        !auth.target.receiptUrls.includes(message.receiptUrl) ||
        message.endpoint.platform !== "ios"
      ) {
        return error(400);
      }
    }
  } catch {
    return error(400);
  }

  const site = siteUrlFromCloudIssuer(auth.issuer);
  if (!site) return error(401);
  const claim = await ctx.runMutation(internal.notifications.relay.reserve, {
    appId: auth.target.appId,
    site,
    deliveryId: auth.reportId,
    attempt: message.attempt,
    digest: await sha256Base64Url(auth.rawBody),
  });
  if (claim.result) return Response.json(claim.result);

  let outcome: Result;
  try {
    outcome = await ctx.runAction(internal.notifications.sender.send, {
      appId: auth.target.appId,
      userId: auth.target.userId,
      issuer: auth.issuer,
      message,
    });
  } catch {
    outcome = { status: "retry", code: "provider_unavailable" };
  }
  await ctx.runMutation(internal.notifications.relay.record, { receipt: claim.receipt, result: outcome });
  return Response.json(outcome);
});
