import { checkValue } from "@convex-dev/mcp";
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import {
  buildFeedbackIssue,
  feedbackRelayPath,
  feedbackRelayPayload,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_FEEDBACK_TITLE_LENGTH,
  mintGitHubAppToken,
  normalizeIssuerOrigin,
  publishToGitHub,
  sha256Base64Url,
  triageFeedbackWithDecisionModel,
  type FeedbackDecisionOptions,
  type FeedbackRelayPayload,
} from "@disposabl/kit/server/feedback";
import { v } from "convex/values";
import type { JSONWebKeySet } from "jose";
import { components, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { env, httpAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { readAccount } from "./lib/account";
import { appGithub } from "./lib/github";
import {
  appVerifiedOrigins,
  resolveReadyAppBySiteUrl,
  siteUrlFromCloudIssuer,
  uniqueOrigins,
  verifySignedRelayRequest,
} from "./lib/relay";

export const DISPOSABL_SITE_URL = "https://www.disposabl.dev";

const REPORT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_FEEDBACK_MESSAGE_LENGTH = 16_000;
const MAX_FEEDBACK_CONTEXT_LENGTH = 16_000;
const MAX_ENCODED_ATTACHMENT_LENGTH = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4;
export const MAX_RELAY_BODY_BYTES = MAX_ATTACHMENTS * MAX_ENCODED_ATTACHMENT_LENGTH + 128_000;
const IN_FLIGHT_WINDOW_MS = 60_000;
const RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1000;

const feedbackLimits = new RateLimiter(components.rateLimiter, {
  feedbackPerIssuer: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 30 },
  feedbackGlobal: { kind: "fixed window", rate: 200, period: MINUTE, shards: 4 },
});

const relayTarget = v.object({
  githubOwner: v.string(),
  githubRepoName: v.string(),
  githubRepositoryId: v.number(),
  installationId: v.optional(v.string()),
  expectedAudiences: v.array(v.string()),
});

const feedbackReceiptResult = v.object({
  aiProcessed: v.boolean(),
  issueNumber: v.number(),
  issueUrl: v.string(),
  deduplicated: v.boolean(),
});

async function resolveInstallationId(
  ctx: QueryCtx,
  userId: Doc<"apps">["userId"],
  gh: { owner: string; installationId: string },
): Promise<string> {
  const accountGh = (await readAccount(ctx, userId))?.github;
  return accountGh && accountGh.owner.toLowerCase() === gh.owner.toLowerCase()
    ? accountGh.installationId
    : gh.installationId;
}

function validateRelayPayload(payload: FeedbackRelayPayload): { message: string; title?: string } | null {
  if (!REPORT_ID_RE.test(payload.reportId)) return null;
  const message = payload.message.trim();
  if (!message || message.length > MAX_FEEDBACK_MESSAGE_LENGTH) return null;
  const title = payload.title?.trim();
  if (title && title.length > MAX_FEEDBACK_TITLE_LENGTH) return null;
  if (
    (payload.context?.length ?? 0) > MAX_FEEDBACK_CONTEXT_LENGTH ||
    payload.platform.length > 64 ||
    (payload.fingerprint?.length ?? 0) > 64 ||
    payload.attachments.length > MAX_ATTACHMENTS ||
    payload.attachments.some(
      (f) => f.filename.length > 255 || f.contentType.length > 255 || f.base64.length > MAX_ENCODED_ATTACHMENT_LENGTH,
    )
  ) {
    return null;
  }
  return { message, title: title || undefined };
}

export const resolveTarget = internalQuery({
  args: { issuer: v.string() },
  returns: v.union(v.null(), relayTarget),
  handler: async (ctx, { issuer }) => {
    const convexSiteUrl = siteUrlFromCloudIssuer(issuer);
    if (!convexSiteUrl) return null;

    const app = await resolveReadyAppBySiteUrl(ctx, convexSiteUrl);
    if (app) {
      const gh = app.state.github;
      const selfSite = normalizeIssuerOrigin(env.CONVEX_SITE_URL)?.toLowerCase();
      const [installationId, origins] = await Promise.all([
        resolveInstallationId(ctx, app.userId, gh),
        appVerifiedOrigins(ctx, app, convexSiteUrl, selfSite && convexSiteUrl === selfSite ? [DISPOSABL_SITE_URL] : []),
      ]);
      return {
        githubOwner: gh.owner,
        githubRepoName: gh.repoName,
        githubRepositoryId: gh.repositoryId,
        installationId,
        expectedAudiences: origins.map((o) => `${o}${feedbackRelayPath}`),
      };
    }

    const previewMatches = await ctx.db
      .query("previews")
      .withIndex("by_siteUrl", (q) => q.eq("state.siteUrl", convexSiteUrl))
      .take(2);
    if (previewMatches.length !== 1 || previewMatches[0].state.kind !== "published") return null;
    const preview = previewMatches[0];
    const parent = await ctx.db.get("apps", preview.appId);
    const gh = parent ? appGithub(parent) : undefined;
    if (!parent || parent.state.kind === "deleting" || !gh) return null;
    return {
      githubOwner: gh.owner,
      githubRepoName: gh.repoName,
      githubRepositoryId: gh.repositoryId,
      installationId: await resolveInstallationId(ctx, parent.userId, gh),
      expectedAudiences: uniqueOrigins([convexSiteUrl, `https://${preview.hostname}`]).map((o) => `${o}${feedbackRelayPath}`),
    };
  },
});

export const reserve = internalMutation({
  args: { issuer: v.string(), key: v.string(), digest: v.string() },
  returns: v.union(
    v.object({ kind: v.literal("reserved"), receiptId: v.id("feedbackReceipts") }),
    v.object({ kind: v.literal("cached"), result: feedbackReceiptResult }),
    v.object({ kind: v.literal("conflict") }),
    v.object({ kind: v.literal("in_flight") }),
    v.object({ kind: v.literal("rate_limited"), retryAfterMs: v.number() }),
  ),
  handler: async (ctx, { issuer, key, digest }) => {
    const existing = await ctx.db
      .query("feedbackReceipts")
      .withIndex("by_issuer_key", (q) => q.eq("issuer", issuer).eq("key", key))
      .unique();
    if (existing) {
      if (existing.digest !== digest) return { kind: "conflict" as const };
      if (existing.result) return { kind: "cached" as const, result: existing.result };
      if (existing._creationTime + IN_FLIGHT_WINDOW_MS > Date.now()) return { kind: "in_flight" as const };
      await ctx.db.delete("feedbackReceipts", existing._id);
    }

    const perIssuer = await feedbackLimits.limit(ctx, "feedbackPerIssuer", { key: issuer });
    if (!perIssuer.ok) return { kind: "rate_limited" as const, retryAfterMs: perIssuer.retryAfter ?? 60_000 };
    const globalLimit = await feedbackLimits.limit(ctx, "feedbackGlobal");
    if (!globalLimit.ok) return { kind: "rate_limited" as const, retryAfterMs: globalLimit.retryAfter ?? 60_000 };

    const receiptId = await ctx.db.insert("feedbackReceipts", { issuer, key, digest });
    return { kind: "reserved" as const, receiptId };
  },
});

export const record = internalMutation({
  args: { receiptId: v.id("feedbackReceipts"), result: feedbackReceiptResult },
  returns: v.null(),
  handler: async (ctx, { receiptId, result }) => {
    if (await ctx.db.get("feedbackReceipts", receiptId)) {
      await ctx.db.patch("feedbackReceipts", receiptId, { result });
    }
    return null;
  },
});

export const release = internalMutation({
  args: { receiptId: v.id("feedbackReceipts") },
  returns: v.null(),
  handler: async (ctx, { receiptId }) => {
    if (await ctx.db.get("feedbackReceipts", receiptId)) {
      await ctx.db.delete("feedbackReceipts", receiptId);
    }
    return null;
  },
});

export const prune = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const rows = await ctx.db
      .query("feedbackReceipts")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", Date.now() - RECEIPT_RETENTION_MS))
      .take(500);
    await Promise.all(rows.map((row) => ctx.db.delete("feedbackReceipts", row._id)));
    if (rows.length === 500) await ctx.scheduler.runAfter(0, internal.feedbackRelay.prune, {});
    return null;
  },
});

