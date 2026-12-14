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

export async function get<T>(url: string, token: string, headers?: Record<string, string>): Promise<T> {
  const response = await fetch(url, {
    redirect: "error",
    headers: { Authorization: `Bearer ${token}`, ...headers },
  });
  if (response.status >= 500 || response.status === 429) throw new Error("Provider unavailable");
  if (!response.ok) throw new ConvexError("Couldn’t verify access. Check your permissions.");
  return response.json();
}
