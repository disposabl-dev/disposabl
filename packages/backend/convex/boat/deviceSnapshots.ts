import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { env, internalAction, internalMutation, internalQuery, type ActionCtx } from "../_generated/server";

import {
  parseRunReadyRelease, parseRunReadyStorage, runReadyReleaseTargetMs, signedRunReadySetup, workerLifecycleCommand, workerStatusCommand,
} from "./runReadyRelease";

const deviceSnapshot = "disposabl-dev-environment-devices";
const buildSnapshot = "disposabl-dev-environment";
const buildLifetimeSeconds = 3 * 60 * 60;
const qualificationRuns = 2;
const qualificationTimeoutMs = 7 * 60_000;
const setupStartGraceMs = 3 * 60_000;
const status = v.union(
  v.literal("building"), v.literal("stopping"), v.literal("forking"),
  v.literal("checking"), v.literal("saving"), v.literal("ready"), v.literal("failed"),
);
type Job = Doc<"boatDeviceSnapshotBuilds">;

type Sandbox = {
  id: string;
  state: string;
  hydrated?: boolean;
  snapshotAvailable?: boolean;
  snapshots?: boolean;
  holdsCreatorLogins?: boolean;
  setupStatus?: string;
  setupError?: string;
  stop?: { status: string };
};
type SavedSnapshot = { status: string; sourceSandboxId: string; snapshotId?: string };

export class BoatRequestError extends Error {
  constructor(readonly statusCode: number, readonly code?: string) {
    super(`Boat HTTP ${statusCode}${code ? ` (${code})` : ""}`);
  }
}

