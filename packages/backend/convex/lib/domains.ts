const DOMAIN_SUFFIX = ".disposabl.xyz";
export const MAX_DNS_LABEL = 63;

export const appSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const convexSitePattern = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.site\/?$/;
const hostnameLabelPattern = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.disposabl\.xyz$/;
const BRANDED_PLATFORMS = new Set(["web", "api", "mcp"]);

function fnv1a32(input: string, seed: number) {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash = Math.imul(hash ^ input.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function sanitizeSegment(value: string, fallback: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || fallback;
}

function parseConvexSite(url: string | undefined) {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return convexSitePattern.test(parsed.origin) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export const appHostname = (slug: string) => `${slug}${DOMAIN_SUFFIX}`;
export const appOrigin = (slug: string) => `https://${appHostname(slug)}`;

export function previewLabel(appSlug: string, previewSlug: string) {
  const appSegment = sanitizeSegment(appSlug, "app");
  const previewSegment = sanitizeSegment(previewSlug, "preview");
  const combined = `${appSegment}--${previewSegment}`;
  if (combined.length <= MAX_DNS_LABEL) return combined;

  const key = `${appSegment}\0${previewSlug}`;
  const suffix = `--${(fnv1a32(key, 0x811c9dc5) + fnv1a32(`v1:${key}`, 0x9e3779b1)).slice(0, 10)}`;
  const appPart = appSegment.slice(0, 20).replace(/-+$/, "") || "app";
  const previewPart =
    previewSegment.slice(0, MAX_DNS_LABEL - appPart.length - 2 - suffix.length).replace(/-+$/, "") ||
    "preview";
  return `${appPart}--${previewPart}${suffix}`;
}

export const previewHostname = (appSlug: string, previewSlug: string) =>
  `${previewLabel(appSlug, previewSlug)}${DOMAIN_SUFFIX}`;
export const previewOrigin = (appSlug: string, previewSlug: string) =>
  `https://${previewHostname(appSlug, previewSlug)}`;
export const previewOriginFor = (appSlug: string, preview: { previewSlug: string; hostname?: string }) =>
  preview.hostname ? `https://${preview.hostname}` : previewOrigin(appSlug, preview.previewSlug);

export const hostnameLabel = (hostname: string) =>
  hostnameLabelPattern.exec(hostname.trim().toLowerCase().replace(/\.$/, ""))?.[1];

export const convexSiteOrigin = (url: string | undefined) => parseConvexSite(url)?.origin;

export function brandedUrl(url: string | undefined, origin: string) {
  const parsed = parseConvexSite(url);
  if (!parsed || !url) return url;
  const path =
    parsed.pathname === "/" && !url.endsWith("/") && !parsed.search && !parsed.hash ? "" : parsed.pathname;
  return origin + path + parsed.search + parsed.hash;
}

export function brandDeployment<T extends { platform: string; url?: string }>(
  deployment: T,
  origin: string | undefined,
): T {
  if (!origin || !deployment.url || !BRANDED_PLATFORMS.has(deployment.platform)) return deployment;
  const url = brandedUrl(deployment.url, origin);
  return url === deployment.url ? deployment : { ...deployment, url };
}
