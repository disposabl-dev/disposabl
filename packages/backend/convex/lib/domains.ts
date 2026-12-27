import { ConvexError, type Infer } from "convex/values";
import type { domainDnsRecord } from "../states";

export type DnsRecord = Infer<typeof domainDnsRecord>;
export type DomainAvailability = "available" | "taken" | "premium" | "unknown";

export const CONVEX_CNAME_TARGET = "convex.domains",
  CONVEX_TXT_PREFIX = "_convex_domains";
export const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
  IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
export const POPULAR_TLDS = ["com", "app", "dev", "ai", "io", "xyz", "co", "org"] as const;
const RESERVED_HOSTS = [
  "disposabl.xyz",
  "convex.site",
  "convex.cloud",
  "convex.domains",
  "localhost",
  "local",
  "internal",
] as const;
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

const RDAP_BY_PROVIDER: ReadonlyArray<readonly [readonly string[], string]> = [
  [["com"], "https://rdap.verisign.com/com/v1/domain/"],
  [["net"], "https://rdap.verisign.com/net/v1/domain/"],
  [["dev", "app", "page", "new", "how"], "https://pubapi.registry.google/rdap/domain/"],
  [["org"], "https://rdap.publicinterestregistry.org/rdap/domain/"],
  [["io", "ai", "sh", "me"], "https://rdap.identitydigital.services/rdap/domain/"],
  [["xyz"], "https://rdap.centralnic.com/xyz/domain/"],
  [["co"], "https://rdap.registry.co/domain/"],
];
const rdapUrl = (tld: string, domain: string) =>
  `${RDAP_BY_PROVIDER.find(([tlds]) => tlds.includes(tld))?.[1] ?? "https://rdap.org/domain/"}${encodeURIComponent(domain)}`;
const isReservedHost = (host: string, extra: readonly string[] = []) =>
  [...RESERVED_HOSTS, ...extra].some((d) => host === d || host.endsWith(`.${d}`));

export function isValidCustomHostname(
  normalized: string,
  extraReserved?: readonly string[],
): boolean {
  if (!normalized || normalized.length > 253 || IPV4_RE.test(normalized)) return false;
  const labels = normalized.split("."),
    tld = labels[labels.length - 1] ?? "";
  return (
    labels.length >= 2 &&
    !labels.some((l) => !HOST_LABEL_RE.test(l)) &&
    tld.length >= 2 &&
    !/^\d+$/.test(tld) &&
    !isReservedHost(normalized, extraReserved)
  );
}

export function normalizeCustomHostname(
  raw: string,
  extraReserved?: readonly string[],
): string | null {
  const normalized = raw.trim().toLowerCase().replace(/\.+$/, "");
  return isValidCustomHostname(normalized, extraReserved) ? normalized : null;
}

