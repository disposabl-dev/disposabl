import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { ConvexError } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";
import { checkCredits, OUT_OF_CREDITS_MESSAGE } from "../billing";
import { encodeUtf8Base64 } from "../lib/core";
import {
  buildEnsureStudioProxyCommand,
  CANVAS_STUDIO_PREVIEW_CACHE_FILE,
  CANVAS_STUDIO_PROXY_PORT,
} from "./canvasStudioProxy";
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
  formatProviderLabel,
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
const CANVAS_PREVIEW_CACHE_FILE = "/dev/shm/.disposabl-canvas-preview.json";
export const SANDBOX_SETUP_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/sandbox/setup-disposabl-sandbox.sh";
export const DISPOSABL_CANVAS_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/disposabl-canvas.ts";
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
  cubicleClient?: Pick<CubicleClient, "execCommand" | "updateBox">,
): SandboxAdapter {
  const getClient = () => cubicleClient ?? getCubicleClient();
  const exec: SandboxAdapter["exec"] = async (command, timeoutSeconds, signal) => {
    if (box)
      return getClient().execCommand(box.id, {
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
        ? await getClient().execCommand(box.id, {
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
      if (box) await getClient().updateBox(box.id, { pauseOnIdleSeconds: ttlSeconds });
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

async function getCubicleWithClient(
  ref: SandboxRef,
  client: Pick<CubicleClient, "getBox"> = getCubicleClient(),
) {
  const box = await client.getBox(
    cubicleBoxRef(cubicleBoxName(ref.ownerId, ref.key), env.CUBICLE_ORG),
  );
  if (box && box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  return box;
}

export async function getCubicle(ref: SandboxRef) {
  return getCubicleWithClient(ref);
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

export type EnsureBoatOptions = {
  skipPostStartExec?: boolean;
  existingRow?: { sandboxId?: string | null; state: string; lastError?: string | null } | null;
  ttlSeconds?: number;
};

export async function ensureBoat(
  ctx: ActionCtx,
  ref: SandboxRef,
  halted: () => Promise<boolean>,
  onStarting: (sessionId?: string, opts?: { warm?: boolean }) => Promise<void>,
  opts?: EnsureBoatOptions,
) {
  let row =
      opts && "existingRow" in opts
        ? opts.existingRow
        : await ctx.runQuery(components.boat.sandboxes.get, ref),
    kind: "warm" | "create" | "recreate" | "resume" = "warm";
  const boatOpts =
    opts?.ttlSeconds !== undefined ? { ...BOAT_OPTS, ttlSeconds: opts.ttlSeconds } : BOAT_OPTS;
  const boot = async (k: "create" | "recreate" | "resume") => {
    await onStarting();
    if (k === "recreate")
      await boat.destroy(ctx, ref).catch((e) => {
        if (!isBoatMissing(e)) throw e;
      });
    kind = k;
    if (k === "resume") return boat.resume(ctx, { ...ref, options: { ...boatOpts } });
    const from = await resolveBoatCreateSnapshot(ctx);
    try {
      return await boat.create(ctx, { ...ref, options: { ...boatOpts, from } });
    } catch (err) {
      if (from !== SANDBOX_SNAPSHOT && isBoatSnapshotMissing(err)) {
        // Clear the unlinked `creating` record so the fallback create gets a fresh Idempotency-Key.
        await boat.destroy(ctx, ref).catch((e) => {
          if (!isBoatMissing(e)) throw e;
        });
        return await boat.create(ctx, {
          ...ref,
          options: { ...boatOpts, from: SANDBOX_SNAPSHOT },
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
  const needsToolchainSync =
    kind !== "warm" || now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS;
  let peachReady: Promise<void> | undefined;
  if (needsToolchainSync) lastWarmSyncAt.set(ref.key, now);
  if (!opts?.skipPostStartExec) {
    if (kind !== "warm") {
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
    } else if (needsToolchainSync) {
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
  }
  return {
    ready: true as const,
    peachReady,
    sandboxId: row.sandboxId ?? null,
    wasRunning: kind === "warm",
    needsToolchainSync,
  };
}

async function createCubicle(
  ref: SandboxRef,
  sessionId: string,
  idleSeconds = SANDBOX_IDLE_SECONDS,
): Promise<CubicleBox> {
  const client = getCubicleClient(),
    params = {
      name: cubicleBoxName(ref.ownerId, ref.key),
      pauseOnIdleSeconds: idleSeconds,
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
      `sudo env SANDBOX_USER=cubicle DISPOSABL_CANVAS_URL='${DISPOSABL_CANVAS_URL}' bash "$TMP_SETUP"`,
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
  existingBox?: CubicleBox | null;
  idleSeconds?: number;
  skipPostStartExec?: boolean;
};

async function ensureCubicleWithMeta(
  ref: SandboxRef,
  halted: () => Promise<boolean>,
  onStarting: (
    sessionId: string,
    opts?: { sinceMs?: number; deferTick?: boolean },
  ) => Promise<void>,
  deps?: EnsureCubicleDeps,
): Promise<{ box: CubicleBox; wasRunning: boolean; ttlUpdated: boolean }> {
  const client = deps?.client ?? getCubicleClient(),
    existing =
      deps && "existingBox" in deps
        ? (deps.existingBox ?? null)
        : deps?.getExisting
          ? await deps.getExisting(ref)
          : await getCubicleWithClient(ref, client),
    create =
      deps?.create ??
      ((r: SandboxRef, sessionId: string) => createCubicle(r, sessionId, deps?.idleSeconds)),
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
  const targetIdle = deps?.idleSeconds;
  const needsIdleUpdate =
    targetIdle !== undefined
      ? needsSession
      : !wasRunning &&
        (box.pauseOnIdleSeconds === null || box.pauseOnIdleSeconds > SANDBOX_IDLE_SECONDS);
  if (needsSession || needsIdleUpdate)
    box = await client.updateBox(box.id, {
      ...(needsSession && { labels: { session: sid } }),
      ...(needsIdleUpdate && { pauseOnIdleSeconds: targetIdle ?? SANDBOX_IDLE_SECONDS }),
    });
  if (needsSession) await onStarting(sid, { sinceMs: startupAtMs });
  if (!wasRunning && !deps?.skipPostStartExec) {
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
  const ttlUpdated = targetIdle !== undefined && box.pauseOnIdleSeconds === targetIdle;
  return { box, wasRunning, ttlUpdated };
}

export async function ensureCubicle(
  ref: SandboxRef,
  halted: () => Promise<boolean>,
  onStarting: (
    sessionId: string,
    opts?: { sinceMs?: number; deferTick?: boolean },
  ) => Promise<void>,
  deps?: EnsureCubicleDeps,
) {
  return (await ensureCubicleWithMeta(ref, halted, onStarting, deps)).box;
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

type CachedCanvasPreview = {
  port: number;
  url: string;
  browserUrl: string;
  token: string;
  expiresAt?: string;
};
type CanvasHealthSlot = {
  id: string;
  name: string;
  platform: string;
  status: string;
  appLabel: string | null;
  posture: string | null;
};
type CanvasHealthProbe = {
  ready: boolean;
  hasRequiredCaps: boolean;
  clients: number;
  tunnels: number[];
  slots: CanvasHealthSlot[];
  verifiedIdle: boolean;
};
type CubiclePreviewClient = Pick<
  CubicleClient,
  "readFile" | "writeFile" | "listPreviews" | "createPreview"
>;
const clampCanvasTtl = (rawTtl?: number) =>
  Math.max(300, Math.min(7200, Math.floor(rawTtl ?? SANDBOX_IDLE_SECONDS)));

async function getCachedCubiclePreview(
  client: Pick<CubicleClient, "readFile" | "listPreviews">,
  boxId: string,
  port: number,
  cacheFile: string,
) {
  try {
    const [raw, active] = await Promise.all([
      client.readFile(boxId, cacheFile, "utf8").catch(() => null),
      client.listPreviews(boxId).catch(() => []),
    ]);
    if (raw) {
      const c = JSON.parse(raw) as Partial<CachedCanvasPreview>;
      if (
        c.port === port &&
        c.url &&
        c.browserUrl &&
        c.token &&
        (!c.expiresAt || Date.parse(c.expiresAt) > Date.now() + 60_000) &&
        active.some((p) => p.port === port && p.url === c.url) &&
        new URL(c.browserUrl).origin === new URL(c.url).origin
      ) {
        return { url: c.url, browserUrl: c.browserUrl, token: c.token };
      }
    }
  } catch {
    /* miss */
  }
  return null;
}

async function getOrCreateCubiclePreview(
  client: CubiclePreviewClient,
  boxId: string,
  port: number,
  cacheFile: string,
) {
  const cached = await getCachedCubiclePreview(client, boxId, port, cacheFile);
  if (cached) return cached;
  const created = await client.createPreview(boxId, { port });
  const payload: CachedCanvasPreview = {
    port,
    url: created.url,
    browserUrl: created.browserUrl,
    token: created.token,
    ...(created.expiresAt && { expiresAt: created.expiresAt }),
  };
  await client.writeFile(boxId, cacheFile, JSON.stringify(payload), "utf8").catch(() => {});
  return { url: created.url, browserUrl: created.browserUrl, token: created.token };
}

const getCachedCubicleCanvasPreview = (
  client: Pick<CubicleClient, "readFile" | "listPreviews">,
  boxId: string,
) => getCachedCubiclePreview(client, boxId, 7670, CANVAS_PREVIEW_CACHE_FILE);

const getOrCreateCubicleCanvasPreview = (client: CubiclePreviewClient, boxId: string) =>
  getOrCreateCubiclePreview(client, boxId, 7670, CANVAS_PREVIEW_CACHE_FILE);

const PROBE_ATTACH_OK_MARKER = "__CANVAS_ATTACH_OK__";
const PROBE_ATTACH_DEGRADED_MARKER = "__CANVAS_ATTACH_DEGRADED__";

async function probeCanvasHealth(adapter: SandboxAdapter): Promise<CanvasHealthProbe> {
  const empty = (verifiedIdle = false): CanvasHealthProbe => ({
    ready: false,
    hasRequiredCaps: false,
    clients: 0,
    tunnels: [],
    slots: [],
    verifiedIdle,
  });
  const probe = await adapter
    .exec(
      `out=$(curl -sS --max-time 3 http://127.0.0.1:7670/health 2>/dev/null); rc=$?; if [ $rc -eq 0 ]; then printf '%s' "$out"; if [ ! -f /var/lib/disposabl/canvas-reload.pending ] && { [ ! -x /usr/local/sbin/peach-bridge-bootstrap ] || { [ -r /run/peachd/daemon.json ] && (exec 3<>/dev/tcp/127.0.0.1/7668) 2>/dev/null; }; }; then printf '\\n${PROBE_ATTACH_OK_MARKER}'; else printf '\\n${PROBE_ATTACH_DEGRADED_MARKER}'; fi; elif [ $rc -eq 7 ]; then printf '__NOT_RUNNING__'; else exit $rc; fi`,
      10,
    )
    .catch(() => null);
  if (!probe || probe.exitCode !== 0) return empty();
  let body = probe.stdout.trim();
  if (body === "__NOT_RUNNING__") return empty(true);
  if (!body) return empty();
  let bridgeAndReloadOk = true;
  if (body.endsWith(`\n${PROBE_ATTACH_OK_MARKER}`)) {
    body = body.slice(0, -(PROBE_ATTACH_OK_MARKER.length + 1)).trim();
  } else if (body.endsWith(`\n${PROBE_ATTACH_DEGRADED_MARKER}`)) {
    bridgeAndReloadOk = false;
    body = body.slice(0, -(PROBE_ATTACH_DEGRADED_MARKER.length + 1)).trim();
  }
  if (!body) return empty();
  try {
    const p = JSON.parse(body) as {
      ok?: unknown;
      apiSim?: unknown;
      capabilities?: unknown;
      clients?: unknown;
      tunnels?: unknown;
      items?: unknown;
    };
    const caps =
      p.capabilities && typeof p.capabilities === "object"
        ? (p.capabilities as Record<string, unknown>)
        : null;
    const hasRequiredCaps =
      bridgeAndReloadOk &&
      p.ok === true &&
      p.apiSim === true &&
      caps?.canvasRoute === true &&
      caps?.stream === true &&
      caps?.canvasAuth === true &&
      caps?.frameless === true &&
      caps?.peachState === true;
    const validClients =
        typeof p.clients === "number" && Number.isFinite(p.clients) && p.clients >= 0,
      clients = validClients ? Math.floor(p.clients as number) : 0;
    const rawTunnels = Array.isArray(p.tunnels) ? p.tunnels : null,
      tunnels = rawTunnels
        ? rawTunnels.filter((n): n is number => typeof n === "number" && Number.isInteger(n))
        : [];
    const str = (v: unknown, fb = "") => (typeof v === "string" ? v : fb);
    const slots: CanvasHealthSlot[] = Array.isArray(p.items)
      ? p.items
          .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === "object"))
          .map((i) => ({
            id: str(i.id),
            name: str(i.name),
            platform: str(i.platform),
            status: str(i.status, "idle"),
            appLabel: typeof i.appLabel === "string" ? i.appLabel : null,
            posture: typeof i.posture === "string" ? i.posture : null,
          }))
          .filter((s) => Boolean(s.id))
      : [];
    return {
      ready: p.ok === true,
      hasRequiredCaps,
      clients,
      tunnels,
      slots,
      verifiedIdle:
        p.ok === true &&
        validClients &&
        rawTunnels !== null &&
        clients === 0 &&
        tunnels.length === 0,
    };
  } catch {
    return empty();
  }
}

export function buildCanvasServiceHelperScript(scriptUrl = DISPOSABL_CANVAS_URL): string {
  const safeUrl = scriptUrl.replace(/'/g, "'\\''");
  return [
    `is_ready() { curl -sf --max-time 2 http://127.0.0.1:7670/health 2>/dev/null | grep -Fq '"apiSim":true'; }`,
    `health_has_route_cap() { printf '%s' "$1" | grep -Fq '"canvasRoute":true' && printf '%s' "$1" | grep -Fq '"stream":true' && printf '%s' "$1" | grep -Fq '"canvasAuth":true' && printf '%s' "$1" | grep -Fq '"frameless":true' && printf '%s' "$1" | grep -Fq '"peachState":true'; }`,
    `canvas_has_route_cap() { local h; h="$(curl -sf --max-time 2 http://127.0.0.1:7670/health 2>/dev/null)" || return 1; health_has_route_cap "$h"; }`,
    `canvas_is_idle() {`,
    `  local health=""`,
    `  health="$(curl -sf --max-time 2 http://127.0.0.1:7670/health 2>/dev/null)" || return 1`,
    `  printf '%s' "$health" | python3 -c 'import json,sys`,
    `d = json.load(sys.stdin)`,
    `if not (isinstance(d, dict) and d.get("ok") is True and d.get("tunnels") == [] and type(d.get("clients")) is int and d["clients"] == 0): sys.exit(1)`,
    `if d.get("busy") is True: sys.exit(1)`,
    `idle_s = d.get("idleSeconds")`,
    `if isinstance(idle_s, (int, float)) and idle_s < 30: sys.exit(1)`,
    `items = d.get("items")`,
    `if isinstance(items, list) and any(isinstance(i, dict) and i.get("status") == "booting" for i in items): sys.exit(1)` +
      `' >/dev/null 2>&1`,
    `}`,
    `canvas_disk_has_route_cap() { grep -Fq 'canvasRoute: true' /usr/local/lib/disposabl-canvas.ts 2>/dev/null && grep -Fq '"canvas-route"' /usr/local/lib/disposabl-canvas.ts 2>/dev/null && grep -Fq '"/api/stream"' /usr/local/lib/disposabl-canvas.ts 2>/dev/null && grep -Fq 'canvasAuth: true' /usr/local/lib/disposabl-canvas.ts 2>/dev/null && grep -Fq '"/api/canvas-auth"' /usr/local/lib/disposabl-canvas.ts 2>/dev/null && grep -Fq 'frameless: true' /usr/local/lib/disposabl-canvas.ts 2>/dev/null && grep -Fq 'peachState: true' /usr/local/lib/disposabl-canvas.ts 2>/dev/null; }`,
    `canvas_script_stale_and_idle() {`,
    `  { [ -f /var/lib/disposabl/canvas-reload.pending ] || ! canvas_has_route_cap; } && canvas_is_idle`,
    `}`,
    `ensure_latest_canvas_script() {`,
    `  canvas_disk_has_route_cap && return 0`,
    `  local tmp=""`,
    `  tmp="$(mktemp /tmp/.disposabl-canvas.ts.XXXXXX 2>/dev/null)" || return 0`,
    `  if curl -fsSL --retry 1 --connect-timeout 5 --max-time 8 --retry-max-time 10 '${safeUrl}' -o "$tmp" && head -n 1 "$tmp" | grep -Fq '#!/usr/bin/env bun' && grep -Fq 'startCanvasServer' "$tmp"; then`,
    `    sudo sh -c 't="$(mktemp /usr/local/lib/.disposabl-canvas.ts.XXXXXX)" && cp "$1" "$t" && chmod 0644 "$t" && chown root:root "$t" && mv -f "$t" /usr/local/lib/disposabl-canvas.ts || rm -f "$t"' _ "$tmp"`,
    `  fi`,
    `  rm -f "$tmp"`,
    `}`,
  ].join("\n");
}

export function buildCanvasStudioRefreshPreamble(scriptUrl = DISPOSABL_CANVAS_URL): string {
  const helperScript = buildCanvasServiceHelperScript(scriptUrl);
  const bgBody = [
    helperScript,
    `exec 9>/tmp/disposabl-canvas-start.lock`,
    `flock -n 9 || exit 0`,
    `if ! is_ready; then`,
    `  ensure_latest_canvas_script`,
    `  sudo systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 9>&- || true`,
    `  sudo systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 9>&- || true`,
    `  for _ in $(seq 1 20); do is_ready && break; sleep 0.5; done`,
    `  if is_ready && canvas_has_route_cap; then sudo rm -f /var/lib/disposabl/canvas-reload.pending 2>/dev/null || true; fi`,
    `elif canvas_script_stale_and_idle; then`,
    `  ensure_latest_canvas_script`,
    `  if [ -f /var/lib/disposabl/canvas-reload.pending ] || canvas_disk_has_route_cap; then`,
    `    sudo systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 9>&- || true`,
    `    if sudo systemctl restart disposabl-canvas.service >/dev/null 2>&1 9>&-; then`,
    `      for _ in $(seq 1 20); do is_ready && break; sleep 0.5; done`,
    `      if is_ready; then sudo rm -f /var/lib/disposabl/canvas-reload.pending 2>/dev/null || true; fi`,
    `    fi`,
    `  fi`,
    `fi`,
  ].join("\n");
  const bgB64 = encodeUtf8Base64(bgBody);
  return [
    `(`,
    `[ -r /run/peachd/daemon.json ] || exit 0`,
    `if [ -f /var/lib/disposabl/canvas-reload.pending ] || ! { h="$(curl -sf --max-time 1 http://127.0.0.1:7670/health 2>/dev/null)" && printf '%s' "$h" | grep -Fq '"canvasRoute":true' && printf '%s' "$h" | grep -Fq '"stream":true' && printf '%s' "$h" | grep -Fq '"canvasAuth":true' && printf '%s' "$h" | grep -Fq '"frameless":true' && printf '%s' "$h" | grep -Fq '"peachState":true'; }; then`,
    `  nohup bash -c 'printf %s "$1" | base64 -d | bash' _ '${bgB64}' >/dev/null 2>&1 </dev/null &`,
    `fi`,
    `) >/dev/null 2>&1 || true`,
  ].join("\n");
}

export function buildCanvasStartCheckScript(opts: {
  provider: SandboxProvider;
  peachKey?: string;
  fastCheckOnly?: boolean;
  triggerToolchainSync?: boolean;
  scriptUrl?: string;
}): string {
  const isCubicle = opts.provider === "cubicle";
  const hasKey = Boolean(opts.peachKey);
  const hasReloadKeyExpr = hasKey ? "true" : "[ -r /run/ascii-secrets/env.sh ]";
  const toolchainSyncCmd =
    opts.triggerToolchainSync && !opts.fastCheckOnly
      ? buildBackgroundToolchainSyncCommand(
          !isCubicle && opts.peachKey ? encodeUtf8Base64(opts.peachKey) : undefined,
          isCubicle && opts.peachKey ? { keySourceFile: CUBICLE_PEACH_KEY_FILE } : undefined,
        )
      : "";

  const lines: string[] = [
    ...(isCubicle && hasKey && !opts.fastCheckOnly
      ? [
          `trap 'rm -f "${CUBICLE_PEACH_KEY_FILE}"' EXIT`,
          `chmod 0600 '${CUBICLE_PEACH_KEY_FILE}' 2>/dev/null || true`,
        ]
      : []),
    buildCanvasServiceHelperScript(opts.scriptUrl),
    `peach_bridge_ready() { [ ! -x /usr/local/sbin/peach-bridge-bootstrap ] || { [ -r /run/peachd/daemon.json ] && (exec 3<>/dev/tcp/127.0.0.1/7668) 2>/dev/null; }; }`,
    `bridge_needs_start() { ${hasReloadKeyExpr} && ! peach_bridge_ready; }`,
    `runtime_matches_disk() {`,
    `  [ -r /run/peachd/daemon.json ] || return 0`,
    `  local disk_rt="" live_rt=""`,
    `  for f in /var/lib/peachd/.peach/runtimes/active /home/*/.peach/runtimes/active; do [ -r "$f" ] && { disk_rt="$(tr -d '[:space:]' < "$f" 2>/dev/null || true)"; [ -n "$disk_rt" ] && break; }; done`,
    `  [ -n "$disk_rt" ] || return 0`,
    `  if grep -Fq -- "\\"activeRuntime\\":\\"$disk_rt\\"" /run/peachd/daemon.json 2>/dev/null || grep -Fq -- "\\"activeRuntime\\": \\"$disk_rt\\"" /run/peachd/daemon.json 2>/dev/null; then return 0; fi`,
    `  live_rt="$(python3 -c 'import json,sys`,
    `try: print(str(json.load(open(sys.argv[1])).get("activeRuntime") or "").strip())`,
    `except Exception: pass' /run/peachd/daemon.json 2>/dev/null || true)"`,
    `  [ -z "$live_rt" ] || [ "$disk_rt" = "$live_rt" ]`,
    `}`,
    `runtime_stale_and_idle() {`,
    `  ${hasReloadKeyExpr} || return 1`,
    `  ! runtime_matches_disk && canvas_is_idle`,
    `}`,
  ];

  if (toolchainSyncCmd) {
    lines.push(
      `kick_toolchain_sync() {`,
      `  (`,
      toolchainSyncCmd,
      `  ) </dev/null >/dev/null 2>&1 9>&- || true`,
      `}`,
    );
  }

  lines.push(
    `_h="$(curl -sf --max-time 2 http://127.0.0.1:7670/health 2>/dev/null || true)"`,
    `if [ -n "$_h" ] && printf '%s' "$_h" | grep -Fq '"apiSim":true' && health_has_route_cap "$_h" && [ ! -f /var/lib/disposabl/canvas-reload.pending ] && ! bridge_needs_start && { ! ${hasReloadKeyExpr} || runtime_matches_disk; }; then`,
    ...(toolchainSyncCmd ? [`  kick_toolchain_sync`] : []),
    `  exit 0`,
    `fi`,
  );

  if (opts.fastCheckOnly) {
    lines.push(
      `if ! is_ready || bridge_needs_start || runtime_stale_and_idle || canvas_script_stale_and_idle; then exit 42; fi`,
      `is_ready`,
    );
    return lines.join("\n");
  }

  let bootstrapLine = `sudo systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 || true`;
  if (opts.peachKey) {
    if (isCubicle) {
      const cleanupAfter = toolchainSyncCmd ? "" : `; rm -f '${CUBICLE_PEACH_KEY_FILE}'`;
      bootstrapLine = `if [ -x /usr/local/sbin/peach-bridge-bootstrap ] && [ -r '${CUBICLE_PEACH_KEY_FILE}' ]; then sudo /usr/local/sbin/peach-bridge-bootstrap < '${CUBICLE_PEACH_KEY_FILE}'; fi${cleanupAfter}`;
    } else {
      bootstrapLine = boatPeachBootstrap(encodeUtf8Base64(opts.peachKey))[0]!;
    }
  }

  lines.push(
    `if ! is_ready || bridge_needs_start || runtime_stale_and_idle || canvas_script_stale_and_idle; then`,
    `  exec 9>/tmp/disposabl-canvas-start.lock`,
    `  flock -w 40 9 || exit 1`,
    `  if ! is_ready || bridge_needs_start || runtime_stale_and_idle || canvas_script_stale_and_idle; then`,
    `    need_sync_restart=0`,
    `    need_bridge_bootstrap=0`,
    `    was_ready=0`,
    `    is_ready && was_ready=1`,
    `    ensure_latest_canvas_script`,
    `    if bridge_needs_start || runtime_stale_and_idle; then need_sync_restart=1; need_bridge_bootstrap=1; sudo systemctl stop peach-bridge.service >/dev/null 2>&1 9>&- || true; fi`,
    `    if [ "$was_ready" -eq 1 ] && canvas_script_stale_and_idle && { [ -f /var/lib/disposabl/canvas-reload.pending ] || canvas_disk_has_route_cap; }; then need_sync_restart=1; fi`,
    `    if [ "$was_ready" -eq 0 ] || [ "$need_sync_restart" -eq 1 ]; then`,
    `      if [ "$was_ready" -eq 0 ] || [ "$need_bridge_bootstrap" -eq 1 ]; then (${bootstrapLine}) 9>&-; fi`,
    `      sudo systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 9>&- || true`,
    `      if [ "$need_sync_restart" -eq 1 ]; then sudo systemctl restart disposabl-canvas.service >/dev/null 2>&1 9>&- || true; else sudo systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 9>&- || true; fi`,
    `      for _ in $(seq 1 80); do is_ready && break; sleep 0.25; done`,
    `      if is_ready && { [ "$need_sync_restart" -eq 1 ] || canvas_has_route_cap; }; then sudo rm -f /var/lib/disposabl/canvas-reload.pending 2>/dev/null || true; fi`,
    `    fi`,
    `  fi`,
    `fi`,
    `if is_ready; then`,
    ...(toolchainSyncCmd ? [`  kick_toolchain_sync`] : []),
    `  exit 0`,
    `fi`,
    `exit 1`,
  );
  return lines.join("\n");
}

type CubicleCanvasClient = Pick<
  CubicleClient,
  | "getBox"
  | "deleteBox"
  | "startBox"
  | "pauseBox"
  | "waitForBoxState"
  | "updateBox"
  | "writeFile"
  | "readFile"
  | "execCommand"
  | "listPreviews"
  | "createPreview"
>;

export type StartCanvasSandboxDeps = {
  provider?: SandboxProvider;
  checkCredits?: (ctx: ActionCtx, userId: Id<"users">) => Promise<unknown>;
  cubicleClient?: CubicleCanvasClient;
  getCubicle?: (ref: SandboxRef) => Promise<CubicleBox | null>;
  createCubicle?: (ref: SandboxRef, sessionId: string) => Promise<CubicleBox>;
  peachApiKey?: string;
  hostBoat?: (
    ctx: ActionCtx,
    args: SandboxRef & { port: number; public: boolean; title: string },
  ) => Promise<{ url: string }>;
};

export async function startCanvasSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  rawTtl?: number,
  deps?: StartCanvasSandboxDeps,
) {
  const ttlSeconds = clampCanvasTtl(rawTtl);
  const provider = deps?.provider ?? getSandboxProvider(),
    providerLabel = formatProviderLabel(provider),
    ref = sandboxRefFor(userId);
  let cachedClient: CubicleCanvasClient | null = deps?.cubicleClient ?? null;
  const getClient = () => (cachedClient ??= getCubicleClient());

  // Run credit check and initial sandbox lookup in parallel while preserving
  // strict fail-closed ordering before any sandbox start/resume/create/billing.
  const creditsPromise = (deps?.checkCredits ?? checkCredits)(ctx, userId);
  const prefetchPromise = (async () => {
    if (provider === "cubicle") {
      const box = deps?.getCubicle
        ? await deps.getCubicle(ref)
        : await getCubicleWithClient(ref, getClient());
      return { box, boatRow: undefined };
    }
    const boatRow = await ctx.runQuery(components.boat.sandboxes.get, ref);
    return { box: undefined, boatRow };
  })().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    await creditsPromise;
  } catch (err) {
    await prefetchPromise;
    throw err;
  }
  const prefetched = await prefetchPromise;
  if (!prefetched.ok) throw prefetched.error;

  const tickStarter = createTickStarter(ctx, userId, provider);
  let box: CubicleBox | null = null;
  const peachKey =
    (deps?.peachApiKey !== undefined ? deps.peachApiKey : env.PEACH_API_KEY)?.trim() || "";
  try {
    if (provider === "cubicle") {
      const client = getClient();
      const ensured = await ensureCubicleWithMeta(ref, async () => false, tickStarter.onStarting, {
        client,
        existingBox: prefetched.value.box,
        create: deps?.createCubicle,
        peachApiKey: peachKey,
        idleSeconds: ttlSeconds,
        skipPostStartExec: true,
      });
      box = ensured.box;
      const sandboxId = box.id;
      const adapter = createSandboxAdapter(ctx, ref, box, client);

      const runFullCheck = async (triggerToolchainSync: boolean) => {
        if (peachKey) await client.writeFile(box!.id, CUBICLE_PEACH_KEY_FILE, peachKey, "utf8");
        const checkCmd = buildCanvasStartCheckScript({
          provider: "cubicle",
          peachKey,
          triggerToolchainSync,
        });
        let execRes: { exitCode: number; timedOut: boolean; stdout: string; stderr: string };
        try {
          execRes = await adapter.exec(checkCmd, 45);
        } catch (err) {
          if (peachKey) {
            await adapter.exec(`rm -f '${CUBICLE_PEACH_KEY_FILE}'`, 5).catch(() => {});
          }
          throw err;
        }
        if (execRes.timedOut && peachKey) {
          await adapter.exec(`rm -f '${CUBICLE_PEACH_KEY_FILE}'`, 5).catch(() => {});
        }
        if (execRes.exitCode !== 0)
          throw new ConvexError(
            `Disposabl Canvas (:7670) did not become ready inside the ${providerLabel} sandbox.`,
          );
      };

      const readyPromise = (async () => {
        if (ensured.wasRunning && peachKey) {
          const fastCmd = buildCanvasStartCheckScript({
            provider: "cubicle",
            peachKey,
            fastCheckOnly: true,
          });
          const fastRes = await adapter.exec(fastCmd, 25);
          if (fastRes.exitCode === 0) return;
          if (fastRes.timedOut)
            throw new ConvexError(
              `Disposabl Canvas (:7670) did not become ready inside the ${providerLabel} sandbox.`,
            );
          await runFullCheck(false);
          return;
        }
        await runFullCheck(!ensured.wasRunning);
      })();
      const previewPromise = getOrCreateCubicleCanvasPreview(client, box.id);
      const ttlPromise = ensured.ttlUpdated ? Promise.resolve() : adapter.updateTtl(ttlSeconds);

      const [readyRes, previewRes, ttlRes] = await Promise.allSettled([
        readyPromise,
        previewPromise,
        ttlPromise,
      ]);
      if (readyRes.status === "rejected") throw readyRes.reason;
      if (ttlRes.status === "rejected") throw ttlRes.reason;
      if (previewRes.status === "rejected") throw previewRes.reason;
      const preview = previewRes.value;
      return {
        canvasUrl: preview.url,
        browserUrl: preview.browserUrl,
        previewToken: preview.token,
        authMode: "cubicle_token" as const,
        provider: "cubicle" as const,
        sandboxId,
        snapshot: getActiveSnapshot(),
        ttlSeconds,
      };
    }

    const b = await ensureBoat(ctx, ref, async () => false, tickStarter.onStarting, {
      existingRow: prefetched.value.boatRow,
      ttlSeconds,
      skipPostStartExec: true,
    });
    if (!b.ready)
      throw new ConvexError(`Failed to start ${providerLabel} sandbox for Disposabl Canvas.`);
    let sandboxId = b.sandboxId;
    if (!sandboxId) {
      const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
      if (!row?.sandboxId) throw new ConvexError(`${providerLabel} sandbox is missing after boot.`);
      sandboxId = row.sandboxId;
    }
    const adapter = createSandboxAdapter(ctx, ref, null);
    const checkCmd = buildCanvasStartCheckScript({
      provider: "boat",
      peachKey,
      triggerToolchainSync: b.needsToolchainSync,
    });
    if ((await adapter.exec(checkCmd, 45)).exitCode !== 0)
      throw new ConvexError(
        `Disposabl Canvas (:7670) did not become ready inside the ${providerLabel} sandbox.`,
      );
    const hostBoat = deps?.hostBoat ?? ((c, args) => boat.host(c, args));
    const [, hostedRes] = await Promise.allSettled([
      adapter.updateTtl(ttlSeconds).catch(() => {}),
      hostBoat(ctx, {
        ...ref,
        port: 7670,
        public: false,
        title: "Disposabl Canvas",
      }),
    ]);
    if (hostedRes.status === "rejected") throw hostedRes.reason;
    const hosted = hostedRes.value;
    return {
      canvasUrl: hosted.url,
      authMode: "boat_cookie" as const,
      provider: "boat" as const,
      sandboxId,
      snapshot: getActiveSnapshot(),
      ttlSeconds,
    };
  } catch (err) {
    if (tickStarter.hasStarted())
      await stopProvider(ctx, ref, provider, box, undefined, cachedClient ?? undefined).catch(
        () => {},
      );
    throw err;
  }
}

export type StatusCanvasSandboxDeps = {
  provider?: SandboxProvider;
  cubicleClient?: Pick<
    CubicleClient,
    | "getBox"
    | "execCommand"
    | "updateBox"
    | "readFile"
    | "writeFile"
    | "listPreviews"
    | "createPreview"
  >;
  getCubicle?: (ref: SandboxRef) => Promise<CubicleBox | null>;
  hostBoat?: (
    ctx: ActionCtx,
    args: SandboxRef & { port: number; public: boolean; title: string },
  ) => Promise<{ url: string }>;
};

export async function statusCanvasSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  deps?: StatusCanvasSandboxDeps,
) {
  const provider = deps?.provider ?? getSandboxProvider(),
    ref = sandboxRefFor(userId);
  let cachedClient: StatusCanvasSandboxDeps["cubicleClient"] | null = deps?.cubicleClient ?? null;
  const getClient = () => (cachedClient ??= getCubicleClient());
  const resolveState = async () => {
    if (provider === "cubicle") {
      const box = deps?.getCubicle
        ? await deps.getCubicle(ref)
        : await getCubicleWithClient(ref, getClient());
      return { box, state: box?.state ?? null, sandboxId: box?.id ?? null };
    }
    return resolveProviderState(ctx, ref, provider);
  };
  const [activeAgent, { box, state, sandboxId }] = await Promise.all([
    ctx.runQuery(components.agent.messages.getStatus, { userId }).then((s) => Boolean(s.isActive)),
    resolveState(),
  ]);
  const base = {
    state: state ?? "stopped",
    provider,
    ...(sandboxId && { sandboxId }),
    activeAgent,
  };
  if (!state || !READY_STATES.has(state))
    return {
      running: false,
      canvasReady: false,
      ...base,
      tunnels: [] as number[],
      slots: [] as CanvasHealthSlot[],
    };
  const adapter = createSandboxAdapter(
    ctx,
    ref,
    box,
    provider === "cubicle" ? getClient() : undefined,
  );
  if (box) {
    const client = getClient();
    const [health, cachedPreview] = await Promise.all([
      probeCanvasHealth(adapter),
      getCachedCubicleCanvasPreview(client, box.id).catch(() => null),
    ]);
    const preview =
      health.ready && health.hasRequiredCaps
        ? (cachedPreview ?? (await getOrCreateCubicleCanvasPreview(client, box.id).catch(() => null)))
        : null;
    const attachCreds =
      health.ready && health.hasRequiredCaps && preview
        ? {
            canvasUrl: preview.url,
            browserUrl: preview.browserUrl,
            previewToken: preview.token,
            authMode: "cubicle_token" as const,
          }
        : {};
    return {
      running: true,
      canvasReady: health.ready,
      ...base,
      tunnels: health.tunnels,
      slots: health.slots,
      ...attachCreds,
    };
  }
  const hostBoat = deps?.hostBoat ?? ((c, args) => boat.host(c, args));
  const health = await probeCanvasHealth(adapter);
  const hosted =
    health.ready && health.hasRequiredCaps
      ? await hostBoat(ctx, {
          ...ref,
          port: 7670,
          public: false,
          title: "Disposabl Canvas",
        }).catch(() => null)
      : null;
  const attachCreds =
    health.ready && health.hasRequiredCaps && hosted?.url
      ? {
          canvasUrl: hosted.url,
          authMode: "boat_cookie" as const,
        }
      : {};
  return {
    running: true,
    canvasReady: health.ready,
    ...base,
    tunnels: health.tunnels,
    slots: health.slots,
    ...attachCreds,
  };
}

// Probe through the same authenticated guest route as the iframe. A successful
// loopback curl alone cannot distinguish a healthy board from a gateway 502.
export async function studioPreviewReady(
  preview: { url: string; token: string },
  request: typeof fetch = fetch,
) {
  try {
    const res = await request(new URL("/__proxy_health", preview.url), {
      headers: { "X-Cubicle-Preview-Token": preview.token },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      console.warn("Canvas preview health failed", res.status);
      return false;
    }
    const health = await res.json();
    return health?.ok === true && health.boardReady === true;
  } catch {
    console.warn("Canvas preview health unavailable");
    return false;
  }
}

export async function getStudioCanvasSession(
  ctx: ActionCtx,
  userId: Id<"users">,
  opts?: { appSlug?: string; repoName?: string; passiveOnly?: boolean },
) {
  const provider = getSandboxProvider(),
    ref = sandboxRefFor(userId);
  const stopped = (state = "stopped") => ({
    running: false,
    boardReady: false,
    boardStarting: false,
    studioUrl: null as string | null,
    appId: null as string | null,
    state,
    provider,
  });
  let state: string | null;
  let box: CubicleBox | null;
  try {
    const resolved = await resolveProviderState(ctx, ref, provider);
    state = resolved.state;
    box = resolved.box;
  } catch {
    return stopped("unavailable");
  }
  if (!state || !READY_STATES.has(state)) return stopped(state ?? "stopped");

  // Passive-only polls check control-plane metadata without running in-box exec/readFile
  // commands, preserving Cubicle pauseOnIdleSeconds auto-pause.
  if (opts?.passiveOnly) {
    return {
      running: true,
      boardReady: false,
      boardStarting: false,
      studioUrl: null as string | null,
      appId: null as string | null,
      state,
      provider,
    };
  }

  const adapter = createSandboxAdapter(ctx, ref, box);
  let boardReady = false;
  let boardStarting = false;
  let appId: string | null = null;
  let studioUrl: string | null = null;
  try {
    const preview = box
      ? await getOrCreateCubiclePreview(
          getCubicleClient(),
          box.id,
          CANVAS_STUDIO_PROXY_PORT,
          CANVAS_STUDIO_PREVIEW_CACHE_FILE,
        )
      : null;
    const command = [
      buildCanvasStudioRefreshPreamble(),
      buildEnsureStudioProxyCommand({
        ...opts,
        cubicleHost: preview ? new URL(preview.url).host : undefined,
      }),
    ].join("\n");
    const proxyRes = await adapter.exec(command, 25);
    if (proxyRes.exitCode === 0) {
      const parsed = JSON.parse(proxyRes.stdout.trim());
      boardReady = parsed?.ok === true && parsed.boardReady === true;
      boardStarting = parsed?.boardStarting === true;
      appId = typeof parsed?.appId === "string" && parsed.appId ? parsed.appId : null;
      if (boardReady && preview) boardReady = await studioPreviewReady(preview);
      if (boardReady) {
        studioUrl = preview
          ? preview.browserUrl
          : (await boat.host(ctx, {
              ...ref,
              port: CANVAS_STUDIO_PROXY_PORT,
              public: false,
              title: "Disposabl Canvas",
            })).url;
      }
    }
  } catch {
    console.warn("Canvas studio attach failed", provider);
    // An unfinished attach is retried by the client while the preview is open.
    boardReady = false;
  }

  return {
    running: true,
    boardReady,
    boardStarting,
    studioUrl,
    appId,
    state,
    provider,
  };
}

export async function heartbeatCanvasSandbox(ctx: ActionCtx, userId: Id<"users">, rawTtl?: number) {
  const ttlSeconds = clampCanvasTtl(rawTtl),
    provider = getSandboxProvider(),
    ref = sandboxRefFor(userId);
  try {
    await checkCredits(ctx, userId);
  } catch (err) {
    if (err instanceof ConvexError && err.data === OUT_OF_CREDITS_MESSAGE) {
      const box = provider === "cubicle" ? await getCubicle(ref).catch(() => null) : null;
      await ctx.scheduler
        .runAfter(0, internal.agent.sandbox.stop, {
          userId,
          provider,
          ...(box?.labels.session && { sessionId: box.labels.session }),
          reason: "out_of_credits",
        })
        .catch(() => {});
    }
    throw err;
  }
  const { box, state, sandboxId } = await resolveProviderState(ctx, ref, provider);
  if (provider === "cubicle" ? !box || state !== "running" : !sandboxId)
    return { ok: false, ttlSeconds };
  await createSandboxAdapter(ctx, ref, box).updateTtl(ttlSeconds);
  return { ok: true, ttlSeconds };
}

export async function stopCanvasSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  opts?: { force?: boolean; port?: number; keepSlots?: boolean; auto?: boolean },
) {
  const { force, port, keepSlots, auto } = opts ?? {},
    provider = getSandboxProvider(),
    providerLabel = formatProviderLabel(provider),
    ref = sandboxRefFor(userId);
  const { box, state } = await resolveProviderState(ctx, ref, provider);
  if (!state || PAUSED_SANDBOX_STATES.has(state))
    return { ok: true, stopped: false, reason: "already_stopped" };
  const adapter = createSandboxAdapter(ctx, ref, box);

  if (port !== undefined) {
    if (!Number.isInteger(port) || port < 3000 || port > 9999)
      throw new ConvexError(`Invalid tunnel port ${port} (expected 3000-9999).`);
    if (!READY_STATES.has(state))
      return {
        ok: true,
        stopped: false,
        disconnected: false,
        port,
        clearedSlots: [] as string[],
        reason: "not_running",
      };
    const res = await adapter
      .exec(
        `curl -sf --max-time 15 -X POST http://127.0.0.1:7670/api/tunnel/stop -H 'Content-Type: application/json' -d ${quote(JSON.stringify({ port, clearSlots: !keepSlots }))}`,
        20,
      )
      .catch(() => null);
    if (!res || res.exitCode !== 0 || !res.stdout.trim())
      return {
        ok: false,
        stopped: false,
        disconnected: false,
        port,
        clearedSlots: [] as string[],
        reason: "Failed to disconnect tunnel on running Canvas.",
      };
    try {
      const parsed = JSON.parse(res.stdout) as {
        ok?: boolean;
        disconnected?: boolean;
        clearedSlots?: unknown;
      };
      return {
        ok: parsed.ok !== false,
        stopped: false,
        disconnected: Boolean(parsed.disconnected),
        port,
        clearedSlots: Array.isArray(parsed.clearedSlots)
          ? parsed.clearedSlots.filter((s): s is string => typeof s === "string")
          : [],
      };
    } catch {
      return {
        ok: false,
        stopped: false,
        disconnected: false,
        port,
        clearedSlots: [] as string[],
        reason: "Invalid Canvas response while disconnecting tunnel.",
      };
    }
  }

  const isAgentActive = () =>
    ctx.runQuery(components.agent.messages.getStatus, { userId }).then((s) => Boolean(s.isActive));
  const agentBusyReason = `Refusing to stop shared ${providerLabel} sandbox: a Disposabl cloud agent run is currently using it. Pass \`--force\` to stop it anyway.`;
  if (!force) {
    if (!READY_STATES.has(state))
      return {
        ok: false,
        stopped: false,
        reason: `Refusing to stop ${providerLabel} sandbox while it is ${state}. Pass \`--force\` to stop it anyway.`,
      };
    if (await isAgentActive())
      return {
        ok: false,
        stopped: false,
        reason: agentBusyReason,
        activeTunnels: [],
        activeAgent: true,
      };
    const health = await probeCanvasHealth(adapter);
    if (auto && !health.verifiedIdle)
      return {
        ok: false,
        stopped: false,
        reason: `Skipping automatic stop of shared ${providerLabel} sandbox: could not confirm Canvas is idle.`,
        activeTunnels: health.tunnels,
        activeAgent: false,
      };
    const activeTunnels = health.tunnels,
      activeAgent = await isAgentActive();
    if (activeTunnels.length > 0 || activeAgent) {
      const tunnelSummary =
        activeTunnels.length === 1
          ? `active tunnel on port ${activeTunnels[0]}`
          : activeTunnels.length > 1
            ? `active tunnels on ports ${activeTunnels.join(", ")}`
            : "";
      const reason =
        tunnelSummary && activeAgent
          ? `Refusing to stop shared ${providerLabel} sandbox: ${tunnelSummary} and a Disposabl cloud agent run are still active. Disconnect one app with \`disposabl canvas stop --port <port>\` or pass \`--force\` to stop it anyway.`
          : tunnelSummary
            ? `Refusing to stop shared ${providerLabel} sandbox: ${tunnelSummary} ${activeTunnels.length === 1 ? "is" : "are"} still connected. Disconnect one app with \`disposabl canvas stop --port ${activeTunnels.length === 1 ? activeTunnels[0] : "<port>"}\` or pass \`--force\` to stop the sandbox for all apps.`
            : agentBusyReason;
      return { ok: false, stopped: false, reason, activeTunnels, activeAgent };
    }
  }

  const expectedSessionId = !force && box?.labels.session ? box.labels.session : undefined;
  if (
    !(await stopProvider(
      ctx,
      ref,
      provider,
      expectedSessionId ? undefined : box,
      expectedSessionId,
    ))
  ) {
    return {
      ok: false,
      stopped: false,
      reason: `Refusing to stop shared ${providerLabel} sandbox: session changed while stopping.`,
      activeTunnels: [],
      activeAgent: true,
    };
  }
  if (!force && (await isAgentActive().catch(() => false))) {
    if (provider === "cubicle" && box)
      await getCubicleClient()
        .startBox(box.id, { wait: true })
        .catch(() => {});
    else if (provider === "boat")
      await boat.resume(ctx, { ...ref, options: { ...BOAT_OPTS } }).catch(() => {});
    return {
      ok: false,
      stopped: false,
      reason: `Aborted stopping shared ${providerLabel} sandbox because a follow-up agent run started.`,
      activeTunnels: [],
      activeAgent: true,
    };
  }
  await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId }).catch(() => {});
  return { ok: true, stopped: true };
}
