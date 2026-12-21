import { httpActionGeneric, type EnvFromDefinition } from "convex/server";
import { authenticationEnabled, mobileCallback, project } from "../../features";
import type { authEnv } from "./install";

type Environment = EnvFromDefinition<typeof authEnv> & { CONVEX_SITE_URL: string };

export function providerLabel(provider?: string) {
  if (provider === "apple") return "Apple account";
  if (provider === "google") return "Google account";
  return "Account";
}

function validateOrigin(url: URL) {
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" && loopback))
  ) {
    throw new Error("Use an HTTPS origin or HTTP localhost for authentication.");
  }
}

export function defaultAuthEmailFrom(siteUrl: string): string {
  const host = new URL(siteUrl).hostname.replace(/^www\./i, "");
  const domain = host.includes(".") && !/^[\d.]+$/.test(host) ? host : "disposabl.dev";
  return `${project.name} <auth@${domain}>`;
}

export function emailSenderSettings(env: Environment, site: string) {
  const apiKey = env.RESEND_API_KEY?.trim() ?? "";
  const from = env.AUTH_EMAIL_FROM?.trim() || defaultAuthEmailFrom(site);
  return { apiKey, from, configured: !!apiKey };
}

export function providerSettings(env: Environment, enabled = authenticationEnabled) {
  const url = new URL(env.CONVEX_SITE_URL);
  if (enabled) validateOrigin(url);
  const { origin: site, hostname: host } = url;
  const google = enabled && !!env.AUTH_GOOGLE_CLIENT_ID?.trim() && !!env.AUTH_GOOGLE_CLIENT_SECRET?.trim();
  // Apple Services IDs cannot register localhost or an IP as a return URL.
  const apple =
    enabled &&
    url.protocol === "https:" &&
    host.includes(".") &&
    !/^[\d.]+$/.test(host) &&
    !!env.AUTH_APPLE_CLIENT_ID?.trim() &&
    !!env.AUTH_APPLE_KEY_ID?.trim() &&
    !!env.AUTH_APPLE_TEAM_ID?.trim() &&
    !!env.AUTH_APPLE_PRIVATE_KEY?.trim();
  const email = enabled && !!env.RESEND_API_KEY?.trim();
  return { enabled, google, apple, email, site, mobileReturn: site + "/auth/mobile" };
}

// Convex OAuth accepts HTTP(S) return URLs. Only relay a one-time code to the
// fixed application scheme. The matching state stays in the initiating app.
export const mobileReturn = httpActionGeneric(async (_ctx, request) => {
  if (!authenticationEnabled) return new Response(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const code = params.get("convexAuthCode");
  const target = new URL(mobileCallback);
  if (code && /^[A-Za-z0-9_-]{43}$/.test(code)) target.searchParams.set("code", code);
  else {
    const cancelled = params.get("convexAuthError") === "access_denied";
    target.searchParams.set("error", cancelled ? "cancelled" : "failed");
  }
  return new Response(null, {
    status: 302,
    headers: { Location: target.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
});
