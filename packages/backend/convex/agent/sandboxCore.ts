import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { ConvexError } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";
import { encodeUtf8Base64 } from "../lib/core";
import {
  CUBICLE_DEFAULT_API_URL,
  CubicleClient,
  cubicleBoxName,
  cubicleBoxRef,
  cubicleError,
  cubicleTemplateBoxName,
  isIncompatibleMemoryError,
  type CubicleBaseImage,
  type CubicleBox,
  type CubicleBoxSize,
  type CubicleBoxState,
} from "./cubicleClient";
import {
  BROKEN_SANDBOX_STATES,
  getActiveSnapshot,
  getSandboxProvider,
  PAUSED_SANDBOX_STATES,
  READY_SANDBOX_STATES,
  SANDBOX_SNAPSHOT,
  sandboxRefFor,
  type SandboxProvider,
} from "./sandboxProvider";
import { buildBackgroundToolchainSyncCommand } from "./toolchainSync";

export const SLOT_MINUTES = 10,
  SLOT_MS = SLOT_MINUTES * 60_000,
  SANDBOX_IDLE_SECONDS = 600;
export const BOAT_OPTS = {
  type: "default",
  noEnv: true,
  ttlSeconds: SANDBOX_IDLE_SECONDS,
} as const;
export const READY_STATES = READY_SANDBOX_STATES,
  BROKEN_STATES = BROKEN_SANDBOX_STATES;
export const CUBICLE_RUNNING = new Set<CubicleBoxState>(["running"]);
const CUBICLE_STARTUP_STOP = new Set<CubicleBoxState>(["running", "deleting"]);
const CUBICLE_PAUSED_OR_RUNNING = new Set<CubicleBoxState>(["paused", "running", "deleting"]);
const CUBICLE_NONE = new Set<CubicleBoxState>();
export const CUBICLE_PEACH_KEY_FILE = "/dev/shm/.peach-init.key";
export const SANDBOX_SETUP_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/sandbox/setup-disposabl-sandbox.sh";
const WARM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const TEMPLATE_CLEANUP_LABELS: Record<string, null> = {
  role: null,
  template: null,
  snapshot: null,
  one_version: null,
  peach_cli: null,
  peach_runtime: null,
  sync_version: null,
  setup_sha: null,
};

export const boat = new Boat(components.boat);
const lastWarmSyncAt = new Map<string, number>();
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const quote = (val: string) => `'${val.replace(/'/g, "'\\''")}'`;
export const isBoatMissing = (err: unknown) => {
  const b = boatError(err);
  return (
    b !== null &&
    ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) ||
      b.status === 410)
  );
};

export type SandboxAdapter = {
  exec: (
    command: string,
    timeoutSeconds: number,
    signal?: AbortSignal,
  ) => Promise<{ exitCode: number; timedOut: boolean; stdout: string; stderr: string }>;
  mkdir: (dir: string, signal?: AbortSignal) => Promise<void>;
  updateTtl: (ttlSeconds: number) => Promise<void>;
};

export const isBoatSnapshotMissing = (err: unknown) => {
  const b = boatError(err);
  return b !== null && (b.status === 404 || b.status === 410);
};

/**
 * Resolves the Boat base snapshot to clone when creating a new user sandbox.
 * Production always uses `SANDBOX_SNAPSHOT`. Non-production deployments (e.g. PR previews)
 * prefer their isolated snapshot when ready, falling back cleanly to immutable read-only
 * `SANDBOX_SNAPSHOT` when the isolated snapshot does not exist yet (never mutating prod).
 */
