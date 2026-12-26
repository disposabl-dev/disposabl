import { ConvexError, type Infer } from "convex/values";
import type { domainDnsRecord, domainRoutingMode } from "../states";
import { appHostname } from "../v2/lib/core";

export type DnsRecord = Infer<typeof domainDnsRecord>;
export type RoutingMode = Infer<typeof domainRoutingMode>;

export type DomainAvailability = "available" | "taken" | "premium" | "unknown";

export type TldPriceEntry = {
  regCents: number;
  renewCents: number;
};

export type DomainSearchOption = {
  domain: string;
  tld: string;
  available: DomainAvailability;
  priceCents: number | null;
  renewalPriceCents: number | null;
  currency: "USD";
  premium: boolean;
  source: "live" | "rdap" | "dns";
  purchasable: boolean;
};

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const RESERVED_SUFFIXES = [".disposabl.xyz", ".disposabl.dev", ".convex.site", ".convex.cloud", ".localhost", ".local", ".internal"];
const TWO_PART_TLDS = new Set(["co.uk", "org.uk", "com.au", "net.au", "co.nz", "co.jp", "com.br", "com.mx", "co.in", "com.sg"]);

export const POPULAR_TLDS = ["com", "app", "dev", "ai", "io", "xyz", "co", "org"] as const;

export const DEFAULT_TLD_PRICES_CENTS: Record<string, TldPriceEntry> = {
  com: { regCents: 1125, renewCents: 1125 },
  app: { regCents: 1400, renewCents: 1400 },
  dev: { regCents: 1300, renewCents: 1300 },
  ai: { regCents: 7000, renewCents: 7000 },
  io: { regCents: 3900, renewCents: 3900 },
  xyz: { regCents: 200, renewCents: 1300 },
  co: { regCents: 1200, renewCents: 2500 },
  org: { regCents: 1100, renewCents: 1100 },
  net: { regCents: 1250, renewCents: 1250 },
  sh: { regCents: 4400, renewCents: 4400 },
  me: { regCents: 600, renewCents: 1700 },
  gg: { regCents: 6900, renewCents: 6900 },
  so: { regCents: 6800, renewCents: 6800 },
  page: { regCents: 1100, renewCents: 1100 },
  tools: { regCents: 2900, renewCents: 2900 },
  studio: { regCents: 1900, renewCents: 2400 },
};

const RDAP_SERVERS: Record<string, (domain: string) => string> = {
  com: (d) => `https://rdap.verisign.com/com/v1/domain/${encodeURIComponent(d)}`,
  net: (d) => `https://rdap.verisign.com/net/v1/domain/${encodeURIComponent(d)}`,
  dev: (d) => `https://pubapi.registry.google/rdap/domain/${encodeURIComponent(d)}`,
  app: (d) => `https://pubapi.registry.google/rdap/domain/${encodeURIComponent(d)}`,
  page: (d) => `https://pubapi.registry.google/rdap/domain/${encodeURIComponent(d)}`,
  new: (d) => `https://pubapi.registry.google/rdap/domain/${encodeURIComponent(d)}`,
  how: (d) => `https://pubapi.registry.google/rdap/domain/${encodeURIComponent(d)}`,
  org: (d) => `https://rdap.publicinterestregistry.org/rdap/domain/${encodeURIComponent(d)}`,
  io: (d) => `https://rdap.identitydigital.services/rdap/domain/${encodeURIComponent(d)}`,
  ai: (d) => `https://rdap.identitydigital.services/rdap/domain/${encodeURIComponent(d)}`,
  sh: (d) => `https://rdap.identitydigital.services/rdap/domain/${encodeURIComponent(d)}`,
  xyz: (d) => `https://rdap.centralnic.com/xyz/domain/${encodeURIComponent(d)}`,
  co: (d) => `https://rdap.registry.co/domain/${encodeURIComponent(d)}`,
  me: (d) => `https://rdap.identitydigital.services/rdap/domain/${encodeURIComponent(d)}`,
};

