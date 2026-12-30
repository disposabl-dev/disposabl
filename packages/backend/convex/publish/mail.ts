import type { StoreKind } from "@disposabl/store-clients/policies";

export const MAX_EMAIL_COMMENT_CHARS = 4_000;

export type ParsedMailStatus = "reviewing" | "approved" | "live" | "rejected";

export type ParsedStoreEmail = {
  store?: StoreKind;
  matchedStatus?: ParsedMailStatus;
  title: string;
  comment?: string;
  versionHint?: string;
  packageHint?: string;
  isManagedPublishingReady?: boolean;
  isVerificationOrTest?: boolean;
};

const STRICT_EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/**
 * Parse a single RFC 5322 `From:` mailbox strictly.
 * Rejects multi-mailbox lists (`attacker@evil.com, <no_reply@email.apple.com>`),
 * display-name `<addr>` spoofs, unquoted `@` outside angle-addr, trailing tokens,
 * and malformed/unclosed quotes or comments.
 */
export function extractSenderEmail(from: string): string | null {
  const trimmed = from.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;

  let inQuotes = false;
  let escaped = false;
  let parenDepth = 0;
  let angleStart = -1;
  let angleEnd = -1;
  let unquotedAtBeforeAngle = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuotes) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inQuotes = false;
      continue;
    }
    if (parenDepth > 0) {
      if (ch === "\\") escaped = true;
      else if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth--;
      continue;
    }

    if (ch === '"') {
      if (angleStart >= 0) return null;
      inQuotes = true;
      continue;
    }
    if (ch === "(") {
      if (angleStart >= 0 && angleEnd < 0) return null;
      parenDepth++;
      continue;
    }
    if (ch === ")") return null;
    if (ch === ",") return null; // Reject multi-mailbox headers fail-closed
    if (ch === "<") {
      if (angleStart >= 0) return null;
      angleStart = i;
      continue;
    }
    if (ch === ">") {
      if (angleStart < 0 || angleEnd >= 0) return null;
      angleEnd = i;
      continue;
    }
    if (angleEnd >= 0 && !/\s/.test(ch)) {
      return null; // Reject trailing tokens after closing `>`
    }
    if (angleStart < 0 && ch === "@") {
      unquotedAtBeforeAngle = true;
    }
  }

  if (inQuotes || escaped || parenDepth !== 0) return null;

  if (angleStart >= 0) {
    if (angleEnd < 0 || unquotedAtBeforeAngle) return null;
    const candidate = trimmed.slice(angleStart + 1, angleEnd).trim().toLowerCase();
    return STRICT_EMAIL_RE.test(candidate) ? candidate : null;
  }

  const bare = trimmed.toLowerCase();
  return STRICT_EMAIL_RE.test(bare) ? bare : null;
}

function isTrustedDomainForStore(store: StoreKind, domain: string): boolean {
  const clean = domain.trim().toLowerCase().replace(/\.+$/, "");
  if (!clean) return false;
  if (store === "apple") {
    return clean === "apple.com" || clean.endsWith(".apple.com");
  }
  return clean === "google.com" || clean.endsWith(".google.com");
}

/**
 * Verify that the email `From` address actually belongs to an official Apple or Google domain
 * before permitting automated submission state transitions (prevents spoofed status changes).
 */
export function isTrustedStoreEmailSender(store: StoreKind, from: string): boolean {
  const addr = extractSenderEmail(from);
  if (!addr) return false;
  const domain = addr.split("@")[1] ?? "";
  return isTrustedDomainForStore(store, domain);
}

export type EmailHeaderMap =
  | Record<string, string | string[] | undefined>
  | Array<{ name?: string; value?: string }>;

function readAuthResultsHeaders(headers: EmailHeaderMap | undefined): string[] {
  if (!headers) return [];
  const out: string[] = [];
  if (Array.isArray(headers)) {
    for (const h of headers) {
      const k = h.name?.trim().toLowerCase();
      // Per RFC 8601 §1.2, ignore ARC-Authentication-Results unless ARC chain verification is performed.
      if (k === "authentication-results" && h.value?.trim()) {
        out.push(h.value.trim());
      }
    }
    return out;
  }
  for (const [k, val] of Object.entries(headers)) {
    const key = k.trim().toLowerCase();
    if (key !== "authentication-results") continue;
    if (typeof val === "string" && val.trim()) out.push(val.trim());
    else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.trim()) out.push(item.trim());
      }
    }
  }
  return out;
}

const TRUSTED_INBOUND_AUTHSERV_RE =
  /^(?:[a-z0-9-]+\.)*(?:resend\.com|amazonses\.com|amazonaws\.com)$/i;

function isTrustedAuthservId(rawAuthserv: string): boolean {
  const token = rawAuthserv.trim().split(/\s+/)[0]?.toLowerCase().replace(/\.+$/, "") ?? "";
  return TRUSTED_INBOUND_AUTHSERV_RE.test(token);
}

