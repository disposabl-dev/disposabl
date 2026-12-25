import { checkValue } from "@convex-dev/mcp";
import {
  buildFeedbackIssue,
  extractBearerToken,
  feedbackRelayPath,
  feedbackRelayPayload,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_FEEDBACK_TITLE_LENGTH,
  mintGitHubAppToken,
  normalizeIssuerOrigin,
  publishToGitHub,
  readUnverifiedFeedbackIssuer,
  triageFeedbackWithDecisionModel,
  verifyFeedbackJwt,
  type FeedbackDecisionOptions,
  type FeedbackRelayPayload,
} from "@disposabl/kit/server/feedback";
import { v } from "convex/values";
import type { JSONWebKeySet } from "jose";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { env, httpAction, internalQuery, type ActionCtx, type QueryCtx } from "../_generated/server";
import { getConnections } from "../connections/internal";
import { appOrigin } from "../lib/core";

const CLOUD_ORIGIN_RE = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)?)\.convex\.cloud$/i;
const REPO_RE = /^([\w-]+)\/([\w.-]+)$/;
const REPORT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_FEEDBACK_MESSAGE_LENGTH = 16_000;
const MAX_FEEDBACK_CONTEXT_LENGTH = 16_000;
const MAX_ENCODED_ATTACHMENT_LENGTH = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4;
const MAX_RELAY_BODY_LENGTH = MAX_ATTACHMENTS * MAX_ENCODED_ATTACHMENT_LENGTH + 128_000;

const relayTarget = v.object({
  kind: v.union(v.literal("app"), v.literal("self")),
  githubOwner: v.string(),
  githubRepoName: v.string(),
  githubRepositoryId: v.optional(v.number()),
  installationId: v.optional(v.string()),
  expectedAudiences: v.array(v.string()),
});

function siteUrlFromCloudIssuer(issuer: string): string | null {
  const match = CLOUD_ORIGIN_RE.exec(issuer);
  return match ? `https://${match[1].toLowerCase()}.convex.site` : null;
}

function parseRepo(raw?: string): { owner: string; repo: string } | null {
  const match = REPO_RE.exec(raw?.trim() ?? "");
  if (!match || match[2] === "." || match[2] === "..") return null;
  return { owner: match[1], repo: match[2] };
}

function audienceUrls(origins: ReadonlyArray<string | undefined>): string[] {
  const urls = new Set<string>();
  for (const raw of origins) {
    if (!raw?.trim()) continue;
    try {
      urls.add(`${new URL(raw.trim()).origin}${feedbackRelayPath}`);
    } catch {
      // Skip malformed optional URLs.
    }
  }
  return [...urls];
}