export type FeedbackRelayHandlerOptions = {
  fetchImpl?: typeof fetch;
  decision?: FeedbackDecisionOptions;
  jwks?: JSONWebKeySet;
  model?: string;
};

export function createFeedbackRelayHandler(opts?: FeedbackRelayHandlerOptions) {
  return async (ctx: ActionCtx, request: Request): Promise<Response> => {
    const fetchImpl = opts?.fetchImpl ?? fetch;
    const auth = await verifySignedRelayRequest({
      request,
      maxBodyBytes: MAX_RELAY_BODY_BYTES,
      resolveTarget: (issuer) => ctx.runQuery(internal.feedbackRelay.resolveTarget, { issuer }),
      getExpectedAudiences: (target) => target.expectedAudiences,
      beforeBody: (target) => {
        if (!target.installationId) return Response.json({ error: "not_found" }, { status: 404 });
        if (!env.GITHUB_CLIENT_ID?.trim() || !env.GITHUB_APP_PRIVATE_KEY?.trim()) {
          return Response.json({ error: "unavailable" }, { status: 503 });
        }
        return null;
      },
      jwks: opts?.jwks,
      fetchImpl,
    });
    if (!auth.ok) return auth.response;

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(auth.rawBody);
    } catch {
      return Response.json({ error: "invalid_arguments" }, { status: 400 });
    }
    const parsed = checkValue(feedbackRelayPayload, rawJson);
    if (!parsed.ok) return Response.json({ error: "invalid_arguments" }, { status: 400 });
    const payload = parsed.value as FeedbackRelayPayload;
    if (auth.reportId !== payload.reportId) return Response.json({ error: "unauthorized" }, { status: 401 });
    const validated = validateRelayPayload(payload);
    if (!validated) return Response.json({ error: "invalid_arguments" }, { status: 400 });

    const claim = await ctx.runMutation(internal.feedbackRelay.reserve, {
      issuer: auth.issuer,
      key: auth.jti ?? auth.reportId,
      digest: await sha256Base64Url(auth.rawBody),
    });
    if (claim.kind === "cached") return Response.json({ status: "ok", ...claim.result });
    if (claim.kind === "conflict") return Response.json({ error: "replay_conflict" }, { status: 409 });
    if (claim.kind === "in_flight") return Response.json({ error: "in_flight" }, { status: 409 });
    if (claim.kind === "rate_limited") {
      return Response.json({ error: "rate_limited", retryAfterMs: claim.retryAfterMs }, { status: 429 });
    }

    const appId = env.GITHUB_CLIENT_ID!.trim();
    const privateKey = env.GITHUB_APP_PRIVATE_KEY!.trim();
    try {
      const report = {
        reportId: payload.reportId,
        kind: payload.kind,
        source: payload.source,
        platform: payload.platform,
        message: validated.message,
        ...(validated.title ? { title: validated.title } : {}),
        ...(payload.context ? { context: payload.context } : {}),
        ...(payload.fingerprint ? { fingerprint: payload.fingerprint } : {}),
      };
      const triage = await triageFeedbackWithDecisionModel(
        {
          kind: report.kind,
          source: report.source,
          platform: report.platform,
          ...(report.title ? { title: report.title } : {}),
          message: report.message,
          ...(report.context ? { context: report.context.slice(0, 4000) } : {}),
          hasAttachments: payload.attachments.length > 0,
        },
        { ...(opts?.model ? { model: opts.model } : {}), fetchImpl, ...opts?.decision },
      );
      const issue = await buildFeedbackIssue(report, triage);
      const token = await mintGitHubAppToken(
        appId,
        privateKey,
        { installationId: auth.target.installationId, repositoryId: auth.target.githubRepositoryId },
        payload.attachments.length > 0,
        fetchImpl,
      );
      if (!token) {
        await ctx.runMutation(internal.feedbackRelay.release, { receiptId: claim.receiptId });
        return Response.json({ error: "github_token_failed" }, { status: 502 });
      }
      const published = await publishToGitHub(
        token,
        auth.target.githubOwner,
        auth.target.githubRepoName,
        { ...issue, attachments: payload.attachments },
        fetchImpl,
      );
      const result = { aiProcessed: Boolean(triage), ...published };
      await ctx.runMutation(internal.feedbackRelay.record, { receiptId: claim.receiptId, result });
      return Response.json({ status: "ok", ...result });
    } catch (err) {
      await ctx.runMutation(internal.feedbackRelay.release, { receiptId: claim.receiptId }).catch(() => {});
      throw err;
    }
  };
}

export const relayFeedback = httpAction(createFeedbackRelayHandler());
