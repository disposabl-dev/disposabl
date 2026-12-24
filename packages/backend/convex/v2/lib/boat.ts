"use node";

import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { components } from "../../_generated/api";
import { env, type ActionCtx } from "../../_generated/server";
import { buildBackgroundToolchainSyncCommand } from "../../agent/toolchainSync";
import {
  BROKEN_SANDBOX_STATES,
  clampTimeoutSeconds,
  READY_SANDBOX_STATES,
  SANDBOX_SNAPSHOT,
  SANDBOX_TYPE,
  WARM_SYNC_INTERVAL_MS,
  wrapShellCommand,
  type EnsureSandboxResult,
  type SandboxExecResult,
  type SandboxHostedPort,
} from "./sandboxCommon";

export const boat = new Boat(components.boat);

const BOAT_OPTS = { type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 3600 } as const;
const lastWarmSyncAt = new Map<string, number>();

export function isBoatMissingError(err: unknown): boolean {
  const b = boatError(err);
  return (
    b !== null &&
    ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) ||
      b.status === 410)
  );
}

export async function createBoat(ctx: ActionCtx, ref: SandboxRef) {
  return boat.create(ctx, {
    ...ref,
    options: { ...BOAT_OPTS, from: SANDBOX_SNAPSHOT },
  });
}

export async function resumeBoat(ctx: ActionCtx, ref: SandboxRef) {
  return boat.resume(ctx, {
    ...ref,
    options: { ...BOAT_OPTS },
  });
}

export async function destroyBoat(ctx: ActionCtx, ref: SandboxRef): Promise<void> {
  await boat.destroy(ctx, ref);
}

export async function stopBoat(ctx: ActionCtx, ref: SandboxRef): Promise<void> {
  await boat.stop(ctx, ref);
}

export async function updateBoatTtl(ctx: ActionCtx, ref: SandboxRef, ttlSeconds: number): Promise<void> {
  await boat.update(ctx, { ...ref, ttlSeconds }).catch(() => {});
}

export async function ensureBoat(
  ctx: ActionCtx,
  ref: SandboxRef,
  halted: () => Promise<boolean>,
): Promise<EnsureSandboxResult> {
  let row = await ctx.runQuery(components.boat.sandboxes.get, ref);

  let actionKind: "warm" | "create" | "recreate" | "resume" = "warm";

  const boot = async (kind: "create" | "recreate" | "resume") => {
    if (kind === "recreate") {
      await destroyBoat(ctx, ref).catch((error) => {
        if (!isBoatMissingError(error)) throw error;
      });
    }
    const next = kind === "resume" ? await resumeBoat(ctx, ref) : await createBoat(ctx, ref);
    actionKind = kind;
    return next;
  };

  if (!row?.sandboxId) {
    row = await boot("create");
  } else if (READY_SANDBOX_STATES.has(row.state)) {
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

  for (let delayMs = 250, deadline = Date.now() + 180_000; !READY_SANDBOX_STATES.has(row.state);) {
    if (await halted()) return { ready: false };
    if (BROKEN_SANDBOX_STATES.has(row.state)) {
      throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    }
    if (Date.now() > deadline) throw new Error("Timed out waiting for Boat");
    if (row.state === "archived") {
      try {
        row = await boot("resume");
      } catch (err) {
        if (!isBoatMissingError(err)) throw err;
        row = await boot("recreate");
      }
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
    peachReady = boat.exec(ctx, { ...ref, command: cmds.join("\n"), timeoutSeconds: 25 }).then(
      () => undefined,
      () => undefined,
    );
  } else if (now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS) {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = boat
      .exec(ctx, {
        ...ref,
        command: buildBackgroundToolchainSyncCommand(keyB64),
        timeoutSeconds: 10,
      })
      .then(
        () => undefined,
        () => undefined,
      );
  }

  return { ready: true, peachReady };
}

export async function execBoat(
  ctx: ActionCtx,
  ref: SandboxRef,
  params: {
    env: Record<string, string>;
    command: string;
    cwd?: string;
    timeoutSeconds?: number;
    pty?: boolean;
  },
): Promise<SandboxExecResult> {
  const timeoutSeconds = clampTimeoutSeconds(params.timeoutSeconds);
  const wrapped = wrapShellCommand(params.command, { cwd: params.cwd, pty: params.pty });
  const r = await boat.exec(ctx, { ...ref, env: params.env, command: wrapped, timeoutSeconds });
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