export async function resolveBoatCreateSnapshot(
  ctx: ActionCtx,
  opts?: {
    activeSnapshot?: string;
    getSnapshot?: (name: string) => Promise<{ status: string }>;
  },
): Promise<string> {
  const snapshot = opts?.activeSnapshot ?? getActiveSnapshot();
  if (snapshot === SANDBOX_SNAPSHOT) return SANDBOX_SNAPSHOT;
  const readSnapshot = opts?.getSnapshot ?? ((name: string) => boat.getSnapshot(ctx, { name }));
  try {
    const snap = await readSnapshot(snapshot);
    if (snap.status === "ready") return snapshot;
  } catch (err) {
    if (!isBoatSnapshotMissing(err)) throw err;
  }
  return SANDBOX_SNAPSHOT;
}

export function createSandboxAdapter(
  ctx: ActionCtx,
  ref: SandboxRef,
  box: CubicleBox | null,
): SandboxAdapter {
  const exec: SandboxAdapter["exec"] = async (command, timeoutSeconds, signal) => {
    if (box)
      return getCubicleClient().execCommand(box.id, {
        argv: ["bash", "-lc", command],
        timeoutSeconds,
        ...(signal && { signal }),
      });
    const r = await boat.exec(ctx, { ...ref, command, timeoutSeconds });
    return {
      exitCode: r.exitCode ?? (r.timedOut ? 124 : 1),
      timedOut: r.timedOut,
      stdout: r.stdout,
      stderr: r.stderr,
    };
  };
  return {
    exec,
    mkdir: async (dir, signal) => {
      const r = box
        ? await getCubicleClient().execCommand(box.id, {
            argv: ["mkdir", "-p", "--", dir],
            timeoutSeconds: 15,
            ...(signal && { signal }),
          })
        : await exec(`mkdir -p -- ${quote(dir)}`, 15);
      if (r.exitCode !== 0)
        throw new Error(
          `Failed creating directory ${dir}: ${(r.stderr || r.stdout).trim() || `exit ${r.exitCode}`}`,
        );
    },
    updateTtl: async (ttlSeconds) => {
      if (box) await getCubicleClient().updateBox(box.id, { pauseOnIdleSeconds: ttlSeconds });
      else await boat.update(ctx, { ...ref, ttlSeconds });
    },
  };
}

export function scheduleNextTick(
  ctx: ActionCtx,
  userId: Id<"users">,
  provider: SandboxProvider,
  slot: number,
  opts?: { sinceMs?: number; sessionId?: string },
) {
  return ctx.scheduler.runAfter(
    Math.max(60_000, slot * SLOT_MS - Date.now()),
    internal.agent.sandbox.tick,
    {
      userId,
      provider,
      slot,
      ...(opts?.sessionId ? { sinceMs: opts.sinceMs, sessionId: opts.sessionId } : {}),
    },
  );
}

export function createTickStarter(ctx: ActionCtx, userId: Id<"users">, provider: SandboxProvider) {
  let started = false,
    tickScheduled = false;
  const onStarting = async (
    sessionId?: string,
    opts?: { warm?: boolean; sinceMs?: number; deferTick?: boolean },
  ) => {
    if (!opts?.warm) started = true;
    if (opts?.deferTick || tickScheduled) return;
    tickScheduled = true;
    const now = Date.now();
    await scheduleNextTick(ctx, userId, provider, Math.floor(now / SLOT_MS) + 1, {
      sinceMs: opts?.sinceMs ?? now,
      sessionId,
    });
  };
  return { onStarting, hasStarted: () => started };
}

export function getCubicleClient() {
  const apiKey = env.CUBICLE_API_KEY?.trim() ?? "";
  if (!apiKey)
    throw new ConvexError("CUBICLE_API_KEY is required when DISPOSABL_SANDBOX_PROVIDER=cubicle.");
  return new CubicleClient({
    apiKey,
    apiUrl: env.CUBICLE_API_URL?.trim() || CUBICLE_DEFAULT_API_URL,
    org: env.CUBICLE_ORG?.trim() || undefined,
  });
}