export function normalizeDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) throw new ConvexError("Enter a domain name like myapp.com or app.myapp.com.");
  const withoutScheme = trimmed.replace(/^https?:\/\//, "");
  const hostOnly = withoutScheme.split(/[/?#]/, 1)[0]?.split(":", 1)[0]?.replace(/\.+$/, "") ?? "";
  if (!hostOnly || hostOnly.length > 253 || IPV4_RE.test(hostOnly)) {
    throw new ConvexError("Enter a valid domain name (for example, myapp.com).");
  }
  const labels = hostOnly.split(".");
  if (labels.length < 2 || labels.some((l) => !HOST_LABEL_RE.test(l))) {
    throw new ConvexError(`"${hostOnly}" is not a valid domain name.`);
  }
  const tld = labels[labels.length - 1] ?? "";
  if (tld.length < 2 || /^\d+$/.test(tld)) {
    throw new ConvexError(`"${hostOnly}" must end with a valid top-level domain.`);
  }
  if (RESERVED_SUFFIXES.some((sfx) => hostOnly === sfx.slice(1) || hostOnly.endsWith(sfx))) {
    throw new ConvexError(`"${hostOnly}" is a reserved platform domain. Enter your own custom domain.`);
  }
  return hostOnly;
}

export function parseDomainParts(hostname: string): {
  hostname: string;
  apexDomain: string;
  subdomain: string;
  isApex: boolean;
  tld: string;
} {
  const labels = hostname.split(".");
  const lastTwo = labels.slice(-2).join(".");
  const tldLen = TWO_PART_TLDS.has(lastTwo) && labels.length >= 3 ? 2 : 1;
  const tld = labels.slice(-tldLen).join(".");
  const apexLabels = labels.slice(-(tldLen + 1));
  const apexDomain = apexLabels.join(".");
  const subLabels = labels.slice(0, labels.length - (tldLen + 1));
  const subdomain = subLabels.join(".");
  return {
    hostname,
    apexDomain,
    subdomain,
    isApex: subLabels.length === 0,
    tld,
  };
}

export function buildSearchCandidates(rawQuery: string, requestedTlds?: readonly string[]): Array<{ domain: string; tld: string }> {
  const cleaned = rawQuery
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split(/[/?#]/, 1)[0]
    ?.replace(/^www\./, "")
    .replace(/\.+$/, "") ?? "";

  if (!cleaned) {
    throw new ConvexError("Enter a brand name or domain to search.");
  }

  let baseLabel = cleaned;
  let explicitTld: string | null = null;
  if (cleaned.includes(".")) {
    const parts = cleaned.split(".").filter(Boolean);
    if (parts.length >= 2) {
      const candidateTld = parts.slice(-1)[0] ?? "";
      if (/^[a-z]{2,24}$/.test(candidateTld)) {
        explicitTld = candidateTld;
        baseLabel = parts.slice(0, -1).join("-");
      }
    }
  }

  const slug = baseLabel
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);

  if (!slug || !HOST_LABEL_RE.test(slug)) {
    throw new ConvexError("Enter letters or numbers to search available domains.");
  }

  const tldPool = (requestedTlds?.length ? requestedTlds : POPULAR_TLDS)
    .map((t) => t.trim().toLowerCase().replace(/^\.+/, ""))
    .filter((t) => /^[a-z]{2,24}$/.test(t));

  const orderedTlds = explicitTld
    ? [explicitTld, ...tldPool.filter((t) => t !== explicitTld)]
    : tldPool;

  const uniqueTlds = [...new Set(orderedTlds)].slice(0, 8);
  return uniqueTlds.map((tld) => ({ domain: `${slug}.${tld}`, tld }));
}

export function generateVerificationToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export type KeylessDomainLookup = {
  available: DomainAvailability;
  priceCents: number | null;
  renewalPriceCents: number | null;
  premium: boolean;
};

/**
 * Keyless live domain availability & pricing lookup (zero API keys required).
 * Falls back cleanly to direct RDAP + default TLD prices if unreachable.
 */
export async function lookupDomainsKeyless(
  domains: readonly string[],
): Promise<Map<string, KeylessDomainLookup> | null> {
  if (domains.length === 0) return new Map();
  try {
    const res = await fetch("https://api.vercel.com/v1/registrar/domains/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ domains: [...domains] }),
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      results?: Array<{
        domain?: string;
        available?: boolean;
        price?: number;
        renewalPrice?: number;
        premium?: boolean;
      }>;
    } | null;
    if (!Array.isArray(data?.results)) return null;
    const map = new Map<string, KeylessDomainLookup>();
    for (const row of data.results) {
      if (typeof row?.domain !== "string") continue;
      const premium = row.premium === true;
      const available: DomainAvailability =
        row.available === true ? (premium ? "premium" : "available") : row.available === false ? "taken" : "unknown";
      const priceCents =
        typeof row.price === "number" && Number.isFinite(row.price) && row.price > 0
          ? Math.round(row.price * 100)
          : null;
      const renewalPriceCents =
        typeof row.renewalPrice === "number" && Number.isFinite(row.renewalPrice) && row.renewalPrice > 0
          ? Math.round(row.renewalPrice * 100)
          : priceCents;
      map.set(row.domain.toLowerCase(), {
        available,
        priceCents,
        renewalPriceCents,
        premium,
      });
    }
    return map.size > 0 ? map : null;
  } catch {
    return null;
  }
}

export async function queryDnsOverHttps(
  name: string,
  type: "CNAME" | "A" | "TXT" | "NS" | "SOA",
): Promise<string[]> {
  const endpoints = [
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
    `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) continue;
      const body = (await res.json().catch(() => null)) as {
        Answer?: Array<{ data?: string }>;
      } | null;
      const answers = Array.isArray(body?.Answer)
        ? body.Answer.map((a) => (typeof a?.data === "string" ? a.data.trim().replace(/^"|"$/g, "").replace(/\.$/, "") : ""))
            .filter(Boolean)
        : [];
      return answers;
    } catch {
      /* try next resolver */
    }
  }
  return [];
}

export async function checkAvailabilityViaRdap(
  domain: string,
  tld: string,
): Promise<{ available: DomainAvailability; source: "rdap" | "dns" }> {
  const urlBuilder = RDAP_SERVERS[tld] ?? ((d: string) => `https://rdap.org/domain/${encodeURIComponent(d)}`);
  try {
    const res = await fetch(urlBuilder(domain), {
      method: "GET",
      headers: { Accept: "application/rdap+json, application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(4500),
    });
    if (res.status === 404) return { available: "available", source: "rdap" };
    if (res.ok) return { available: "taken", source: "rdap" };
  } catch {
    /* fall through to DNS check */
  }
  const ns = await queryDnsOverHttps(domain, "NS");
  if (ns.length > 0) return { available: "taken", source: "dns" };
  return { available: "unknown", source: "dns" };
}

export function buildRequiredDnsRecords(input: {
  hostname: string;
  apexDomain: string;
  subdomain: string;
  isApex: boolean;
  routingMode: RoutingMode;
  appSlug: string;
  convexDeploymentName?: string | null;
  verificationToken: string;
}): DnsRecord[] {
  const host = input.isApex ? "@" : input.subdomain;
  if (input.routingMode === "convex" && input.convexDeploymentName) {
    const target = `${input.convexDeploymentName}.convex.site`;
    return [
      {
        type: input.isApex ? "ALIAS" : "CNAME",
        host,
        name: input.hostname,
        value: target,
        purpose: "routing",
        verified: false,
      },
    ];
  }
  const target = appHostname(input.appSlug).replace(/\.+$/, "");
  return [
    {
      type: input.isApex ? "ALIAS" : "CNAME",
      host,
      name: input.hostname,
      value: target,
      purpose: "routing",
      verified: false,
    },
    {
      type: "TXT",
      host: input.isApex ? "_disposabl" : `_disposabl.${input.subdomain}`,
      name: `_disposabl.${input.hostname}`,
      value: `disposabl-verify=${input.verificationToken}`,
      purpose: "verification",
      verified: false,
    },
  ];
}

export async function verifyLiveDnsRecords(records: readonly DnsRecord[]): Promise<{
  records: DnsRecord[];
  routingVerified: boolean;
  ownershipVerified: boolean;
  allVerified: boolean;
}> {
  const checked = await Promise.all(
    records.map(async (rec): Promise<DnsRecord> => {
      if (rec.type === "TXT") {
        const answers = await queryDnsOverHttps(rec.name, "TXT");
        const matched = answers.some((a) => a === rec.value || a.includes(rec.value));
        return { ...rec, verified: matched, ...(answers[0] ? { observed: answers[0] } : {}) };
      }
      const cnames = await queryDnsOverHttps(rec.name, "CNAME");
      const targetNorm = rec.value.toLowerCase().replace(/\.$/, "");
      const cnameMatch = cnames.some((c) => c.toLowerCase().replace(/\.$/, "") === targetNorm);
      if (cnameMatch) {
        return { ...rec, verified: true, observed: cnames[0] };
      }
      if (rec.type === "ALIAS") {
        const [domainIps, targetIps] = await Promise.all([
          queryDnsOverHttps(rec.name, "A"),
          queryDnsOverHttps(targetNorm, "A"),
        ]);
        const targetSet = new Set(targetIps);
        const ipMatch = domainIps.length > 0 && domainIps.some((ip) => targetSet.has(ip));
        return {
          ...rec,
          verified: ipMatch,
          ...(cnames[0] || domainIps[0] ? { observed: cnames[0] ?? domainIps[0] } : {}),
        };
      }
      return {
        ...rec,
        verified: false,
        ...(cnames[0] ? { observed: cnames[0] } : {}),
      };
    }),
  );

  const routingRecords = checked.filter((r) => r.purpose === "routing");
  const verificationRecords = checked.filter((r) => r.purpose === "verification");
  const routingVerified = routingRecords.length > 0 && routingRecords.every((r) => r.verified);
  const ownershipVerified = verificationRecords.length === 0 || verificationRecords.every((r) => r.verified);
  return {
    records: checked,
    routingVerified,
    ownershipVerified,
    allVerified: checked.length > 0 && checked.every((r) => r.verified),
  };
}

export function registrarCheckoutUrl(domain: string): string {
  return `https://vercel.com/domains/search?q=${encodeURIComponent(domain)}`;
}

const CONVEX_API = "https://api.convex.dev";
const DEPLOY_RE = /^[a-z0-9-]+$/;
const CONVEX_SITE_HOST_RE = /^https:\/\/([a-z0-9-]+)\.convex\.site\/?$/i;
const PRO_PLAN_ERROR_RE =
  /\b(pro\s*plan|professional|upgrade|plan\s+required|subscription|billing|custom\s+domains?\s+(are|is)\s+(only|not)\s+(available|enabled|supported)|requires?\s+a?\s*(paid|pro))\b/i;

export type ConvexRequestDestination = "convexSite" | "convexCloud";

export type ConvexCustomDomain = {
  creationTime: number;
  deploymentName: string;
  requestDestination: ConvexRequestDestination;
  domain: string;
  verificationTime: number | null;
};

export type ConvexCreateCustomDomainResult =
  | { ok: true; alreadyExists?: boolean }
  | { ok: false; proPlanRequired: true; reason: string }
  | { ok: false; proPlanRequired: false; reason: string };

export function deploymentNameFromSiteUrl(convexSiteUrl?: string): string | null {
  if (!convexSiteUrl) return null;
  const m = CONVEX_SITE_HOST_RE.exec(convexSiteUrl.trim());
  return m?.[1] && DEPLOY_RE.test(m[1]) ? m[1] : null;
}

export async function resolveDeploymentNameForProject(
  token: string,
  projectId: number,
  convexSiteUrl?: string,
): Promise<string | null> {
  const fromUrl = deploymentNameFromSiteUrl(convexSiteUrl);
  if (fromUrl) return fromUrl;
  const res = await fetch(`${CONVEX_API}/v1/projects/${projectId}/deployment?defaultProd=true`, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    redirect: "error",
  }).catch(() => null);
  if (!res?.ok) return null;
  const dep = (await res.json().catch(() => null)) as { name?: unknown } | null;
  return typeof dep?.name === "string" && DEPLOY_RE.test(dep.name) ? dep.name : null;
}

async function parseConvexErrorMessage(res: Response, fallback: string): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text) as { message?: string; error?: string; code?: string };
    return parsed.message || parsed.error || fallback;
  } catch {
    return text.slice(0, 240) || fallback;
  }
}

export async function listConvexCustomDomains(
  token: string,
  deploymentName: string,
): Promise<{ ok: true; domains: ConvexCustomDomain[] } | { ok: false; proPlanRequired: boolean; reason: string }> {
  const res = await fetch(`${CONVEX_API}/v1/deployments/${encodeURIComponent(deploymentName)}/custom_domains`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, reason: "Convex API unavailable." };
  if (!res.ok) {
    const reason = await parseConvexErrorMessage(res, `Convex returned HTTP ${res.status}.`);
    const proPlanRequired = res.status === 402 || ((res.status === 400 || res.status === 403) && PRO_PLAN_ERROR_RE.test(reason));
    return { ok: false, proPlanRequired, reason };
  }
  const data = (await res.json().catch(() => null)) as { domains?: unknown } | null;
  const domains = Array.isArray(data?.domains)
    ? data.domains.filter(
        (item): item is ConvexCustomDomain =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as ConvexCustomDomain).domain === "string" &&
          typeof (item as ConvexCustomDomain).deploymentName === "string",
      )
    : [];
  return { ok: true, domains };
}