async function resolveAppInstallationId(ctx: QueryCtx, app: Doc<"apps">): Promise<string | undefined> {
  if (app.githubInstallationId) return app.githubInstallationId;
  const gh = (await getConnections(ctx, app.userId))?.github;
  return gh?.owner === app.githubOwner ? gh.installationId : undefined;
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
      (file) =>
        file.filename.length > 255 ||
        file.contentType.length > 255 ||
        file.base64.length > MAX_ENCODED_ATTACHMENT_LENGTH,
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
    const normalizedIssuer = normalizeIssuerOrigin(issuer);
    if (!normalizedIssuer) return null;

    const selfIssuer = normalizeIssuerOrigin(env.CONVEX_CLOUD_URL);
    if (selfIssuer && normalizedIssuer === selfIssuer) {
      const repo = parseRepo(env.FEEDBACK_GITHUB_REPO);
      if (!repo) return null;
      return {
        kind: "self" as const,
        githubOwner: repo.owner,
        githubRepoName: repo.repo,
        expectedAudiences: audienceUrls([env.CONVEX_SITE_URL, env.DISPOSABL_SITE_URL]),
      };
    }

    const convexSiteUrl = siteUrlFromCloudIssuer(normalizedIssuer);
    if (!convexSiteUrl) return null;

    const appMatches = await ctx.db
      .query("apps")
      .withIndex("by_convexSiteUrl", (q) => q.eq("convexSiteUrl", convexSiteUrl))
      .take(2);
    if (appMatches.length > 1) return null;
    if (appMatches.length === 1) {
      const app = appMatches[0];
      const [installationId, domains] = await Promise.all([
        resolveAppInstallationId(ctx, app),
        ctx.db
          .query("appDomains")
          .withIndex("by_appId_and_hostname", (q) => q.eq("appId", app._id))
          .collect(),
      ]);
      const customOrigins = domains
        .filter((d) => d.state.kind === "active")
        .flatMap((d) => [`https://${d.hostname}`, ...(d.isApex ? [`https://www.${d.hostname}`] : [])]);
      return {
        kind: "app" as const,
        githubOwner: app.githubOwner,
        githubRepoName: app.githubRepoName,
        githubRepositoryId: app.githubRepositoryId,
        ...(installationId ? { installationId } : {}),
        expectedAudiences: audienceUrls([convexSiteUrl, appOrigin(app.slug), ...customOrigins]),
      };
    }

    const previewMatches = await ctx.db
      .query("previews")
      .withIndex("by_convexSiteUrl", (q) => q.eq("convexSiteUrl", convexSiteUrl))
      .take(2);
    if (previewMatches.length !== 1) return null;
    const preview = previewMatches[0];
    const app = await ctx.db.get("apps", preview.appId);
    if (!app) return null;
    const installationId = await resolveAppInstallationId(ctx, app);
    return {
      kind: "app" as const,
      githubOwner: app.githubOwner,
      githubRepoName: app.githubRepoName,
      githubRepositoryId: app.githubRepositoryId,
      ...(installationId ? { installationId } : {}),
      expectedAudiences: audienceUrls([convexSiteUrl, `https://${preview.hostname}`]),
    };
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
    const jwt = extractBearerToken(request.headers.get("Authorization"));
    const issuer = jwt ? readUnverifiedFeedbackIssuer(jwt) : null;
    if (!jwt || !issuer) return Response.json({ error: "unauthorized" }, { status: 401 });

    // Look up the issuer before fetching JWKS so unknown or component sub-issuers
    // are rejected without making outbound requests.
    const target = await ctx.runQuery(internal.deployments.feedback.resolveTarget, { issuer });
    if (!target) return Response.json({ error: "unauthorized" }, { status: 401 });

    const appId = env.GITHUB_CLIENT_ID?.trim();
    const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
    const staticToken = target.kind === "self" ? env.GITHUB_TOKEN?.trim() : undefined;
    if (target.kind === "app") {
      if (!target.installationId) return Response.json({ error: "not_found" }, { status: 404 });
      if (!appId || !privateKey) return Response.json({ error: "unavailable" }, { status: 503 });
    } else if (!staticToken && !(appId && privateKey)) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }

    const declaredLength = Number(request.headers.get("Content-Length") ?? "");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RELAY_BODY_LENGTH) {
      return Response.json({ error: "payload_too_large" }, { status: 413 });
    }
    const rawBody = await request.text();
    if (rawBody.length > MAX_RELAY_BODY_LENGTH) {
      return Response.json({ error: "payload_too_large" }, { status: 413 });
    }

    const fetchImpl = opts?.fetchImpl ?? fetch;
    let verified: Awaited<ReturnType<typeof verifyFeedbackJwt>>;
    try {
      verified = await verifyFeedbackJwt(jwt, {
        issuer,
        expectedAudiences: target.expectedAudiences,
        rawBody,
        ...(opts?.jwks ? { jwks: opts.jwks } : {}),
        fetchImpl,
      });
    } catch {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return Response.json({ error: "invalid_arguments" }, { status: 400 });
    }
    const parsed = checkValue(feedbackRelayPayload, rawJson);
    if (!parsed.ok) return Response.json({ error: "invalid_arguments" }, { status: 400 });
    const payload = parsed.value as FeedbackRelayPayload;
    if (verified.reportId !== payload.reportId) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const validated = validateRelayPayload(payload);
    if (!validated) return Response.json({ error: "invalid_arguments" }, { status: 400 });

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
      {
        ...(opts?.model ? { model: opts.model } : {}),
        fetchImpl,
        ...opts?.decision,
      },
    );
    const issue = await buildFeedbackIssue(report, triage);
    const withContents = payload.attachments.length > 0;
    const token =
      appId && privateKey
        ? await mintGitHubAppToken(
            appId,
            privateKey,
            target.kind === "app" && target.installationId && target.githubRepositoryId !== undefined
              ? { installationId: target.installationId, repositoryId: target.githubRepositoryId }
              : { owner: target.githubOwner, repo: target.githubRepoName },
            withContents,
            fetchImpl,
          )
        : (staticToken ?? null);
    if (!token) return Response.json({ error: "github_token_failed" }, { status: 502 });

    const published = await publishToGitHub(
      token,
      target.githubOwner,
      target.githubRepoName,
      { ...issue, attachments: payload.attachments },
      fetchImpl,
    );
    return Response.json({ status: "ok", aiProcessed: Boolean(triage), ...published });
  };
}

export const relayFeedback = httpAction(createFeedbackRelayHandler());
