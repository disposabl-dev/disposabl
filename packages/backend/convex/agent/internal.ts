import { createThread, getThreadMetadata, listUIMessages, saveMessage, syncStreams } from "@convex-dev/agent";
import { internalAction, internalMutation, internalQuery } from "@disposabl-kit/server";
import { readBillingStatus } from "@disposabl-kit/server/billing/index.ts";
import { platform } from "@disposabl-kit/server/platforms.ts";
import { usageCredits } from "../../../disposabl-kit/server/billing/policy";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, internalMutation as mutation, internalQuery as query, type QueryCtx } from "../_generated/server";
import { ownedApp, requireOwnedApp } from "../apps/internal";
import type { appRef } from "../apps/validators";
import { findConnection } from "../connections/internal";
import { convexAccount, githubAccount } from "../connections/validators";
import { abortArgs, abortResult, activeTurn, boatPrompt, messagesArgs, messagesResult, providerWait, sandboxPhase, sendArgs, sendResult, turnArgs } from "./validators";
import { findAppTurn, findMessageTurn, findThreadTurn, findWorkspace, saveTurn } from "./workspaces";

const identity = { userId: v.id("users") };
const turnLifetime = 30 * 60_000;
const sandboxSessionLifetime = 30 * 24 * 60 * 60_000;
const textId = "assistant";
const defaultMessagePagination = { numItems: 5, cursor: null };

async function conversation(ctx: QueryCtx, userId: Id<"users">, ref: Infer<typeof appRef>, suppliedThread?: string) {
  const app = ref.appSlug !== undefined || ref.appId !== undefined ? await requireOwnedApp(ctx, userId, ref) : null;
  if (suppliedThread) {
    const thread = await getThreadMetadata(ctx, components.agent, { threadId: suppliedThread }).catch(() => null);
    if (thread?.userId !== userId || (app && app.agentThreadId !== suppliedThread)) {
      throw new ConvexError("Conversation not found.");
    }
  }
  return { app, threadId: suppliedThread ?? app?.agentThreadId };
}

export const sendMessage = internalAction({
  platforms: true,
  description: "Send a message to the coding agent.",
  args: { ...identity, ...sendArgs },
  returns: sendResult,
  handler: async (ctx, args): Promise<Infer<typeof sendResult>> => {
    if (platform.payments) {
      const status = await readBillingStatus(ctx, args.userId);
      if (status.decision !== "ready") {
        if (status.checkoutPending) throw new ConvexError("BILLING_PENDING");
        if (status.decision === "subscribe") throw new ConvexError("BILLING_SUBSCRIBE");
        if (status.decision === "topup") throw new ConvexError("BILLING_TOPUP");
        throw new ConvexError("BILLING_UNAVAILABLE");
      }
    }
    return ctx.runMutation(internal.agent.internal.queueMessage, args);
  },
});

