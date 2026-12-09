import { Boat, type SandboxRef } from "@boatdev/convex";
import { components } from "./_generated/api";

/**
 * Boat sandboxes via the `@boatdev/convex` component: persistent
 * full-root Ubuntu VMs whose lifecycle state lives in a Convex
 * table. One sandbox per `(ownerId, key)` — here scope is the user
 * and key is the chat thread (see threads/index.ts `streamResponse`:
 * create-or-resume once at generation start, stop at the end).
 * The BOAT_API_KEY stays server-side in the component env binding
 * (convex.config.ts); sandbox calls are retry-safe/idempotent.
 */
export const boat = new Boat(components.boat);

type BoatActionCtx = Parameters<typeof boat.create>[0];
type BoatQueryCtx = Parameters<typeof boat.get>[0];

const READY_STATES = new Set(["ready", "idle", "running"]);

/**
 * Ensure this chat's sandbox exists and is usable: create it if
 * there is no row (idempotent — a concurrent/retried create returns
 * the same sandbox), resume it if archived (stopped, disk
 * snapshotted), then wait for a ready state. A `cancelled`/`deleted`
 * row can only be cleared via destroy, then re-created (per the
 * component README). Throws on sandbox error states or timeout so
 * generation fails fast instead of running tools against nothing.
 * Call this ONCE at generation start — never per step/tool call.
 */
export async function ensureSandboxReady(
  ctx: BoatActionCtx & BoatQueryCtx,
  ref: SandboxRef,
): Promise<void> {
  let row = await boat.get(ctx, ref);
  if (row?.state === "cancelled" || row?.state === "deleted") {
    await boat.destroy(ctx, ref);
    row = null;
  }
  if (!row) {
    await boat.create(ctx, {
      ...ref,
      // User-run sandbox: none of the Boat account's secrets/env.
      // ttlSeconds is the auto-stop backstop if the end-of-run stop
      // is ever missed.
      options: { noEnv: true, ttlSeconds: 1800 },
    });
  }

  const deadline = Date.now() + 180_000;
  for (;;) {
    row = await boat.get(ctx, ref);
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
      await boat.resume(ctx, ref);
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for Boat sandbox ${ref.key} to become ready (state: ${row?.state ?? "none"})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}
