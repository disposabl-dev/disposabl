import { base64url } from "jose";
import { z } from "zod/mini";
import type { Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { ensure } from "./errors";

const encoder = new TextEncoder();

export function keyBytes() {
  const key = env.CONNECTIONS_ENCRYPTION_KEY;
  ensure(key && /^[a-zA-Z0-9+/]{43}=?$/.test(key), "Connection encryption is not configured.", 503);
  return base64url.decode(key).slice();
}

async function encryptionKey() {
  return crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["encrypt", "decrypt"]);
}

function cipher(userId: Id<"users">, scope: string, iv: Uint8Array<ArrayBuffer>) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(`${userId}:${scope}`) };
}

export async function sealSecret(userId: Id<"users">, scope: string, plaintext: string) {
  const key = await encryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(cipher(userId, scope, iv), key, encoder.encode(plaintext));
  return base64url.encode(new Uint8Array([...iv, ...new Uint8Array(data)]));
}

export async function unsealSecret(userId: Id<"users">, scope: string, sealed: string) {
  if (!z.base64url().safeParse(sealed).success) return null;
  const data = base64url.decode(sealed);
  if (data.length <= 12) return null;
  const key = await encryptionKey();
  const raw = await crypto.subtle
    .decrypt(cipher(userId, scope, data.slice(0, 12)), key, data.slice(12))
    .catch(() => null);
  return raw ? new TextDecoder().decode(raw) : null;
}
