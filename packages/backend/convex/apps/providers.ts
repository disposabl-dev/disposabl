import { ConvexError } from "convex/values";

const baseUrl = {
  GitHub: "https://api.github.com",
  Convex: "https://api.convex.dev/v1",
} as const;

class ProviderError extends ConvexError<string> {
  constructor(
    provider: keyof typeof baseUrl,
    readonly status: number,
  ) {
    super(`${provider} could not complete the app operation (HTTP ${status}).`);
  }
}

export async function request<T>(
  provider: keyof typeof baseUrl,
  token: string,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(baseUrl[provider] + path, {
    method,
    signal: AbortSignal.timeout(20_000),
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(provider === "GitHub"
        ? {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2026-03-10",
            "User-Agent": "disposabl",
          }
        : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new ProviderError(provider, response.status);
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function find<T>(result: Promise<T>): Promise<T | null> {
  try {
    return await result;
  } catch (error) {
    if (error instanceof ProviderError && error.status === 404) return null;
    throw error;
  }
}
