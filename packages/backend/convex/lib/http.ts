import { ConvexError } from "convex/values";

const baseUrl = {
  GitHub: "https://api.github.com",
  Convex: "https://api.convex.dev/v1",
} as const;

export class ProviderError extends ConvexError<string> {
  constructor(
    provider: keyof typeof baseUrl,
    readonly status: number,
    readonly nameTaken = false,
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
  if (!response.ok) {
    // Only GitHub's repository-name validation error is retryable. Never
    // surface provider response bodies (they may contain credentials).
    if (provider === "GitHub" && response.status === 422) {
      const body = await response.json().catch(() => null);
      const errors: { field?: string; code?: string; message?: string }[] = Array.isArray(body?.errors)
        ? body.errors
        : [];
      const nameTaken = errors.some(
        ({ field, code, message }) =>
          field === "name" && (code === "already_exists" || /name already exists/i.test(message ?? "")),
      );
      throw new ProviderError(provider, response.status, nameTaken);
    }
    throw new ProviderError(provider, response.status);
  }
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
