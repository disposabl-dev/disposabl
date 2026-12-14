import { abortStream, Agent, createTool, saveMessage } from "@convex-dev/agent";
import { convexGateway } from "@convex-dev/ai-sdk-provider";
import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { defineWorkflow, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { APICallError, stepCountIs, type ModelMessage } from "ai";
import { ConvexError, v } from "convex/values";
import { z } from "zod";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, internalMutation, type ActionCtx, type MutationCtx } from "../_generated/server";
import { resolveConvexToken } from "../lib/convex";
import { ensure } from "../lib/errors";
import { resolveGithubToken } from "../lib/github";
import { checkBudget, stopped } from "./internal";

const { agent: agentComp, boat: boatComp, files, workflow } = components;
const boat = new Boat(boatComp);
const turn = { userId: v.id("users"), threadId: v.string(), promptMessageId: v.string(), order: v.number() };
const maxSteps = 8;
const fail = "Generation failed";
const baseOptions = { noEnv: true, ttlSeconds: 1800 } as const;
const gitHubCredentialHelper =
  '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
const ready = new Set(["ready", "idle", "running"]);
const broken = new Set(["error", "cancelled", "deleted"]);
const userRef = (userId: string): SandboxRef => ({ ownerId: userId, key: userId });
const trim = (s: string) =>
  s.length <= 8_000 ? s : `${s.slice(0, 6_000)}\n…[truncated]…\n${s.slice(-2_000)}`;

const agent = new Agent(agentComp, {
  name: "Disposabl",
  languageModel: convexGateway("meta/muse-ember-1.1:free"),
  instructions:
    "You are Disposabl. Use bash in your persistent Ubuntu sandbox (working directory resets per command; use absolute paths or chain commands). When connected, GitHub (gh/git), Convex (convex), and the Disposabl CLI (disposabl) are already authenticated via environment variables. Report what you verified.",
  stopWhen: stepCountIs(1),
  callSettings: { maxRetries: 0 },
  tools: {
    bash: createTool({
      description: "Run one command in the user's persistent Ubuntu sandbox.",
      inputSchema: z.object({ command: z.string().min(1).max(4_000) }),
      execute: async (ctx, { command }, { abortSignal }) => {
        abortSignal?.throwIfAborted();
        const r = await boat.exec(ctx, { ...userRef(ctx.userId!), command, timeoutSeconds: 60 });
        return { exitCode: r.exitCode, timedOut: r.timedOut, stdout: trim(r.stdout), stderr: trim(r.stderr) };
      },
    }),
  },
});

async function latestAt(ctx: ActionCtx | MutationCtx, threadId: string, upToAndIncludingMessageId: string) {
  const paginationOpts = { cursor: null, numItems: 1 };
  const args = { threadId, upToAndIncludingMessageId, order: "desc" as const, paginationOpts };
  return (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, args)).page[0];
}

const isStopMsg = (m: Awaited<ReturnType<typeof latestAt>>, order: number) =>
  m?.order === order && m.status === "failed" && m.error === stopped;

function isPermanent(error: unknown) {
  const b = boatError(error);
  if (b) return b.status >= 400 && b.status < 500 && ![408, 409, 429].includes(b.status);
  return error instanceof ConvexError || (APICallError.isInstance(error) && !error.isRetryable);
}

async function withFileUrls(ctx: ActionCtx, userId: string, messages: ModelMessage[], checkLatest: boolean) {
  const latest = checkLatest ? messages.findLast((m) => m.role === "user") : undefined;
  for (const m of messages) {
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    let total = 0;
    for (const p of m.content) {
      if (p.type !== "file") continue;
      if (typeof p.data !== "object" || !("type" in p.data) || p.data.type !== "reference") continue;
      const fileId = p.data.reference.disposabl;
      const { url, size } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
      if (m === latest && size === undefined) {
        const res = await fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "error" });
        await res.body?.cancel();
        const retryable = res.status >= 500 || res.status === 429;
        if (res.status !== 416 && !res.ok)
          throw retryable ? new Error(`HTTP ${res.status}`) : new ConvexError("Attachment download failed.");
        const range = /\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1];
        const bytes = Number(range ?? res.headers.get("content-length") ?? NaN);
        ensure(Number.isFinite(bytes), "Attachment size could not be determined.");
        total = checkBudget(bytes, total);
      }
      p.data = new URL(url);
    }
  }
  return messages;
}

async function sandboxEnv(ctx: ActionCtx, userId: Id<"users">): Promise<Record<string, string>> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const [githubToken, convexToken, disposablKey] = await Promise.all([
    saved?.github
      ? resolveGithubToken(userId, saved.github, async (tokens) => {
          await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
            userId,
            installationId: saved.github!.installationId,
            ...tokens,
          });
        }).catch((error) => {
          console.warn("Sandbox GitHub token unavailable", userId, error);
          return null;
        })
      : Promise.resolve(null),
    saved?.convex
      ? resolveConvexToken(userId, saved.convex).catch((error) => {
          console.warn("Sandbox Convex token unavailable", userId, error);
          return null;
        })
      : Promise.resolve(null),
    ctx.runAction(internal.platformKeys.issueSandboxApiKey, { userId }),
  ]);

  const envVars: Record<string, string> = {
    DISPOSABL_API_KEY: disposablKey.apiKey,
    DISPOSABL_API_ORIGIN: disposablKey.origin,
  };
  if (githubToken) {
    envVars.GH_TOKEN = githubToken;
    envVars.GITHUB_TOKEN = githubToken;
    envVars.GIT_CONFIG_COUNT = "2";
    envVars.GIT_CONFIG_KEY_0 = "credential.https://github.com.helper";
    envVars.GIT_CONFIG_VALUE_0 = "";
    envVars.GIT_CONFIG_KEY_1 = "credential.https://github.com.helper";
    envVars.GIT_CONFIG_VALUE_1 = gitHubCredentialHelper;
  }
  if (convexToken) {
    envVars.CONVEX_OVERRIDE_ACCESS_TOKEN = convexToken;
    envVars.CONVEX_ACCESS_TOKEN = convexToken;
  }
  return envVars;
}

