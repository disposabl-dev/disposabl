import { ConvexError } from "convex/values";
import { env } from "../../_generated/server";

export const SANDBOX_SNAPSHOT = "disposabl-environment";

export type SandboxProvider = "boat" | "cubicle";
export type SandboxRef = { ownerId: string; key: string };

export const READY_SANDBOX_STATES = new Set(["ready", "idle", "running"]);
export const PAUSED_SANDBOX_STATES = new Set(["archived", "paused"]);
export const BROKEN_SANDBOX_STATES = new Set(["error", "cancelled", "deleted", "failed"]);

export function resolveSandboxProvider(raw?: string | null): SandboxProvider {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (!normalized || normalized === "boat") return "boat";
  if (normalized === "cubicle") return "cubicle";
  throw new ConvexError(
    `Invalid DISPOSABL_SANDBOX_PROVIDER "${raw}". Expected "boat" or "cubicle".`,
  );
}

/**
 * Active sandbox backend selected via `DISPOSABL_SANDBOX_PROVIDER` (`"boat" | "cubicle"`).
 * Defaults to `"boat"` so existing deployments stay unchanged until flipped.
 */
export function getSandboxProvider(): SandboxProvider {
  return resolveSandboxProvider(env.DISPOSABL_SANDBOX_PROVIDER);
}

export function getActiveSnapshot(): string {
  return SANDBOX_SNAPSHOT;
}

export function sandboxRefFor(userId: string): SandboxRef {
  return { ownerId: userId, key: `${userId}:${SANDBOX_SNAPSHOT}` };
}

export function formatProviderLabel(provider: SandboxProvider): string {
  return provider === "cubicle" ? "Cubicle" : "Boat";
}
