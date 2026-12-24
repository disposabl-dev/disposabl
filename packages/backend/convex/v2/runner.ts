"use node";

import { compressUIMessageChunks, DeltaStreamer, type AgentComponent } from "@convex-dev/agent";
import { v } from "convex/values";
import {
  createFxEngine,
  FxFencedError,
  type FxCustomProviderDefinition,
  type FxCustomProviderModel,
  type FxEngineTurn,
  type FxFetch,
  type Persistence,
} from "libfx";
import { components } from "../_generated/api";
import { env, internalAction, type ActionCtx } from "../_generated/server";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const MODEL_ID = "subquadratic/subq-savant-1.5";
const MODEL_CONTEXT_WINDOW = 4_194_304;
const YIELD_BUDGET_MS = 270_000;
const HALT_POLL_MS = 1_500;
const MAX_OUTPUT_CONTINUATIONS = 16;
const STOPPED_TEXT = "Stopped by user";
const FAIL_TEXT = "Generation failed";
const ATTACHMENTS_ERR = "Attachments are not supported yet";
const EMPTY_PROMPT_ERR = "No prompt text to answer";
const BASE_INSTRUCTIONS = "You are Disposabl, a helpful software engineering assistant.";

const REASONING_EFFORTS = {
  low: { reasoning: { effort: "low" } },
  medium: { reasoning: { effort: "medium" } },
  high: { reasoning: { effort: "high" } },
  max: { reasoning: { effort: "max" } },
};

const OPENROUTER_MODEL_SPEC: FxCustomProviderModel = {
  contextWindow: MODEL_CONTEXT_WINDOW,
  maxOutputTokens: 32_768,
  supportsToolUse: true,
  supportsVision: true,
  outputLimitField: "max_tokens",
  reasoningEfforts: REASONING_EFFORTS,
};

const stepOutcome = v.union(
  v.object({ kind: v.literal("done") }),
  v.object({
    kind: v.literal("continue"),
    nextStepIndex: v.number(),
    resume: v.boolean(),
    outputContinuations: v.number(),
    accumulated: v.string(),
  }),
);

const toBuf = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const decodeBody = (body: RequestInit["body"]): string | null =>
  typeof body === "string"
    ? body
    : body instanceof Uint8Array || body instanceof ArrayBuffer
      ? new TextDecoder().decode(body)
      : null;

const hasFilePart = (content: unknown) =>
  Array.isArray(content) &&
  content.some((p) => p && typeof p === "object" && (p as { type?: string }).type === "file");

const extractText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) =>
      p && typeof p === "object" && (p as { type?: string }).type === "text"
        ? String((p as { text?: string }).text ?? "")
        : "",
    )
    .filter(Boolean)
    .join("\n");
};

function createOpenRouterProvider(threadId: string, userId: string): {
  definition: FxCustomProviderDefinition;
  apiKey: string;
  fetch: FxFetch;
} {
  const apiKey = env.OPENROUTER_API_KEY.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is empty.");
  const referer = env.CONVEX_SITE_URL || "https://disposabl.dev";

  return {
    apiKey,
    definition: {
      name: "openrouter",
      baseUrl: OPENROUTER_BASE_URL,
      models: { [MODEL_ID]: OPENROUTER_MODEL_SPEC },
      modelDefaults: OPENROUTER_MODEL_SPEC,
      titleModel: MODEL_ID,
      visionModel: MODEL_ID,
    },
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("HTTP-Referer", referer);
      headers.set("X-Title", "Disposabl");
      let nextInit: RequestInit = { ...init, headers };
      if (input.endsWith("/chat/completions") && init?.body) {
        const raw = decodeBody(init.body);
        if (raw) {
          try {
            const body = JSON.parse(raw) as Record<string, unknown>;
            Object.assign(body, {
              user: userId,
              prompt_cache_key: threadId,
              cache_control: body.cache_control ?? { type: "ephemeral" },
            });
            nextInit = { ...nextInit, body: JSON.stringify(body) };
          } catch {
            /* pass through */
          }
        }
      }
      return fetch(input, nextInit);
    },
  };
}

const createPersistence = (ctx: ActionCtx, threadId: string): Persistence => ({
  async load() {
    const state = await ctx.runAction(components.agentV2.persistence.loadState, { threadId });
    return {
      ...(state.checkpointData &&
        state.checkpointThrough && {
          checkpoint: {
            through: state.checkpointThrough,
            data: new Uint8Array(state.checkpointData),
          },
        }),
      ...(state.records.length && {
        journal: state.records.map((r) => ({ cursor: r.cursor, data: new Uint8Array(r.data) })),
      }),
      head: state.headCursor,
    };
  },
  async append({ expected, idempotencyKey, data }) {
    const res = await ctx.runAction(components.agentV2.persistence.appendRecord, {
      threadId,
      expected,
      idempotencyKey,
      data: toBuf(data),
    });
    if (!res.ok) throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
    return { cursor: res.cursor };
  },
  async saveCheckpoint({ through, data }) {
    await ctx.runAction(components.agentV2.persistence.saveCheckpointData, {
      threadId,
      through,
      data: toBuf(data),
    });
  },
});

const isStopped = async (ctx: ActionCtx, threadId: string, assistantMessageId: string) =>
  (await ctx.runQuery(components.agentV2.workflow.getTurnContext, { threadId, assistantMessageId }))
    .stopped;

