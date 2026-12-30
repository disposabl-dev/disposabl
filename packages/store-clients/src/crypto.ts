/**
 * Pure WebCrypto helpers for Apple ES256 JWT signing, Apple webhook HMAC-SHA256
 * verification, and RFC 1321 MD5 hashing for App Store Connect media checksums.
 * Credential sealing is owned by Disposabl's `packages/backend/convex/lib/crypto.ts`.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Constant-time HMAC-SHA256 hex verification for App Store Connect webhooks
 * (`X-Apple-SIGNATURE: hmacsha256=<hex>`).
 */
export async function verifyAppleWebhookSignature(
  payload: string,
  secret: string,
  signatureHeader: string | null | undefined,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const raw = signatureHeader.trim();
  const hex = raw.toLowerCase().startsWith("hmacsha256=") ? raw.slice("hmacsha256=".length) : raw;
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret) as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, textEncoder.encode(payload) as BufferSource),
  );
  const expected = Array.from(mac)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const actual = hex.toLowerCase();
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Normalize a pasted Apple .p8 private key PEM (handles escaped \n, missing line wraps,
 * outer quotes copied from env tables, and base64-encoded PEM payloads).
 */
export function normalizePemPrivateKey(input: string): string {
  let trimmed = input.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  trimmed = trimmed.replace(/\\n/g, "\n");
  if (!trimmed.includes("BEGIN PRIVATE KEY") && /^[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
    try {
      const decoded = textDecoder.decode(base64ToBytes(trimmed)).trim().replace(/\\n/g, "\n");
      if (decoded.includes("BEGIN PRIVATE KEY") && decoded.includes("END PRIVATE KEY")) {
        trimmed = decoded;
      }
    } catch {
      // Fall through to standard validation error below.
    }
  }
  if (!trimmed.includes("BEGIN PRIVATE KEY") || !trimmed.includes("END PRIVATE KEY")) {
    throw new Error(
      "Invalid Apple private key (.p8). Expected a PKCS#8 PEM starting with '-----BEGIN PRIVATE KEY-----'.",
    );
  }
  const body = trimmed
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  if (!body || !/^[A-Za-z0-9+/=]+$/.test(body)) {
    throw new Error("Invalid Apple private key (.p8): malformed base64 payload.");
  }
  const wrapped = body.match(/.{1,64}/g)?.join("\n") ?? body;
  return `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----`;
}

function pemToDerBytes(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
  return base64ToBytes(body);
}

/**
 * Sign a short-lived App Store Connect API JWT (ES256, max 20m, defaults to 15m).
 */
export async function signAppleAscJwt(params: {
  issuerId: string;
  keyId: string;
  privateKeyPem: string;
  ttlSeconds?: number;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.min(Math.max(params.ttlSeconds ?? 900, 60), 1140);
  const header = { alg: "ES256", kid: params.keyId.trim(), typ: "JWT" };
  const payload = {
    iss: params.issuerId.trim(),
    iat: now - 30,
    exp: now + ttl,
    aud: "appstoreconnect-v1",
  };
  const encodedHeader = bytesToBase64Url(textEncoder.encode(JSON.stringify(header)));
  const encodedPayload = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const der = pemToDerBytes(normalizePemPrivateKey(params.privateKeyPem));
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    der as BufferSource,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    cryptoKey,
    textEncoder.encode(signingInput) as BufferSource,
  );
  const sigBytes = new Uint8Array(sigBuffer);
  return `${signingInput}.${bytesToBase64Url(sigBytes)}`;
}

/**
 * Pure TypeScript RFC 1321 MD5 hex digest (for App Store Connect screenshot/preview checksums).
 */
export function md5Hex(input: Uint8Array): string {
  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
    14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
    21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const k = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }

  const origLen = input.length;
  const bitLen = origLen * 8;
  const padLen = ((56 - ((origLen + 1) % 64)) + 64) % 64;
  const padded = new Uint8Array(origLen + 1 + padLen + 8);
  padded.set(input);
  padded[origLen] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, bitLen >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < padded.length; offset += 64) {
    const m = new Uint32Array(16);
    for (let j = 0; j < 16; j++) {
      m[j] = view.getUint32(offset + j * 4, true);
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + k[i] + m[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((f << s[i]) | (f >>> (32 - s[i])))) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return Array.from(out)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
