import { abortStream, Agent, createTool, docsToModelMessages, saveMessage } from "@convex-dev/agent";
import { convexGateway } from "@convex-dev/ai-sdk-provider";
import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { defineWorkflow, start, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import {
  APICallError,
  createSummaryMessage,
  generateText,
  splitMessages,
  stepCountIs,
  tool,
  type ModelMessage,
} from "ai";
import { ConvexError, v } from "convex/values";
import { z } from "zod";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, internalMutation, type ActionCtx, type MutationCtx } from "../_generated/server";
import { resolveConvexToken } from "../lib/convex";
import { ensure } from "../lib/errors";
import { resolveGithubToken } from "../lib/github";
import {
  checkBudget,
  MODEL_ID,
  resolveCompactTokenLimit,
  resolveIdleCompactDelayMs,
  resolveIdleCompactTokenLimit,
  stopped,
} from "./internal";

const { agent: agentComp, boat: boatComp, files, workflow } = components;
const boat = new Boat(boatComp);
const turn = { userId: v.id("users"), promptMessageId: v.string(), order: v.number() };
type StepOutcome =
  | { kind: "done" }
  | { kind: "failed" }
  | { kind: "continue"; promptMessageId: string; order: number; after: string; nextIndex: number };

const stepOutcome = v.union(
  v.object({ kind: v.literal("done") }),
  v.object({ kind: v.literal("failed") }),
  v.object({
    kind: v.literal("continue"),
    promptMessageId: v.string(),
    order: v.number(),
    after: v.string(),
    nextIndex: v.number(),
  }),
);
const keepRecentExchanges = 4;
const fail = "Generation failed";
const SANDBOX_SNAPSHOT = "android-dual-emu";
const SANDBOX_TYPE = "large" as const;
const createBaseOptions = { from: SANDBOX_SNAPSHOT, type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 1800 } as const;
const resumeBaseOptions = { type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 1800 } as const;
const SANDBOX_SETUP_COMMAND =
  'npm install -g @disposabl/cli@latest; command -v one >/dev/null 2>&1 || (curl -fsSL https://onestack.dev/install.sh | ONE_NO_MODIFY_PATH=1 sh && ln -sf "$HOME/.local/bin/one" "$(dirname "$(command -v node)")/one")';
const gitHubCredentialHelper =
  '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
const ready = new Set(["ready", "idle", "running"]);
const broken = new Set(["error", "cancelled", "deleted"]);
const userRef = (userId: string): SandboxRef => ({ ownerId: userId, key: `${userId}:${SANDBOX_SNAPSHOT}` });
const trim = (s: string) =>
  s.length <= 8_000 ? s : `${s.slice(0, 6_000)}\n…[truncated]…\n${s.slice(-2_000)}`;

const INSTRUCTIONS =
  "You are Disposabl. Use bash in your persistent Ubuntu sandbox (working directory resets per command; use absolute paths or chain commands). When connected, GitHub (gh/git), Convex (convex), One (one), the Disposabl CLI (disposabl), OpenJDK 21, and the Android SDK/NDK (ANDROID_HOME=/opt/android-sdk) are installed and ready. Two headless Android 17 emulators (emulator-5554, emulator-5556) auto-start in the background on sandbox boot/resume; run `wait-for-emulators` before using `adb` to install, launch, or screenshot Android apps. Report what you verified.";
const BASH_DESCRIPTION = "Run one command in the user's persistent Ubuntu sandbox.";
const bashInputSchema = z.object({ command: z.string().min(1).max(32_000) });
const COMPACT_PREFIX = "[Compacted conversation summary]\n";
const COMPACT_PROMPT = [
  "Summarize the conversation so far so you can seamlessly continue in a fresh context window.",
  "Include: user goals and preferences, key decisions, apps/files/paths created or modified, verified command outputs or errors, and any pending work.",
  "Do not call any tools. Respond with concise, factual, structured plain markdown only.",
].join(" ");

const languageModel = convexGateway(MODEL_ID);
// Pin all turns and compaction calls to the same KV cache shard and enable explicit/automatic gateway caching + max reasoning.
const cacheProviderOptions = (threadId: string, userId: string) => ({
  convexGateway: {
    session_id: threadId,
    prompt_cache_key: threadId,
    cache_control: { type: "ephemeral" as const },
    user: userId,
    reasoningEffort: "max" as const,
  },
});
// Byte-identical tool schema used with toolChoice: "none" during compaction to hit the warm prompt cache.
const compactionTools = {
  bash: tool({
    description: BASH_DESCRIPTION,
    inputSchema: bashInputSchema,
  }),
};

