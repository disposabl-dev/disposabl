import { ConvexError } from "convex/values";
import type { GenericMutationCtx } from "convex/server";
import { components, internal } from "../_generated/api";
import type { DataModel } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { SANDBOX_SNAPSHOT } from "./config";

export type SandboxProvider = "boat" | "cubicle";
export type SandboxRef = { ownerId: string; key: string };
export type SandboxRow = {
  sandboxId: string | null;
  state: string;
  lastError?: string | null;
  provider: SandboxProvider;
};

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
  if (getSandboxProvider() === "cubicle") {
    return env.CUBICLE_SNAPSHOT_ID?.trim() || SANDBOX_SNAPSHOT;
  }
  return SANDBOX_SNAPSHOT;
}

export function sandboxRefFor(userId: string, provider: SandboxProvider = getSandboxProvider()): SandboxRef {
  const snap = provider === "cubicle" ? env.CUBICLE_SNAPSHOT_ID?.trim() || SANDBOX_SNAPSHOT : SANDBOX_SNAPSHOT;
  return { ownerId: userId, key: `${userId}:${snap}` };
}

export async function getSandboxRow(
  ctx: { runQuery: (...args: any[]) => Promise<any> },
  ref: SandboxRef,
  provider: SandboxProvider = getSandboxProvider(),
): Promise<SandboxRow | null> {
  if (provider === "cubicle") {
    const row = await ctx.runQuery(internal.agent.cubicleStore.get, ref);
    if (!row) return null;
    return {
      sandboxId: row.boxId,
      state: row.status,
      lastError: row.failure ?? null,
      provider: "cubicle",
    };
  }
  const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
  if (!row) return null;
  return {
    sandboxId: row.sandboxId ?? null,
    state: row.state,
    lastError: row.lastError ?? null,
    provider: "boat",
  };
}

export async function scheduleStopSandbox(
  ctx: Pick<GenericMutationCtx<DataModel>, "scheduler">,
  ref: SandboxRef,
  provider: SandboxProvider = getSandboxProvider(),
): Promise<void> {
  if (provider === "cubicle") {
    await ctx.scheduler.runAfter(0, internal.agent.cubicleActions.stopBox, ref);
  } else {
    await ctx.scheduler.runAfter(0, components.boat.lifecycle.stop, ref);
  }
}

export function formatProviderLabel(provider: SandboxProvider): string {
  return provider === "cubicle" ? "Cubicle" : "Boat";
}
