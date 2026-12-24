"use node";

import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { components, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { env, type ActionCtx } from "../../_generated/server";
import { buildBackgroundToolchainSyncCommand } from "../../agent/toolchainSync";
import {
  BROKEN_SANDBOX_STATES,
  clampTimeoutSeconds,
  READY_SANDBOX_STATES,
  resolveSandboxEnv,
  SANDBOX_SNAPSHOT,
  SANDBOX_TYPE,
  sandboxRefFor,
  WARM_SYNC_INTERVAL_MS,
  wrapShellCommand,
  type EnsureSandboxResult,
  type SandboxExecResult,
  type SandboxHostedPort,
} from "./sandboxCommon";

export const boat = new Boat(components.boat);

const BOAT_OPTS = { type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 3600 } as const;
const lastWarmSyncAt = new Map<string, number>();

export const boatRef = (userId: string): SandboxRef => sandboxRefFor(userId);

export function isBoatMissingError(err: unknown): boolean {
  const b = boatError(err);
  return (
    b !== null &&
    ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) ||
      b.status === 410)
  );
}

export async function createBoat(
  ctx: ActionCtx,
  userId: Id<"users">,
  ref: SandboxRef = boatRef(userId),
  sessionEnv?: Record<string, string>,
) {
  const resolvedEnv = sessionEnv ?? (await resolveSandboxEnv(ctx, userId));
  return boat.create(ctx, {
    ...ref,
    options: { ...BOAT_OPTS, from: SANDBOX_SNAPSHOT, env: resolvedEnv },
  });
}

export async function resumeBoat(
  ctx: ActionCtx,
  userId: Id<"users">,
  ref: SandboxRef = boatRef(userId),
  sessionEnv?: Record<string, string>,
) {
  const resolvedEnv = sessionEnv ?? (await resolveSandboxEnv(ctx, userId));
  return boat.resume(ctx, {
    ...ref,
    options: { ...BOAT_OPTS, env: resolvedEnv },
  });
}

export async function destroyBoat(ctx: ActionCtx, ref: SandboxRef): Promise<void> {
  await boat.destroy(ctx, ref);
}

export async function stopBoat(ctx: ActionCtx, ref: SandboxRef): Promise<void> {
  await boat.stop(ctx, ref);
}

export async function updateBoatTtl(
  ctx: ActionCtx,
  ref: SandboxRef,
  ttlSeconds: number,
): Promise<void> {
  await boat.update(ctx, { ...ref, ttlSeconds }).catch(() => {});
}

export async function ensureBoat(
  ctx: ActionCtx,
  opts: {
    userId: Id<"users">;
    ref?: SandboxRef;
    check?: boolean;
    isHalted?: () => Promise<boolean> | boolean;
  },
): Promise<EnsureSandboxResult> {
  const { userId, check = true, isHalted } = opts;
  const ref = opts.ref ?? boatRef(userId);
  const halted = async () => Boolean(await isHalted?.());

  let row = await ctx.runQuery(components.boat.sandboxes.get, ref);
  let envCache: Record<string, string> | undefined;
  let actionKind: "warm" | "create" | "recreate" | "resume" = "warm";

  const getEnv = async () => (envCache ??= await resolveSandboxEnv(ctx, userId));
  const boot = async (kind: "create" | "recreate" | "resume") => {
    if (kind === "recreate") {
      await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
      await destroyBoat(ctx, ref).catch(() => {});
    }
    const next =
      kind === "resume"
        ? await resumeBoat(ctx, userId, ref, await getEnv())
        : await createBoat(ctx, userId, ref, await getEnv());
    actionKind = kind;
    return next;
  };

  if (!row?.sandboxId) {
    row = await boot("create");
  } else if (check && READY_SANDBOX_STATES.has(row.state)) {
    try {
      row = await boat.refresh(ctx, ref);
    } catch (err) {
      if (!isBoatMissingError(err)) throw err;
      row = await boot("recreate");
    }
  }

  if (BROKEN_SANDBOX_STATES.has(row.state)) {
    row = await boot("recreate");
  }

  for (let delayMs = 250, deadline = Date.now() + 180_000; !READY_SANDBOX_STATES.has(row.state); ) {
    if (await halted()) return { ready: false };
    if (BROKEN_SANDBOX_STATES.has(row.state)) {
      throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    }
    if (row.state === "archived") {
      try {
        row = await boot("resume");
      } catch (err) {
        if (!isBoatMissingError(err)) throw err;
        row = await boot("recreate");
      }
    } else if (Date.now() > deadline) {
      throw new Error(`Boat sandbox timed out (${row.state})`);
    } else {
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs = Math.min(2_000, delayMs * 2);
      row = (await ctx.runQuery(components.boat.sandboxes.get, ref))!;
    }
  }

  let peachReady: Promise<void> | undefined;
  const peachKey = env.PEACH_API_KEY?.trim();
  const keyB64 = peachKey ? Buffer.from(peachKey, "utf8").toString("base64") : undefined;
  const now = Date.now();
  if (actionKind !== "warm") {
    lastWarmSyncAt.set(ref.key, now);
    const cmds = [
      ...(keyB64
        ? [
            `if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then printf '%s' '${keyB64}' | base64 -d | sudo /usr/local/sbin/peach-bridge-bootstrap; fi`,
          ]
        : []),
      buildBackgroundToolchainSyncCommand(keyB64),
    ];
    peachReady = boat
      .exec(ctx, { ...ref, command: cmds.join("\n"), timeoutSeconds: 25 })
      .then(() => undefined, () => undefined);
  } else if (now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS) {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = boat
      .exec(ctx, {
        ...ref,
        command: buildBackgroundToolchainSyncCommand(keyB64),
        timeoutSeconds: 10,
      })
      .then(() => undefined, () => undefined);
  }

  await ctx.runMutation(internal.metering.startSandboxBilling, { userId });
  return { ready: true, peachReady };
}

export async function execBoat(
  ctx: ActionCtx,
  ref: SandboxRef,
  params: { command: string; cwd?: string; timeoutSeconds?: number; pty?: boolean },
): Promise<SandboxExecResult> {
  const timeoutSeconds = clampTimeoutSeconds(params.timeoutSeconds);
  const wrapped = wrapShellCommand(params.command, { cwd: params.cwd, pty: params.pty });
  const r = await boat.exec(ctx, { ...ref, command: wrapped, timeoutSeconds });
  return {
    exitCode: r.exitCode ?? (r.timedOut ? 124 : 1),
    timedOut: r.timedOut,
    stdout: r.stdout,
    stderr: r.stderr,
  };
}

export async function readBoatFile(
  ctx: ActionCtx,
  ref: SandboxRef,
  path: string,
  encoding: "utf8" | "base64" = "utf8",
): Promise<string> {
  return boat.readFile(ctx, { ...ref, path, encoding });
}

export async function writeBoatFile(
  ctx: ActionCtx,
  ref: SandboxRef,
  path: string,
  content: string,
  encoding: "utf8" | "base64" = "utf8",
): Promise<void> {
  await boat.writeFile(ctx, { ...ref, path, content, encoding });
}

export async function hostBoatPort(
  ctx: ActionCtx,
  ref: SandboxRef,
  opts: { port: number; public?: boolean; title?: string },
): Promise<SandboxHostedPort> {
  const hosted = await boat.host(ctx, {
    ...ref,
    port: opts.port,
    public: Boolean(opts.public),
    ...(opts.title ? { title: opts.title } : {}),
  });
  return {
    url: hosted.url,
    authMode: "boat_cookie",
    provider: "boat",
    reused: false,
  };
}