const agent = new Agent(agentComp, {
  name: "Disposabl",
  languageModel,
  instructions: INSTRUCTIONS,
  stopWhen: stepCountIs(1),
  callSettings: { maxRetries: 0 },
  tools: {
    bash: createTool({
      description: BASH_DESCRIPTION,
      inputSchema: bashInputSchema,
      execute: async (ctx, { command }, { abortSignal }) => {
        abortSignal?.throwIfAborted();
        const r = await boat.exec(ctx, { ...userRef(ctx.userId!), command, timeoutSeconds: 300 });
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

async function latestInThread(ctx: ActionCtx | MutationCtx, threadId: string) {
  const paginationOpts = { cursor: null, numItems: 1 };
  const args = { threadId, order: "desc" as const, paginationOpts };
  return (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, args)).page[0];
}

async function findSteeredUserMessage(
  ctx: ActionCtx | MutationCtx,
  threadId: string,
  currentOrder: number,
  stoppedThroughOrder: number | undefined,
) {
  const latest = await latestInThread(ctx, threadId);
  if (!latest) return undefined;
  if (latest.order <= currentOrder) return undefined;
  if (stoppedThroughOrder !== undefined && latest.order <= stoppedThroughOrder) return undefined;
  if (latest.status !== "success" || latest.message?.role !== "user") return undefined;
  return latest;
}

const isStopMsg = (m: Awaited<ReturnType<typeof latestAt>>, order: number) =>
  m?.order === order && m.status === "failed" && m.error === stopped;

function isPermanent(error: unknown) {
  const b = boatError(error);
  if (b) return b.status >= 400 && b.status < 500 && ![408, 409, 429].includes(b.status);
  return error instanceof ConvexError || (APICallError.isInstance(error) && !error.isRetryable);
}

async function loadEpochDocs(
  ctx: ActionCtx,
  threadId: string,
  compactedThroughOrder: number | undefined,
  upToAndIncludingMessageId: string,
) {
  const cutoff = compactedThroughOrder ?? -1;
  const fetchPage = (cursor: string | null) =>
    ctx.runQuery(agentComp.messages.listMessagesByThreadId, {
      threadId,
      excludeToolMessages: false,
      order: "desc" as const,
      statuses: ["success" as const],
      upToAndIncludingMessageId,
      paginationOpts: { cursor, numItems: 100 },
    });
  type EpochDoc = Awaited<ReturnType<typeof fetchPage>>["page"][number];
  const docs: EpochDoc[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await fetchPage(cursor);
    let reachedCutoff = false;
    for (const doc of page.page) {
      if (doc.order <= cutoff) {
        reachedCutoff = true;
        break;
      }
      docs.push(doc);
    }
    if (reachedCutoff || page.isDone || !page.continueCursor) break;
    cursor = page.continueCursor;
  }
  docs.sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
  return docs.filter((m) => !!m.message && m.message.content.length > 0);
}

async function withFileUrls(ctx: ActionCtx, userId: string, messages: ModelMessage[], checkLatest: boolean) {
  let batchStart = messages.length;
  if (checkLatest) {
    while (batchStart > 0 && messages[batchStart - 1].role === "user") batchStart--;
  }
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    const shouldCheck = checkLatest && i >= batchStart;
    let total = 0;
    for (const p of m.content) {
      if (p.type !== "file") continue;
      if (typeof p.data !== "object" || !("type" in p.data) || p.data.type !== "reference") continue;
      const fileId = p.data.reference.disposabl;
      const { url, size } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
      if (shouldCheck && size === undefined) {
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
    ANDROID_HOME: "/opt/android-sdk",
    ANDROID_SDK_ROOT: "/opt/android-sdk",
    JAVA_HOME: "/usr/lib/jvm/java-21-openjdk-amd64",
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

function missingSandbox(error: unknown) {
  const b = boatError(error);
  return b !== null && ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) || b.status === 410);
}

async function ensureSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  ref: SandboxRef,
  check: boolean,
  halted: () => Promise<boolean>,
) {
  let row = await ctx.runQuery(boatComp.sandboxes.get, ref);
  let resolvedEnv: Record<string, string> | undefined;
  const getEnv = async () => (resolvedEnv ??= await sandboxEnv(ctx, userId));
  const getCreateOptions = async () => ({ ...createBaseOptions, env: await getEnv() });
  const getResumeOptions = async () => ({ ...resumeBaseOptions, env: await getEnv() });

  let opened = false;
  const recreate = async () => {
    await boat.destroy(ctx, ref);
    const created = await boat.create(ctx, { ...ref, options: await getCreateOptions() });
    opened = true;
    return created;
  };

  if (!row?.sandboxId) {
    row = await boat.create(ctx, { ...ref, options: await getCreateOptions() });
    opened = true;
  } else if (check && ready.has(row.state)) {
    try {
      row = await boat.refresh(ctx, ref);
    } catch (error) {
      if (!missingSandbox(error)) throw error;
      row = await recreate();
    }
  }
  if (broken.has(row.state)) {
    row = await recreate();
  }
  for (const deadline = Date.now() + 180_000; !ready.has(row.state);) {
    if (await halted()) return false;
    if (broken.has(row.state))
      throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    if (row.state === "archived") {
      try {
        row = await boat.resume(ctx, { ...ref, options: await getResumeOptions() });
        opened = true;
      } catch (error) {
        if (!missingSandbox(error)) throw error;
        row = await recreate();
      }
    } else if (Date.now() > deadline) {
      throw new Error(`Boat sandbox timed out (${row.state})`);
    } else {
      await new Promise((r) => setTimeout(r, 2_000));
      row = (await ctx.runQuery(boatComp.sandboxes.get, ref))!;
    }
  }
  if (opened) {
    if (await halted()) return false;
    await boat
      .exec(ctx, { ...ref, command: SANDBOX_SETUP_COMMAND, timeoutSeconds: 90 })
      .catch((error) => console.warn("Sandbox CLI/One setup failed", userId, error));
  }
  return true;
}

function gatewayCostUsd(providerMetadata: unknown): number | undefined {
  if (!providerMetadata || typeof providerMetadata !== "object") return undefined;
  const gateway = (providerMetadata as { convexGateway?: { cost?: unknown } }).convexGateway;
  return typeof gateway?.cost === "number" ? gateway.cost : undefined;
}

async function compactEpoch(
  ctx: ActionCtx,
  args: {
    userId: Id<"users">;
    threadId: string;
    compactedThroughOrder: number | undefined;
    upToMessageId: string;
    warmPrefix: ModelMessage[];
    newStepMessages: ModelMessage[];
    turnFinished: boolean;
    fromIdle?: boolean;
  },
) {
  const docs = await loadEpochDocs(ctx, args.threadId, args.compactedThroughOrder, args.upToMessageId);
  if (docs.length === 0) return false;

  const upToOrder = docs.at(-1)!.order;
  const epochMessages = docsToModelMessages(docs);
  let { older } = splitMessages({
    messages: epochMessages,
    keepRecentExchanges: args.fromIdle ? 2 : keepRecentExchanges,
    keepCurrentTurn: !args.fromIdle,
  });

  // If fewer than `keepRecentExchanges` exchanges already crossed the threshold, keep at most 1 recent turn.
  if (older.length === 0 && args.turnFinished) {
    ({ older } = splitMessages({
      messages: epochMessages,
      keepRecentExchanges: 2,
      keepCurrentTurn: false,
    }));
  }

  let cutoffOrder: number | undefined;
  if (older.length > 0) {
    let lastOlderIdx = older.length - 1;
    let candidate = docs[lastOlderIdx]?.order;
    // Align strictly on an order boundary so we never split a turn in half.
    while (
      candidate !== undefined &&
      docs[lastOlderIdx + 1]?.order === candidate &&
      lastOlderIdx > 0
    ) {
      lastOlderIdx--;
      candidate = docs[lastOlderIdx]?.order;
    }
    if (candidate !== undefined && docs[lastOlderIdx + 1]?.order !== candidate) {
      cutoffOrder = candidate;
    }
  }
  if (cutoffOrder === undefined && args.turnFinished) {
    // A single completed turn exceeded the threshold: compact the entire completed turn so the next turn fits.
    cutoffOrder = upToOrder;
  }

  if (cutoffOrder === undefined) return false;
  if (args.compactedThroughOrder !== undefined && cutoffOrder <= args.compactedThroughOrder) return false;

  // Reuse the exact warm cached prefix + this step's output so compaction itself hits the prompt cache.
  const compactMessages: ModelMessage[] = [
    ...args.warmPrefix,
    ...args.newStepMessages,
    { role: "user", content: COMPACT_PROMPT },
  ];

  const compactResult = await generateText({
    model: languageModel,
    system: INSTRUCTIONS,
    tools: compactionTools,
    toolChoice: "auto",
    maxRetries: 0,
    messages: compactMessages,
    providerOptions: cacheProviderOptions(args.threadId, args.userId),
  });

  const compactInputTokens = compactResult.usage.inputTokens;
  const compactCachedTokens = compactResult.usage.inputTokenDetails.cacheReadTokens;
  const compactOutputTokens = compactResult.usage.outputTokens;
  const compactCostUsd = gatewayCostUsd(compactResult.providerMetadata);
  if (compactInputTokens !== undefined || compactOutputTokens !== undefined || compactCostUsd !== undefined) {
    await ctx.runMutation(internal.agent.internal.recordUsage, {
      userId: args.userId,
      inputTokens: compactInputTokens,
      cachedInputTokens: compactCachedTokens,
      outputTokens: compactOutputTokens,
      costUsd: compactCostUsd,
      isCompaction: true,
    });
  }

  const summary = compactResult.text.trim();
  if (!summary) return false;

  return ctx.runMutation(internal.agent.internal.saveCompaction, {
    userId: args.userId,
    summary,
    compactedThroughOrder: cutoffOrder,
    upToOrder,
    fromIdle: args.fromIdle,
  });
}

export const idleCompact = internalAction({
  args: { userId: v.id("users"), expectedOrder: v.number() },
  returns: v.null(),
  handler: async (ctx, { userId, expectedOrder }) => {
    const state = await ctx.runQuery(internal.agent.internal.getThreadState, { userId });
    if (!state || state.activeWorkflowId !== undefined || state.idleCompactJobId === undefined) return null;
    const { threadId } = state;
    if (state.compactedAtOrder !== undefined && state.compactedAtOrder >= expectedOrder) {
      await ctx.runMutation(internal.agent.internal.clearIdleCompaction, { userId, expectedOrder });
      return null;
    }

    let saved = false;
    try {
      const latest = await latestInThread(ctx, threadId);
      if (!latest || latest.order !== expectedOrder) return null;
      const docs = await loadEpochDocs(ctx, threadId, state.compactedThroughOrder, latest._id);
      if (docs.length === 0) return null;
      const epochMessages = docsToModelMessages(docs);
      const messages: ModelMessage[] = state.summary
        ? [createSummaryMessage(`${COMPACT_PREFIX}${state.summary}`), ...epochMessages]
        : epochMessages;
      const warmPrefix = await withFileUrls(ctx, userId, messages, false);
      saved = await compactEpoch(ctx, {
        userId,
        threadId,
        compactedThroughOrder: state.compactedThroughOrder,
        upToMessageId: latest._id,
        warmPrefix,
        newStepMessages: [],
        turnFinished: true,
        fromIdle: true,
      });
    } catch (e) {
      const detail = APICallError.isInstance(e)
        ? { statusCode: e.statusCode, message: e.message, responseBody: e.responseBody }
        : e;
      console.warn("Idle compaction failed", userId, detail);
    } finally {
      if (!saved) {
        await ctx.runMutation(internal.agent.internal.clearIdleCompaction, { userId, expectedOrder });
      }
    }
    return null;
  },
});

export const processMessage = defineWorkflow(workflow, { args: turn, returns: v.null() }).handler(
  async (step, args) => {
    let current = { ...args, after: args.promptMessageId, index: 0 };
    const retry = { retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 } };
    for (;;) {
      const outcome = await step.runAction(internal.agent.workflow.streamStep, current, retry);
      if (outcome.kind === "failed") throw new Error(fail);
      if (outcome.kind === "done") break;
      current = {
        userId: args.userId,
        promptMessageId: outcome.promptMessageId,
        order: outcome.order,
        after: outcome.after,
        index: outcome.nextIndex,
      };
    }
    return null;
  },
);

export const streamStep = internalAction({
  args: { ...turn, after: v.string(), index: v.number() },
  returns: stepOutcome,
  handler: async (ctx, { userId, promptMessageId, order, after, index }): Promise<StepOutcome> => {
    const ref = userRef(userId);
    const readState = () => ctx.runQuery(internal.agent.internal.getThreadState, { userId });

    let outcome: StepOutcome = { kind: "done" };
    let streamError: unknown;
    let warmPrefix: ModelMessage[] = [];
    let halted = async () => false;

    try {
      const initialState = await readState();
      if (!initialState) return outcome;
      const { threadId } = initialState;

      halted = async () => {
        const [state, latest] = await Promise.all([readState(), latestAt(ctx, threadId, promptMessageId)]);
        return (
          (state?.stoppedThroughOrder !== undefined && state.stoppedThroughOrder >= order) ||
          isStopMsg(latest, order)
        );
      };
      const nextSteered = async (stoppedThroughOrder?: number): Promise<StepOutcome | undefined> => {
        const steered = await findSteeredUserMessage(ctx, threadId, order, stoppedThroughOrder);
        if (!steered) return undefined;
        await ctx.runMutation(internal.agent.internal.advanceActiveOrder, {
          userId,
          activeOrder: steered.order,
        });
        return {
          kind: "continue",
          promptMessageId: steered._id,
          order: steered.order,
          after: steered._id,
          nextIndex: 0,
        };
      };

      const last = await latestAt(ctx, threadId, promptMessageId);
      if (!last || (await halted())) return outcome;

      if (last._id !== after && last.status === "success") {
        const steered = await nextSteered(initialState.stoppedThroughOrder);
        if (steered) {
          outcome = steered;
          return outcome;
        }
        if (last.message?.role === "tool") {
          outcome = { kind: "continue", promptMessageId, order, after: last._id, nextIndex: index + 1 };
        }
        return outcome;
      }

      if (last.status === "failed" && !last.text) {
        await ctx.runMutation(agentComp.messages.deleteByIds, { messageIds: [last._id] });
      }
      if (!(await ensureSandbox(ctx, userId, ref, index === 0, halted))) return outcome;

      const state = await readState();
      if (index === 0) {
        const steeredBeforeCall = await nextSteered(state?.stoppedThroughOrder);
        if (steeredBeforeCall) {
          outcome = steeredBeforeCall;
          return outcome;
        }
      }
      const result = await agent.streamText(
        ctx,
        { threadId, userId },
        {
          promptMessageId,
          replyKey: `${order}:${index}`,
          // Keep toolChoice "auto" on every step (including the final step) for model compatibility and prompt-cache reuse.
          toolChoice: "auto",
          providerOptions: cacheProviderOptions(threadId, userId),
          onError: ({ error }) => {
            streamError = error;
          },
        },
        {
          saveStreamDeltas: true,
          // Disable the component's 100-message sliding window so prefixes remain append-only until 85% compaction.
          contextOptions: { recentMessages: 0 },
          contextHandler: async () => {
            ensure(!(await halted()), stopped);
            const docs = await loadEpochDocs(ctx, threadId, state?.compactedThroughOrder, promptMessageId);
            const epochMessages = docsToModelMessages(docs);
            const messages: ModelMessage[] = state?.summary
              ? [createSummaryMessage(`${COMPACT_PREFIX}${state.summary}`), ...epochMessages]
              : epochMessages;
            const resolved = await withFileUrls(ctx, userId, messages, index === 0);
            warmPrefix = resolved;
            return resolved;
          },
        },
      );

      const reason = await result.finishReason;
      if (await halted()) return outcome;
      if (reason === "error") throw streamError instanceof Error ? streamError : new Error(fail);

      const [usage, providerMetadata] = await Promise.all([
        Promise.resolve(result.usage).catch(() => undefined),
        Promise.resolve(result.providerMetadata).catch(() => undefined),
      ]);
      const inputTokens = usage?.inputTokens;
      const cachedInputTokens = usage?.inputTokenDetails?.cacheReadTokens;
      const outputTokens = usage?.outputTokens;
      const costUsd = gatewayCostUsd(providerMetadata);
      if (inputTokens !== undefined || outputTokens !== undefined || costUsd !== undefined) {
        await ctx.runMutation(internal.agent.internal.recordUsage, {
          userId,
          inputTokens,
          cachedInputTokens,
          outputTokens,
          costUsd,
        });
      }

      const compactLimit = resolveCompactTokenLimit(state?.compactTokenLimit);
      const savedMessages = result.savedMessages ?? [];
      if (inputTokens !== undefined && inputTokens >= compactLimit) {
        const upToMessageId = savedMessages.at(-1)?._id ?? promptMessageId;
        const newStepMessages = docsToModelMessages(savedMessages);
        await compactEpoch(ctx, {
          userId,
          threadId,
          compactedThroughOrder: state?.compactedThroughOrder,
          upToMessageId,
          warmPrefix,
          newStepMessages,
          turnFinished: reason !== "tool-calls",
        }).catch((e) => {
          const detail = APICallError.isInstance(e)
            ? { statusCode: e.statusCode, message: e.message, responseBody: e.responseBody }
            : e;
          console.warn("Context compaction failed", userId, detail);
        });
      }

      const latestState = await readState();
      if (latestState?.stoppedThroughOrder !== undefined && latestState.stoppedThroughOrder >= order) {
        return outcome;
      }

      // Check for mid-run steering messages after every step (tool call or final reply).
      const steered = await nextSteered(latestState?.stoppedThroughOrder);
      if (steered) {
        outcome = steered;
        return outcome;
      }

      const saved = reason === "tool-calls" ? savedMessages.at(-1) : undefined;
      if (saved?.message?.role === "tool") {
        outcome = { kind: "continue", promptMessageId, order, after: saved._id, nextIndex: index + 1 };
      }
      return outcome;
    } catch (error) {
      if (await halted()) return outcome;
      if (isPermanent(streamError ?? error)) {
        outcome = { kind: "failed" };
        return outcome;
      }
      throw error;
    } finally {
      if (outcome.kind === "done" || outcome.kind === "failed") {
        if (ready.has((await ctx.runQuery(boatComp.sandboxes.get, ref))?.state ?? "")) {
          await boat.stop(ctx, ref).catch((e) => console.warn("Sandbox stop failed", userId, e));
        }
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
  handler: async (ctx, { workflowId, result, context: { userId, order, promptMessageId } }) => {
    await ctx.scheduler.runAfter(86_400_000, workflow.workflow.cleanup, { workflowId });
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const activeOrder = row?.activeOrder ?? order;

    if (result.kind !== "success") {
      if (row) {
        const { threadId } = row;
        await abortStream(ctx, agentComp, { threadId, order: activeOrder, reason: fail });
        const latest =
          activeOrder === order
            ? await latestAt(ctx, threadId, promptMessageId)
            : await latestInThread(ctx, threadId);
        const message = { role: "assistant" as const, content: fail };
        const metadata = { status: "failed" as const, error: fail };
        if (latest && latest.order === activeOrder && (latest.message?.role === "user" || latest.message?.role === "tool")) {
          await saveMessage(ctx, agentComp, { threadId, order: activeOrder, message, metadata });
        }
        if (row.activeWorkflowId === workflowId) {
          await ctx.db.patch("agentThreads", row._id, {
            activeWorkflowId: undefined,
            activeOrder: undefined,
          });
        }
      }
      const ref = userRef(userId);
      if (ready.has((await boat.get(ctx, ref))?.state ?? "")) {
        await ctx.scheduler.runAfter(0, boatComp.lifecycle.stop, ref);
      }
      await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
      return null;
    }

    // Drain any steered user message that arrived in the race window between streamStep and finished.
    if (row && row.activeWorkflowId === workflowId) {
      const { threadId } = row;
      const steered = await findSteeredUserMessage(ctx, threadId, activeOrder, row.stoppedThroughOrder);
      if (steered) {
        const nextTurn = { userId, promptMessageId: steered._id, order: steered.order };
        const wf = internal.agent.workflow;
        const nextWorkflowId = await start(ctx, wf.processMessage, nextTurn, {
          startAsync: true,
          onComplete: wf.finished,
          context: nextTurn,
        });
        await ctx.db.patch("agentThreads", row._id, {
          activeWorkflowId: nextWorkflowId,
          activeOrder: steered.order,
        });
        return null;
      }
      if (row.idleCompactJobId !== undefined) {
        await ctx.scheduler.cancel(row.idleCompactJobId).catch(() => {});
      }
      const idleLimit = resolveIdleCompactTokenLimit(row.idleCompactTokenLimit);
      const shouldScheduleIdle =
        row.lastInputTokens !== undefined &&
        row.lastInputTokens >= idleLimit &&
        row.compactedAtOrder !== activeOrder;
      const idleCompactJobId = shouldScheduleIdle
        ? await ctx.scheduler.runAfter(
            resolveIdleCompactDelayMs(row.idleCompactDelayMs),
            internal.agent.workflow.idleCompact,
            { userId, expectedOrder: activeOrder },
          )
        : undefined;
      await ctx.db.patch("agentThreads", row._id, {
        activeWorkflowId: undefined,
        activeOrder: undefined,
        idleCompactJobId,
      });
    }

    const ref = userRef(userId);
    if (ready.has((await boat.get(ctx, ref))?.state ?? "")) {
      await ctx.scheduler.runAfter(0, boatComp.lifecycle.stop, ref);
    }
    await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    return null;
  },
});