export async function request<T>(method: string, path: string, body?: object, headers?: Record<string, string>, timeout = 35_000): Promise<T> {
  if (!env.BOAT_API_KEY?.trim()) throw new Error("Boat API key is missing.");
  const response = await fetch(`https://boat.dev/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.BOAT_API_KEY.trim()}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  const result = await response.json() as T & { code?: string; error?: { code?: string }; ok?: boolean };
  if (!response.ok || result.ok === false) throw new BoatRequestError(response.status, result.code ?? result.error?.code);
  return result;
}

export const sandboxPath = (id: string) => `/sandboxes/${encodeURIComponent(id)}`;
const savedPath = `/saved-snapshots/${deviceSnapshot}`;
const setupReceipt = (id: string, state: "started" | "ready" | "failed") => `/tmp/disposabl-device-setup-${id}.${state}`;

export const refresh = internalMutation({
  args: { setupScript: v.string(), fromCurrent: v.optional(v.boolean()) },
  returns: v.id("boatDeviceSnapshotBuilds"),
  handler: async (ctx, { setupScript, fromCurrent }) => {
    if (!setupScript.startsWith("#!/usr/bin/env bash\n") || new TextEncoder().encode(setupScript).length > 65_536) {
      throw new Error("Supply the packaged device setup script (up to 64 KiB).");
    }
    const active = await ctx.db.query("boatDeviceSnapshotBuilds")
      .withIndex("by_active", q => q.eq("active", true)).unique();
    if (active) return active._id;
    const id = await ctx.db.insert("boatDeviceSnapshotBuilds", {
      active: true, setupScript, fromCurrent, status: "building", expiresAt: Date.now() + buildLifetimeSeconds * 1000,
    });
    await ctx.scheduler.runAfter(0, internal.boat.deviceSnapshots.advance, { id });
    return id;
  },
});

export const get = internalQuery({
  args: { id: v.id("boatDeviceSnapshotBuilds") },
  handler: (ctx, { id }): Promise<Job | null> => ctx.db.get("boatDeviceSnapshotBuilds", id),
});

export const update = internalMutation({
  args: {
    id: v.id("boatDeviceSnapshotBuilds"),
    patch: v.object({
      status,
      builderId: v.optional(v.string()),
      testId: v.optional(v.string()),
      qualificationStartedAt: v.optional(v.number()),
      qualifiedRuns: v.optional(v.number()),
      devicesReadyMs: v.optional(v.number()),
      snapshotId: v.optional(v.string()),
      error: v.optional(v.string()),
    }),
  },
  returns: v.null(),
  handler: async (ctx, { id, patch }) => {
    const active = patch.status !== "ready" && patch.status !== "failed";
    await ctx.db.patch("boatDeviceSnapshotBuilds", id, {
      ...patch, active,
      ...(!active || patch.builderId ? { setupScript: undefined } : {}),
    });
    if (active) await ctx.scheduler.runAfter(10_000, internal.boat.deviceSnapshots.advance, { id });
    return null;
  },
});

async function fetchSandbox(id: string) {
  return (await request<{ sandbox: Sandbox }>("GET", sandboxPath(id))).sandbox;
}

async function getSavedSnapshot(): Promise<SavedSnapshot | null> {
  try {
    return (await request<{ snapshot: SavedSnapshot }>("GET", savedPath)).snapshot;
  } catch (error) {
    if (error instanceof BoatRequestError && error.statusCode === 404) return null;
    throw error;
  }
}

const bootProbe = `set -eu
dev="$HOME/.local/bin/disposabl-device"
test "$(nproc)" -eq 8
test -x "$dev"
test ! -e "$HOME/.local/share/exact-boat"
test -f /opt/disposabl-devices/ephemeral-device-state
grep -Fx "android-profile=pixel_10_pro" /opt/disposabl-devices/versions.txt
grep -Fx "ios-model=iPhone 17" /opt/disposabl-devices/versions.txt
"$dev" start-bg
"$dev" android status
grep -F "Successfully loaded snapshot" "/var/tmp/disposabl-devices-$(id -u)/android/emulator.log"
"$dev" iphone-duo ready
`;

async function step(job: Job): Promise<{
  status: Job["status"];
  builderId?: string;
  testId?: string;
  qualificationStartedAt?: number;
  qualifiedRuns?: number;
  devicesReadyMs?: number;
  snapshotId?: string;
}> {
  if (!job.builderId && job.setupScript) {
    const setupScript = `#!/usr/bin/env bash
set -e
trap 'result=$?; if ((result != 0)); then printf "%s\\n" "$result" >"${setupReceipt(job._id, "failed")}"; fi' EXIT
touch '${setupReceipt(job._id, "started")}'
(
${job.setupScript}
)
touch '${setupReceipt(job._id, "ready")}'
`;
    if (new TextEncoder().encode(setupScript).length > 65_536) {
      throw new Error("The packaged device setup and its completion receipt exceed 64 KiB.");
    }
    const { sandbox } = await request<{ sandbox: Sandbox }>("POST", "/sandboxes", {
      type: "large", name: `${deviceSnapshot}-builder`, noEnv: true,
      ttlSeconds: buildLifetimeSeconds, setupScript,
      ...(job.fromCurrent ? { from: deviceSnapshot } : {}),
    }, { "Idempotency-Key": `${job._id}-builder` });
    return { status: "building", builderId: sandbox.id };
  }
  if (!job.builderId) throw new Error("Snapshot builder ID is missing.");
  const builder = sandboxPath(job.builderId);
  switch (job.status) {
    case "building": {
      const sandbox = await fetchSandbox(job.builderId);
      if (sandbox.state === "error") {
        throw new Error(sandbox.setupError?.slice(0, 500) || "Boat device setup failed.");
      }
      if (sandbox.setupStatus === "failed") {
        // Boat may lose either the launch acknowledgement or the process exit status.
        if (sandbox.setupError !== "exit code unknown" && !sandbox.setupError?.includes("the script may have started on the box")) {
          throw new Error(sandbox.setupError?.slice(0, 500) || "Boat device setup failed.");
        }
        const { stdout } = await request<{ stdout: string }>("POST", `${builder}/commands`, {
          command: `if test -f '${setupReceipt(job._id, "ready")}'; then printf ready;
            elif test -f '${setupReceipt(job._id, "failed")}'; then printf failed;
            elif test -f '${setupReceipt(job._id, "started")}'; then printf started; fi`,
          timeoutSeconds: 10,
        });
        const receipt = stdout.trim();
        if (receipt === "failed") throw new Error("The device recipe exited before completion.");
        if (receipt !== "ready") {
          if (receipt === "started" || Date.now() - job._creationTime < setupStartGraceMs) return { status: job.status };
          throw new Error("Boat lost the device setup status before the recipe recorded a start.");
        }
      } else if (sandbox.setupStatus !== "done") return { status: job.status };
      if (!sandbox.hydrated) return { status: job.status };
      if (sandbox.holdsCreatorLogins !== false) throw new Error("Snapshot builder is holding creator logins.");
      await request("POST", `${builder}/stop`, {});
      return { status: "stopping" };
    }
    case "stopping": {
      const sandbox = await fetchSandbox(job.builderId);
      if (sandbox.stop?.status === "failed") throw new Error("Boat failed to stop the device builder.");
      const captured = sandbox.state === "archived" && sandbox.stop?.status === "completed" && sandbox.snapshotAvailable;
      return { status: captured ? "forking" : job.status };
    }
    case "forking": {
      const qualificationStartedAt = Date.now();
      const { sandbox } = await request<{ sandbox: Sandbox }>("POST", `${builder}/fork`, {
        noEnv: true, snapshots: false, ttlSeconds: 900,
      }, { "Idempotency-Key": `${job._id}-qualification-${job.qualifiedRuns ?? 0}` });
      return { status: "checking", testId: sandbox.id, qualificationStartedAt };
    }
    case "checking": {
      if (!job.testId || !job.qualificationStartedAt) throw new Error("Device qualification did not start.");
      if (Date.now() - job.qualificationStartedAt >= qualificationTimeoutMs) {
        throw new Error("Android and iPhone did not become usable during a fresh qualification run.");
      }
      const sandbox = await fetchSandbox(job.testId);
      if (sandbox.snapshots !== false) throw new Error("Boat enabled snapshots on a device qualification worker.");
      if (sandbox.state === "error" || sandbox.state === "archived") throw new Error("Device qualification VM stopped.");
      if (!["ready", "idle", "running"].includes(sandbox.state)) return { status: job.status };
      const { exitCode } = await request<{ exitCode: number }>("POST", `${sandboxPath(job.testId)}/commands`, {
        command: bootProbe, timeoutSeconds: 20,
      });
      if (exitCode !== 0) return { status: job.status };
      const qualifiedRuns = (job.qualifiedRuns ?? 0) + 1;
      const devicesReadyMs = Math.max(job.devicesReadyMs ?? 0, Date.now() - job.qualificationStartedAt);
      if (qualifiedRuns >= qualificationRuns) return { status: "saving", qualifiedRuns, devicesReadyMs };
      await discard(job.testId);
      return { status: "forking", qualifiedRuns, devicesReadyMs };
    }
    case "saving": {
      const current = await getSavedSnapshot();
      if (current?.sourceSandboxId !== job.builderId) {
        if (current?.status === "saving") throw new Error("Another device snapshot upload is in progress.");
        await request("POST", "/saved-snapshots", { sandboxId: job.builderId, name: deviceSnapshot });
        return { status: job.status };
      }
      if (current.status === "failed") throw new Error("Boat could not save the named device snapshot.");
      return current.status === "ready" && current.snapshotId
        ? { status: "ready", snapshotId: current.snapshotId }
        : { status: job.status };
    }
    default:
      throw new Error(`Snapshot build is ${job.status}.`);
  }
}

async function discard(id?: string) {
  if (!id) return;
  try {
    await request("DELETE", sandboxPath(id), undefined, { "X-Ascii-Confirm-Delete": id });
  } catch (error) {
    if (error instanceof BoatRequestError && error.statusCode === 404) return;
    console.warn("Boat cleanup failed", id, error instanceof Error ? error.message : "");
  }
}

export const advance = internalAction({
  args: { id: v.id("boatDeviceSnapshotBuilds") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const job: Job | null = await ctx.runQuery(internal.boat.deviceSnapshots.get, { id });
    if (!job?.active) return null;

    let patch: Awaited<ReturnType<typeof step>> & { error?: string };
    try {
      if (Date.now() >= job.expiresAt) throw new Error("Device snapshot build timed out.");
      patch = await step(job);
    } catch (error) {
      if (error instanceof BoatRequestError && [409, 429, 502, 503, 504].includes(error.statusCode) && Date.now() < job.expiresAt) {
        patch = { status: job.status };
      } else {
        patch = { status: "failed", error: error instanceof Error ? error.message : "Device snapshot failed." };
      }
    }
    if (patch.status === "ready" || patch.status === "failed") {
      await discard(job.testId);
      if (patch.status === "ready" || job.status !== "saving") await discard(job.builderId);
    }
    await ctx.runMutation(internal.boat.deviceSnapshots.update, { id, patch });
    return null;
  },
});

const startDevicesCommand = 'exec "$HOME/.local/bin/disposabl-device" start-bg';
const deviceWorkerSetup = `#!/usr/bin/env bash\n${startDevicesCommand}\n`;
const sandboxKind = v.union(v.literal("workspace"), v.literal("devices"));
const endedDeviceStates = new Set(["archiving", "archived", "cancelled", "error"]);
type SandboxPair = Doc<"boatSandboxPairs">;

export const reservePair = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<SandboxPair> => {
    const existing = await ctx.db.query("boatSandboxPairs").withIndex("by_user", q => q.eq("userId", userId)).unique();
    if (existing) return existing;
    const id = await ctx.db.insert("boatSandboxPairs", {
      userId,
      workspace: { generation: 0 },
      devices: { generation: 0 },
    });
    return (await ctx.db.get("boatSandboxPairs", id))!;
  },
});