export const queueMessage = mutation({
  args: { ...identity, ...sendArgs },
  returns: sendResult,
  handler: async (ctx, { userId, threadId: suppliedThread, prompt, model, useSkills, ...ref }) => {
    const text = prompt.trim();
    if (!text || text.length > 32_000) throw new ConvexError("Message must be 1–32,000 characters.");
    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Account not found.");
    const resolvedModel = model ?? "codex";

    const target = await conversation(ctx, userId, ref, suppliedThread);
    const stored = target.threadId ? await findThreadTurn(ctx, userId, target.threadId)
      : target.app ? await findAppTurn(ctx, userId, target.app.slug) : null;
    if (stored) {
      const { turn } = stored;
      if (turn.cancelled) throw new ConvexError("AGENT_BUSY");
      const now = Date.now();
      const { messageId } = await saveMessage(ctx, components.agent, { threadId: turn.threadId, userId, prompt: text });
      const pendingSteers = [...(turn.pendingSteers ?? []), text];
      await saveTurn(ctx, userId, stored, { ...turn, pendingSteers, finishedAt: undefined, deadline: now + turnLifetime });
      const linkedApp = target.app ?? await ctx.db.query("apps")
        .withIndex("by_agentThreadId", q => q.eq("agentThreadId", turn.threadId)).first();
      if (linkedApp?.userId === userId) await ctx.db.patch("apps", linkedApp._id, { lastPromptAt: now });
      await ctx.scheduler.runAfter(0, internal.agent.actions.run.steerTurn, { userId, messageId: turn.messageId });
      return { threadId: turn.threadId, messageId, assistantMessageId: turn.assistantMessageId };
    }

    const pairedBoat = Boolean(env.BOAT_RUN_READY_RELEASE && env.BOAT_RUN_READY_R2);
    if (pairedBoat && env.BOAT_RUN_READY_SUBQ_ONLY === "true" && resolvedModel !== "subq-savant-1.4") {
      throw new ConvexError("The on-demand Boat session currently supports SubQ Savant. Choose SubQ Savant to continue.");
    }
    const threadId = target.threadId ?? await createThread(ctx, components.agent, { userId, title: target.app?.name });
    if (target.app && !target.app.agentThreadId) await ctx.db.patch("apps", target.app._id, { agentThreadId: threadId });
    const app = target.app ?? await ctx.db.query("apps")
      .withIndex("by_agentThreadId", q => q.eq("agentThreadId", threadId)).first();

    const { messageId, message } = await saveMessage(ctx, components.agent, { threadId, userId, prompt: text });
    const { messageId: assistantMessageId, message: assistant } = await saveMessage(ctx, components.agent, {
      threadId, userId, promptMessageId: messageId, message: { role: "assistant", content: "" },
      metadata: { status: "pending" },
    });
    const streamId = await ctx.runMutation(components.agent.streams.create, {
      threadId, userId, order: message.order, stepOrder: assistant.stepOrder,
      agentName: resolvedModel === "subq-savant-1.4" ? "SubQ Savant" : "Codex",
      provider: resolvedModel === "subq-savant-1.4" ? "subq" : "openai",
      format: "UIMessageChunk",
    });
    await ctx.runMutation(components.agent.streams.addDelta, {
      streamId, start: 0, end: 2, parts: [{ type: "start", messageId: `stream:${streamId}` }, { type: "text-start", id: textId }],
    });
    const startedAt = Date.now();
    const turn = { threadId, appSlug: app?.userId === userId ? app.slug : undefined, model: resolvedModel, useSkills, messageId, assistantMessageId, streamId,
      startedAt, metered: platform.payments || undefined, parts: 2, size: 0, deadline: startedAt + turnLifetime, ...(pairedBoat ? { pairedBoat } : {}) };
    const workspace = await findWorkspace(ctx, userId, threadId);
    const label = app?.name ?? workspace?.label ?? text.replace(/\s+/g, " ").slice(0, 80);
    if (workspace) await ctx.db.patch("agentWorkspaces", workspace._id, { activeTurn: turn, label });
    else await ctx.db.insert("agentWorkspaces", { userId, threadId, label, activeTurn: turn });
    await ctx.db.insert("turnTimings", { threadId, assistantMessageId, startedAt });
    if (app?.userId === userId) await ctx.db.patch("apps", app._id, { lastPromptAt: startedAt });
    const run = internal.agent.actions.run.processTurn;
    await ctx.scheduler.runAfter(0, run, { userId, messageId });
    await ctx.scheduler.runAfter(turnLifetime, internal.agent.actions.run.expire, { userId, messageId });
    return { threadId, messageId, assistantMessageId };
  },
});

export const getMessages = internalQuery({
  platforms: true,
  description: "Read conversation messages and stream deltas by app slug or thread ID.",
  args: { ...identity, ...messagesArgs },
  returns: messagesResult,
  handler: async (ctx, { userId, threadId: suppliedThread, paginationOpts = defaultMessagePagination, streamArgs, includeWorkspace, ...ref }) => {
    const { app, threadId } = await conversation(ctx, userId, ref, suppliedThread);
    if (!threadId) return { page: [], isDone: true, continueCursor: "" };
    const turn = includeWorkspace ? (await findThreadTurn(ctx, userId, threadId))?.turn : undefined;
    const linked = app ?? (includeWorkspace ? await ctx.db.query("apps")
      .withIndex("by_agentThreadId", q => q.eq("agentThreadId", threadId)).first() : null);
    const timings = includeWorkspace
      ? (await ctx.db.query("turnTimings").withIndex("by_threadId", q => q.eq("threadId", threadId)).collect())
        .map(({ assistantMessageId, startedAt, finishedAt }) => ({ assistantMessageId, startedAt, finishedAt }))
      : undefined;
    const workspace = includeWorkspace ? {
      appSlug: linked?.userId === userId ? linked.slug : undefined,
      active: turn && {
        messageId: turn.messageId,
        assistantMessageId: turn.assistantMessageId,
        startedAt: turn.startedAt,
        activity: turn.activity,
        phase: turn.cancelled ? "stopping" as const : turn.prompt ? "working" as const : turn.sandboxPhase === "restoring" ? "restoring" as const
          : turn.waitingForConnection?.provider ?? turn.sandboxPhase ?? "starting" as const,
      },
      timings,
    } : undefined;
    return {
      ...await listUIMessages(ctx, components.agent, { threadId, paginationOpts }),
      streams: await syncStreams(ctx, components.agent, { threadId, streamArgs: streamArgs ?? (turn && {
        kind: "deltas", cursors: [{ streamId: turn.streamId, cursor: 0 }],
      }) }),
      workspace,
    };
  },
});

