import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { env, internalAction, internalMutation, type ActionCtx, type MutationCtx } from "../_generated/server";
import { boat, getSandbox, sandboxRef } from "../agent/actions/boat";
import { turnArgs } from "../agent/validators";
import { findMessageTurn } from "../agent/workspaces";
import { BoatRequestError, request, sandboxPath } from "./deviceSnapshots";
import { parseRunReadyRelease, runReadyReleaseTargetMs, signedRunReadySetup } from "./runReadyRelease";
import { deviceCommand, deviceTransferPath } from "./deviceOperations";

type Turn = { userId: Doc<"boatAgentLeases">["userId"]; messageId: string };
type Worker = { id: string; state: string; snapshots?: boolean; setupStatus?: string; labels?: Record<string, string> };
const io = v.union(v.literal("android"), v.literal("iphone-duo"));
const state = internal.boat.agentPair;
const delay = 5_000;
const cleanupGrace = 120_000;
const deviceLeaseLabel = "disposabl-device-lease";
const transferValidator = v.object({ method: v.union(v.literal("PUT"), v.literal("GET")), url: v.string() });
const response = v.object({
  state: v.union(v.literal("starting"), v.literal("ready"), v.literal("command")),
  artifact: v.optional(v.string()), transfer: v.optional(transferValidator),
  exitCode: v.optional(v.number()), stdout: v.optional(v.string()), stderr: v.optional(v.string()),
});

function find(ctx: MutationCtx, ref: Turn) {
  return ctx.db.query("boatAgentLeases")
    .withIndex("by_turn", index => index.eq("userId", ref.userId).eq("messageId", ref.messageId)).unique();
}

export const register = internalMutation({
  args: turnArgs,
  returns: v.boolean(),
  handler: async (ctx, ref) => {
    const existing = await find(ctx, ref);
    if (existing) return existing.closedAt === undefined;
    const turn = (await findMessageTurn(ctx, ref))?.turn;
    if (!turn?.pairedBoat || turn.cancelled || turn.deadline <= Date.now()) return false;
    await ctx.db.insert("boatAgentLeases", ref);
    await ctx.scheduler.runAt(turn.deadline, internal.boat.agentPair.watchDeadline, ref);
    return true;
  },
});

export const claimDevice = internalMutation({
  args: turnArgs,
  returns: v.union(v.object({ id: v.id("boatAgentLeases"), issuedAt: v.number(), deviceId: v.optional(v.string()) }), v.null()),
  handler: async (ctx, ref) => {
    const lease = await find(ctx, ref);
    const turn = (await findMessageTurn(ctx, ref))?.turn;
    const now = Date.now();
    if (!lease || lease.closedAt !== undefined || !turn?.pairedBoat || turn.cancelled || turn.deadline <= now) return null;
    const issuedAt = lease.deviceIssuedAt ?? now;
    if (!lease.deviceIssuedAt) await ctx.db.patch("boatAgentLeases", lease._id, { deviceIssuedAt: issuedAt });
    return { id: lease._id, issuedAt, deviceId: lease.deviceId };
  },
});

export const attachDevice = internalMutation({
  args: { ...turnArgs, deviceId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { deviceId, ...ref }) => {
    const lease = await find(ctx, ref);
    if (!lease || (lease.deviceId && lease.deviceId !== deviceId)) return false;
    if (!lease.deviceId) await ctx.db.patch("boatAgentLeases", lease._id, { deviceId });
    if (lease.closedAt !== undefined) {
      await ctx.scheduler.runAfter(0, internal.boat.agentPair.stopDevice, { deviceId, attempt: 0 });
      return false;
    }
    return true;
  },
});

export const beginClose = internalMutation({
  args: turnArgs,
  returns: v.union(v.object({
    id: v.id("boatAgentLeases"), deviceId: v.optional(v.string()),
    deviceIssuedAt: v.optional(v.number()), closedAt: v.number(),
  }), v.null()),
  handler: async (ctx, ref) => {
    const lease = await find(ctx, ref);
    if (!lease) return null;
    const closedAt = lease.closedAt ?? Date.now();
    if (lease.closedAt === undefined) await ctx.db.patch("boatAgentLeases", lease._id, { closedAt });
    return { id: lease._id, deviceId: lease.deviceId, deviceIssuedAt: lease.deviceIssuedAt, closedAt };
  },
});

