import { ConvexError, type Infer } from "convex/values";
import type { domainDnsRecord, domainRoutingMode } from "../states";
import { appHostname } from "./core";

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
  source: "porkbun" | "rdap" | "dns";
  purchasable: boolean;
};

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const RESERVED_SUFFIXES = [".disposabl.xyz", ".disposabl.dev", ".convex.site", ".convex.cloud", ".localhost", ".local", ".internal"];
const TWO_PART_TLDS = new Set(["co.uk", "org.uk", "com.au", "net.au", "co.nz", "co.jp", "com.br", "com.mx", "co.in", "com.sg"]);

export const POPULAR_TLDS = ["com", "app", "dev", "ai", "io", "xyz", "co", "org"] as const;

export const DEFAULT_TLD_PRICES_CENTS: Record<string, TldPriceEntry> = {
  com: { regCents: 1108, renewCents: 1108 },
  app: { regCents: 1408, renewCents: 1408 },
  dev: { regCents: 1208, renewCents: 1208 },
  ai: { regCents: 7408, renewCents: 7408 },
  io: { regCents: 3908, renewCents: 3908 },
  xyz: { regCents: 208, renewCents: 1308 },
  co: { regCents: 1108, renewCents: 2508 },
  org: { regCents: 1074, renewCents: 1074 },
  net: { regCents: 1252, renewCents: 1252 },
  sh: { regCents: 4408, renewCents: 4408 },
  me: { regCents: 608, renewCents: 1708 },
  gg: { regCents: 6908, renewCents: 6908 },
  so: { regCents: 6808, renewCents: 6808 },
  page: { regCents: 1108, renewCents: 1108 },
  tools: { regCents: 2908, renewCents: 2908 },
  studio: { regCents: 1908, renewCents: 2408 },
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

export function parsePorkbunPricingPayload(payload: unknown): Record<string, TldPriceEntry> {
  if (typeof payload !== "object" || payload === null) return {};
  const pricing = (payload as { pricing?: Record<string, { registration?: string; renewal?: string }> }).pricing;
  if (!pricing || typeof pricing !== "object") return {};
  const out: Record<string, TldPriceEntry> = {};
  for (const [tld, row] of Object.entries(pricing)) {
    const reg = Number.parseFloat(row?.registration ?? "");
    const renew = Number.parseFloat(row?.renewal ?? "");
    if (Number.isFinite(reg) && reg > 0) {
      out[tld.toLowerCase()] = {
        regCents: Math.round(reg * 100),
        renewCents: Number.isFinite(renew) && renew > 0 ? Math.round(renew * 100) : Math.round(reg * 100),
      };
    }
  }
  return out;
}

export async function fetchPorkbunPublicPricing(): Promise<Record<string, TldPriceEntry> | null> {
  try {
    const res = await fetch("https://api.porkbun.com/api/json/v3/pricing/get", {
      method: "POST",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const parsed = parsePorkbunPricingPayload(data);
    return Object.keys(parsed).length > 0 ? parsed : null;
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

export async function checkAvailabilityViaPorkbun(
  domain: string,
  apiKey: string,
  secretApiKey: string,
): Promise<{
  available: DomainAvailability;
  priceCents: number | null;
  renewalPriceCents: number | null;
  premium: boolean;
} | null> {
  try {
    const res = await fetch(`https://api.porkbun.com/api/json/v3/domain/checkDomain/${encodeURIComponent(domain)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apikey: apiKey, secretapikey: secretApiKey }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      status?: string;
      response?: {
        avail?: string;
        price?: string;
        regularPrice?: string;
        premium?: string;
        additional?: { renewal?: { price?: string } };
      };
    } | null;
    if (data?.status !== "SUCCESS" || !data.response) return null;
    const availStr = (data.response.avail ?? "").toLowerCase();
    const premium = (data.response.premium ?? "").toLowerCase() === "yes";
    const reg = Number.parseFloat(data.response.price ?? data.response.regularPrice ?? "");
    const renew = Number.parseFloat(data.response.additional?.renewal?.price ?? data.response.regularPrice ?? "");
    const available: DomainAvailability =
      availStr === "yes" ? (premium ? "premium" : "available") : availStr === "no" ? "taken" : "unknown";
    return {
      available,
      priceCents: Number.isFinite(reg) && reg > 0 ? Math.round(reg * 100) : null,
      renewalPriceCents: Number.isFinite(renew) && renew > 0 ? Math.round(renew * 100) : Number.isFinite(reg) && reg > 0 ? Math.round(reg * 100) : null,
      premium,
    };
  } catch {
    return null;
  }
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
  gatewayTarget?: string;
  cloudflareDcv?: { name: string; value: string } | null;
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
  const target = (input.gatewayTarget?.trim() || appHostname(input.appSlug)).replace(/\.+$/, "");
  const records: DnsRecord[] = [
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
  if (input.cloudflareDcv?.name && input.cloudflareDcv?.value) {
    const rel = input.cloudflareDcv.name.endsWith(`.${input.apexDomain}`)
      ? input.cloudflareDcv.name.slice(0, -(input.apexDomain.length + 1))
      : input.cloudflareDcv.name;
    records.push({
      type: "TXT",
      host: rel || "@",
      name: input.cloudflareDcv.name,
      value: input.cloudflareDcv.value,
      purpose: "ssl",
      verified: false,
    });
  }
  return records;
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
      // Apex ALIAS / CNAME flattening resolves directly to A records matching the target's A records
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

export async function createCloudflareCustomHostname(
  zoneId: string,
  apiToken: string,
  hostname: string,
): Promise<{ id: string; status: string; sslStatus: string; dcv?: { name: string; value: string } | null } | null> {
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/custom_hostnames`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ hostname, ssl: { method: "txt", type: "dv" } }),
      signal: AbortSignal.timeout(6000),
    });
    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      result?: {
        id?: string;
        status?: string;
        ssl?: { status?: string; validation_records?: Array<{ txt_name?: string; txt_value?: string }> };
      };
    } | null;
    if (!res.ok || !data?.success || !data.result?.id) return null;
    const vr = data.result.ssl?.validation_records?.[0];
    return {
      id: data.result.id,
      status: data.result.status ?? "pending",
      sslStatus: data.result.ssl?.status ?? "pending_validation",
      dcv: vr?.txt_name && vr?.txt_value ? { name: vr.txt_name, value: vr.txt_value } : null,
    };
  } catch {
    return null;
  }
}

export async function getCloudflareCustomHostname(
  zoneId: string,
  apiToken: string,
  hostnameId: string,
): Promise<{ status: string; sslStatus: string; active: boolean } | null> {
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(hostnameId)}`,
      {
        headers: { Authorization: `Bearer ${apiToken}` },
        signal: AbortSignal.timeout(5000),
      },
    );
    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      result?: { status?: string; ssl?: { status?: string } };
    } | null;
    if (!res.ok || !data?.success || !data.result) return null;
    const status = data.result.status ?? "pending";
    const sslStatus = data.result.ssl?.status ?? "pending";
    return { status, sslStatus, active: status === "active" && sslStatus === "active" };
  } catch {
    return null;
  }
}

export async function deleteCloudflareCustomHostname(
  zoneId: string,
  apiToken: string,
  hostnameId: string,
): Promise<boolean> {
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(hostnameId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${apiToken}` },
        signal: AbortSignal.timeout(5000),
      },
    );
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

