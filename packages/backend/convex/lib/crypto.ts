import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { ensure, SECRET_NAME_RE, unsealSecret } from "./core";

const BASE64_RE = /^[A-Za-z0-9+/=\s]+$/;

// Stable HKDF/AES-GCM key-derivation domain separators for sealed credentials — do not rename.
export const SCOPES = {
  appleAuth: "v2:appleAuth",
  googleAuth: "v2:googleAuth",
  appleApiKey: "v2:apple:apiKey",
  appleIosCert: "v2:apple:iosCert",
  appleMacosCert: "v2:apple:macosCert",
  apnsProduction: "v2:apns:production",
  apnsSandbox: "v2:apns:sandbox",
  play: "v2:play",
  posthogPkce: "v2:oauth:pkce:posthog",
  appAppleAuth: (id: Id<"apps">) => `v2:app:${id}:appleAuth`,
  appGoogleAuth: (id: Id<"apps">) => `v2:app:${id}:googleAuth`,
  appPostHogToken: (id: Id<"apps">) => `v2:app:${id}:posthogToken`,
  appPostHogPersonalKey: (id: Id<"apps">) => `v2:app:${id}:posthogPersonalKey`,
  appKeystore: (id: Id<"apps">) => `v2:app:${id}:androidKeystore`,
  appAndroidPush: (id: Id<"apps">) => `v2:app:${id}:androidPush`,
  appAppleWebhook: (id: Id<"apps">) => `v2:app:${id}:appleWebhook`,
  appPublishMedia: (id: Id<"apps">) => `v2:app:${id}:publishMedia`,
  appPublishDemoPassword: (id: Id<"apps">) => `v2:app:${id}:publishDemoPassword`,
  appSecret: (id: Id<"apps">, name: string) => `v2:app:${id}:secret:${name}`,
} as const;

export const defined = <T extends Record<string, unknown>>(obj: T): Partial<T> =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
export function parseJson<T>(raw: string, message: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ConvexError(message);
  }
}
export function matchId(raw: string, re: RegExp, message: string, upper = false) {
  const value = upper ? raw.trim().toUpperCase() : raw.trim();
  ensure(re.test(value), message, 400);
  return value;
}
export const secretName = (raw: string) =>
  matchId(raw, SECRET_NAME_RE, "Secret name must match ^[A-Z][A-Z0-9_]{1,127}$.");

export function pemKey(raw: string, label: string) {
  const text = raw.trim().replace(/\\n/g, "\n");
  ensure(text.length >= 40, `${label} private key (.p8) is required.`, 400);
  if (text.includes("-----BEGIN PRIVATE KEY-----")) {
    ensure(
      text.includes("-----END PRIVATE KEY-----"),
      `${label} private key PEM is incomplete.`,
      400,
    );
    return text;
  }
  const b64 = text.replace(/\s+/g, "");
  ensure(
    /^[A-Za-z0-9+/=]{40,}$/.test(b64),
    `${label} private key must be a valid .p8 PEM or base64 key.`,
    400,
  );
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

export function p12Input(p12: string, password: string, label: string) {
  const clean = p12.trim().replace(/\s+/g, "");
  ensure(clean.length >= 32 && BASE64_RE.test(clean), `${label} .p12 must be valid base64.`, 400);
  ensure(password.length > 0, `${label} .p12 password is required.`, 400);
  return { p12: clean, password };
}

export async function unsealOrThrow(
  userId: Id<"users">,
  scope: string,
  sealed: string,
  label: string,
) {
  const plain = await unsealSecret(userId, scope, sealed);
  ensure(plain !== null, `Could not decrypt ${label}.`, 500);
  return plain;
}

export const unsealJson = async <T>(
  userId: Id<"users">,
  scope: string,
  sealed: string,
  label: string,
) => parseJson<T>(await unsealOrThrow(userId, scope, sealed, label), `Could not decrypt ${label}.`);