export function getCubicleConfig(): { size: CubicleBoxSize; baseImage: CubicleBaseImage } {
  const size = (env.CUBICLE_SANDBOX_SIZE?.trim().toLowerCase() || "default") as CubicleBoxSize;
  if (!["small", "default", "large", "xlarge"].includes(size))
    throw new ConvexError(`Invalid CUBICLE_SANDBOX_SIZE "${size}".`);
  const baseImage = (env.CUBICLE_BASE_IMAGE?.trim().toLowerCase() ||
    "ubuntu-ci") as CubicleBaseImage;
  if (!["debian-desktop", "debian-cloud", "omarchy-desktop", "ubuntu-ci"].includes(baseImage))
    throw new ConvexError(`Invalid CUBICLE_BASE_IMAGE "${baseImage}".`);
  return { size, baseImage };
}

export async function getCubicle(ref: SandboxRef) {
  const box = await getCubicleClient().getBox(
    cubicleBoxRef(cubicleBoxName(ref.ownerId, ref.key), env.CUBICLE_ORG),
  );
  if (box && box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  return box;
}

export async function startCubicleSafe(
  client: CubicleClient,
  boxId: string,
  onColdStart?: () => void,
) {
  try {
    return await client.startBox(boxId, { wait: true });
  } catch (err) {
    if (!isIncompatibleMemoryError(err)) throw err;
    onColdStart?.();
    await client.pauseBox(boxId, { includeMemory: false, wait: true }).catch(() => {});
    return client.startBox(boxId, { wait: true });
  }
}

async function resolveProviderState(ctx: ActionCtx, ref: SandboxRef, provider: SandboxProvider) {
  if (provider === "cubicle") {
    const box = await getCubicle(ref);
    return { box, state: box?.state ?? null, sandboxId: box?.id ?? null };
  }
  const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
  return {
    box: null as CubicleBox | null,
    state: row?.sandboxId ? row.state : null,
    sandboxId: row?.sandboxId ?? null,
  };
}

const boatPeachBootstrap = (keyB64?: string) =>
  keyB64
    ? [
        `if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then printf '%s' '${keyB64}' | base64 -d | sudo /usr/local/sbin/peach-bridge-bootstrap; fi`,
      ]
    : [];

export async function ensureBoat(
  ctx: ActionCtx,
  ref: SandboxRef,
  halted: () => Promise<boolean>,
  onStarting: (sessionId?: string, opts?: { warm?: boolean }) => Promise<void>,
) {
  let row = await ctx.runQuery(components.boat.sandboxes.get, ref),
    kind: "warm" | "create" | "recreate" | "resume" = "warm";
  const boot = async (k: "create" | "recreate" | "resume") => {
    await onStarting();
    if (k === "recreate")
      await boat.destroy(ctx, ref).catch((e) => {
        if (!isBoatMissing(e)) throw e;
      });
    kind = k;
    if (k === "resume") return boat.resume(ctx, { ...ref, options: { ...BOAT_OPTS } });
    const from = await resolveBoatCreateSnapshot(ctx);
    try {
      return await boat.create(ctx, { ...ref, options: { ...BOAT_OPTS, from } });
    } catch (err) {
      if (from !== SANDBOX_SNAPSHOT && isBoatSnapshotMissing(err)) {
        // Clear the unlinked `creating` record so the fallback create gets a fresh Idempotency-Key.
        await boat.destroy(ctx, ref).catch((e) => {
          if (!isBoatMissing(e)) throw e;
        });
        return await boat.create(ctx, {
          ...ref,
          options: { ...BOAT_OPTS, from: SANDBOX_SNAPSHOT },
        });
      }
      throw err;
    }
  };
  if (!row?.sandboxId) row = await boot("create");
  else if (READY_STATES.has(row.state)) {
    try {
      row = await boat.refresh(ctx, ref);
    } catch (e) {
      if (!isBoatMissing(e)) throw e;
      row = await boot("recreate");
    }
  }
  if (BROKEN_STATES.has(row.state)) row = await boot("recreate");

  for (let delay = 250, deadline = Date.now() + 180_000; !READY_STATES.has(row.state);) {
    if (await halted()) return { ready: false as const };
    if (BROKEN_STATES.has(row.state))
      throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    if (Date.now() > deadline) throw new Error("Timed out waiting for Boat");
    if (row.state === "archived") {
      try {
        row = await boot("resume");
      } catch (e) {
        if (!isBoatMissing(e)) throw e;
        row = await boot("recreate");
      }
    } else {
      await sleep(delay);
      delay = Math.min(2_000, delay * 2);
      row = (await ctx.runQuery(components.boat.sandboxes.get, ref))!;
    }
  }
  if (kind === "warm") await onStarting(undefined, { warm: true });

  const peachKey = env.PEACH_API_KEY?.trim(),
    keyB64 = peachKey ? encodeUtf8Base64(peachKey) : undefined,
    now = Date.now();
  let peachReady: Promise<void> | undefined;
  if (kind !== "warm") {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = boat
      .exec(ctx, {
        ...ref,
        command: [...boatPeachBootstrap(keyB64), buildBackgroundToolchainSyncCommand(keyB64)].join(
          "\n",
        ),
        timeoutSeconds: 25,
      })
      .then(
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
  return { ready: true as const, peachReady };
}

async function createCubicle(ref: SandboxRef, sessionId: string): Promise<CubicleBox> {
  const client = getCubicleClient(),
    params = {
      name: cubicleBoxName(ref.ownerId, ref.key),
      pauseOnIdleSeconds: SANDBOX_IDLE_SECONDS,
      wait: true,
    };
  const labels = { app: "disposabl", owner: ref.ownerId, session: sessionId },
    template = cubicleBoxRef(cubicleTemplateBoxName(getActiveSnapshot()), env.CUBICLE_ORG);
  for (let attempt = 0, includeMemory = true; ; attempt++) {
    try {
      return await client.forkBox(template, {
        ...params,
        labels: { ...TEMPLATE_CLEANUP_LABELS, ...labels },
        includeMemory,
      });
    } catch (error) {
      const c = cubicleError(error);
      if (c?.reason === "name_taken") {
        const existing = await getCubicle(ref);
        if (existing) return existing;
      }
      if (includeMemory && isIncompatibleMemoryError(error)) {
        includeMemory = false;
        continue;
      }
      if (c?.reason === "box_busy" && attempt < 2) {
        await sleep(1500);
        continue;
      }
      if (!(
        c !== null &&
        (c.status === 404 ||
          c.status === 503 ||
          (c.status === 409 && c.reason === "box_busy") ||
          (c.status === 403 && c.code === "plan_required"))
      ))
        throw error;
      break;
    }
  }
  const box = await client.createBox({ ...params, labels, ...getCubicleConfig() });
  try {
    const cmd = [
      "set -euo pipefail",
      `TMP_SETUP="$(mktemp /tmp/setup-disposabl.XXXXXX)"`,
      `trap 'rm -f "$TMP_SETUP"' EXIT`,
      `curl -fsSL --retry 2 --connect-timeout 15 '${SANDBOX_SETUP_URL}' -o "$TMP_SETUP"`,
      `chmod 0755 "$TMP_SETUP"`,
      `sudo env SANDBOX_USER=cubicle bash "$TMP_SETUP"`,
    ].join("\n");
    const res = await client.execCommand(box.id, {
      argv: ["bash", "-lc", cmd],
      timeoutSeconds: 480,
    });
    if (res.exitCode !== 0 || res.timedOut)
      throw new Error(
        `Cubicle bootstrap failed (exit=${res.exitCode}): ${(res.stderr || res.stdout).slice(-600)}`,
      );
  } catch (err) {
    await client.deleteBox(box.id).catch(() => {});
    throw err;
  }
  return box;
}

export type EnsureCubicleDeps = {
  client?: Pick<
    CubicleClient,
    | "getBox"
    | "deleteBox"
    | "startBox"
    | "pauseBox"
    | "waitForBoxState"
    | "updateBox"
    | "writeFile"
    | "execCommand"
  >;
  getExisting?: (ref: SandboxRef) => Promise<CubicleBox | null>;
  create?: (ref: SandboxRef, sessionId: string) => Promise<CubicleBox>;
  peachApiKey?: string;
};

export async function ensureCubicle(
  ref: SandboxRef,
  halted: () => Promise<boolean>,
  onStarting: (
    sessionId: string,
    opts?: { sinceMs?: number; deferTick?: boolean },
  ) => Promise<void>,
  deps?: EnsureCubicleDeps,
) {
  const client = deps?.client ?? getCubicleClient(),
    existing = deps?.getExisting ? await deps.getExisting(ref) : await getCubicle(ref),
    create = deps?.create ?? createCubicle,
    sid = crypto.randomUUID();
  let startupAtMs = Date.now();
  if (existing && existing.labels.owner !== ref.ownerId)
    throw new ConvexError("Unexpected Cubicle owner.");
  if (!existing || existing.state !== "running" || !existing.labels.session) {
    // Mark startup immediately so catch-block cleanup runs if create/resume/updateBox fails,
    // while deferring the usage tick until the new running box has `labels.session === sid`.
    await onStarting(sid, { deferTick: true });
  }

  let recreated = false;
  const recreateDeadBox = async (dead: CubicleBox | null): Promise<CubicleBox> => {
    if (dead) {
      if (dead.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
      if (dead.state === "deleting") {
        const rem = await client.waitForBoxState(dead.id, CUBICLE_NONE, { halted });
        if (await halted()) throw new ConvexError("Cubicle could not start.");
        if (rem && BROKEN_STATES.has(rem.state)) await client.deleteBox(rem.id, { wait: true });
      } else {
        await client.deleteBox(dead.id, { wait: true });
      }
    }
    if (await halted()) throw new ConvexError("Cubicle could not start.");
    recreated = true;
    startupAtMs = Date.now();
    return create(ref, sid);
  };

  let box: CubicleBox;
  if (!existing) {
    box = await create(ref, sid);
  } else if (BROKEN_STATES.has(existing.state) || existing.state === "deleting") {
    box = await recreateDeadBox(existing);
  } else {
    box = existing;
  }

  if (box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  if (box.state === "pausing") {
    const settled = await client.waitForBoxState(box.id, CUBICLE_PAUSED_OR_RUNNING, { halted });
    if (settled) box = settled;
    else if (!recreated && !(await halted())) box = await recreateDeadBox(null);
  }
  if (box.state === "paused") {
    try {
      box = await startCubicleSafe(client as CubicleClient, box.id);
    } catch (err) {
      const latest = await client.getBox(box.id).catch(() => null);
      if (
        !recreated &&
        !(await halted()) &&
        (!latest || BROKEN_STATES.has(latest.state) || latest.state === "deleting")
      ) {
        box = await recreateDeadBox(latest);
      } else {
        throw err;
      }
    }
  }
  if (box.state !== "running") {
    const ready = await client.waitForBoxState(box.id, CUBICLE_STARTUP_STOP, { halted });
    if (ready && ready.state === "running") {
      box = ready;
    } else if (
      !recreated &&
      !(await halted()) &&
      (!ready || BROKEN_STATES.has(ready.state) || ready.state === "deleting")
    ) {
      box = await recreateDeadBox(ready);
      if (box.state !== "running") {
        const ready2 = await client.waitForBoxState(box.id, CUBICLE_STARTUP_STOP, { halted });
        if (!ready2 || ready2.state !== "running")
          throw new ConvexError("Cubicle could not start.");
        box = ready2;
      }
    } else {
      throw new ConvexError("Cubicle could not start.");
    }
  }
  if (box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");

  const wasRunning = !recreated && existing?.state === "running";
  const needsSession = !wasRunning || !box.labels.session;
  const needsIdleCap =
    !wasRunning &&
    (box.pauseOnIdleSeconds === null || box.pauseOnIdleSeconds > SANDBOX_IDLE_SECONDS);
  if (needsSession || needsIdleCap)
    box = await client.updateBox(box.id, {
      ...(needsSession && { labels: { session: sid } }),
      ...(needsIdleCap && { pauseOnIdleSeconds: SANDBOX_IDLE_SECONDS }),
    });
  if (needsSession) await onStarting(sid, { sinceMs: startupAtMs });
  if (!wasRunning) {
    const key =
      (deps?.peachApiKey !== undefined ? deps.peachApiKey : env.PEACH_API_KEY)?.trim() || "";
    if (key) await client.writeFile(box.id, CUBICLE_PEACH_KEY_FILE, key, "utf8");
    const cmds = [
      ...(key
        ? [
            `trap 'rm -f ${CUBICLE_PEACH_KEY_FILE}' EXIT`,
            `chmod 0600 ${CUBICLE_PEACH_KEY_FILE}`,
            `if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then sudo /usr/local/sbin/peach-bridge-bootstrap < ${CUBICLE_PEACH_KEY_FILE}; fi`,
          ]
        : []),
      buildBackgroundToolchainSyncCommand(
        undefined,
        key ? { keySourceFile: CUBICLE_PEACH_KEY_FILE } : undefined,
      ),
    ];
    await client.execCommand(box.id, {
      argv: ["bash", "-lc", cmds.join("\n")],
      timeoutSeconds: 25,
    });
  }
  return box;
}

export async function stopProvider(
  ctx: ActionCtx,
  ref: SandboxRef,
  provider: SandboxProvider,
  existing?: CubicleBox | null,
  expectedSessionId?: string,
  cubicleClient?: Pick<CubicleClient, "pauseBox" | "deleteBox">,
): Promise<boolean> {
  if (provider === "cubicle") {
    const box = expectedSessionId ? await getCubicle(ref) : (existing ?? (await getCubicle(ref)));
    if (!box || (expectedSessionId && box.labels.session !== expectedSessionId)) return false;
    if (box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
    const client = cubicleClient ?? getCubicleClient();
    if (BROKEN_STATES.has(box.state)) {
      await client.deleteBox(box.id, { wait: true });
      return true;
    }
    if (box.state === "deleting") return true;
    if (box.state !== "paused") await client.pauseBox(box.id, { includeMemory: true, wait: true });
    return true;
  }
  await boat.stop(ctx, ref).catch((e) => {
    if (!isBoatMissing(e)) throw e;
  });
  return true;
}

export async function stopIdleSandbox(ctx: ActionCtx, userId: Id<"users">): Promise<void> {
  const provider = getSandboxProvider(),
    ref = sandboxRefFor(userId);
  const { box, state } = await resolveProviderState(ctx, ref, provider);
  if (!state || PAUSED_SANDBOX_STATES.has(state) || !READY_STATES.has(state)) return;

  const isAgentActive = () =>
    ctx.runQuery(components.agent.messages.getStatus, { userId }).then((s) => Boolean(s.isActive));
  if (await isAgentActive()) return;

  const expectedSessionId = box?.labels.session || undefined;
  if (
    !(await stopProvider(
      ctx,
      ref,
      provider,
      expectedSessionId ? undefined : box,
      expectedSessionId,
    ))
  ) {
    return;
  }
  if (await isAgentActive().catch(() => false)) {
    if (provider === "cubicle" && box)
      await getCubicleClient()
        .startBox(box.id, { wait: true })
        .catch(() => {});
    else if (provider === "boat")
      await boat.resume(ctx, { ...ref, options: { ...BOAT_OPTS } }).catch(() => {});
    return;
  }
  await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId }).catch(() => {});
}
