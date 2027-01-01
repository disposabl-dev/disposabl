import type { FunctionArgs, SchedulableFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { base64url } from "jose";
import { z } from "zod/mini";
import type { Id, TableNames } from "../_generated/dataModel";
import { env, type MutationCtx } from "../_generated/server";

export class HttpError extends ConvexError<string> {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export function ensure(condition: unknown, message: string, status?: number): asserts condition {
  if (!condition) throw status ? new HttpError(message, status) : new ConvexError(message);
}
export const convexErrorMessage = (err: unknown): string | null =>
  err instanceof ConvexError && typeof err.data === "string" ? err.data : null;
export const errorMessage = (err: unknown, fallback: string): string =>
  convexErrorMessage(err)?.trim() || (err instanceof Error && err.message.trim()) || fallback;
export const isTransientHttpError = (err: unknown): boolean =>
  err instanceof HttpError && (err.status === 429 || err.status >= 500);

export async function deleteBatch<T extends TableNames, F extends SchedulableFunctionReference>(
  ctx: {
    db: { delete: (table: T, id: Id<T>) => Promise<void> };
    scheduler: MutationCtx["scheduler"];
  },
  table: T,
  rows: ReadonlyArray<{ _id: Id<T> }>,
  batchSize: number,
  next: F,
  args: FunctionArgs<F>,
): Promise<number> {
  await Promise.all(rows.map((r) => ctx.db.delete(table, r._id)));
  if (rows.length === batchSize) await ctx.scheduler.runAfter(0, next, args);
  return rows.length;
}

export const providers = {
  github: "GitHub",
  convex: "Convex",
  cloudflare: "Cloudflare",
  googleCloud: "Google Cloud",
  posthog: "PostHog",
} as const;
export type Provider = keyof typeof providers;
export const positiveId = z
  .number()
  .check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER));
export const callbackPath = (provider: Provider) => `/webhooks/connections/${provider}`;

const CRED_KEYS = {
  github: ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
  convex: ["CONVEX_OAUTH_CLIENT_ID", "CONVEX_OAUTH_CLIENT_SECRET"],
  cloudflare: ["CLOUDFLARE_OAUTH_CLIENT_ID", "CLOUDFLARE_OAUTH_CLIENT_SECRET"],
  googleCloud: ["GOOGLE_CLOUD_OAUTH_CLIENT_ID", "GOOGLE_CLOUD_OAUTH_CLIENT_SECRET"],
} as const;

export function credentials(provider: keyof typeof CRED_KEYS) {
  const [idKey, secretKey] = CRED_KEYS[provider],
    [id, secret] = [env[idKey], env[secretKey]];
  ensure(id && secret, `${providers[provider]} connection is not configured.`, 503);
  return {
    client_id: id,
    client_secret: secret,
    redirect_uri: new URL(callbackPath(provider), env.CONVEX_SITE_URL).href,
  };
}

const enc = new TextEncoder(),
  dec = new TextDecoder();
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,127}$/;
export const hashState = async (state: string) =>
  btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(state))),
    ),
  );

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64),
    bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
export const encodeUtf8Base64 = (input: string): string => bytesToBase64(enc.encode(input));
export const trimOutput = (s: string, max = 12_000, head = 8_000, tail = 4_000) =>
  s.length <= max ? s : `${s.slice(0, head)}\n…[truncated]…\n${s.slice(-tail)}`;

export function expandSecrets(rawSecrets: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const raw of rawSecrets) {
    const s = raw?.trim();
    if (s) {
      seen.add(s);
      seen.add(encodeUtf8Base64(s));
    }
  }
  return [...seen].sort((a, b) => b.length - a.length);
}
export function redactSecrets(
  text: string,
  secrets: readonly (string | undefined)[],
  preExpanded = false,
): string {
  let clean = text;
  for (const s of preExpanded ? (secrets as readonly string[]) : expandSecrets(secrets))
    if (s && clean.includes(s)) clean = clean.split(s).join("[REDACTED]");
  return clean;
}

export function keyBytes() {
  const key = env.CONNECTIONS_ENCRYPTION_KEY;
  ensure(key && /^[a-zA-Z0-9+/]{43}=?$/.test(key), "Connection encryption is not configured.", 503);
  return base64url.decode(key).slice();
}
const aesKey = () =>
  crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["encrypt", "decrypt"]);
const cipher = (userId: Id<"users">, scope: string, iv: Uint8Array<ArrayBuffer>) => ({
  name: "AES-GCM" as const,
  iv,
  additionalData: enc.encode(`${userId}:${scope}`),
});

