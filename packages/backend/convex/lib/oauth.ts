import { ConvexError } from "convex/values";

export class ConfigurationError extends ConvexError<string> {}
export class ProviderUnavailable extends ConvexError<string> {}

export const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

async function request(url: string, options: RequestInit) {
  const response = await fetch(url, { ...options, redirect: "error" }).catch(() => null);
  if (!response || response.status >= 500 || response.status === 429) {
    throw new ProviderUnavailable("Provider unavailable. Retry later.");
  }
  return response;
}

export async function exchangeCode(url: string, params: Record<string, string>) {
  const response = await request(url, {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams(params),
  });
  const token = response.ok && (await response.json())?.access_token;
  if (typeof token !== "string" || !token) throw new ConvexError("Authorization failed. Please try again.");
  return token;
}

type ReadOptions = { headers?: Record<string, string>; revoked?: number[] };

export async function get<T>(url: string, token: string, options: ReadOptions = {}): Promise<T | null> {
  const headers = { Authorization: `Bearer ${token}`, ...options.headers };
  const response = await request(url, { headers });
  if (options.revoked?.includes(response.status)) return null;
  if (!response.ok) throw new ConvexError("Couldn’t verify access. Check your permissions.");
  return response.json();
}

export function post(url: string, token: string, body: object, headers?: Record<string, string>) {
  return fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
