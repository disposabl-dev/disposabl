import { ConvexError } from "convex/values";

const origins = { GitHub: "https://api.github.com", Convex: "https://api.convex.dev/v1" };

export class RepositoryNameTaken extends Error {}

export async function request<T>(
  provider: keyof typeof origins,
  token: string,
  path: string,
  body?: object,
): Promise<T> {
  const response = await fetch(origins[provider] + path, {
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(provider === "GitHub" && {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
        "User-Agent": "disposabl",
      }),
    },
  }).catch(() => {
    throw new ConvexError(`Could not confirm the request to ${provider}.`);
  });
  if (!response.ok) {
    if (provider === "GitHub" && response.status === 422 && path.endsWith("/repos")) {
      const details = await response.json().catch(() => null);
      const errors: { field?: string; code?: string; message?: string }[] = Array.isArray(details?.errors)
        ? details.errors
        : [];
      const nameTaken = errors.some(
        ({ field, code, message }) =>
          field === "name" && (code === "already_exists" || /name already exists/i.test(message ?? "")),
      );
      if (nameTaken) throw new RepositoryNameTaken();
    }
    throw new ConvexError(`${provider} rejected the request (HTTP ${response.status}).`);
  }
  return response.json().catch(() => {
    throw new ConvexError(`Could not read the response from ${provider}.`);
  });
}
