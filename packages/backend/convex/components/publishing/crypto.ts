const encoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const normalized = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(byteCount = 24): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const clean = pem
    .replaceAll("\\n", "\n")
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
  return fromBase64(clean);
}

export async function signAppleAscJwt(creds: {
  issuerId: string;
  keyId: string;
  privateKey: string;
}): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: "ES256", kid: creds.keyId, typ: "JWT" })));
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({
        iss: creds.issuerId,
        iat,
        exp: iat + 600,
        aud: "appstoreconnect-v1",
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(creds.privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function signGoogleServiceAccountJwt(params: {
  clientEmail: string;
  privateKey: string;
  scope: string;
  tokenUri?: string;
}): Promise<string> {
  const aud = params.tokenUri || "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = toBase64Url(
    encoder.encode(
      JSON.stringify({
        iss: params.clientEmail,
        scope: params.scope,
        aud,
        iat: now,
        exp: now + 300,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(params.privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifyAppleWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const trimmed = signatureHeader.trim();
  const normalizedHeader = trimmed.toLowerCase().startsWith("hmacsha256=")
    ? trimmed.slice("hmacsha256=".length).toLowerCase()
    : trimmed.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedHeader)) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBytes = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  const computedHex = toHex(new Uint8Array(sigBytes));
  return timingSafeEqualStrings(computedHex, normalizedHeader);
}

/**
 * Verifies Svix webhook signatures used by Resend (`svix-id`, `svix-timestamp`, `svix-signature`).
 * Signing secret format: `whsec_<base64>` (or raw secret).
 */
export async function verifyResendSvixSignature(
  rawBody: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  secret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !secret) return false;
  const tsSec = Number(timestamp);
  if (!Number.isFinite(tsSec) || Math.abs(nowMs / 1000 - tsSec) > 300) return false;

  const secretBytes = secret.startsWith("whsec_")
    ? fromBase64(secret.slice("whsec_".length))
    : new Uint8Array(encoder.encode(secret));
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signedPayload = `${id}.${timestamp}.${rawBody}`;
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(signedPayload));
  const bytes = new Uint8Array(mac);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const expectedBase64 = btoa(binary);

  const candidates = signature
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const candidate of candidates) {
    const [version, value] = candidate.split(",", 2);
    if (version === "v1" && value && timingSafeEqualStrings(value, expectedBase64)) {
      return true;
    }
  }
  return false;
}