export const runStep = internalAction({
  args: {
    userId: v.string(),
    threadId: v.string(),
    userMessageId: v.string(),
    assistantMessageId: v.string(),
    order: v.number(),
    stepIndex: v.number(),
    resume: v.boolean(),
    outputContinuations: v.number(),
    accumulated: v.optional(v.string()),
  },
  returns: stepOutcome,
  handler: async (
    ctx,
    {
      userId,
      threadId,
      userMessageId,
      assistantMessageId,
      order,
      stepIndex,
      resume,
      outputContinuations,
      accumulated = "",
    },
  ) => {
    const turnCtx = await ctx.runQuery(components.agentV2.workflow.getTurnContext, {
      threadId,
      assistantMessageId,
      ...(!resume && !accumulated ? { userMessageId } : {}),
    });
    if (turnCtx.stopped) return { kind: "done" as const };

    let promptText = accumulated ? "Continue." : "";
    if (!resume && !accumulated) {
      if (hasFilePart(turnCtx.promptContent)) {
        await ctx.runMutation(components.agentV2.workflow.finalize, {
          threadId,
          assistantMessageId,
          status: "failed",
          content: ATTACHMENTS_ERR,
          error: ATTACHMENTS_ERR,
        });
        return { kind: "done" as const };
      }
      promptText = extractText(turnCtx.promptContent).trim();
      if (!promptText) {
        await ctx.runMutation(components.agentV2.workflow.finalize, {
          threadId,
          assistantMessageId,
          status: "failed",
          content: EMPTY_PROMPT_ERR,
          error: EMPTY_PROMPT_ERR,
        });
        return { kind: "done" as const };
      }
    }

    const openRouter = createOpenRouterProvider(threadId, userId);
    const engine = await createFxEngine({
      provider: openRouter.definition,
      model: { id: MODEL_ID, effort: "max" },
      sessionId: threadId,
      instructions: BASE_INSTRUCTIONS,
      tools: [],
      credentials: async () => ({ apiKey: openRouter.apiKey }),
      fetch: openRouter.fetch,
      persistence: createPersistence(ctx, threadId),
    });

    const yieldAt = Date.now() + YIELD_BUDGET_MS;
    const ctrl = new AbortController();
    let fxTurn: FxEngineTurn | null = null;
    const streamComponent = { streams: components.agentV2.streams } as unknown as AgentComponent;
    const streamer = new DeltaStreamer(
      streamComponent,
      ctx,
      {
        throttleMs: 150,
        compress: compressUIMessageChunks,
        abortSignal: ctrl.signal,
        onAsyncAbort: async (reason) => {
          fxTurn?.cancel();
          ctrl.abort(reason);
        },
      },
      {
        threadId,
        userId,
        order,
        stepOrder: stepIndex + 1,
        agentName: "Disposabl",
        model: MODEL_ID,
        provider: "openrouter",
        format: "UIMessageChunk",
      },
    );

    let text = accumulated;
    let textId: string | null = null;
    let lastPoll = Date.now();
    try {
      await streamer.getStreamId();
      fxTurn = resume ? engine.resume({ yieldAt, signal: ctrl.signal }) : null;
      if (!fxTurn) {
        if (resume) {
          await streamer.finish().catch(() => {});
          await ctx.runMutation(components.agentV2.workflow.finalize, {
            threadId,
            assistantMessageId,
            status: "success",
            content: text,
          });
          return { kind: "done" as const };
        }
        fxTurn = engine.prompt(promptText, {
          turnId: `order_${order}_s${stepIndex}`,
          yieldAt,
          signal: ctrl.signal,
        });
      }

      for await (const ev of fxTurn) {
        if (ev.type === "text_delta") {
          if (!textId) {
            textId = `text-${stepIndex + 1}`;
            await streamer.addParts([{ type: "text-start", id: textId }]);
          }
          text += ev.delta;
          await streamer.addParts([{ type: "text-delta", id: textId, delta: ev.delta }]);
        }
        if (
          ctrl.signal.aborted ||
          (Date.now() - lastPoll >= HALT_POLL_MS &&
            ((lastPoll = Date.now()), await isStopped(ctx, threadId, assistantMessageId)))
        ) {
          fxTurn.cancel();
          ctrl.abort(STOPPED_TEXT);
          break;
        }
      }

      if (ctrl.signal.aborted || (await isStopped(ctx, threadId, assistantMessageId))) {
        await fxTurn.result.catch(() => null);
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }

      const res = await fxTurn.result;
      if (textId) await streamer.addParts([{ type: "text-end", id: textId }]);

      if (res.stopReason === "cancelled") {
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }

      await streamer.finish().catch(() => {});
      if (res.stopReason === "yielded") {
        return {
          kind: "continue" as const,
          nextStepIndex: stepIndex + 1,
          resume: true,
          outputContinuations,
          accumulated: text,
        };
      }
      if (res.stopReason === "max_output_tokens" && outputContinuations < MAX_OUTPUT_CONTINUATIONS) {
        return {
          kind: "continue" as const,
          nextStepIndex: stepIndex + 1,
          resume: false,
          outputContinuations: outputContinuations + 1,
          accumulated: text,
        };
      }

      await ctx.runMutation(components.agentV2.workflow.finalize, {
        threadId,
        assistantMessageId,
        status: "success",
        content: text,
      });
      return { kind: "done" as const };
    } catch (err) {
      await fxTurn?.result.catch(() => null);
      if (ctrl.signal.aborted || (await isStopped(ctx, threadId, assistantMessageId))) {
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }
      await streamer.fail(err instanceof Error ? err.message : FAIL_TEXT).catch(() => {});
      throw err;
    } finally {
      await engine.close().catch(() => {});
    }
  },
});
