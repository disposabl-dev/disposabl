import { ConvexError } from "convex/values";
import { base64url } from "jose";
import { z } from "zod/mini";
import type { Id } from "../_generated/dataModel";
import { env } from "../_generated/server";

export class HttpError extends ConvexError<string> {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function ensure(condition: unknown, message: string, status?: number): asserts condition {
  if (!condition) throw status ? new HttpError(message, status) : new ConvexError(message);
}

export const providers = {
  github: "GitHub",
  convex: "Convex",
  cloudflare: "Cloudflare",
  googleCloud: "Google Cloud",
} as const;
export type Provider = keyof typeof providers;
export const positiveId = z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER));
export const callbackPath = (provider: Provider) => `/webhooks/connections/${provider}`;

export function credentials(provider: Provider) {
  const [id, secret] =
    provider === "github"
      ? [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET]
      : provider === "convex"
        ? [env.CONVEX_OAUTH_CLIENT_ID, env.CONVEX_OAUTH_CLIENT_SECRET]
        : provider === "cloudflare"
          ? [env.CLOUDFLARE_OAUTH_CLIENT_ID, env.CLOUDFLARE_OAUTH_CLIENT_SECRET]
          : [env.GOOGLE_CLOUD_OAUTH_CLIENT_ID, env.GOOGLE_CLOUD_OAUTH_CLIENT_SECRET];
  ensure(id && secret, `${providers[provider]} connection is not configured.`, 503);
  return { client_id: id, client_secret: secret, redirect_uri: new URL(callbackPath(provider), env.CONVEX_SITE_URL).href };
}

const enc = new TextEncoder();
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,127}$/;
export const hashState = async (state: string) =>
  btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(state)))));

export function keyBytes() {
  const key = env.CONNECTIONS_ENCRYPTION_KEY;
  ensure(key && /^[a-zA-Z0-9+/]{43}=?$/.test(key), "Connection encryption is not configured.", 503);
  return base64url.decode(key).slice();
}

const aesKey = () => crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["encrypt", "decrypt"]);
const cipher = (userId: Id<"users">, scope: string, iv: Uint8Array<ArrayBuffer>) => ({
  name: "AES-GCM" as const,
  iv,
  additionalData: enc.encode(`${userId}:${scope}`),
});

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

const SUFFIX = ".disposabl.xyz";
const convexSitePattern = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.site\/?$/;
const hostPattern = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.disposabl\.xyz$/;
const BRANDED = new Set(["web", "api", "mcp"]);
export const MAX_DNS_LABEL = 63;
export const appSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const fnv1a = (s: string, seed: number) => {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};
const seg = (v: string, fb: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || fb;
const parseSite = (url?: string) => {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return convexSitePattern.test(u.origin) ? u : undefined;
  } catch {
    return undefined;
  }
};

export const appHostname = (slug: string) => `${slug}${SUFFIX}`;
export const appOrigin = (slug: string) => `https://${appHostname(slug)}`;
export const hostnameLabel = (h: string) => hostPattern.exec(h.trim().toLowerCase().replace(/\.$/, ""))?.[1];
export const convexSiteOrigin = (url?: string) => parseSite(url)?.origin;

export function previewLabel(appSlug: string, previewSlug: string) {
  const a = seg(appSlug, "app");
  const p = seg(previewSlug, "preview");
  if (a.length + 2 + p.length <= MAX_DNS_LABEL) return `${a}--${p}`;
  const k = `${a}\0${previewSlug}`;
  const sfx = `--${(fnv1a(k, 0x811c9dc5) + fnv1a(`v1:${k}`, 0x9e3779b1)).slice(0, 10)}`;
  const ap = a.slice(0, 20).replace(/-+$/, "") || "app";
  const pp = p.slice(0, MAX_DNS_LABEL - ap.length - 2 - sfx.length).replace(/-+$/, "") || "preview";
  return `${ap}--${pp}${sfx}`;
}
export const previewHostname = (a: string, p: string) => `${previewLabel(a, p)}${SUFFIX}`;

