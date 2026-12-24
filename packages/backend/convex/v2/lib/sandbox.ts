"use node";
import { v, ConvexError } from "convex/values";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { internalAction, type ActionCtx } from "../../_generated/server";
import { boat, ensureBoat, execBoat, stopBoat, isBoatMissingError } from "./boat";
import { getCubicle, ensureCubicle, execCubicle, stopCubicle } from "./cubicle";
import {
  BROKEN_SANDBOX_STATES,
  READY_SANDBOX_STATES,
  getSandboxProvider,
  sandboxRefFor,
  redactSecrets,
  trimOutput,
} from "./sandboxCommon";
import { checkCredits } from "./budget";
import type { BashToolInput } from "../tools/bash";

export type ShellOptions = {
  ctx: ActionCtx;
  userId: Id<"users">;
  login: () => Promise<Record<string, string>>;
  isHalted: () => Promise<boolean>;
};

export function createShell({ ctx, userId, login, isHalted }: ShellOptions) {
  const ref = sandboxRefFor(userId);
  const provider = getSandboxProvider();
  const touch = () => ctx.runMutation(internal.v2.billing.touch, { userId, provider });
  async function prepare() {
    const lease = await ctx.runQuery(internal.v2.billing.lease, { userId });
    if (lease && (lease.stopping || lease.provider !== provider))
      throw new ConvexError("Sandbox is changing. Please retry shortly.");
    const box = provider === "cubicle" ? await ensureCubicle(ref, isHalted) : null;
    if (!box) {
      const boat = await ensureBoat(ctx, ref, isHalted);
      if (!boat.ready) throw new ConvexError("Sandbox startup cancelled.");
      await boat.peachReady;
    }
    await touch();
    if (await isHalted()) throw new ConvexError("Sandbox startup cancelled.");
    return { box, env: await login() };
  }
  let session: ReturnType<typeof prepare> | undefined;
  return async (input: BashToolInput, signal: AbortSignal) => {
    const guard = async () => {
      signal.throwIfAborted();
      if (await isHalted()) throw new ConvexError("Stopped before command started.");
      await checkCredits(ctx, userId);
    };
    await guard();
    const { box, env } = await (session ??= prepare());
    await guard();
    await touch();
    signal.throwIfAborted();
    const result = box
      ? await execCubicle(box, { ...input, env, signal })
      : await execBoat(ctx, ref, { ...input, env });
    const clean = (text: string) => trimOutput(redactSecrets(text, env));
    return {
      provider,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stdout: clean(result.stdout),
      stderr: clean(result.stderr),
    };
  };
}

// A failed read or transitional state says nothing about elapsed compute.
async function isRunning(
  ctx: ActionCtx,
  ref: ReturnType<typeof sandboxRefFor>,
  provider: "boat" | "cubicle",
) {
  if (provider === "cubicle") {
    const box = await getCubicle(ref);
    if (!box || box.state === "paused" || box.state === "failed") return false;
    return box.state === "running" ? true : null;
  }
  try {
    const { state } = await boat.refresh(ctx, ref);
    if (READY_SANDBOX_STATES.has(state)) return true;
    if (state === "archived" || BROKEN_SANDBOX_STATES.has(state)) return false;
    return null;
  } catch (error) {
    if (isBoatMissingError(error)) return false;
    throw error;
  }
}

export const tick = internalAction({
  args: { userId: v.id("users"), through: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const { userId, through } = args;
    const lease = await ctx.runQuery(internal.v2.billing.lease, { userId });
    if (!lease || lease.through !== through || lease.stopping) return;
    const ref = sandboxRefFor(userId);
    const running = await isRunning(ctx, ref, lease.provider).catch(() => null);
    const balance = running
      ? await ctx.runAction(internal.stores.checkCredits, { userId }).catch(() => null)
      : null;
    if (running === null || (running && !balance)) {
      await ctx.scheduler.runAfter(60_000, internal.v2.lib.sandbox.tick, args);
      return;
    }
    await ctx.runMutation(internal.v2.billing.checkpoint, {
      ...args,
      running,
      balance: !balance ? 0 : balance.enabled ? (balance.allowed ? balance.balance : 0) : undefined,
    });
  },
});

export const stop = internalAction({
  args: {
    userId: v.id("users"),
    provider: v.union(v.literal("boat"), v.literal("cubicle")),
    through: v.number(),
  },
  handler: async (ctx, args): Promise<void> => {
    const { userId, through, provider } = args;
    const lease = await ctx.runQuery(internal.v2.billing.lease, { userId });
    if (!lease?.stopping || lease.through !== through || lease.provider !== provider) return;
    const ref = sandboxRefFor(userId);
    try {
      if (provider === "cubicle") await stopCubicle(ref);
      else
        await stopBoat(ctx, ref).catch((error) => {
          if (!isBoatMissingError(error)) throw error;
        });
      await ctx.runMutation(internal.v2.billing.stopped, { userId, through });
    } catch {
      await ctx.scheduler.runAfter(60_000, internal.v2.lib.sandbox.stop, args);
    }
  },
});
