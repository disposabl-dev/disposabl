import { BaseAccounts } from "cloudflare/resources/accounts/accounts";
import { BaseRecords } from "cloudflare/resources/dns/records";
import { BaseRegistrar } from "cloudflare/resources/registrar/registrar";
import { BaseRegistrations } from "cloudflare/resources/registrar/registrations";
import { BaseZones } from "cloudflare/resources/zones/zones";
import { createClient } from "cloudflare/tree-shakable";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { credentials, ensure, HttpError, keyBytes, sealSecret, unsealSecret } from "./core";
import type { DnsRecord } from "./domains";

export const CLOUDFLARE_REGISTER_URL = "https://dash.cloudflare.com/?to=/:account/domains/register";
const CLOUDFLARE_AUTH_URL = "https://dash.cloudflare.com/oauth2/auth";
const CLOUDFLARE_TOKEN_URL = "https://dash.cloudflare.com/oauth2/token";
const TOKEN_REFRESH_SKEW_MS = 60_000;
const RECONNECT_CF_MSG = 'Cloudflare authorization expired. Reconnect Cloudflare via connections/startFlow with provider="cloudflare".';

export const CLOUDFLARE_OAUTH_SCOPES = [
  "account-settings.read", "registrar-domains.read", "registrar-domains.admin",
  "zone.read", "zone.write", "dns.read", "dns.write", "offline_access",
] as const;

type CloudflareConn = NonNullable<Doc<"connections">["cloudflare"]>;
export type CloudflareDomainAvailability = "available" | "taken" | "premium" | "unknown";
export type CloudflareDomainCheck = {
  available: CloudflareDomainAvailability; supported: boolean; priceCents: number | null;
  renewalPriceCents: number | null; premium: boolean; reason?: string;
};
export type CloudflareTokensUpdate = { accessToken: string; refreshToken?: string; expiresAt?: number };
export type RegisterCloudflareDomainResult =
  | { ok: true; domainName: string; registrationState: string; completed: boolean }
  | { ok: false; definitive: boolean; message: string };

export const cloudflareConnectionKey = (conn: Doc<"connections">["cloudflare"]) => conn?.accessToken;
const cfScope = (accountId: string) => `cloudflare:${accountId}`;
const formEncode = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
export const basicAuthHeader = (clientId: string, clientSecret: string) =>
  `Basic ${btoa(`${formEncode(clientId)}:${formEncode(clientSecret)}`)}`;

export const cloudflareClient = (accessToken: string) =>
  createClient({
    apiToken: accessToken,
    maxRetries: 1,
    timeout: 10_000,
    resources: [BaseAccounts, BaseZones, BaseRecords, BaseRegistrar, BaseRegistrations],
  });

export function cloudflareFlowUrl(state: string) {
  keyBytes();
  const { client_id, redirect_uri } = credentials("cloudflare");
  return {
    url: `${CLOUDFLARE_AUTH_URL}?${new URLSearchParams({
      client_id, redirect_uri, response_type: "code", scope: CLOUDFLARE_OAUTH_SCOPES.join(" "), state,
    })}`,
  };
}

async function postCloudflareToken(body: URLSearchParams): Promise<CloudflareTokensUpdate | null> {
  const { client_id, client_secret } = credentials("cloudflare");
  const res = await fetch(CLOUDFLARE_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(client_id, client_secret),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res) throw new HttpError("Cloudflare OAuth unavailable. Retry later.", 502);
  if (res.status === 400 || res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new HttpError("Cloudflare OAuth unavailable. Retry later.", 502);
  const data = (await res.json().catch(() => null)) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
  if (typeof data?.access_token !== "string" || !data.access_token) return null;
  const refreshToken = typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : undefined;
  const expiresAt = typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
    ? Date.now() + data.expires_in * 1000
    : undefined;
  return { accessToken: data.access_token, refreshToken, expiresAt };
}

export async function verifyCloudflareCode(code: string, userId: Id<"users">): Promise<CloudflareConn> {
  const { redirect_uri } = credentials("cloudflare");
  const tokens = await postCloudflareToken(new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri }));
  ensure(tokens, "Cloudflare authorization failed.");
  const first = (await cloudflareClient(tokens.accessToken).accounts.list({ per_page: 20 }).catch(() => null))?.result?.[0];
  ensure(first && typeof first.id === "string" && first.id.trim(), "Could not find an authorized Cloudflare account. Reconnect Cloudflare and grant Account Settings Read.");
  const accountId = first.id.trim();
  const accountName = (typeof first.name === "string" && first.name.trim()) || accountId;
  const scope = cfScope(accountId);
  const [accessToken, refreshToken] = await Promise.all([
    sealSecret(userId, scope, tokens.accessToken),
    tokens.refreshToken ? sealSecret(userId, scope, tokens.refreshToken) : Promise.resolve(undefined),
  ]);
  return {
    accountId, accountName, accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
  };
}