export const setPairSandbox = internalMutation({
  args: {
    id: v.id("boatSandboxPairs"), kind: sandboxKind, generation: v.number(),
    sandboxId: v.optional(v.string()), imageRelease: v.optional(v.string()),
  },
  handler: async (ctx, { id, kind, generation, sandboxId, imageRelease }): Promise<SandboxPair["workspace"]> => {
    const pair = await ctx.db.get("boatSandboxPairs", id);
    if (!pair) throw new Error("The Boat workspace pair no longer exists.");
    const current = pair[kind];
    if (current.generation !== generation || (sandboxId && current.sandboxId)) return current;
    const next = sandboxId
      ? { generation, sandboxId, ...(kind === "devices" && imageRelease ? { imageRelease } : {}) }
      : { generation: generation + 1 };
    await ctx.db.patch("boatSandboxPairs", id, { [kind]: next });
    return next;
  },
});

async function existingSandbox(id: string): Promise<Sandbox | null> {
  try {
    return await fetchSandbox(id);
  } catch (error) {
    if (error instanceof BoatRequestError && error.statusCode === 404) return null;
    throw error;
  }
}

export const reserveRunReadyCreate = internalMutation({
  args: { id: v.id("boatSandboxPairs"), generation: v.number(), imageRelease: v.string() },
  returns: v.object({
    generation: v.number(),
    sandboxId: v.optional(v.string()),
    imageRelease: v.optional(v.string()),
    imageIssuedAt: v.optional(v.number()),
  }),
  handler: async (ctx, { id, generation, imageRelease }): Promise<SandboxPair["devices"]> => {
    const pair = await ctx.db.get("boatSandboxPairs", id);
    if (!pair) throw new Error("The Boat workspace pair no longer exists.");
    const current = pair.devices;
    if (current.generation !== generation || current.sandboxId) return current;
    if (current.imageRelease === imageRelease && current.imageIssuedAt &&
        Date.now() - current.imageIssuedAt < 90_000) return current;
    const next = {
      generation: current.imageIssuedAt ? generation + 1 : generation,
      imageRelease,
      imageIssuedAt: Date.now(),
    };
    await ctx.db.patch("boatSandboxPairs", id, { devices: next });
    return next;
  },
});

