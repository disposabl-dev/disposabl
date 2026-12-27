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
const MAX_JWT_LENGTH = 4096;
const utf8 = new TextEncoder();

export const utf8ByteLength = (text: string): number => utf8.encode(text).byteLength;

export function siteUrlFromCloudIssuer(issuer: string): string | null {
  const normalized = normalizeIssuerOrigin(issuer)?.toLowerCase();
  const match = normalized ? CLOUD_ORIGIN_RE.exec(normalized) : null;
  return match ? `https://${match[1]}.convex.site` : null;
}

export async function resolveReadyAppBySiteUrl(ctx: QueryCtx, convexSiteUrl: string) {
  const matches = await ctx.db
    .query("apps")
    .withIndex("by_convexSiteUrl", (q) => q.eq("state.convex.siteUrl", convexSiteUrl))
    .take(2);
  if (matches.length !== 1) return null;
  const app = matches[0];
  if (app.state.kind !== "ready") return null;
  return { ...app, state: app.state };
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
  const customOrigins = domains
    .filter((d) => d.state.kind === "verified")
    .flatMap((d) => [`https://${d.hostname}`, ...(d.isApex ? [`https://www.${d.hostname}`] : [])]);
  return uniqueOrigins([convexSiteUrl, appOrigin(app.state.slug), ...extraOrigins, ...customOrigins]);
}

export function uniqueOrigins(rawOrigins: ReadonlyArray<string | undefined>): string[] {
  const origins = new Set<string>();
  for (const raw of rawOrigins) {
    if (!raw?.trim()) continue;
    try {
      origins.add(new URL(raw.trim()).origin);
    } catch {
      // Skip malformed optional URLs.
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

  const rawIssuer = readUnverifiedFeedbackIssuer(token);
  const issuer = rawIssuer ? rawIssuer.toLowerCase() : null;
  if (!issuer) return { ok: false, response: fail(401) };

  // Look up the issuer before reading the body or fetching JWKS so unknown or
  // component sub-issuers fail closed with zero outbound requests.
  const target = await opts.resolveTarget(issuer);
  if (!target) return { ok: false, response: fail(401) };

  const preCheck = opts.beforeBody?.(target);
  if (preCheck) return { ok: false, response: preCheck };

  const declaredLength = Number(opts.request.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > opts.maxBodyBytes) {
    return { ok: false, response: fail(413) };
  }
  const rawBody = await opts.request.text();
  if (utf8ByteLength(rawBody) > opts.maxBodyBytes) {
    return { ok: false, response: fail(413) };
  }

  try {
    const verified = await verifyFeedbackJwt(token, {
      issuer,
      expectedAudiences: opts.getExpectedAudiences(target),
      rawBody,
      ...(opts.jwks ? { jwks: opts.jwks } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    });
    if (opts.maxExpWindowMs !== undefined) {
      const { exp } = decodeJwt(token);
      if (typeof exp !== "number" || exp * 1000 > Date.now() + opts.maxExpWindowMs) {
        return { ok: false, response: fail(401) };
      }
    }
    return {
      ok: true,
      issuer,
      target,
      rawBody,
      reportId: verified.reportId,
      ...(verified.jti ? { jti: verified.jti } : {}),
    };
  } catch {
    return { ok: false, response: fail(401) };
  }
}