export const abortMessage = internalMutation({
  platforms: true,
  description: "Stop the active coding agent turn.",
  args: { ...identity, ...abortArgs },
  returns: abortResult,
  handler: async (ctx, { userId, threadId: suppliedThread, messageId, ...ref }) => {
    const { threadId } = await conversation(ctx, userId, ref, suppliedThread);
    const stored = await findMessageTurn(ctx, { userId, messageId });
    if (!stored || stored.turn.threadId !== threadId) return { accepted: false };
    await saveTurn(ctx, userId, stored, { ...stored.turn, cancelled: true, tokenHash: undefined });
    if (stored.turn.pairedBoat) {
      await ctx.scheduler.runAfter(0, internal.boat.agentPair.close, { userId, messageId, attempt: 0 });
    }
    return { accepted: true };
  },
});

export const getTurn = query({
  args: turnArgs,
  returns: v.union(activeTurn.extend({ sandboxKey: v.optional(v.string()) }), v.null()),
  handler: async (ctx, ref) => {
    const stored = await findMessageTurn(ctx, ref);
    if (!stored) return null;
    return {
      ...stored.turn,
      sandboxKey: stored.turn.pairedBoat ? `workspace-turn-${stored.turn.messageId}`
        : stored.workspaceId ? `workspace-${stored.turn.threadId}` : undefined,
    };
  },
});

export const takePendingSteers = mutation({
  args: turnArgs,
  returns: v.array(v.string()),
  handler: async (ctx, ref) => {
    const stored = await findMessageTurn(ctx, ref);
    if (!stored || stored.turn.cancelled || !stored.turn.pendingSteers?.length) return [];
    const steers = stored.turn.pendingSteers;
    await saveTurn(ctx, ref.userId, stored, { ...stored.turn, pendingSteers: undefined });
    return steers;
  },
});

export const setPrompt = mutation({
  args: { ...turnArgs, prompt: boatPrompt },
  returns: v.null(),
  handler: async (ctx, { prompt, ...ref }) => {
    const stored = await findMessageTurn(ctx, ref);
    if (stored && !stored.turn.cancelled) {
      await saveTurn(ctx, ref.userId, stored, {
        ...stored.turn, prompt, finishedAt: undefined, waitingForConnection: undefined,
      });
    }
    return null;
  },
});

export const markWorkStarted = mutation({
  args: turnArgs,
  returns: v.boolean(),
  handler: async (ctx, ref) => {
    const stored = await findMessageTurn(ctx, ref);
    if (!stored || stored.turn.cancelled || stored.turn.deadline <= Date.now()) return false;
    if (stored.turn.metered && stored.turn.workStartedAt === undefined) {
      await saveTurn(ctx, ref.userId, stored, { ...stored.turn, workStartedAt: Date.now() });
    }
    return true;
  },
});

export const setSandboxPhase = mutation({
  args: { ...turnArgs, phase: sandboxPhase },
  returns: v.null(),
  handler: async (ctx, { phase, ...ref }) => {
    const stored = await findMessageTurn(ctx, ref);
    if (stored && !stored.turn.cancelled) {
      await saveTurn(ctx, ref.userId, stored, { ...stored.turn, sandboxPhase: phase, waitingForConnection: undefined });
    }
    return null;
  },
});