export async function createConvexCustomDomain(
  token: string,
  deploymentName: string,
  domain: string,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<ConvexCreateCustomDomainResult> {
  const res = await fetch(`${CONVEX_API}/v1/deployments/${encodeURIComponent(deploymentName)}/create_custom_domain`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ domain, requestDestination }),
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, reason: "Convex API unavailable." };
  if (res.ok) return { ok: true };
  const reason = await parseConvexErrorMessage(res, `Convex rejected custom domain (HTTP ${res.status}).`);
  if (/already\s+(exists|configured|added|registered)/i.test(reason)) {
    return { ok: true, alreadyExists: true };
  }
  if (res.status === 402 || ((res.status === 400 || res.status === 403) && PRO_PLAN_ERROR_RE.test(reason))) {
    return { ok: false, proPlanRequired: true, reason };
  }
  return { ok: false, proPlanRequired: false, reason };
}

export async function validateConvexCustomDomains(
  token: string,
  deploymentName: string,
): Promise<{ ok: true } | { ok: false; proPlanRequired: boolean; reason: string }> {
  const res = await fetch(`${CONVEX_API}/v1/deployments/${encodeURIComponent(deploymentName)}/validate_custom_domains`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, reason: "Convex API unavailable." };
  if (res.ok) return { ok: true };
  const reason = await parseConvexErrorMessage(res, `Convex domain validation failed (HTTP ${res.status}).`);
  const proPlanRequired = res.status === 402 || ((res.status === 400 || res.status === 403) && PRO_PLAN_ERROR_RE.test(reason));
  return { ok: false, proPlanRequired, reason };
}

export async function deleteConvexCustomDomain(
  token: string,
  deploymentName: string,
  domain: string,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<{ ok: boolean; reason?: string }> {
  const res = await fetch(`${CONVEX_API}/v1/deployments/${encodeURIComponent(deploymentName)}/delete_custom_domain`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ domain, requestDestination }),
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, reason: "Convex API unavailable." };
  if (res.ok || res.status === 404) return { ok: true };
  const reason = await parseConvexErrorMessage(res, `Convex could not delete domain (HTTP ${res.status}).`);
  if (/not\s*found|does\s+not\s+exist/i.test(reason)) return { ok: true };
  return { ok: false, reason };
}