export const clear = internalMutation({
  args: turnArgs,
  returns: v.null(),
  handler: async (ctx, ref) => {
    const lease = await find(ctx, ref);
    if (lease?.closedAt !== undefined) await ctx.db.delete("boatAgentLeases", lease._id);
    return null;
  },
});

async function stopWorker(id: string) {
  try {
    const { sandbox } = await request<{ sandbox: Worker }>("GET", sandboxPath(id));
    // A no-snapshot worker vanishes after stopping. An archived worker is already off.
    if (sandbox.state === "archived" || sandbox.state === "cancelled") return true;
    if (sandbox.state !== "archiving") await request("POST", `${sandboxPath(id)}/stop`, {});
    return false;
  } catch (error) {
    if (error instanceof BoatRequestError && error.statusCode === 404) return true;
    throw error;
  }
}

export const stopDevice = internalAction({
  args: { deviceId: v.string(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { deviceId, attempt }) => {
    if (await stopWorker(deviceId).catch(() => false)) return null;
    if (attempt < 60) await ctx.scheduler.runAfter(delay, internal.boat.agentPair.stopDevice, { deviceId, attempt: attempt + 1 });
    else console.error("Boat device stop needs attention", { deviceId });
    return null;
  },
});

export const watchDeadline = internalAction({
  args: turnArgs,
  returns: v.null(),
  handler: async (ctx, ref) => {
    const turn = await ctx.runQuery(internal.agent.internal.getTurn, ref);
    if (turn && !turn.cancelled && turn.deadline > Date.now()) {
      await ctx.scheduler.runAt(turn.deadline, internal.boat.agentPair.watchDeadline, ref);
    } else {
      await ctx.scheduler.runAfter(0, internal.boat.agentPair.close, { ...ref, attempt: 0 });
    }
    return null;
  },
});

export const close = internalAction({
  args: { ...turnArgs, attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { attempt, ...ref }) => {
    const lease = await ctx.runMutation(state.beginClose, ref);
    if (!lease) return null;
    const workspace = sandboxRef(ref.userId, `workspace-turn-${ref.messageId}`);
    const stopWorkspace = async () => {
      const record = await getSandbox(ctx, workspace);
      if (!record) return true;
      if (!record.sandboxId) return false;
      // The key belongs exclusively to this turn, so cleanup cannot hit a newer session.
      if (await stopWorker(record.sandboxId)) {
        await boat.destroy(ctx, workspace);
        return true;
      }
      return false;
    };
    const stopDevices = async () => {
      if (lease.deviceId) return stopWorker(lease.deviceId);
      if (!lease.deviceIssuedAt) return true;
      // A POST can succeed even if the response is lost. Find this turn's VM by its
      // exact label without reissuing the create request.
      const filter = encodeURIComponent(`${deviceLeaseLabel}=${lease.id}`);
      const { sandboxes } = await request<{ sandboxes: Worker[] }>("GET", `/sandboxes?label=${filter}`);
      const candidates = sandboxes.filter(worker => worker.labels?.[deviceLeaseLabel] === lease.id);
      const stopped = await Promise.all(candidates.map(worker => stopWorker(worker.id)));
      return stopped.every(Boolean);
    };
    const [workspaceOff, devicesOff] = await Promise.all([
      stopWorkspace().catch(() => false),
      stopDevices().catch(() => false),
    ]);
    if (workspaceOff && devicesOff && Date.now() - lease.closedAt >= cleanupGrace) {
      await ctx.runMutation(state.clear, ref);
    } else if (attempt < 60) {
      await ctx.scheduler.runAfter(delay, internal.boat.agentPair.close, { ...ref, attempt: attempt + 1 });
    } else console.error("Boat turn stop needs attention", { messageId: ref.messageId });
    return null;
  },
});

async function ensureDevice(ctx: ActionCtx, ref: Turn): Promise<Worker | null> {
  const lease = await ctx.runMutation(state.claimDevice, ref);
  if (!lease) return null;
  if (lease.deviceId) return (await request<{ sandbox: Worker }>("GET", sandboxPath(lease.deviceId))).sandbox;
  const release = parseRunReadyRelease(env.BOAT_RUN_READY_RELEASE ?? "", Number(env.BOAT_RUN_READY_TARGET_MS ?? runReadyReleaseTargetMs));
  const setupScript = await signedRunReadySetup(env.BOAT_RUN_READY_R2 ?? "", release, lease.issuedAt);
  try {
    const { sandbox } = await request<{ sandbox: Worker }>("POST", "/sandboxes", {
      type: "large", name: `${ref.userId}-devices`, noEnv: true, snapshots: false, ttlSeconds: 1800, setupScript,
      labels: { [deviceLeaseLabel]: lease.id },
    }, { "Idempotency-Key": `device-turn-${lease.id}` });
    if (sandbox.snapshots !== false) {
      await ctx.scheduler.runAfter(0, internal.boat.agentPair.stopDevice, { deviceId: sandbox.id, attempt: 0 });
      throw new Error("Boat activated snapshots on a device sandbox.");
    }
    if (await ctx.runMutation(state.attachDevice, { ...ref, deviceId: sandbox.id })) return sandbox;
    await ctx.scheduler.runAfter(0, internal.boat.agentPair.stopDevice, { deviceId: sandbox.id, attempt: 0 });
    return null;
  } catch (error) {
    if (error instanceof BoatRequestError && error.statusCode === 409 && error.code === "idempotency_in_progress") return null;
    throw error;
  }
}

async function grant(id: string, mode: "upload" | "download", path: string) {
  const result = await request<{ url: string; method?: string }>(
    "POST", `${sandboxPath(id)}/files/${mode}-url`, { path, ttlSeconds: 120 },
  );
  const parsed = new URL(result.url);
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".boat.dev") ||
      parsed.username || parsed.password || parsed.port || parsed.hash) {
    throw new Error("Boat returned an unexpected artifact host.");
  }
  return { method: mode === "upload" ? "PUT" as const : "GET" as const, url: result.url };
}

