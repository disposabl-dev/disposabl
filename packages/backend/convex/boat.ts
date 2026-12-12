import { Boat, type SandboxRef } from "@boatdev/convex";
import type { ActionCtx } from "./_generated/server";
import { components } from "./_generated/api";

export const boat = new Boat(components.boat);

const READY_STATES = new Set(["ready", "idle", "running"]);
// Keep credentials out of both new and resumed machines. TTL covers interrupted actions.
const options = { noEnv: true, ttlSeconds: 1800 };

export async function ensureSandboxReady(
  ctx: ActionCtx,
  ref: SandboxRef,
): Promise<void> {
  let row = await ctx.runQuery(components.boat.sandboxes.get, { ...ref });
  if (row?.state === "cancelled" || row?.state === "deleted") {
    await boat.destroy(ctx, ref);
    row = null;
  }
  // A failed create can leave a reservation. Boat reuses its idempotency key.
  if (!row?.sandboxId) await boat.create(ctx, { ...ref, options });

  const deadline = Date.now() + 180_000;
  for (;;) {
    row = await ctx.runQuery(components.boat.sandboxes.get, { ...ref });
    if (row && READY_STATES.has(row.state)) return;
    if (
      row?.state === "error" ||
      row?.state === "cancelled" ||
      row?.state === "deleted"
    ) {
      throw new Error(
        `Boat sandbox ${ref.key} is ${row.state}` +
          (row.lastError ? `: ${row.lastError}` : ""),
      );
    }
    // Resume inside the loop, not just once before it: a sandbox
    // stopped by the previous run may still be `archiving` when we
    // first look (or settle to `archived` right after a resume
    // response that still reports the old state) — re-resuming on
    // `archived` each pass drives it to ready either way.
    if (row?.state === "archived") {
      await boat.resume(ctx, { ...ref, options });
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for Boat sandbox ${ref.key} to become ready (state: ${row?.state ?? "none"})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}