/**
 * Verify BOTH the RFC 5322 `From:` domain AND cryptographic mail authentication
 * from our trusted inbound provider (`Authentication-Results` with a Resend/SES `authserv-id`).
 * Fails closed when authentication headers are absent, come from an untrusted verifier,
 * or report DMARC failure (so an unrelated relay or ARC header can never override DMARC failure).
 */
export function hasAuthenticatedStoreSender(
  store: StoreKind,
  from: string,
  headers: EmailHeaderMap | undefined,
): boolean {
  if (!isTrustedStoreEmailSender(store, from)) return false;
  const authHeaders = readAuthResultsHeaders(headers);
  if (authHeaders.length === 0) return false;

  const trustedHeaders = authHeaders.filter((raw) => {
    const semiIdx = raw.indexOf(";");
    if (semiIdx <= 0) return false;
    return isTrustedAuthservId(raw.slice(0, semiIdx));
  });
  if (trustedHeaders.length === 0) return false;

  let sawTrustedDmarcPass = false;
  let sawTrustedDkimPass = false;

  for (const rawHeader of trustedHeaders) {
    const clauses = rawHeader.split(";").slice(1);
    for (const rawClause of clauses) {
      const clause = rawClause.trim().toLowerCase();
      if (/^dmarc\s*=\s*(?:fail|temperror|permerror)\b/.test(clause)) {
        return false; // Explicit DMARC failure from our inbound receiver always fails closed.
      }
      if (/^dmarc\s*=\s*pass\b/.test(clause)) {
        const headerFromMatch = /\bheader\.from\s*=\s*([a-z0-9.-]+)/i.exec(clause);
        if (!headerFromMatch?.[1] || isTrustedDomainForStore(store, headerFromMatch[1])) {
          sawTrustedDmarcPass = true;
        }
      }
      if (/^dkim\s*=\s*pass\b/.test(clause)) {
        const headerDMatch = /\bheader\.d\s*=\s*([a-z0-9.-]+)/i.exec(clause);
        if (headerDMatch?.[1] && isTrustedDomainForStore(store, headerDMatch[1])) {
          sawTrustedDkimPass = true;
        }
      }
    }
  }
  return sawTrustedDmarcPass || sawTrustedDkimPass;
}

