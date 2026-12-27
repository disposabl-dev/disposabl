import { ConvexError } from "convex/values";
import { env } from "../_generated/server";

export const SANDBOX_SNAPSHOT = "disposabl-environment";
export type SandboxProvider = "boat" | "cubicle";
export type SandboxRef = { ownerId: string; key: string };

export const READY_SANDBOX_STATES = new Set(["ready", "idle", "running"]);
export const PAUSED_SANDBOX_STATES = new Set(["archived", "paused"]);
export const BROKEN_SANDBOX_STATES = new Set(["error", "cancelled", "deleted", "failed"]);

export function resolveSandboxProvider(raw?: string | null): SandboxProvider {
  const n = (raw ?? "").trim().toLowerCase();
  if (!n || n === "boat") return "boat";
  if (n === "cubicle") return "cubicle";
  throw new ConvexError(`Invalid DISPOSABL_SANDBOX_PROVIDER "${raw}". Expected "boat" or "cubicle".`);
}

export const getSandboxProvider = (): SandboxProvider => resolveSandboxProvider(env.DISPOSABL_SANDBOX_PROVIDER);
export const getActiveSnapshot = () => SANDBOX_SNAPSHOT;
export const sandboxRefFor = (userId: string): SandboxRef => ({ ownerId: userId, key: `${userId}:${SANDBOX_SNAPSHOT}` });
export const formatProviderLabel = (provider: SandboxProvider) => (provider === "cubicle" ? "Cubicle" : "Boat");