export async function resolveCloudflareAccessToken(
  userId: Id<"users">, conn: CloudflareConn, onRefresh: (update: CloudflareTokensUpdate) => Promise<void>, opts?: { forceRefresh?: boolean },
): Promise<string | null> {
  const scope = cfScope(conn.accountId);
  const needsRefresh = Boolean(opts?.forceRefresh) || (conn.expiresAt !== undefined && conn.expiresAt <= Date.now() + TOKEN_REFRESH_SKEW_MS);
  if (!needsRefresh) {
    const plain = await unsealSecret(userId, scope, conn.accessToken);
    if (plain) return plain;
  }
  const plainRefresh = conn.refreshToken ? await unsealSecret(userId, scope, conn.refreshToken) : null;
  if (!plainRefresh) return needsRefresh ? null : unsealSecret(userId, scope, conn.accessToken);
  const refreshed = await postCloudflareToken(new URLSearchParams({ grant_type: "refresh_token", refresh_token: plainRefresh })).catch(() => null);
  if (!refreshed) return null;
  const [accessToken, refreshToken] = await Promise.all([
    sealSecret(userId, scope, refreshed.accessToken),
    refreshed.refreshToken ? sealSecret(userId, scope, refreshed.refreshToken) : Promise.resolve(conn.refreshToken),
  ]);
  await onRefresh({ accessToken, ...(refreshToken ? { refreshToken } : {}), ...(refreshed.expiresAt !== undefined ? { expiresAt: refreshed.expiresAt } : {}) });
  return refreshed.accessToken;
}

const isAuthError = (err: unknown) => typeof err === "object" && err !== null && "status" in err && (err as { status?: unknown }).status === 401;

async function withCfAuthRefresh<T>(
  accessToken: string,
  run: (token: string) => Promise<T>,
  refreshToken?: () => Promise<string | null>,
  opts?: { throwOnAuth?: boolean },
): Promise<{ data: T; accessToken: string } | null> {
  try {
    return { data: await run(accessToken), accessToken };
  } catch (err) {
    if (isAuthError(err) && refreshToken) {
      const next = await refreshToken().catch(() => null);
      if (next) {
        try {
          return { data: await run(next), accessToken: next };
        } catch (retryErr) {
          if (opts?.throwOnAuth) throw retryErr;
          return null;
        }
      }
      if (opts?.throwOnAuth) throw new ConvexError(RECONNECT_CF_MSG);
      return null;
    }
    if (opts?.throwOnAuth) {
      if (isAuthError(err)) throw new ConvexError(RECONNECT_CF_MSG);
      throw err;
    }
    return null;
  }
}

