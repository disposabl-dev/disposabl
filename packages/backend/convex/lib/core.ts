import { ConvexError } from "convex/values";
import { base64url } from "jose";
import { z } from "zod/mini";
import type { Id } from "../_generated/dataModel";
import { env } from "../_generated/server";

export class HttpError extends ConvexError<string> { constructor(message: string, readonly status: number) { super(message); } }
export function ensure(condition: unknown, message: string, status?: number): asserts condition { if (!condition) throw status ? new HttpError(message, status) : new ConvexError(message); }

export const providers = { github: "GitHub", convex: "Convex" } as const;
export type Provider = keyof typeof providers;
export const positiveId = z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER));
export const callbackPath = (provider: Provider) => `/webhooks/connections/${provider}`;
export function credentials(provider: Provider) {
  const [id, secret] = provider === "github" ? [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET] : [env.CONVEX_OAUTH_CLIENT_ID, env.CONVEX_OAUTH_CLIENT_SECRET];
  ensure(id && secret, `${providers[provider]} connection is not configured.`, 503);
  return { client_id: id, client_secret: secret, redirect_uri: new URL(callbackPath(provider), env.CONVEX_SITE_URL).href };
}

const enc = new TextEncoder();
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,127}$/;
export const appSecretScope = (appId: Id<"apps">, name: string) => `appSecret:${appId}:${name}`;
export const hashState = async (state: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(state)))));
export const secretFingerprint = async (value: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
export function keyBytes() {
  const key = env.CONNECTIONS_ENCRYPTION_KEY;
  ensure(key && /^[a-zA-Z0-9+/]{43}=?$/.test(key), "Connection encryption is not configured.", 503);
  return base64url.decode(key).slice();
}
const aesKey = () => crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["encrypt", "decrypt"]);
const cipher = (userId: Id<"users">, scope: string, iv: Uint8Array<ArrayBuffer>) => ({ name: "AES-GCM" as const, iv, additionalData: enc.encode(`${userId}:${scope}`) });

export async function sealSecret(userId: Id<"users">, scope: string, plaintext: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(cipher(userId, scope, iv), await aesKey(), enc.encode(plaintext));
  return base64url.encode(new Uint8Array([...iv, ...new Uint8Array(data)]));
}
export async function unsealSecret(userId: Id<"users">, scope: string, sealed: string) {
  if (!z.base64url().safeParse(sealed).success) return null;
  const data = base64url.decode(sealed);
  if (data.length <= 12) return null;
  const raw = await crypto.subtle.decrypt(cipher(userId, scope, data.slice(0, 12)), await aesKey(), data.slice(12)).catch(() => null);
  return raw ? new TextDecoder().decode(raw) : null;
}

const SUFFIX = ".disposabl.xyz", convexSitePattern = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.site\/?$/, hostPattern = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.disposabl\.xyz$/, BRANDED = new Set(["web", "api", "mcp"]);
export const MAX_DNS_LABEL = 63, appSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const fnv1a = (s: string, seed: number) => { let h = seed >>> 0; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0; return h.toString(16).padStart(8, "0"); };
const seg = (v: string, fb: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || fb;
const parseSite = (url?: string) => { if (!url) return undefined; try { const u = new URL(url); return convexSitePattern.test(u.origin) ? u : undefined; } catch { return undefined; } };

export const appHostname = (slug: string) => `${slug}${SUFFIX}`;
export const appOrigin = (slug: string) => `https://${appHostname(slug)}`;
export const hostnameLabel = (h: string) => hostPattern.exec(h.trim().toLowerCase().replace(/\.$/, ""))?.[1];
export const convexSiteOrigin = (url?: string) => parseSite(url)?.origin;
export function previewLabel(appSlug: string, previewSlug: string) {
  const a = seg(appSlug, "app"), p = seg(previewSlug, "preview");
  if (a.length + 2 + p.length <= MAX_DNS_LABEL) return `${a}--${p}`;
  const k = `${a}\0${previewSlug}`, sfx = `--${(fnv1a(k, 0x811c9dc5) + fnv1a(`v1:${k}`, 0x9e3779b1)).slice(0, 10)}`;
  const ap = a.slice(0, 20).replace(/-+$/, "") || "app", pp = p.slice(0, MAX_DNS_LABEL - ap.length - 2 - sfx.length).replace(/-+$/, "") || "preview";
  return `${ap}--${pp}${sfx}`;
}
export const previewHostname = (a: string, p: string) => `${previewLabel(a, p)}${SUFFIX}`;
export const previewOriginFor = (a: string, p: { previewSlug: string; hostname?: string }) => `https://${p.hostname ?? previewHostname(a, p.previewSlug)}`;
export function brandDeployment<T extends { platform: string; url?: string }>(d: T, origin?: string): T {
  const parsed = origin && BRANDED.has(d.platform) ? parseSite(d.url) : undefined;
  if (!parsed || !d.url) return d;
  const path = parsed.pathname === "/" && !d.url.endsWith("/") && !parsed.search && !parsed.hash ? "" : parsed.pathname;
  const url = origin + path + parsed.search + parsed.hash;
  return url === d.url ? d : { ...d, url };
}