export function brandDeployment<T extends { platform: string; url?: string }>(d: T, origin?: string): T {
  const parsed = origin && BRANDED.has(d.platform) ? parseSite(d.url) : undefined;
  if (!parsed || !d.url) return d;
  const path = parsed.pathname === "/" && !d.url.endsWith("/") && !parsed.search && !parsed.hash ? "" : parsed.pathname;
  const url = origin + path + parsed.search + parsed.hash;
  return url === d.url ? d : { ...d, url };
}

export const MAX_APP_ICON_BYTES = 5 * 1024 * 1024;
export const MAX_APP_ICON_SVG_BYTES = 64 * 1024;
export const ALLOWED_APP_ICON_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]);

const cleanPackageSegment = (value: string, fallback: string) => {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 48);
  if (!cleaned) return fallback;
  return /^[a-z]/.test(cleaned) ? cleaned : `a${cleaned}`;
};

export function defaultPackageName(githubOwner: string, slug: string): string {
  return `com.${cleanPackageSegment(githubOwner, "disposabl")}.${cleanPackageSegment(slug, "app")}`;
}

export function sanitizeArtifactBaseName(appName: string, fallbackSlug: string): string {
  const cleaned = appName
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/[/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 80)
    .trim();
  return cleaned || fallbackSlug.trim() || "app";
}

export function artifactFilename(appName: string, fallbackSlug: string, extension: string): string {
  const base = sanitizeArtifactBaseName(appName, fallbackSlug);
  return extension === "sim.zip" ? `${base} iOS Simulator.zip` : `${base}.${extension}`;
}

export function contentDispositionAttachment(filename: string): string {
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "")
      .replace(/\s+/g, " ")
      .trim() || "download";
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

const UNSAFE_SVG_RE =
  /<\s*(?:script|foreignObject|iframe|object|embed|audio|video)\b|\bon[a-z]+\s*=|javascript\s*:|data\s*:\s*text\/html|(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/)/i;

export function sanitizeSvgIcon(raw: string): string {
  const trimmed = raw.trim();
  ensure(trimmed.length > 0 && new TextEncoder().encode(trimmed).byteLength <= MAX_APP_ICON_SVG_BYTES, "App icon SVG must be 64 KB or smaller.", 400);
  ensure(/^<svg\b[^>]*>[\s\S]*<\/svg>$/i.test(trimmed), "App icon SVG must be a valid <svg>...</svg> document.", 400);
  ensure(!UNSAFE_SVG_RE.test(trimmed), "App icon SVG cannot contain scripts, event handlers, or external links.", 400);
  return trimmed;
}

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i;

function detectRasterMime(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp";
  }
  return null;
}

export function validateIconBytes(
  bytes: Uint8Array<ArrayBuffer>,
  declaredContentType?: string,
): { bytes: Uint8Array<ArrayBuffer>; contentType: string } {
  ensure(bytes.byteLength > 0 && bytes.byteLength <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.", 400);
  const detected = detectRasterMime(bytes);
  if (detected) return { bytes, contentType: detected };

  const declared = declaredContentType?.split(";", 1)[0].trim().toLowerCase() ?? "";
  if (!declared || declared === "image/svg+xml") {
    const cleanSvg = sanitizeSvgIcon(new TextDecoder().decode(bytes));
    const encoded = new TextEncoder().encode(cleanSvg);
    const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    out.set(encoded);
    return { bytes: out, contentType: "image/svg+xml" };
  }

  throw new HttpError("App icon must be a valid PNG, JPEG, WebP, or SVG image.", 400);
}

export function parseIconDataUrl(raw: string): { bytes: Uint8Array<ArrayBuffer>; contentType: string } {
  const match = DATA_URL_RE.exec(raw.trim());
  ensure(match, "App icon data URL must be a base64 PNG, JPEG, WebP, or SVG image.", 400);
  const declared = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  const cleanB64 = match[2].replace(/\s+/g, "");
  ensure(Math.floor((cleanB64.length * 3) / 4) <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.", 400);

  let binary: string;
  try {
    binary = atob(cleanB64);
  } catch {
    throw new HttpError("App icon base64 data is invalid.", 400);
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return validateIconBytes(bytes, declared);
}