export const getConversation = query({
  args: turnArgs,
  returns: v.union(v.null(), v.object({ repository: v.optional(v.string()), prompt: v.string(),
    history: v.array(v.object({ role: v.string(), text: v.string() })) })),
  handler: async (ctx, args) => {
    const turn = (await findMessageTurn(ctx, args))?.turn;
    if (!turn) return null;
    const { userId } = args;
    const app = turn.appSlug && await ownedApp(ctx, userId, { appSlug: turn.appSlug });
    const { page } = await listUIMessages(ctx, components.agent, {
      threadId: turn.threadId, paginationOpts: { numItems: 9, cursor: null },
    });
    const prompt = page.find(entry => entry.id === turn.messageId && entry.role === "user");
    if (!prompt) throw new Error("The current conversation prompt is unavailable.");
    return {
      repository: app ? app.githubOwner + "/" + app.githubRepoName : undefined,
      prompt: prompt.text,
      history: page.filter(entry => entry.order < prompt.order)
        .sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder)
        .map(entry => ({ role: entry.role, text: entry.text.slice(-3_000) })),
    };
  },
});

export const authorize = mutation({
  args: { ...turnArgs, tokenHash: v.string() },
  returns: v.union(v.null(), v.number()),
  handler: async (ctx, { tokenHash, ...ref }) => {
    const stored = await findMessageTurn(ctx, ref);
    const now = Date.now();
    if (!stored || stored.turn.cancelled || stored.turn.deadline <= now) return null;
    const expiresAt = now + sandboxSessionLifetime;
    const session = { tokenHash, expiresAt, messageId: ref.messageId };
    if (stored.workspaceId) await ctx.db.patch("agentWorkspaces", stored.workspaceId, { sandboxSession: session });
    else await ctx.db.patch("users", ref.userId, { agentTurn: { ...stored.turn, tokenHash: undefined }, sandboxSession: session });
    return expiresAt;
  },
});

export const update = mutation({
  args: { ...turnArgs, prompt: v.optional(boatPrompt), cursor: v.optional(v.string()),
    waitingForConnection: v.optional(providerWait), text: v.optional(v.string()), activity: v.optional(v.string()),
    finishedAt: v.optional(v.number()), delay: v.number(), finish: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { prompt, cursor, waitingForConnection, text, activity, finishedAt, delay, finish, ...ref }) => {
    const stored = await findMessageTurn(ctx, ref);
    if (!stored) return null;
    const current = stored.turn;
    const turn = { ...current };
    if (cursor) turn.cursor = cursor;
    if (waitingForConnection) turn.waitingForConnection = waitingForConnection;
    if (prompt) {
      turn.prompt = prompt;
      delete turn.waitingForConnection;
    }
    if (activity !== undefined) turn.activity = activity || undefined;
    if (finishedAt) turn.finishedAt = finishedAt;
    let delta = (text ?? "").slice(0, Math.max(0, 128_000 - turn.size));
    if (finish && !turn.size && !delta) delta = "The coding agent finished without a text response.";
    const parts = [];
    if (delta) parts.push({ type: "text-delta", id: textId, delta: (turn.size ? "\n\n" : "") + delta });
    if (finish) parts.push({ type: "text-end", id: textId }, { type: "finish" });
    if (parts.length) {
      const end = turn.parts + parts.length;
      await ctx.runMutation(components.agent.streams.addDelta, { streamId: turn.streamId, start: turn.parts, end, parts });
      turn.parts = end;
      turn.size += delta.length;
    }
    if (finish) {
      await ctx.runMutation(components.agent.messages.finalizeMessage, {
        messageId: turn.assistantMessageId, result: { status: "success" },
      });
      await ctx.runMutation(components.agent.streams.finish, { streamId: turn.streamId });
      const timing = await ctx.db.query("turnTimings")
        .withIndex("by_assistantMessageId", q => q.eq("assistantMessageId", turn.assistantMessageId)).first();
      const endedAt = Math.min(turn.finishedAt ?? Date.now(), turn.deadline);
      if (timing && !timing.finishedAt) await ctx.db.patch("turnTimings", timing._id, { finishedAt: endedAt });
      const amount = turn.workStartedAt === undefined ? 0 : usageCredits(turn.workStartedAt, endedAt);
      if (turn.metered && amount > 0) {
        await ctx.scheduler.runAfter(0, internal.billing.index.settleAgentUsage, {
          userId: ref.userId, amount, endedAt, operationId: turn.messageId, attempt: 0,
        });
      }
      await saveTurn(ctx, ref.userId, stored);
      if (turn.pairedBoat) {
        await ctx.scheduler.runAfter(0, internal.boat.agentPair.close, { ...ref, attempt: 0 });
      }
    } else {
      if (waitingForConnection || parts.length || turn.prompt !== current.prompt || turn.cursor !== current.cursor || turn.finishedAt !== current.finishedAt || turn.activity !== current.activity) {
        await saveTurn(ctx, ref.userId, stored, turn);
      }
      await ctx.runMutation(components.agent.streams.heartbeat, { streamId: turn.streamId });
      await ctx.scheduler.runAfter(delay, internal.agent.actions.run.processTurn, ref);
    }
    return null;
  },
});

