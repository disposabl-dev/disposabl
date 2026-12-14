import { ConvexError } from "convex/values";

export class ConfigurationError extends ConvexError<string> {}

export async function exchangeCode(url: string, params: Record<string, string>) {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { Accept: "application/json" },
    body: new URLSearchParams(params),
  });
  if (response.status >= 500 || response.status === 429) throw new Error("Authorization unavailable");
  const token = response.ok && (await response.json())?.access_token;
  if (typeof token !== "string" || !token) throw new ConvexError("Authorization failed. Please try again.");
  return token;
}

function read(url: string, token: string, headers?: Record<string, string>) {
  return fetch(url, {
    redirect: "error",
    headers: { Authorization: `Bearer ${token}`, ...headers },
  });
}

export async function get<T>(url: string, token: string, headers?: Record<string, string>): Promise<T> {
  const response = await read(url, token, headers);
  if (response.status >= 500 || response.status === 429) throw new Error("Provider unavailable");
  if (!response.ok) throw new ConvexError("Couldn’t verify access. Check your permissions.");
  return response.json();
}

export function decodeBase64(value: string) {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function readAccess<T>(
  url: string,
  token: string,
  invalid: number[],
  headers?: Record<string, string>,
): Promise<T | null> {
  const result = await read(url, token, headers).catch(() => null);
  if (result && invalid.includes(result.status)) return null;
  if (!result?.ok) throw new ConvexError("Couldn’t check your connections. Retry app creation later.");
  return result.json();
}

export function post(url: string, token: string, body: object, headers?: Record<string, string>) {
  return fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
