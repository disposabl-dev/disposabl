import {
  extractBearerToken,
  normalizeIssuerOrigin,
  readUnverifiedFeedbackIssuer,
  verifyFeedbackJwt,
} from "@disposabl/kit/server/feedback";
import { decodeJwt, type JSONWebKeySet } from "jose";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { appOrigin } from "./core";

const CLOUD_ORIGIN_RE = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)?)\.convex\.cloud$/;
const MAX_JWT_LENGTH = 4096,
  utf8 = new TextEncoder();

export const utf8ByteLength = (text: string) => utf8.encode(text).byteLength;

export function siteUrlFromCloudIssuer(issuer: string): string | null {
  const m = CLOUD_ORIGIN_RE.exec(normalizeIssuerOrigin(issuer)?.toLowerCase() ?? "");
  return m ? `https://${m[1]}.convex.site` : null;
}

export async function resolveReadyAppBySiteUrl(ctx: QueryCtx, convexSiteUrl: string) {
  const matches = await ctx.db
    .query("apps")
    .withIndex("by_convexSiteUrl", (q) => q.eq("state.convex.siteUrl", convexSiteUrl))
    .take(2);
  const app = matches.length === 1 ? matches[0] : null;
  return app?.state.kind === "ready" ? { ...app, state: app.state } : null;
}

export async function appVerifiedOrigins(
  ctx: QueryCtx,
  app: Doc<"apps">,
  convexSiteUrl: string,
  extraOrigins: ReadonlyArray<string | undefined> = [],
): Promise<string[]> {
  const domains = await ctx.db
    .query("domains")
    .withIndex("by_appId_and_hostname", (q) => q.eq("appId", app._id))
    .collect();
  const custom = domains
    .filter((d) => d.state.kind === "verified")
    .flatMap((d) => [`https://${d.hostname}`, ...(d.isApex ? [`https://www.${d.hostname}`] : [])]);
  return uniqueOrigins([convexSiteUrl, appOrigin(app.state.slug), ...extraOrigins, ...custom]);
}

export function uniqueOrigins(rawOrigins: ReadonlyArray<string | undefined>): string[] {
  const origins = new Set<string>();
  for (const raw of rawOrigins) {
    if (!raw?.trim()) continue;
    try {
      origins.add(new URL(raw.trim()).origin);
    } catch {
      /* skip malformed */
    }
  }
  return [...origins];
}

export type SignedRelayVerifyOptions<T> = {
  request: Request;
  maxBodyBytes: number;
  resolveTarget: (issuer: string) => Promise<T | null>;
  getExpectedAudiences: (target: T) => readonly string[];
  beforeBody?: (target: T) => Response | null;
  maxExpWindowMs?: number;
  jwks?: JSONWebKeySet;
  fetchImpl?: typeof fetch;
  onError?: (status: 401 | 413) => Response;
};
export type SignedRelayResult<T> =
  | { ok: false; response: Response }
  | { ok: true; issuer: string; target: T; rawBody: string; reportId: string; jti?: string };

export async function verifySignedRelayRequest<T>(
  opts: SignedRelayVerifyOptions<T>,
): Promise<SignedRelayResult<T>> {
  const fail =
    opts.onError ??
    ((status: 401 | 413) =>
      Response.json({ error: status === 401 ? "unauthorized" : "payload_too_large" }, { status }));
  const token = extractBearerToken(opts.request.headers.get("authorization"));
  if (!token || token.length > MAX_JWT_LENGTH) return { ok: false, response: fail(401) };
  const issuer = readUnverifiedFeedbackIssuer(token)?.toLowerCase() ?? null;
  if (!issuer) return { ok: false, response: fail(401) };
  const target = await opts.resolveTarget(issuer);
  if (!target) return { ok: false, response: fail(401) };
  const preCheck = opts.beforeBody?.(target);
  if (preCheck) return { ok: false, response: preCheck };

  const declared = Number(opts.request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > opts.maxBodyBytes)
    return { ok: false, response: fail(413) };
  const rawBody = await opts.request.text();
  if (utf8ByteLength(rawBody) > opts.maxBodyBytes) return { ok: false, response: fail(413) };

  try {
    const verified = await verifyFeedbackJwt(token, {
      issuer,
      expectedAudiences: opts.getExpectedAudiences(target),
      rawBody,
      ...(opts.jwks && { jwks: opts.jwks }),
      ...(opts.fetchImpl && { fetchImpl: opts.fetchImpl }),
    });
    if (opts.maxExpWindowMs !== undefined) {
      const { exp } = decodeJwt(token);
      if (typeof exp !== "number" || exp * 1000 > Date.now() + opts.maxExpWindowMs)
        return { ok: false, response: fail(401) };
    }
    return {
      ok: true,
      issuer,
      target,
      rawBody,
      reportId: verified.reportId,
      ...(verified.jti && { jti: verified.jti }),
    };
  } catch {
    return { ok: false, response: fail(401) };
  }
}