async function probeRunReadyWorker(sandboxId: string, command: string): Promise<boolean | null> {
  try {
    const probe = await request<{ exitCode: number }>("POST", `${sandboxPath(sandboxId)}/commands`, {
      command, timeoutSeconds: 12,
    });
    return probe.exitCode === 0;
  } catch (error) {
    if (error instanceof BoatRequestError && [404, 409, 429, 502, 503, 504].includes(error.statusCode)) return null;
    throw error;
  }
}

function sandboxSummary(sandbox: Sandbox) {
  const { id, state, hydrated, snapshots, snapshotAvailable, setupStatus } = sandbox;
  return { id, state, hydrated, snapshots, snapshotAvailable, setupStatus };
}

async function provisionSandbox(
  ctx: ActionCtx,
  pair: SandboxPair,
  kind: typeof sandboxKind.type,
  release?: ReturnType<typeof parseRunReadyRelease>,
): Promise<Sandbox> {
  const isDevices = kind === "devices";
  const imageRelease = isDevices && release ? `${release.version}:${release.imageSha256}:${release.manifestSha256}` : undefined;
  const options = { type: isDevices ? "large" : "default", noEnv: true, ttlSeconds: 1800 };
  let slot: SandboxPair["devices"] = pair[kind];
  if (slot.sandboxId) {
    const current = await existingSandbox(slot.sandboxId);
    if (!isDevices && current?.state === "archived" && current.snapshotAvailable) {
      const { sandbox } = await request<{ sandbox: Sandbox }>("POST", `${sandboxPath(current.id)}/resume`, options);
      return sandbox;
    }
    if (current && isDevices) {
      if (current.snapshots === false && !endedDeviceStates.has(current.state) &&
          pair.devices.imageRelease === imageRelease &&
          (!release || !["done", "failed"].includes(current.setupStatus ?? "") ||
            await probeRunReadyWorker(current.id, workerLifecycleCommand) !== false)) return current;
      await discard(current.id);
    } else if (current && current.state !== "archived") {
      return current;
    }
    slot = await ctx.runMutation(internal.boat.deviceSnapshots.setPairSandbox, {
      id: pair._id, kind, generation: slot.generation,
    });
    if (slot.sandboxId) return fetchSandbox(slot.sandboxId);
  }

  let setupScript = deviceWorkerSetup;
  if (imageRelease && release) {
    slot = await ctx.runMutation(internal.boat.deviceSnapshots.reserveRunReadyCreate, {
      id: pair._id, generation: slot.generation, imageRelease,
    });
    if (slot.sandboxId) return fetchSandbox(slot.sandboxId);
    if (slot.imageRelease !== imageRelease || !slot.imageIssuedAt) {
      throw new Error("The Boat device image changed during provisioning. Retry.");
    }
    setupScript = await signedRunReadySetup(env.BOAT_RUN_READY_R2 ?? "", release, slot.imageIssuedAt);
  }
  // Send the name at creation. The component's post-create rename requires a separate scope.
  const { sandbox } = await request<{ sandbox: Sandbox }>("POST", "/sandboxes", {
    ...options,
    name: isDevices ? `${pair.userId}-devices` : pair.userId,
    ...(isDevices && release ? {} : { from: isDevices ? deviceSnapshot : buildSnapshot }),
    ...(isDevices ? { snapshots: false, setupScript } : {}),
  }, { "Idempotency-Key": `${pair._id}-${kind}-${slot.generation}` });
  if (isDevices && sandbox.snapshots !== false) {
    await discard(sandbox.id);
    throw new Error("Boat enabled snapshots on a device worker.");
  }
  const registered: SandboxPair["devices"] = await ctx.runMutation(internal.boat.deviceSnapshots.setPairSandbox, {
    id: pair._id, kind, generation: slot.generation, sandboxId: sandbox.id, imageRelease,
  });
  if (registered.sandboxId !== sandbox.id) {
    await discard(sandbox.id);
    if (registered.sandboxId) return fetchSandbox(registered.sandboxId);
    throw new Error("The Boat sandbox was replaced during provisioning. Retry.");
  }
  return sandbox;
}