async function ensureSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  ref: SandboxRef,
  check: boolean,
  halted: () => Promise<boolean>,
) {
  let row = await ctx.runQuery(boatComp.sandboxes.get, ref);
  let openOptions: { noEnv: true; ttlSeconds: number; env: Record<string, string> } | undefined;
  const getOpenOptions = async () =>
    (openOptions ??= { ...baseOptions, env: await sandboxEnv(ctx, userId) });

  if (!row?.sandboxId) {
    row = await boat.create(ctx, { ...ref, options: await getOpenOptions() });
  } else if (check && ready.has(row.state)) {
    row = await boat.refresh(ctx, ref);
  }
  if (broken.has(row.state)) {
    await boat.destroy(ctx, ref);
    row = await boat.create(ctx, { ...ref, options: await getOpenOptions() });
  }
  for (const deadline = Date.now() + 180_000; !ready.has(row.state);) {
    if (await halted()) return false;
    if (broken.has(row.state))
      throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    if (row.state === "archived") {
      row = await boat.resume(ctx, { ...ref, options: await getOpenOptions() });
    } else if (Date.now() > deadline) {
      throw new Error(`Boat sandbox timed out (${row.state})`);
    } else {
      await new Promise((r) => setTimeout(r, 2_000));
      row = (await ctx.runQuery(boatComp.sandboxes.get, ref))!;
    }
  }
  return true;
}

export const processMessage = defineWorkflow(workflow, { args: turn, returns: v.null() }).handler(
  async (step, args) => {
    let after = args.promptMessageId;
    const retry = { retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 } };
    for (let index = 0; index < maxSteps; index++) {
      after = await step.runAction(internal.agent.workflow.streamStep, { ...args, after, index }, retry);
      if (after === "failed") throw new Error(fail);
      if (after === "done") break;
    }
    return null;
  },
);

export const streamStep = internalAction({
  args: { ...turn, after: v.string(), index: v.number() },
  returns: v.string(),
  handler: async (ctx, { threadId, userId, promptMessageId, order, after, index }) => {
    const ref = userRef(userId);
    const isLast = index === maxSteps - 1;
    const halted = async () => isStopMsg(await latestAt(ctx, threadId, promptMessageId), order);
    let outcome = "done";
    let streamError: unknown;
    try {
      const last = await latestAt(ctx, threadId, promptMessageId);
      if (!last || isStopMsg(last, order)) return outcome;
      if (last._id !== after && last.status === "success") {
        if (last.message?.role === "tool" && !isLast) outcome = last._id;
        return outcome;
      }
      if (last.status === "failed" && !last.text)
        await ctx.runMutation(agentComp.messages.deleteByIds, { messageIds: [last._id] });
      if (!(await ensureSandbox(ctx, userId, ref, index === 0, halted))) return outcome;
      const result = await agent.streamText(
        ctx,
        { threadId, userId },
        {
          promptMessageId,
          replyKey: String(index),
          toolChoice: isLast ? "none" : "auto",
          onError: ({ error }) => {
            streamError = error;
          },
        },
        {
          saveStreamDeltas: true,
          contextHandler: async (_, { allMessages }) => {
            ensure(!(await halted()), stopped);
            return withFileUrls(ctx, userId, allMessages, index === 0);
          },
        },
      );
      const reason = await result.finishReason;
      if (await halted()) return "done";
      if (reason === "error") throw streamError instanceof Error ? streamError : new Error(fail);
      const saved = reason === "tool-calls" && !isLast ? result.savedMessages?.at(-1) : undefined;
      if (saved?.message?.role === "tool") outcome = saved._id;
      return outcome;
    } catch (error) {
      if (await halted()) return "done";
      if (isPermanent(streamError ?? error)) return "failed";
      throw error;
    } finally {
      if (outcome === "done" || outcome === "failed") {
        if (ready.has((await ctx.runQuery(boatComp.sandboxes.get, ref))?.state ?? ""))
          await boat.stop(ctx, ref).catch((e) => console.warn("Sandbox stop failed", userId, e));
        await ctx
          .runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId })
          .catch((e) => console.warn("Sandbox API key revoke failed", userId, e));
      }
    }
  },
});

export const finished = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object(turn) },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { threadId, userId, order, promptMessageId } }) => {
    await ctx.scheduler.runAfter(86_400_000, workflow.workflow.cleanup, { workflowId });
    if (result.kind === "success") return null;
    await abortStream(ctx, agentComp, { threadId, order, reason: fail });
    const last = await latestAt(ctx, threadId, promptMessageId);
    const message = { role: "assistant" as const, content: fail };
    const metadata = { status: "failed" as const, error: fail };
    if (last && (last._id === promptMessageId || last.message?.role === "tool"))
      await saveMessage(ctx, agentComp, { threadId, promptMessageId, message, metadata });
    const ref = userRef(userId);
    if (ready.has((await boat.get(ctx, ref))?.state ?? ""))
      await ctx.scheduler.runAfter(0, boatComp.lifecycle.stop, ref);
    await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    return null;
  },
});
