import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, internalAction, internalMutation, internalQuery } from "../_generated/server";
import { boat } from "../agent/actions/boat";

const deviceSnapshot = "disposabl-dev-environment-devices";
const buildSnapshot = "disposabl-dev-environment";
const buildLifetimeSeconds = 3 * 60 * 60;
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
  holdsCreatorLogins?: boolean;
  setupStatus?: string;
  setupError?: string;
  stop?: { status: string };
};
type SavedSnapshot = { status: string; sourceSandboxId: string; snapshotId?: string };

class BoatRequestError extends Error {
  constructor(readonly statusCode: number, readonly code?: string) {
    super(`Boat HTTP ${statusCode}${code ? ` (${code})` : ""}`);
  }
}

async function request<T>(method: string, path: string, body?: object, headers?: Record<string, string>): Promise<T> {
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
    signal: AbortSignal.timeout(35_000),
  });
  const result = await response.json() as T & { code?: string; error?: { code?: string }; ok?: boolean };
  if (!response.ok || result.ok === false) throw new BoatRequestError(response.status, result.code ?? result.error?.code);
  return result;
}

const sandboxPath = (id: string) => `/sandboxes/${encodeURIComponent(id)}`;
const savedPath = `/saved-snapshots/${deviceSnapshot}`;

export const refresh = internalMutation({
  args: { setupScript: v.string() },
  returns: v.id("boatDeviceSnapshotBuilds"),
  handler: async (ctx, { setupScript }) => {
    if (!setupScript.startsWith("#!/usr/bin/env bash\n") || new TextEncoder().encode(setupScript).length > 65_536) {
      throw new Error("Supply the packaged device setup script (up to 64 KiB).");
    }
    const active = await ctx.db.query("boatDeviceSnapshotBuilds")
      .withIndex("by_active", q => q.eq("active", true)).unique();
    if (active) return active._id;
    const id = await ctx.db.insert("boatDeviceSnapshotBuilds", {
      active: true, setupScript, status: "building", expiresAt: Date.now() + buildLifetimeSeconds * 1000,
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
  devicesReadyMs?: number;
  snapshotId?: string;
}> {
  if (!job.builderId && job.setupScript) {
    const { sandbox } = await request<{ sandbox: Sandbox }>("POST", "/sandboxes", {
      type: "large", name: `${deviceSnapshot}-builder`, noEnv: true,
      ttlSeconds: buildLifetimeSeconds, setupScript: job.setupScript,
    }, { "Idempotency-Key": `${job._id}-builder` });
    return { status: "building", builderId: sandbox.id };
  }
  if (!job.builderId) throw new Error("Snapshot builder ID is missing.");
  const builder = sandboxPath(job.builderId);
  switch (job.status) {
    case "building": {
      const sandbox = await fetchSandbox(job.builderId);
      if (sandbox.state === "error" || sandbox.setupStatus === "failed") {
        throw new Error(sandbox.setupError?.slice(0, 500) || "Boat device setup failed.");
      }
      if (sandbox.setupStatus !== "done" || !sandbox.hydrated) return { status: job.status };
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
      }, { "Idempotency-Key": `${job._id}-qualification` });
      return { status: "checking", testId: sandbox.id, qualificationStartedAt };
    }
    case "checking": {
      if (!job.testId) throw new Error("Device qualification sandbox ID is missing.");
      const sandbox = await fetchSandbox(job.testId);
      if (sandbox.state === "error" || sandbox.state === "archived") throw new Error("Device qualification VM stopped.");
      if (!["ready", "idle", "running"].includes(sandbox.state)) return { status: job.status };
      const { exitCode } = await request<{ exitCode: number }>("POST", `${sandboxPath(job.testId)}/commands`, {
        command: bootProbe, timeoutSeconds: 20,
      });
      if (exitCode !== 0) return { status: job.status };
      return { status: "saving", devicesReadyMs: job.qualificationStartedAt ? Date.now() - job.qualificationStartedAt : undefined };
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

export const provision = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }: { userId: Id<"users"> }) => {
    const ttlSeconds = 1800;
    const [workspace, devices] = await Promise.all([
      boat.create(ctx, { ownerId: userId, key: "exact-workspace", options: {
        name: userId, from: buildSnapshot, type: "default", noEnv: true, ttlSeconds,
      } }),
      boat.create(ctx, { ownerId: userId, key: "exact-devices", options: {
        name: `${userId}-devices`, from: deviceSnapshot, type: "large", noEnv: true, ttlSeconds,
        setupScript: "#!/usr/bin/env bash\nexec \"$HOME/.local/bin/disposabl-device\" start-bg\n",
      } }),
    ]);
    return { workspace, devices };
  },
});