export async function sealSecret(userId: Id<"users">, scope: string, plaintext: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return base64url.encode(
    new Uint8Array([
      ...iv,
      ...new Uint8Array(
        await crypto.subtle.encrypt(
          cipher(userId, scope, iv),
          await aesKey(),
          enc.encode(plaintext),
        ),
      ),
    ]),
  );
}
export async function unsealSecret(userId: Id<"users">, scope: string, sealed: string) {
  if (!z.base64url().safeParse(sealed).success) return null;
  const data = base64url.decode(sealed);
  if (data.length <= 12) return null;
  const raw = await crypto.subtle
    .decrypt(cipher(userId, scope, data.slice(0, 12)), await aesKey(), data.slice(12))
    .catch(() => null);
  return raw ? dec.decode(raw) : null;
}

const SUFFIX = ".disposabl.xyz",
  BRANDED = new Set(["web", "api", "mcp"]);
const convexSitePattern = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.site\/?$/;
const hostPattern = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.disposabl\.xyz$/;
export const MAX_DNS_LABEL = 63,
  appSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const fnv1a = (s: string, seed: number) => {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};
const seg = (v: string, fb: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || fb;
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
export const hostnameLabel = (h: string) =>
  hostPattern.exec(h.trim().toLowerCase().replace(/\.$/, ""))?.[1];
export const convexSiteOrigin = (url?: string) => parseSite(url)?.origin;

export function previewLabel(appSlug: string, previewSlug: string) {
  const [a, p] = [seg(appSlug, "app"), seg(previewSlug, "preview")];
  if (a.length + 2 + p.length <= MAX_DNS_LABEL) return `${a}--${p}`;
  const k = `${a}\0${previewSlug}`,
    sfx = `--${(fnv1a(k, 0x811c9dc5) + fnv1a(`v1:${k}`, 0x9e3779b1)).slice(0, 10)}`;
  const ap = a.slice(0, 20).replace(/-+$/, "") || "app",
    pp = p.slice(0, MAX_DNS_LABEL - ap.length - 2 - sfx.length).replace(/-+$/, "") || "preview";
  return `${ap}--${pp}${sfx}`;
}
export const previewHostname = (a: string, p: string) => `${previewLabel(a, p)}${SUFFIX}`;

export function brandDeployment<T extends { platform: string; url?: string }>(
  d: T,
  origin?: string,
): T {
  const parsed = origin && BRANDED.has(d.platform) ? parseSite(d.url) : undefined;
  if (!parsed || !d.url) return d;
  const path =
    parsed.pathname === "/" && !d.url.endsWith("/") && !parsed.search && !parsed.hash
      ? ""
      : parsed.pathname;
  const url = origin + path + parsed.search + parsed.hash;
  return url === d.url ? d : { ...d, url };
}

export const MAX_APP_ICON_BYTES = 5 * 1024 * 1024,
  MAX_APP_ICON_SVG_BYTES = 64 * 1024;
export const ALLOWED_APP_ICON_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

const cleanPkgSeg = (value: string, fallback: string) => {
  const c = value
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 48);
  return !c ? fallback : /^[a-z]/.test(c) ? c : `a${c}`;
};
export const defaultPackageName = (githubOwner: string, slug: string) =>
  `com.${cleanPkgSeg(githubOwner, "disposabl")}.${cleanPkgSeg(slug, "app")}`;
export const sanitizeArtifactBaseName = (appName: string, fallbackSlug: string) =>
  appName
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/[/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 80)
    .trim() ||
  fallbackSlug.trim() ||
  "app";
