import { ConvexError } from "convex/values";

export class ConfigurationError extends ConvexError<string> {}
export class ProviderUnavailable extends ConvexError<string> {}

export const validId = (id: unknown): id is number =>
  typeof id === "number" && Number.isSafeInteger(id) && id > 0;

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

export function teamRequest(url: string, token: string, body?: object) {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  return request(url, { method: body ? "POST" : "GET", headers, body: JSON.stringify(body) });
}
