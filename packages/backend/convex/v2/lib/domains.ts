import { ConvexError, type Infer } from "convex/values";
import type { v2DomainDnsRecord } from "../../states";

export type DnsRecord = Infer<typeof v2DomainDnsRecord>;
export type DomainAvailability = "available" | "taken" | "premium" | "unknown";

export const CONVEX_CNAME_TARGET = "convex.domains";
export const CONVEX_TXT_PREFIX = "_convex_domains";

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const RESERVED_SUFFIXES = [
  ".disposabl.xyz",
  ".convex.site",
  ".convex.cloud",
  ".convex.domains",
  ".localhost",
  ".local",
  ".internal",
];
const TWO_PART_TLDS = new Set([
  "co.uk",
  "org.uk",
  "com.au",
  "net.au",
  "co.nz",
  "co.jp",
  "com.br",
  "com.mx",
  "co.in",
  "com.sg",
]);

export const POPULAR_TLDS = ["com", "app", "dev", "ai", "io", "xyz", "co", "org"] as const;

export const DEFAULT_TLD_PRICES_CENTS: Record<string, { regCents: number; renewCents: number }> = {
  com: { regCents: 1044, renewCents: 1044 },
  app: { regCents: 1400, renewCents: 1400 },
  dev: { regCents: 1200, renewCents: 1200 },
  ai: { regCents: 7000, renewCents: 7000 },
  io: { regCents: 3900, renewCents: 3900 },
  xyz: { regCents: 1000, renewCents: 1000 },
  co: { regCents: 1150, renewCents: 2500 },
  org: { regCents: 1011, renewCents: 1011 },
  net: { regCents: 1184, renewCents: 1184 },
  sh: { regCents: 4400, renewCents: 4400 },
  me: { regCents: 600, renewCents: 1700 },
  page: { regCents: 1000, renewCents: 1000 },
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

export function primaryVerifiedDomain<
  T extends { hostname: string; _creationTime: number; state: { kind: string; verifiedAt?: number } },
>(domains: readonly T[]): (T & { state: { kind: "verified"; verifiedAt: number } }) | null {
  let best: (T & { state: { kind: "verified"; verifiedAt: number } }) | null = null;
  for (const d of domains) {
    if (d.state.kind !== "verified" || typeof d.state.verifiedAt !== "number") continue;
    if (
      !best ||
      d.state.verifiedAt > best.state.verifiedAt ||
      (d.state.verifiedAt === best.state.verifiedAt &&
        (d._creationTime > best._creationTime ||
          (d._creationTime === best._creationTime && d.hostname.localeCompare(best.hostname) > 0)))
    ) {
      best = d as T & { state: { kind: "verified"; verifiedAt: number } };
    }
  }
  return best;
}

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

export function buildSearchCandidates(
  rawQuery: string,
  requestedTlds?: readonly string[],
): Array<{ domain: string; tld: string }> {
  const cleaned =
    rawQuery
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

  const orderedTlds = explicitTld ? [explicitTld, ...tldPool.filter((t) => t !== explicitTld)] : tldPool;
  const uniqueTlds = [...new Set(orderedTlds)].slice(0, 8);
  return uniqueTlds.map((tld) => ({ domain: `${slug}.${tld}`, tld }));
}

/**
 * Deterministic DNS records required by Convex Custom Domains:
 *  1. CNAME <hostname> -> convex.domains (Cloudflare flattens CNAME at apex automatically)
 *  2. TXT   _convex_domains.<hostname> -> <deploymentName>
 */
export function buildConvexDnsRecords(
  hostname: string,
  deploymentName: string,
  verified = false,
): DnsRecord[] {
  const { isApex, subdomain } = parseDomainParts(hostname);
  return [
    {
      type: "CNAME",
      name: hostname,
      host: isApex ? "@" : subdomain,
      value: CONVEX_CNAME_TARGET,
      verified,
    },
    {
      type: "TXT",
      name: `${CONVEX_TXT_PREFIX}.${hostname}`,
      host: isApex ? CONVEX_TXT_PREFIX : `${CONVEX_TXT_PREFIX}.${subdomain}`,
      value: deploymentName,
      verified,
    },
  ];
}

export async function queryDnsOverHttps(
  name: string,
  type: "CNAME" | "A" | "TXT" | "NS",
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
      return Array.isArray(body?.Answer)
        ? body.Answer.map((a) =>
            typeof a?.data === "string" ? a.data.trim().replace(/^"|"$/g, "").replace(/\.$/, "") : "",
          ).filter(Boolean)
        : [];
    } catch {
      /* try next resolver */
    }
  }
  return [];
}

/**
 * Best-effort per-record DoH check for immediate DNS diagnostics while waiting on Convex verification.
 */
export async function verifyConvexDnsRecords(records: readonly DnsRecord[]): Promise<DnsRecord[]> {
  return Promise.all(
    records.map(async (rec): Promise<DnsRecord> => {
      if (rec.type === "TXT") {
        const answers = await queryDnsOverHttps(rec.name, "TXT");
        return { ...rec, verified: answers.some((a) => a === rec.value) };
      }
      const cnames = await queryDnsOverHttps(rec.name, "CNAME");
      const targetNorm = rec.value.toLowerCase().replace(/\.$/, "");
      if (cnames.some((c) => c.toLowerCase().replace(/\.$/, "") === targetNorm || c.toLowerCase().endsWith(`.${targetNorm}`))) {
        return { ...rec, verified: true };
      }
      if (rec.host === "@") {
        const [domainIps, targetIps] = await Promise.all([
          queryDnsOverHttps(rec.name, "A"),
          queryDnsOverHttps(targetNorm, "A"),
        ]);
        const targetSet = new Set(targetIps);
        if (domainIps.length > 0 && domainIps.some((ip) => targetSet.has(ip))) {
          return { ...rec, verified: true };
        }
      }
      return { ...rec, verified: false };
    }),
  );
}

/**
 * Flipped DNS-first fallback: check DoH NS records first (effectively unlimited),
 * only querying rate-limited public RDAP servers when a domain has no nameservers.
 */
export async function checkAvailabilityViaDnsThenRdap(
  domain: string,
  tld: string,
): Promise<{ available: DomainAvailability; source: "dns" | "rdap" }> {
  const ns = await queryDnsOverHttps(domain, "NS");
  if (ns.length > 0) return { available: "taken", source: "dns" };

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
    /* ignore */
  }
  return { available: "unknown", source: "rdap" };
}