export const relay = internalAction({
  args: {
    ...turnArgs, action: v.union(v.literal("status"), v.literal("upload"), v.literal("command")),
    platform: v.optional(io), args: v.optional(v.array(v.string())), extension: v.optional(v.string()),
  },
  returns: response,
  handler: async (ctx, { action, platform, args, extension, ...ref }): Promise<typeof response.type> => {
    const worker = await ensureDevice(ctx, ref);
    if (!worker || !["ready", "idle", "running"].includes(worker.state) || worker.setupStatus !== "done") {
      if (worker?.setupStatus === "failed" || worker?.state === "error") throw new Error("The device sandbox failed to start.");
      return { state: "starting" };
    }
    if (action === "status") {
      const result = await request<{ exitCode: number }>("POST", `${sandboxPath(worker.id)}/commands`, {
        command: "bash /var/tmp/disposabl-run-ready-setup/worker.sh status", timeoutSeconds: 12,
      });
      return { state: result.exitCode === 0 ? "ready" : "starting" };
    }
    if (action === "upload") {
      if (!extension || !["apk", "tar.gz", "ipa"].includes(extension)) throw new Error("Unsupported app artifact.");
      const artifact = `${crypto.randomUUID()}.${extension}`;
      return { state: "ready", artifact, transfer: await grant(worker.id, "upload", deviceTransferPath(artifact)) };
    }
    if (!platform || !args) throw new Error("Missing device command.");
    const operation = deviceCommand(platform, args, crypto.randomUUID());
    const result = await request<{ exitCode: number; stdout?: string; stderr?: string }>(
      "POST", `${sandboxPath(worker.id)}/commands`, { command: operation.command, timeoutSeconds: 55 }, undefined, 65_000,
    );
    return { state: "command", exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr,
      ...(operation.output && result.exitCode === 0 ? { transfer: await grant(worker.id, "download", operation.output) } : {}) };
  },
});