export const startDevices = internalAction({
  args: { sandboxId: v.string(), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { sandboxId, attempt = 0 }) => {
    const sandbox = await existingSandbox(sandboxId);
    if (!sandbox || endedDeviceStates.has(sandbox.state)) return null;
    try {
      if (["ready", "idle", "running"].includes(sandbox.state)) {
        const result = await request<{ exitCode: number }>("POST", `${sandboxPath(sandboxId)}/commands`, {
          command: startDevicesCommand, timeoutSeconds: 15,
        });
        if (result.exitCode === 0) return null;
      }
    } catch (error) {
      if (!(error instanceof BoatRequestError) || ![409, 429, 502, 503, 504].includes(error.statusCode)) throw error;
    }
    if (attempt >= 23) throw new Error("The device sandbox did not start its launcher.");
    await ctx.scheduler.runAfter(5_000, internal.boat.deviceSnapshots.startDevices, { sandboxId, attempt: attempt + 1 });
    return null;
  },
});

export const provision = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const release = env.BOAT_RUN_READY_RELEASE
      ? parseRunReadyRelease(env.BOAT_RUN_READY_RELEASE, Number(env.BOAT_RUN_READY_TARGET_MS ?? runReadyReleaseTargetMs))
      : undefined;
    if (release) parseRunReadyStorage(env.BOAT_RUN_READY_R2 ?? "");
    const pair: SandboxPair = await ctx.runMutation(internal.boat.deviceSnapshots.reservePair, { userId });
    const [workspace, devices] = await Promise.allSettled([
      provisionSandbox(ctx, pair, "workspace"),
      provisionSandbox(ctx, pair, "devices", release),
    ]);
    if (workspace.status === "rejected") throw workspace.reason;
    if (devices.status === "rejected") throw devices.reason;
    if (!release) {
      await ctx.scheduler.runAfter(0, internal.boat.deviceSnapshots.startDevices, { sandboxId: devices.value.id });
      return { workspace: sandboxSummary(workspace.value), devices: sandboxSummary(devices.value) };
    }
    const device = devices.value;
    const devicesReady = ["ready", "idle", "running"].includes(device.state) && await probeRunReadyWorker(device.id, workerStatusCommand) === true;
    return { workspace: sandboxSummary(workspace.value), devices: sandboxSummary(device), devicesReady };
  },
});