export function extractNotificationToken(recipients: string[]): string | null {
  for (const raw of recipients) {
    const email = raw.match(/<([^>]+)>/)?.[1] ?? raw.trim();
    const local = email.split("@", 1)[0]?.toLowerCase() ?? "";
    const match = /^publish\+([a-z0-9_-]{8,64})$/.exec(local);
    if (match?.[1]) return match[1];
  }
  return null;
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractTextBody(text?: string | null, html?: string | null): string {
  if (text && text.trim()) {
    return text
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  if (html && html.trim()) return stripHtml(html);
  return "";
}

export function parseStoreNotificationEmail(input: {
  from: string;
  subject: string;
  bodyText: string;
  expectedStore?: StoreKind;
}): ParsedStoreEmail {
  const fromLower = input.from.toLowerCase();
  const subject = input.subject.trim();
  const body = input.bodyText.trim();
  const combined = `${subject}\n${body}`.toLowerCase();

  const isPlaySender =
    fromLower.includes("googleplay") ||
    fromLower.includes("play-console") ||
    fromLower.includes("@google.com") ||
    combined.includes("google play");
  const isAppleSender =
    fromLower.includes("email.apple.com") ||
    fromLower.includes("@apple.com") ||
    combined.includes("app store connect") ||
    combined.includes("resolution center");

  const inferredStore: StoreKind | undefined = isPlaySender
    ? "play"
    : isAppleSender
      ? "apple"
      : undefined;
  const store: StoreKind | undefined = input.expectedStore ?? inferredStore;

  const playUrlPkg = body.match(
    /https?:\/\/play\.google\.com\/store\/apps\/details\?[^\s"']*?\bid=([a-z][a-z0-9_]*(?:\.[a-z0-9_]+){2,})\b/i,
  )?.[1];
  const bodyWithoutUrls = body.replace(/https?:\/\/\S+/gi, " ");
  const EXCLUDED_HOST_SUFFIXES = [
    ".google.com",
    ".googleapis.com",
    ".googleusercontent.com",
    ".gstatic.com",
    ".android.com",
    ".apple.com",
    ".icloud.com",
    ".disposabl.dev",
  ];
  let packageHint: string | undefined = playUrlPkg;
  if (!packageHint) {
    for (const m of bodyWithoutUrls.matchAll(/\b([a-z][a-z0-9_]*\.[a-z0-9_]+(?:\.[a-z0-9_]+)+)\b/g)) {
      const candidate = m[1];
      if (!candidate) continue;
      const lower = candidate.toLowerCase();
      if (EXCLUDED_HOST_SUFFIXES.some((sfx) => lower.endsWith(sfx))) continue;
      packageHint = candidate;
      break;
    }
  }
  const versionHint =
    `${subject} ${body}`.match(/\b(?:version|v)\s*([0-9]+\.[0-9]+(?:\.[0-9]+)?)\b/i)?.[1] ??
    `${subject} ${body}`.match(/\bversion\s*code\s*[:#]?\s*(\d{2,10})\b/i)?.[1];

  const snippet = body ? body.slice(0, MAX_EMAIL_COMMENT_CHARS) : subject;

  if (
    combined.includes("verify your email") ||
    combined.includes("confirmation code") ||
    combined.includes("test notification") ||
    combined.includes("forwarding confirmation") ||
    combined.includes("added as an email recipient") ||
    combined.includes("added you as an email recipient") ||
    combined.includes("receive emails about")
  ) {
    return {
      store,
      title: subject || "Store notification email connected",
      comment: snippet,
      packageHint,
      isVerificationOrTest: true,
    };
  }

  if (store === "play" || !store) {
    if (
      combined.includes("update is live") ||
      combined.includes("now live on google play") ||
      combined.includes("is now available on google play") ||
      combined.includes("changes are now live")
    ) {
      return {
        store: "play",
        matchedStatus: "live",
        title: "Google Play confirmed update is live",
        comment: snippet,
        versionHint,
        packageHint,
      };
    }

    if (
      combined.includes("ready to publish") ||
      combined.includes("changes ready to publish") ||
      combined.includes("approved and ready to publish")
    ) {
      return {
        store: "play",
        matchedStatus: "approved",
        title: "Google Play approved — Managed Publishing ready",
        comment: snippet,
        versionHint,
        packageHint,
        isManagedPublishingReady: true,
      };
    }

    if (
      combined.includes("update rejected") ||
      combined.includes("app rejected") ||
      combined.includes("was not accepted") ||
      combined.includes("policy violation") ||
      combined.includes("issue found") ||
      combined.includes("removed from google play")
    ) {
      return {
        store: "play",
        matchedStatus: "rejected",
        title: "Google Play rejected the update",
        comment: snippet,
        versionHint,
        packageHint,
      };
    }

    if (
      combined.includes("action required") ||
      combined.includes("additional review") ||
      combined.includes("in review") ||
      combined.includes("being reviewed") ||
      combined.includes("taking longer than usual") ||
      combined.includes("more information") ||
      combined.includes("needs attention")
    ) {
      return {
        store: "play",
        matchedStatus: "reviewing",
        title: "Google Play review update",
        comment: snippet,
        versionHint,
        packageHint,
      };
    }
  }

  if (store === "apple") {
    if (
      combined.includes("rejected") ||
      combined.includes("not approved") ||
      combined.includes("unresolved issues")
    ) {
      return {
        store: "apple",
        matchedStatus: "rejected",
        title: "Apple App Store review rejected",
        comment: snippet,
        versionHint,
      };
    }
    if (combined.includes("ready for distribution") || combined.includes("ready for sale")) {
      return {
        store: "apple",
        matchedStatus: "live",
        title: "Apple confirmed app is live",
        comment: snippet,
        versionHint,
      };
    }
    if (
      combined.includes("resolution center") ||
      combined.includes("there is a message") ||
      combined.includes("additional information")
    ) {
      return {
        store: "apple",
        matchedStatus: "reviewing",
        title: "Apple App Review message received",
        comment: snippet,
        versionHint,
      };
    }
  }

  return {
    store,
    title: subject || "Store notification received",
    comment: snippet,
    versionHint,
    packageHint,
  };
}

/**
 * Verify Resend (Svix) webhook HMAC-SHA256 signature (`svix-id`, `svix-timestamp`, `svix-signature`).
 */
export async function verifyResendWebhookSignature(params: {
  payload: string;
  secret: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
}): Promise<boolean> {
  const { payload, secret, svixId, svixTimestamp, svixSignature } = params;
  if (!secret || !svixId || !svixTimestamp || !svixSignature) return false;

  const ts = Number(svixTimestamp);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 5 * 60) {
    return false;
  }

  const rawKeyB64 = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  const binStr = atob(rawKeyB64);
  const keyBytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) keyBytes[i] = binStr.charCodeAt(i);

  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${svixId}.${svixTimestamp}.${payload}`),
    ),
  );
  let binary = "";
  for (let i = 0; i < signed.length; i++) binary += String.fromCharCode(signed[i]);
  const expectedB64 = btoa(binary);

  const candidates = svixSignature
    .split(/\s+/)
    .map((part) => (part.startsWith("v1,") ? part.slice(3) : ""))
    .filter(Boolean);

  for (const actual of candidates) {
    if (actual.length !== expectedB64.length) continue;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) {
      diff |= actual.charCodeAt(i) ^ expectedB64.charCodeAt(i);
    }
    if (diff === 0) return true;
  }
  return false;
}

export async function fetchResendReceivedEmail(
  apiKey: string,
  emailId: string,
): Promise<{
  from?: string;
  to?: string[];
  subject?: string;
  text?: string | null;
  html?: string | null;
  headers?: EmailHeaderMap;
} | null> {
  const res = await fetch(
    `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      redirect: "error",
    },
  );
  if (!res.ok) return null;
  return (await res.json().catch(() => null)) as {
    from?: string;
    to?: string[];
    subject?: string;
    text?: string | null;
    html?: string | null;
    headers?: EmailHeaderMap;
  } | null;
}
