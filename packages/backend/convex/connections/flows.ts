import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { verifyCloudflareCode } from "../lib/cloudflare";
import { verifyTeam } from "../lib/convex";
import { ensure, hashState, HttpError, providers, unsealSecret, type Provider } from "../lib/core";
import { SCOPES } from "../lib/crypto";
import {
  githubAuthorizationUrl,
  githubInstallationUrl,
  listEligibleInstallations,
  verifyInstallation,
  type EligibleInstallation,
} from "../lib/github";
import { verifyGoogleCloudCode } from "../lib/googleCloud";
import { verifyPostHogCode } from "../lib/posthog";
import { EXPIRED_MSG } from "./internal";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const htmlHeaders = {
  ...headers,
  "Content-Type": "text/html; charset=utf-8",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
};
const text = (msg: string, status = 200) => new Response(msg, { status, headers });
const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

function renderGithubPicker(state: string, installations: EligibleInstallation[]) {
  const items = installations
    .map(
      (inst) =>
        `<a class="item" href="${esc(githubAuthorizationUrl(`${state}.${inst.id}`))}"><span class="meta"><strong>${esc(inst.owner)}</strong><span>${inst.type === "User" ? "Personal" : "Organization"}</span></span><span class="chev" aria-hidden="true">&#8250;</span></a>`,
    )
    .join("");
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect GitHub — Disposabl</title><style>:root{color-scheme:light dark;--bg:#fff;--card:#f6f6f7;--border:rgba(0,0,0,.1);--ink:#111;--muted:#666;--hover:rgba(0,0,0,.04)}@media(prefers-color-scheme:dark){:root{--bg:#0b0b0d;--card:#16161a;--border:rgba(255,255,255,.12);--ink:#f5f5f7;--muted:#9a9aa6;--hover:rgba(255,255,255,.06)}}*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}.wrap{width:100%;max-width:420px}h1{margin:0 0 6px;font-size:22px;letter-spacing:-.02em}p{margin:0 0 18px;font-size:14px;color:var(--muted);line-height:1.45}.list{border:1px solid var(--border);border-radius:14px;background:var(--card);overflow:hidden}.item{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;padding:12px 16px;color:inherit;text-decoration:none;border-top:1px solid var(--border)}.item:first-child{border-top:0}.item:hover,.item:focus-visible{background:var(--hover)}.meta{display:flex;flex-direction:column;gap:2px;min-width:0}.meta strong{font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta span{font-size:12.5px;color:var(--muted)}.chev{font-size:20px;color:var(--muted);line-height:1}.alt{display:block;margin-top:14px;padding:12px 14px;text-align:center;border:1px solid var(--border);border-radius:12px;color:var(--ink);text-decoration:none;font-size:14px;font-weight:500}.alt:hover,.alt:focus-visible{background:var(--hover)}</style></head><body><main class="wrap"><h1>Connect GitHub</h1><p>Choose which account or organization Disposabl should use for your apps.</p><div class="list">${items}</div><a class="alt" href="${esc(githubInstallationUrl(state))}">Install on another account or organization</a></main></body></html>`;
  return new Response(body, { status: 200, headers: htmlHeaders });
}

export function callback(provider: Provider) {
  const name = providers[provider];
  return httpAction(async (ctx, request) => {
    try {
      const { origin, searchParams: p } = new URL(request.url),
        keys = [...p.keys()];
      ensure(
        origin === new URL(env.CONVEX_SITE_URL).origin && keys.length === new Set(keys).size,
        "Invalid connection link.",
        400,
      );
      ensure(!p.has("error"), `${name} authorization was cancelled or denied.`);
      const [state, selected, extra] = (p.get("state") ?? "").split("."),
        inst = p.get("installation_id"),
        id = inst ?? selected;
      ensure(
        /^[\da-f-]{36}$/.test(state) &&
          extra === undefined &&
          (selected === undefined || inst === null),
        "Invalid connection link.",
        400,
      );
      ensure(
        id === undefined ||
          (provider === "github" && /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(+id)),
        "Invalid connection link.",
        400,
      );
      ensure(
        provider !== "github" || p.get("setup_action") !== "request",
        "Ask a GitHub owner to approve the installation.",
      );
      const code = p.get("code"),
        setup = p.get("setup_action");
      if (provider === "github" && inst && !code && (setup === "update" || setup === "install"))
        return new Response(null, {
          status: 302,
          headers: { ...headers, Location: githubAuthorizationUrl(`${state}.${id}`) },
        });
      ensure(code && code.length <= 2048, `Invalid ${name} authorization code.`, 400);
      const stateHash = await hashState(state);
      if (provider === "github" && !id) {
        const expiresAt = await ctx.runQuery(internal.connections.internal.checkPendingFlow, {
          provider,
          stateHash,
        });
        ensure(expiresAt !== null && expiresAt > Date.now(), EXPIRED_MSG);
        const eligible = await listEligibleInstallations(code);
        return eligible.length
          ? renderGithubPicker(state, eligible)
          : new Response(null, {
              status: 302,
              headers: { ...headers, Location: githubInstallationUrl(state) },
            });
      }
      const { flowId, userId, codeVerifier } = await ctx.runMutation(
        internal.connections.internal.claimFlow,
        {
          provider,
          stateHash,
        },
      );
      const plainCodeVerifier = codeVerifier
        ? await unsealSecret(userId, SCOPES.posthogPkce, codeVerifier)
        : null;
      if (provider === "posthog") {
        ensure(plainCodeVerifier, EXPIRED_MSG);
      }
      const connection =
        provider === "github"
          ? { github: await verifyInstallation(code, userId, id) }
          : provider === "convex"
            ? { convex: await verifyTeam(code, userId) }
            : provider === "cloudflare"
              ? { cloudflare: await verifyCloudflareCode(code, userId) }
              : provider === "googleCloud"
                ? { googleCloud: await verifyGoogleCloudCode(code, userId) }
                : { posthog: await verifyPostHogCode(code, userId, plainCodeVerifier ?? undefined) };
      await ctx.runMutation(internal.connections.internal.saveFlow, { flowId, connection });
      return text(`${name} connected. You may close this window.`);
    } catch (e) {
      if (e instanceof HttpError) return text(e.data, e.status);
      if (e instanceof ConvexError && typeof e.data === "string") return text(e.data, 403);
      return text(`Couldn’t connect to ${name}. Please try again.`, 502);
    }
  });
}