export function artifactFilename(appName: string, fallbackSlug: string, extension: string) {
  const base = sanitizeArtifactBaseName(appName, fallbackSlug);
  return extension === "sim.zip" ? `${base} iOS Simulator.zip` : `${base}.${extension}`;
}
export function contentDispositionAttachment(filename: string) {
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

const SVG_REJECT_MSG = "App icon SVG cannot contain scripts, event handlers, or external links.";
const UNSAFE_SVG_PATTERN_RE =
  /<\s*[?!]|&#|@import\b|\bon[a-z]+\s*=|(?:javascript|vbscript|data)\s*:|expression\s*\(|url\s*\((?!\s*#[a-zA-Z_][a-zA-Z0-9_-]*\s*\))/i;
const ALLOWED_SVG_TAGS = new Set(
  "svg g defs lineargradient radialgradient stop clippath mask pattern path rect circle ellipse line polyline polygon title desc text tspan filter fegaussianblur feoffset feblend fecolormatrix feflood fecomposite femerge femergenode fedropshadow".split(
    " ",
  ),
);
const ALLOWED_SVG_ATTRS = new Set(
  "xmlns viewbox width height x y x1 y1 x2 y2 cx cy r rx ry dx dy d points fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset stroke-opacity opacity transform id class clip-path clip-rule mask filter offset stop-color stop-opacity gradientunits gradienttransform spreadmethod fx fy fr patternunits patterntransform maskunits clippathunits preserveaspectratio role aria-label aria-hidden focusable font-family font-size font-weight text-anchor dominant-baseline letter-spacing stddeviation in in2 result mode type values operator flood-color flood-opacity color-interpolation-filters filterunits primitiveunits".split(
    " ",
  ),
);
const SVG_TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^<>]*?)(\/?)>/g,
  SVG_ATTR_RE = /^\s+([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/;

export function sanitizeSvgIcon(raw: string): string {
  const trimmed = raw.trim();
  ensure(
    trimmed.length > 0 &&
      !trimmed.includes("\0") &&
      enc.encode(trimmed).byteLength <= MAX_APP_ICON_SVG_BYTES,
    "App icon SVG must be 64 KB or smaller.",
    400,
  );
  ensure(!/<\s*[?!]/i.test(trimmed), SVG_REJECT_MSG, 400);
  ensure(
    /^<svg\b[^>]*>[\s\S]*<\/svg>$/i.test(trimmed),
    "App icon SVG must be a valid <svg>...</svg> document.",
    400,
  );
  ensure(!UNSAFE_SVG_PATTERN_RE.test(trimmed), SVG_REJECT_MSG, 400);
  let consumed = 0;
  for (const m of trimmed.matchAll(SVG_TAG_RE)) {
    const start = m.index ?? 0,
      between = trimmed.slice(consumed, start);
    ensure(
      !between.includes("<") &&
        !between.includes(">") &&
        ALLOWED_SVG_TAGS.has(m[2].toLowerCase().replace(/^svg:/, "")),
      SVG_REJECT_MSG,
      400,
    );
    consumed = start + m[0].length;
    let rest = m[3];
    if (m[1] === "/") {
      ensure(!rest.trim() && !m[4], SVG_REJECT_MSG, 400);
      continue;
    }
    while (rest.trim()) {
      const am = SVG_ATTR_RE.exec(rest);
      ensure(am, SVG_REJECT_MSG, 400);
      const attr = am[1].toLowerCase(),
        val = (am[2] ?? am[3] ?? "").trim();
      ensure(
        ALLOWED_SVG_ATTRS.has(attr) &&
          !val.includes("\\") &&
          (attr !== "xmlns" || val === "http://www.w3.org/2000/svg"),
        SVG_REJECT_MSG,
        400,
      );
      rest = rest.slice(am[0].length);
    }
  }
  ensure(consumed === trimmed.length, SVG_REJECT_MSG, 400);
  return trimmed;
}

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i;

export function detectImageMime(
  b: Uint8Array,
): "image/png" | "image/jpeg" | "image/webp" | "image/gif" | null {
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  )
    return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38)
    return "image/gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return "image/webp";
  return null;
}

export function validateIconBytes(bytes: Uint8Array<ArrayBuffer>, declaredContentType?: string) {
  ensure(
    bytes.byteLength > 0 && bytes.byteLength <= MAX_APP_ICON_BYTES,
    "App icon must be 5 MB or smaller.",
    400,
  );
  const detected = detectImageMime(bytes);
  if (detected && detected !== "image/gif") return { bytes, contentType: detected };
  const declared = declaredContentType?.split(";", 1)[0].trim().toLowerCase() ?? "";
  if (!declared || declared === "image/svg+xml") {
    const encoded = enc.encode(sanitizeSvgIcon(dec.decode(bytes))),
      out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    out.set(encoded);
    return { bytes: out, contentType: "image/svg+xml" };
  }
  throw new HttpError("App icon must be a valid PNG, JPEG, WebP, or SVG image.", 400);
}

export function parseIconDataUrl(raw: string) {
  const match = DATA_URL_RE.exec(raw.trim());
  ensure(match, "App icon data URL must be a base64 PNG, JPEG, WebP, or SVG image.", 400);
  const declared = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase(),
    cleanB64 = match[2].replace(/\s+/g, "");
  ensure(
    Math.floor((cleanB64.length * 3) / 4) <= MAX_APP_ICON_BYTES,
    "App icon must be 5 MB or smaller.",
    400,
  );
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64ToBytes(cleanB64);
  } catch {
    throw new HttpError("App icon base64 data is invalid.", 400);
  }
  return validateIconBytes(bytes, declared);
}