export const getSandboxSession = query({
  args: { tokenHash: v.string(), now: v.number() },
  returns: v.union(v.null(), v.object({
    ...identity,
    turn: v.optional(v.object({ messageId: v.string(), appSlug: v.optional(v.string()), threadId: v.string() })),
  })),
  handler: async (ctx, { tokenHash, now }) => {
    const workspace = await ctx.db.query("agentWorkspaces")
      .withIndex("by_sandboxSession_tokenHash", q => q.eq("sandboxSession.tokenHash", tokenHash)).unique();
    if (workspace?.sandboxSession) {
      if (workspace.sandboxSession.expiresAt <= now) return null;
      const active = workspace.activeTurn;
      const turn = active && !active.cancelled && active.deadline > now && active.messageId === workspace.sandboxSession.messageId
        ? { messageId: active.messageId, appSlug: active.appSlug, threadId: workspace.threadId } : undefined;
      return { userId: workspace.userId, turn };
    }
    const user = await ctx.db.query("users")
      .withIndex("by_sandboxSession_tokenHash", q => q.eq("sandboxSession.tokenHash", tokenHash)).unique();
    if (user && (!user.sandboxSession || user.sandboxSession.expiresAt <= now)) return null;
    // A turn already running during deployment can finish with its existing credential.
    const owner = user ?? await ctx.db.query("users")
      .withIndex("by_agentTurn_tokenHash", q => q.eq("agentTurn.tokenHash", tokenHash)).unique();
    if (!owner) return null;
    const active = owner.agentTurn;
    const turn = active && !active.cancelled && active.deadline > now &&
      (!user || user.sandboxSession?.messageId === active.messageId)
      ? { messageId: active.messageId, appSlug: active.appSlug, threadId: active.threadId } : undefined;
    if (!user && !turn) return null;
    return { userId: owner._id, turn };
  },
});

export const linkApp = mutation({
  args: { ...identity, appSlug: v.string(), threadId: v.string() },
  handler: async (ctx, { userId, appSlug, threadId }) => {
    const app = await ownedApp(ctx, userId, { appSlug });
    if (!app) return;
    if (app.agentThreadId && app.agentThreadId !== threadId) return;
    const stored = await findThreadTurn(ctx, userId, threadId);
    const startedAt = stored?.turn.startedAt;
    const patch: { agentThreadId?: string; lastPromptAt?: number } = {};
    if (!app.agentThreadId) patch.agentThreadId = threadId;
    if (startedAt && (!app.lastPromptAt || startedAt > app.lastPromptAt)) patch.lastPromptAt = startedAt;
    if (Object.keys(patch).length) await ctx.db.patch("apps", app._id, patch);
    if (stored?.workspaceId) await ctx.db.patch("agentWorkspaces", stored.workspaceId, { label: app.name });
  },
});

export const claimApp = mutation({
  args: { ...turnArgs, appSlug: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { appSlug, ...ref }) => {
    const stored = await findMessageTurn(ctx, ref);
    if (!stored || stored.turn.cancelled || stored.turn.deadline <= Date.now()) return false;
    const { turn } = stored;
    if (turn.appSlug) return turn.appSlug === appSlug;
    if (appSlug.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(appSlug)) return false;
    const existing = await ownedApp(ctx, ref.userId, { appSlug });
    if (existing?.agentThreadId && existing.agentThreadId !== turn.threadId) return false;
    if (await findAppTurn(ctx, ref.userId, appSlug)) return false;
    await saveTurn(ctx, ref.userId, stored, { ...turn, appSlug });
    return true;
  },
});

export const getUserConnection = query({
  args: identity,
  returns: v.union(v.null(), v.object({ github: v.optional(githubAccount), convex: v.optional(convexAccount) })),
  handler: async (ctx, { userId }) => {
    const connection = await findConnection(ctx, userId);
    return connection && { github: connection.github, convex: connection.convex };
  },
});

export const getAppConnection = query({
  args: { ...identity, appSlug: v.string() },
  handler: async (ctx, { userId, appSlug }) => ({
    app: await requireOwnedApp(ctx, userId, { appSlug }),
    connection: await findConnection(ctx, userId),
  }),
});