export function primaryVerifiedDomain<
  T extends {
    hostname: string;
    _creationTime: number;
    state: { kind: string; verifiedAt?: number };
  },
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
  const hostOnly =
    trimmed
      .replace(/^https?:\/\//, "")
      .split(/[/?#]/, 1)[0]
      ?.split(":", 1)[0]
      ?.replace(/\.+$/, "") ?? "";
  if (!hostOnly || hostOnly.length > 253 || IPV4_RE.test(hostOnly))
    throw new ConvexError("Enter a valid domain name (for example, myapp.com).");
  const labels = hostOnly.split("."),
    tld = labels[labels.length - 1] ?? "";
  if (labels.length < 2 || labels.some((l) => !HOST_LABEL_RE.test(l)))
    throw new ConvexError(`"${hostOnly}" is not a valid domain name.`);
  if (tld.length < 2 || /^\d+$/.test(tld))
    throw new ConvexError(`"${hostOnly}" must end with a valid top-level domain.`);
  if (isReservedHost(hostOnly))
    throw new ConvexError(
      `"${hostOnly}" is a reserved platform domain. Enter your own custom domain.`,
    );
  return hostOnly;
}

export function parseDomainParts(hostname: string) {
  const labels = hostname.split("."),
    tldLen = TWO_PART_TLDS.has(labels.slice(-2).join(".")) && labels.length >= 3 ? 2 : 1,
    subLabels = labels.slice(0, labels.length - (tldLen + 1));
  return {
    hostname,
    apexDomain: labels.slice(-(tldLen + 1)).join("."),
    subdomain: subLabels.join("."),
    isApex: subLabels.length === 0,
    tld: labels.slice(-tldLen).join("."),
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
  if (!cleaned) throw new ConvexError("Enter a brand name or domain to search.");
  let baseLabel = cleaned,
    explicitTld: string | null = null;
  if (cleaned.includes(".")) {
    const parts = cleaned.split(".").filter(Boolean),
      candidateTld = parts.length >= 2 ? (parts[parts.length - 1] ?? "") : "";
    if (/^[a-z]{2,24}$/.test(candidateTld)) {
      explicitTld = candidateTld;
      baseLabel = parts.slice(0, -1).join("-");
    }
  }
  const slug = baseLabel
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  if (!slug || !HOST_LABEL_RE.test(slug))
    throw new ConvexError("Enter letters or numbers to search available domains.");
  const tldPool = (requestedTlds?.length ? requestedTlds : POPULAR_TLDS)
    .map((t) => t.trim().toLowerCase().replace(/^\.+/, ""))
    .filter((t) => /^[a-z]{2,24}$/.test(t));
  return [
    ...new Set(explicitTld ? [explicitTld, ...tldPool.filter((t) => t !== explicitTld)] : tldPool),
  ]
    .slice(0, 8)
    .map((tld) => ({ domain: `${slug}.${tld}`, tld }));
}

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
  for (const base of ["https://cloudflare-dns.com/dns-query", "https://dns.google/resolve"]) {
    try {
      const res = await fetch(`${base}?name=${encodeURIComponent(name)}&type=${type}`, {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) continue;
      const body = (await res.json().catch(() => null)) as {
        Answer?: Array<{ data?: string }>;
      } | null;
      return Array.isArray(body?.Answer)
        ? body.Answer.map((a) =>
            typeof a?.data === "string"
              ? a.data.trim().replace(/^"|"$/g, "").replace(/\.$/, "")
              : "",
          ).filter(Boolean)
        : [];
    } catch {
      /* try next resolver */
    }
  }
  return [];
}

export async function verifyConvexDnsRecords(records: readonly DnsRecord[]): Promise<DnsRecord[]> {
  return Promise.all(
    records.map(async (rec): Promise<DnsRecord> => {
      if (rec.type === "TXT")
        return { ...rec, verified: (await queryDnsOverHttps(rec.name, "TXT")).includes(rec.value) };
      const targetNorm = rec.value.toLowerCase().replace(/\.$/, ""),
        cnames = await queryDnsOverHttps(rec.name, "CNAME");
      if (
        cnames.some((c) => {
          const n = c.toLowerCase().replace(/\.$/, "");
          return n === targetNorm || n.endsWith(`.${targetNorm}`);
        })
      )
        return { ...rec, verified: true };
      if (rec.host === "@") {
        const [domainIps, targetIps] = await Promise.all([
          queryDnsOverHttps(rec.name, "A"),
          queryDnsOverHttps(targetNorm, "A"),
        ]);
        const targetSet = new Set(targetIps);
        if (domainIps.some((ip) => targetSet.has(ip))) return { ...rec, verified: true };
      }
      return { ...rec, verified: false };
    }),
  );
}

export async function checkAvailabilityViaDnsThenRdap(
  domain: string,
  tld: string,
): Promise<{ available: DomainAvailability; source: "dns" | "rdap" }> {
  if ((await queryDnsOverHttps(domain, "NS")).length > 0)
    return { available: "taken", source: "dns" };
  try {
    const res = await fetch(rdapUrl(tld, domain), {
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