function parseCostCents(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number.parseFloat(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
}

type RegistrarRow = {
  name: string; registrable: boolean; tier?: "standard" | "premium"; reason?: string;
  pricing?: { registration_cost?: string | number; renewal_cost?: string | number };
};

function mapRegistrarList(rows?: readonly RegistrarRow[]): Map<string, CloudflareDomainCheck> | null {
  if (!Array.isArray(rows)) return null;
  const map = new Map<string, CloudflareDomainCheck>();
  for (const row of rows) {
    if (typeof row?.name !== "string") continue;
    const unsupported = row.reason === "extension_not_supported" || row.reason === "extension_not_supported_via_api";
    const premium = row.tier === "premium" || row.reason === "domain_premium";
    const available: CloudflareDomainAvailability = row.registrable ? (premium ? "premium" : "available") : premium ? "premium" : unsupported ? "unknown" : "taken";
    const priceCents = parseCostCents(row.pricing?.registration_cost);
    map.set(row.name.toLowerCase(), {
      available, supported: !unsupported, priceCents,
      renewalPriceCents: parseCostCents(row.pricing?.renewal_cost) ?? priceCents,
      premium, ...(row.reason ? { reason: row.reason } : {}),
    });
  }
  return map.size > 0 ? map : null;
}

export async function checkCloudflareDomains(
  accountId: string, accessToken: string, domains: readonly string[], refreshToken?: () => Promise<string | null>,
): Promise<Map<string, CloudflareDomainCheck> | null> {
  if (domains.length === 0) return new Map();
  const res = await withCfAuthRefresh(
    accessToken,
    async (t) => mapRegistrarList((await cloudflareClient(t).registrar.check({ account_id: accountId, domains: [...domains].slice(0, 20) }))?.domains),
    refreshToken,
  );
  return res?.data ?? null;
}

export async function searchCloudflareDomains(
  accountId: string, accessToken: string, query: string, extensions?: readonly string[], limit = 20, refreshToken?: () => Promise<string | null>,
): Promise<Map<string, CloudflareDomainCheck> | null> {
  const res = await withCfAuthRefresh(
    accessToken,
    async (t) =>
      mapRegistrarList(
        (await cloudflareClient(t).registrar.search({
          account_id: accountId, q: query,
          ...(extensions?.length ? { extensions: [...extensions] } : {}),
          limit: Math.min(Math.max(1, limit), 50),
        }))?.domains,
      ),
    refreshToken,
  );
  return res?.data ?? null;
}

export async function checkCloudflareBuyEligibility(
  accountId: string, accessToken: string, apexDomain: string, maxPriceCents: number, refreshToken?: () => Promise<string | null>,
): Promise<{ priceCents: number; accessToken: string }> {
  const res = await withCfAuthRefresh(
    accessToken,
    (t) => cloudflareClient(t).registrar.check({ account_id: accountId, domains: [apexDomain] }),
    refreshToken,
    { throwOnAuth: true },
  );
  const entry = res!.data.domains?.find((d) => d.name.toLowerCase() === apexDomain.toLowerCase());
  ensure(entry, `Cloudflare could not check "${apexDomain}". Try again shortly.`);
  if (!entry.registrable) {
    if (entry.reason === "domain_premium" || entry.tier === "premium") {
      throw new ConvexError(`"${apexDomain}" is a premium domain and cannot be purchased via Cloudflare Registrar API.`);
    }
    if (entry.reason === "extension_not_supported" || entry.reason === "extension_not_supported_via_api") {
      throw new ConvexError(`"${apexDomain}" is not supported for programmatic registration on Cloudflare. Register it at ${CLOUDFLARE_REGISTER_URL}.`);
    }
    throw new ConvexError(`"${apexDomain}" is not available for registration.`);
  }
  if (entry.tier === "premium") {
    throw new ConvexError(`"${apexDomain}" is a premium domain and cannot be purchased via Cloudflare Registrar API.`);
  }
  const currency = typeof entry.pricing?.currency === "string" && entry.pricing.currency.trim() ? entry.pricing.currency.trim().toUpperCase() : "USD";
  if (currency !== "USD") {
    throw new ConvexError(`"${apexDomain}" is priced in ${currency}, which cannot be compared against USD maxPriceCents. Register it directly at ${CLOUDFLARE_REGISTER_URL}.`);
  }
  const priceCents = parseCostCents(entry.pricing?.registration_cost);
  if (priceCents === null) {
    throw new ConvexError(`Cloudflare did not return a registration price for "${apexDomain}". Refusing purchase to enforce your maxPriceCents limit ($${(maxPriceCents / 100).toFixed(2)}).`);
  }
  if (priceCents > maxPriceCents) {
    throw new ConvexError(`"${apexDomain}" costs $${(priceCents / 100).toFixed(2)}/yr, which exceeds maxPriceCents ($${(maxPriceCents / 100).toFixed(2)}). Pass a higher maxPriceCents to confirm.`);
  }
  return { priceCents, accessToken: res!.accessToken };
}

export async function registerCloudflareDomain(
  accountId: string, accessToken: string, apexDomain: string, autoRenew = false,
): Promise<RegisterCloudflareDomainResult> {
  let workflow;
  try {
    workflow = await cloudflareClient(accessToken).registrar.registrations.create(
      { account_id: accountId, domain_name: apexDomain, auto_renew: autoRenew },
      { maxRetries: 0, timeout: 60_000 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Cloudflare registration failed.";
    const status = typeof err === "object" && err !== null && "status" in err ? (err as { status?: unknown }).status : undefined;
    const definitive = typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429;
    return {
      ok: false,
      definitive,
      message: definitive
        ? `Cloudflare registration failed for "${apexDomain}": ${msg}. Ensure your Cloudflare billing profile and default registrant contact are set up at https://dash.cloudflare.com/${accountId}/domains/registrations.`
        : `Cloudflare registration status for "${apexDomain}" is uncertain (${msg}). Check https://dash.cloudflare.com/${accountId}/domains/registrations before retrying so you are not double-charged.`,
    };
  }
  if (workflow.state === "failed") {
    return { ok: false, definitive: true, message: `Cloudflare registration failed for "${apexDomain}": ${workflow.error?.message ?? "Unknown error."}` };
  }
  if (workflow.state === "action_required") {
    return { ok: false, definitive: false, message: `Cloudflare requires account action to finish registering "${apexDomain}". Open https://dash.cloudflare.com/${accountId}/domains/registrations.` };
  }
  return { ok: true, domainName: apexDomain, registrationState: workflow.state, completed: workflow.completed };
}

const unquoteTxt = (content?: string) => (content ?? "").trim().replace(/^"|"$/g, "");

export async function upsertCloudflareDnsRecords(
  accountId: string, accessToken: string, apexDomain: string, records: readonly DnsRecord[], refreshToken?: () => Promise<string | null>,
): Promise<{ configured: boolean; changed: boolean; zoneId?: string }> {
  const zonesRes = await withCfAuthRefresh(
    accessToken,
    (t) => cloudflareClient(t).zones.list({ account: { id: accountId }, name: apexDomain, per_page: 5 }),
    refreshToken,
  );
  const zone = zonesRes?.data?.result?.find((z) => z.name.toLowerCase() === apexDomain.toLowerCase());
  if (!zonesRes || !zone?.id) return { configured: false, changed: false };
  const client = cloudflareClient(zonesRes.accessToken);
  const zoneId = zone.id;

  const results = await Promise.all(
    records.map(async (rec) => {
      const existingPage = await client.dns.records.list({ zone_id: zoneId, name: { exact: rec.name }, type: rec.type }).catch(() => null);
      const existing = existingPage?.result?.[0];
      const alreadySet =
        rec.type === "CNAME"
          ? Boolean(existing?.id && existing.content?.toLowerCase().replace(/\.$/, "") === rec.value.toLowerCase() && existing.proxied === false)
          : Boolean(existingPage?.result?.some((r) => unquoteTxt(r.content) === rec.value));
      if (alreadySet) return false;
      const body =
        rec.type === "CNAME"
          ? { zone_id: zoneId, type: "CNAME" as const, name: rec.name, content: rec.value, proxied: false, ttl: 1 }
          : { zone_id: zoneId, type: "TXT" as const, name: rec.name, content: `"${rec.value}"`, ttl: 1 };
      if (existing?.id) await client.dns.records.update(existing.id, body);
      else await client.dns.records.create(body);
      return true;
    }),
  );
  return { configured: true, changed: results.some(Boolean), zoneId };
}