export async function buyPorkbunDomainAndConfigureDns(input: {
  domain: string;
  costCents: number;
  apiKey: string;
  secretApiKey: string;
  dnsRecords: readonly DnsRecord[];
}): Promise<{ ok: true; dnsConfigured: boolean } | { ok: false; reason: string }> {
  const createRes = await fetch(
    `https://api.porkbun.com/api/json/v3/domain/create/${encodeURIComponent(input.domain)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apikey: input.apiKey,
        secretapikey: input.secretApiKey,
        cost: input.costCents,
        agreeToTerms: "yes",
      }),
      signal: AbortSignal.timeout(15000),
    },
  ).catch(() => null);
  if (!createRes) return { ok: false, reason: "Porkbun registrar API is unreachable." };
  const createBody = (await createRes.json().catch(() => null)) as { status?: string; message?: string } | null;
  if (!createRes.ok || createBody?.status !== "SUCCESS") {
    return {
      ok: false,
      reason: createBody?.message || `Registrar rejected purchase (HTTP ${createRes.status}).`,
    };
  }

  let allDnsOk = true;
  for (const rec of input.dnsRecords) {
    const name = rec.host === "@" ? "" : rec.host;
    const dnsRes = await fetch(
      `https://api.porkbun.com/api/json/v3/dns/create/${encodeURIComponent(input.domain)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apikey: input.apiKey,
          secretapikey: input.secretApiKey,
          name,
          type: rec.type,
          content: rec.value,
          ttl: "600",
        }),
        signal: AbortSignal.timeout(8000),
      },
    ).catch(() => null);
    if (!dnsRes?.ok) allDnsOk = false;
  }

  return { ok: true, dnsConfigured: allDnsOk };
}

export function registrarCheckoutUrl(domain: string): string {
  return `https://porkbun.com/checkout/search?q=${encodeURIComponent(domain)}`;
}
