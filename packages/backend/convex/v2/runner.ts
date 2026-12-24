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
const INLINE_MAX = 32 * 1024;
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

async function uploadFile(ctx: ActionCtx, userId: string, buf: ArrayBuffer): Promise<string> {
  const { fileId, url, method, contentType } = await ctx.runMutation(
    components.files.lib.generateUploadUrl,
    { userId, contentType: "application/octet-stream" },
  );
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": contentType },
    body: buf,
  });
  if (!res.ok) {
    await ctx.runMutation(components.files.lib.deleteFiles, { userId, fileIds: [fileId] }).catch(() => {});
    throw new Error(`File upload failed (${res.status})`);
  }
  if (method === "POST") {
    const { storageId } = (await res.json()) as { storageId?: string };
    if (!storageId) {
      await ctx.runMutation(components.files.lib.deleteFiles, { userId, fileIds: [fileId] }).catch(() => {});
      throw new Error("File upload response missing storageId");
    }
    await ctx.runMutation(components.files.lib.getFile, { userId, fileId, storageId });
  }
  return fileId;
}

async function downloadFile(ctx: ActionCtx, userId: string, fileId: string): Promise<Uint8Array<ArrayBuffer>> {
  const { url } = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`File download failed (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function cleanupFiles(ctx: ActionCtx, userId: string, fileIds: string[]) {
  if (fileIds.length === 0) return;
  await ctx.runMutation(components.files.lib.deleteFiles, { userId, fileIds }).catch(() => {});
}

const createPersistence = (ctx: ActionCtx, userId: string, threadId: string): Persistence => ({
  async load() {
    const state = await ctx.runQuery(components.agentV2.persistence.load, { threadId });
    const [cpData, journal] = await Promise.all([
      state.checkpointFileId && state.checkpointThrough
        ? downloadFile(ctx, userId, state.checkpointFileId)
        : Promise.resolve(undefined),
      Promise.all(
        state.records.map(async (r) => {
          const bytes = r.data
            ? new Uint8Array(r.data)
            : r.fileId
              ? await downloadFile(ctx, userId, r.fileId)
              : undefined;
          return bytes ? { cursor: r.cursor, data: bytes } : null;
        }),
      ),
    ]);
    const valid = journal.filter(
      (x): x is { cursor: string; data: Uint8Array<ArrayBuffer> } => x !== null,
    );
    return {
      ...(cpData && state.checkpointThrough && { checkpoint: { through: state.checkpointThrough, data: cpData } }),
      ...(valid.length && { journal: valid }),
      head: state.headCursor,
    };
  },
  async append({ expected, idempotencyKey, data }) {
    const buf = toBuf(data);
    const big = buf.byteLength > INLINE_MAX;
    const fileId = big ? await uploadFile(ctx, userId, buf) : undefined;
    let res;
    try {
      res = await ctx.runMutation(components.agentV2.persistence.append, {
        userId,
        threadId,
        expected,
        idempotencyKey,
        ...(big ? { fileId } : { data: buf }),
      });
    } catch (err) {
      if (fileId) await cleanupFiles(ctx, userId, [fileId]);
      throw err;
    }
    await cleanupFiles(ctx, userId, res.staleFileIds);
    if (!res.ok) throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
    return { cursor: res.cursor };
  },
  async saveCheckpoint({ through, data }) {
    const fileId = await uploadFile(ctx, userId, toBuf(data));
    let staleFileIds: string[];
    try {
      ({ staleFileIds } = await ctx.runMutation(components.agentV2.persistence.saveCheckpoint, {
        userId,
        threadId,
        through,
        fileId,
      }));
    } catch (err) {
      await cleanupFiles(ctx, userId, [fileId]);
      throw err;
    }
    await cleanupFiles(ctx, userId, staleFileIds);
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
      persistence: createPersistence(ctx, userId, threadId),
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
