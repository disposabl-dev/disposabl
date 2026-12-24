"use node";

import { AIBudget } from "@convex-dev/ai-budget";
import { compressUIMessageChunks, DeltaStreamer, type AgentComponent } from "@convex-dev/agent";
import { ConvexError, v } from "convex/values";
import {
  createFxEngine,
  FxFencedError,
  type FxCustomProviderDefinition,
  type FxCustomProviderModel,
  type FxEngineTurn,
  type FxFetch,
  type FxObserve,
  type FxPromptBlock,
  type FxStopReason,
  type FxTool,
  type Persistence,
} from "libfx";
import { components } from "../_generated/api";
import { env, internalAction, type ActionCtx } from "../_generated/server";
import { createBashTool } from "./tools/bash";
import { createWebSearchTool } from "./tools/webSearch";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const MODEL_ID = "subquadratic/subq-savant-1.5";
const MODEL_CONTEXT_WINDOW = 4_194_304;
const INLINE_MAX = 32 * 1024;
const YIELD_BUDGET_MS = 270_000;
const HALT_POLL_MS = 1_500;
const MAX_OUTPUT_CONTINUATIONS = 16;
const MAX_BUDGET_TEXT = 8_000;
const STOPPED_TEXT = "Stopped by user";
const FAIL_TEXT = "Generation failed";
const REFUSED_TEXT = "Request was refused by the model.";
const EMPTY_PROMPT_ERR = "No prompt text to answer";
const BASE_INSTRUCTIONS =
  "You are Disposabl, a helpful software engineering assistant with access to a persistent Linux sandbox via `bash` and live web search via `web_search`.";

const aiBudget = new AIBudget(components.aiBudget, { defaultModel: MODEL_ID });

const REASONING_EFFORTS = {
  low: { reasoning: { effort: "low" } },
  medium: { reasoning: { effort: "medium" } },
  high: { reasoning: { effort: "high" } },
  max: { reasoning: { effort: "max" } },
};

// Setting contextWindow enables libfx's built-in automatic context compaction.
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
    userMessageId: v.string(),
    assistantMessageId: v.string(),
    order: v.number(),
    nextStepIndex: v.number(),
    resume: v.boolean(),
    outputContinuations: v.number(),
  }),
);

type StepUsage = {
  promptTokens: number;
  completionTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  hasAny: boolean;
};

type AssistantPart =
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown };

type ToolResultRecord = {
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError: boolean;
};

const toBuf = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const decodeBody = (body: RequestInit["body"]): string | null =>
  typeof body === "string"
    ? body
    : body instanceof Uint8Array || body instanceof ArrayBuffer
      ? new TextDecoder().decode(body)
      : null;

const detectImageMime = (b: Uint8Array): string | null => {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
    return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38)
    return "image/gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return "image/webp";
  return null;
};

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

async function buildPromptBlocks(
  ctx: ActionCtx,
  userId: string,
  content: unknown,
): Promise<FxPromptBlock[]> {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed ? [{ type: "text", text: trimmed }] : [];
  }
  if (!Array.isArray(content)) return [];

  const blocks = await Promise.all(
    content.map(async (part): Promise<FxPromptBlock | null> => {
      if (!part || typeof part !== "object") return null;
      const rec = part as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string") {
        return rec.text.trim() ? { type: "text", text: rec.text } : null;
      }
      if (rec.type !== "file") return null;
      const fileId = (rec.data as { reference?: { disposabl?: string } } | undefined)?.reference
        ?.disposabl;
      if (!fileId) return null;
      const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
      const mediaType =
        (typeof rec.mediaType === "string" ? rec.mediaType : info.contentType) ||
        "application/octet-stream";
      const filename = typeof rec.filename === "string" ? rec.filename : fileId;
      if (/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) {
        const res = await fetch(info.url, { redirect: "error" });
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          const detected = detectImageMime(bytes);
          if (detected) return { type: "image", data: bytes, mimeType: detected };
        }
      }
      return {
        type: "text",
        text: `[Attached file (${mediaType}): ${filename} (fileId: ${fileId}) — ${info.url}]`,
      };
    }),
  );
  return blocks.filter((b): b is FxPromptBlock => b !== null);
}

function summarizeBudgetMessages(rawMessages: unknown): Array<{ role: string; content: string }> {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages.slice(-8).map((m) => {
    const rec = m && typeof m === "object" ? (m as Record<string, unknown>) : {};
    const role = typeof rec.role === "string" ? rec.role : "user";
    const text =
      typeof rec.content === "string"
        ? rec.content
        : Array.isArray(rec.content)
          ? rec.content
              .map((p) => {
                if (!p || typeof p !== "object") return "";
                const part = p as { type?: string; text?: string };
                if (part.type === "text") return String(part.text ?? "");
                return part.type ? `[${part.type}]` : "";
              })
              .filter(Boolean)
              .join(" ")
          : "";
    return { role, content: text.slice(0, 2_000) };
  });
}

function mapFinishReason(
  stopReason: FxStopReason,
): "stop" | "length" | "content-filter" | "tool-calls" | "other" | "interrupted" {
  switch (stopReason) {
    case "end_turn":
      return "stop";
    case "max_output_tokens":
      return "length";
    case "refused":
      return "content-filter";
    case "cancelled":
      return "interrupted";
    case "yielded":
    case "max_model_turns":
      return "other";
  }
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

async function downloadFile(
  ctx: ActionCtx,
  userId: string,
  fileId: string,
): Promise<Uint8Array<ArrayBuffer>> {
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

function createOpenRouterRuntime(p: {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
  order: number;
  stepIndex: number;
  appId?: string;
  usage: StepUsage;
  pendingSettles: Array<Promise<unknown>>;
}): {
  definition: FxCustomProviderDefinition;
  apiKey: string;
  fetch: FxFetch;
  observe: FxObserve;
} {
  const apiKey = env.OPENROUTER_API_KEY.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is empty.");
  const referer = env.CONVEX_SITE_URL || "https://disposabl.dev";

  let callSeq = 0;
  let activePurpose = "agent";

  const observe: FxObserve = {
    onEvent(ev) {
      if (ev.type === "model.start") {
        activePurpose = ev.data.purpose;
      }
    },
  };

  const trackedFetch: FxFetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("HTTP-Referer", referer);
    headers.set("X-Title", "Disposabl");

    if (!input.endsWith("/chat/completions") || !init?.body) {
      return fetch(input, { ...init, headers, redirect: "manual" });
    }

    const purpose = activePurpose;
    const seq = ++callSeq;
    const t0 = Date.now();
    let model = MODEL_ID;
    let budgetMessages: Array<{ role: string; content: string }> = [];
    let nextBody: RequestInit["body"] = init.body;

    const raw = decodeBody(init.body);
    if (raw) {
      try {
        const body = JSON.parse(raw) as Record<string, unknown>;
        if (typeof body.model === "string" && body.model.trim()) model = body.model.trim();
        budgetMessages = summarizeBudgetMessages(body.messages);
        Object.assign(body, {
          user: p.userId,
          prompt_cache_key: p.threadId,
          cache_control: body.cache_control ?? { type: "ephemeral" },
          ...(Array.isArray(body.tools) &&
            body.tools.length > 0 &&
            body.tool_choice === undefined && { tool_choice: "auto" }),
        });
        nextBody = JSON.stringify(body);
      } catch {
        /* pass through */
      }
    }

    const tags = [
      { dimension: "kind", value: "ai" },
      { dimension: "provider", value: "openrouter" },
      { dimension: "purpose", value: purpose },
      { dimension: "thread", value: p.threadId },
      ...(p.appId ? [{ dimension: "app", value: p.appId }] : []),
    ];

    const begun = await aiBudget.begin(p.ctx, {
      userId: p.userId,
      model,
      action: `agent.v2.${purpose}`,
      messages: budgetMessages,
      tags,
      idempotencyKey: `v2:${p.threadId}:o${p.order}:s${p.stepIndex}:c${seq}`,
    });
    if (!begun.allowed) {
      throw new ConvexError(begun.reason || "AI budget limit reached.");
    }

    const requestId = begun.requestId;
    let settled = false;
    const settleOnce = (data: {
      promptTokens?: number;
      completionTokens?: number;
      cachedTokens?: number;
      cachedWriteTokens?: number;
      costNanos?: number;
      responseText?: string;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      p.pendingSettles.push(
        aiBudget
          .settle(p.ctx, {
            requestId,
            latencyMs: Date.now() - t0,
            ...(data.promptTokens !== undefined ? { promptTokens: data.promptTokens } : {}),
            ...(data.completionTokens !== undefined
              ? { completionTokens: data.completionTokens }
              : {}),
            ...(data.cachedTokens !== undefined ? { cachedTokens: data.cachedTokens } : {}),
            ...(data.cachedWriteTokens !== undefined
              ? { cachedWriteTokens: data.cachedWriteTokens }
              : {}),
            ...(data.costNanos !== undefined ? { costNanos: data.costNanos } : {}),
            ...(data.responseText ? { responseText: data.responseText } : {}),
            ...(data.error ? { error: data.error.slice(0, 400) } : {}),
          })
          .catch(() => {}),
      );
    };

    let res: Response;
    try {
      res = await fetch(input, { ...init, headers, body: nextBody, redirect: "manual" });
    } catch (err) {
      settleOnce({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    }

    if (!res.ok || !res.body) {
      const errText = await res.clone().text().catch(() => "");
      settleOnce({ error: `HTTP ${res.status}: ${errText.slice(0, 300)}` });
      return res;
    }

    type UsageShape = {
      prompt_tokens?: number;
      completion_tokens?: number;
      cost?: number;
      prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
      completion_tokens_details?: { reasoning_tokens?: number };
    };

    const extractUsageFields = (u?: UsageShape) => {
      if (!u) return {};
      const pt = typeof u.prompt_tokens === "number" ? u.prompt_tokens : undefined;
      const ct = typeof u.completion_tokens === "number" ? u.completion_tokens : undefined;
      const cached =
        typeof u.prompt_tokens_details?.cached_tokens === "number"
          ? u.prompt_tokens_details.cached_tokens
          : undefined;
      const cacheWrite =
        typeof u.prompt_tokens_details?.cache_write_tokens === "number"
          ? u.prompt_tokens_details.cache_write_tokens
          : undefined;
      const reasoning =
        typeof u.completion_tokens_details?.reasoning_tokens === "number"
          ? u.completion_tokens_details.reasoning_tokens
          : undefined;
      const nanos =
        typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0
          ? Math.round(u.cost * 1e9)
          : undefined;
      return { pt, ct, cached, cacheWrite, reasoning, nanos };
    };

    const addStepUsage = (u: {
      pt?: number;
      ct?: number;
      cached?: number;
      reasoning?: number;
    }) => {
      if (u.pt !== undefined) {
        p.usage.promptTokens += u.pt;
        p.usage.hasAny = true;
      }
      if (u.ct !== undefined) {
        p.usage.completionTokens += u.ct;
        p.usage.hasAny = true;
      }
      if (u.cached !== undefined) {
        p.usage.cachedInputTokens += u.cached;
        p.usage.hasAny = true;
      }
      if (u.reasoning !== undefined) {
        p.usage.reasoningTokens += u.reasoning;
        p.usage.hasAny = true;
      }
    };

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream")) {
      const cloned = res.clone();
      p.pendingSettles.push(
        cloned
          .json()
          .then((json: { choices?: Array<{ message?: { content?: string } }>; usage?: UsageShape }) => {
            const u = extractUsageFields(json.usage);
            addStepUsage(u);
            const content =
              typeof json.choices?.[0]?.message?.content === "string"
                ? json.choices[0].message.content.slice(0, MAX_BUDGET_TEXT)
                : undefined;
            settleOnce({
              promptTokens: u.pt,
              completionTokens: u.ct,
              cachedTokens: u.cached,
              cachedWriteTokens: u.cacheWrite,
              costNanos: u.nanos,
              responseText: content,
            });
          })
          .catch(() => settleOnce({})),
      );
      return res;
    }

    // Lossless SSE sniff to capture OpenRouter authoritative cost + full token breakdown.
    const decoder = new TextDecoder();
    let lineBuf = "";
    let responseText = "";
    let latestUsage: ReturnType<typeof extractUsageFields> = {};

    const parseLines = (text: string) => {
      lineBuf += text;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const json = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
            usage?: UsageShape;
          };
          const delta = json.choices?.[0]?.delta?.content;
          if (delta && responseText.length < MAX_BUDGET_TEXT) {
            responseText += delta.slice(0, MAX_BUDGET_TEXT - responseText.length);
          }
          if (json.usage) {
            latestUsage = { ...latestUsage, ...extractUsageFields(json.usage) };
          }
        } catch {
          /* ignore non-JSON SSE lines */
        }
      }
    };

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        parseLines(decoder.decode(chunk, { stream: true }));
      },
      flush() {
        parseLines(`${decoder.decode()}\n`);
        addStepUsage(latestUsage);
        settleOnce({
          promptTokens: latestUsage.pt,
          completionTokens: latestUsage.ct,
          cachedTokens: latestUsage.cached,
          cachedWriteTokens: latestUsage.cacheWrite,
          costNanos: latestUsage.nanos,
          responseText,
        });
      },
    });

    void res.body.pipeTo(writable).catch((err) => {
      addStepUsage(latestUsage);
      settleOnce({
        promptTokens: latestUsage.pt,
        completionTokens: latestUsage.ct,
        cachedTokens: latestUsage.cached,
        cachedWriteTokens: latestUsage.cacheWrite,
        costNanos: latestUsage.nanos,
        responseText,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    return new Response(readable, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };

  return {
    apiKey,
    observe,
    fetch: trackedFetch,
    definition: {
      name: "openrouter",
      baseUrl: OPENROUTER_BASE_URL,
      models: { [MODEL_ID]: OPENROUTER_MODEL_SPEC },
      modelDefaults: OPENROUTER_MODEL_SPEC,
      titleModel: MODEL_ID,
      visionModel: MODEL_ID,
    },
  };
}

function buildTools(p: {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
  metadata?: Record<string, unknown>;
  isHalted: () => Promise<boolean> | boolean;
}): FxTool[] {
  return [
    createBashTool({
      ctx: p.ctx,
      userId: p.userId,
      threadId: p.threadId,
      isHalted: p.isHalted,
    }),
    createWebSearchTool({
      ctx: p.ctx,
      userId: p.userId,
      threadId: p.threadId,
      modelId: MODEL_ID,
      metadata: p.metadata,
      isHalted: p.isHalted,
    }),
  ];
}

function formatAssistantContent(parts: AssistantPart[]): string | AssistantPart[] {
  if (parts.length === 0) return "";
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts;
}

function formatStepUsage(usage: StepUsage) {
  if (!usage.hasAny) return undefined;
  return {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.promptTokens + usage.completionTokens,
    ...(usage.cachedInputTokens > 0 ? { cachedInputTokens: usage.cachedInputTokens } : {}),
    ...(usage.reasoningTokens > 0 ? { reasoningTokens: usage.reasoningTokens } : {}),
  };
}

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
    },
  ) => {
    const initialCtx = await ctx.runQuery(components.agentV2.workflow.getTurnContext, {
      threadId,
      assistantMessageId,
      ...(!resume && outputContinuations === 0 ? { userMessageId } : {}),
    });
    if (initialCtx.stopped) return { kind: "done" as const };

    let promptBlocks: FxPromptBlock[] =
      outputContinuations > 0 ? [{ type: "text", text: "Continue." }] : [];
    if (!resume && outputContinuations === 0) {
      promptBlocks = await buildPromptBlocks(ctx, userId, initialCtx.promptContent);
      if (promptBlocks.length === 0) {
        await ctx.runMutation(components.agentV2.workflow.commitStep, {
          userId,
          threadId,
          assistantMessageId,
          order,
          status: "failed",
          content: EMPTY_PROMPT_ERR,
          error: EMPTY_PROMPT_ERR,
          finishReason: "error",
        });
        return { kind: "done" as const };
      }
    }

    const appId =
      typeof initialCtx.metadata?.appId === "string" && initialCtx.metadata.appId.trim()
        ? initialCtx.metadata.appId.trim()
        : undefined;
    const stepUsage: StepUsage = {
      promptTokens: 0,
      completionTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      hasAny: false,
    };
    const pendingSettles: Array<Promise<unknown>> = [];

    const openRouter = createOpenRouterRuntime({
      ctx,
      userId,
      threadId,
      order,
      stepIndex,
      appId,
      usage: stepUsage,
      pendingSettles,
    });
    const yieldAt = Date.now() + YIELD_BUDGET_MS;
    const ctrl = new AbortController();
    const tools = buildTools({
      ctx,
      userId,
      threadId,
      metadata: initialCtx.metadata,
      isHalted: async () =>
        ctrl.signal.aborted ||
        (
          await ctx.runQuery(components.agentV2.workflow.getTurnContext, {
            threadId,
            assistantMessageId,
          })
        ).stopped,
    });

    const engine = await createFxEngine({
      provider: openRouter.definition,
      model: { id: MODEL_ID, effort: "max" },
      sessionId: threadId,
      instructions: BASE_INSTRUCTIONS,
      tools,
      credentials: async () => ({ apiKey: openRouter.apiKey }),
      fetch: openRouter.fetch,
      observe: openRouter.observe,
      persistence: createPersistence(ctx, userId, threadId),
    });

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

    const parts: AssistantPart[] = [];
    const toolResults: ToolResultRecord[] = [];
    const steeredIds = new Set<string>();
    let activeOrder = order;
    let textSeq = 0;
    let reasoningSeq = 0;
    let textId: string | null = null;
    let reasoningId: string | null = null;
    let currentText = "";
    let currentReasoning = "";
    let handedOff = false;
    let lastPoll = Date.now();

    const flushReasoning = async () => {
      if (reasoningId) {
        await streamer.addParts([{ type: "reasoning-end", id: reasoningId }]);
        reasoningId = null;
      }
      if (currentReasoning) {
        parts.push({ type: "reasoning", text: currentReasoning });
        currentReasoning = "";
      }
    };

    const flushText = async () => {
      if (textId) {
        await streamer.addParts([{ type: "text-end", id: textId }]);
        textId = null;
      }
      if (currentText) {
        parts.push({ type: "text", text: currentText });
        currentText = "";
      }
    };

    const pollControl = async (): Promise<boolean> => {
      const state = await ctx.runQuery(components.agentV2.workflow.getTurnContext, {
        threadId,
        assistantMessageId,
        afterOrder: activeOrder,
      });
      if (state.stopped) return true;
      for (const queued of state.queuedUserMessages) {
        if (steeredIds.has(queued.id)) continue;
        const steerText = extractText(queued.content).trim();
        if (!steerText || !fxTurn) continue;
        try {
          await fxTurn.steer(steerText, queued.id);
          steeredIds.add(queued.id);
          activeOrder = Math.max(activeOrder, queued.order);
        } catch {
          // Turn is already concluding; drain after turn finishes.
        }
      }
      return false;
    };

    try {
      await streamer.getStreamId();
      const onAmbiguous = () => undefined;
      fxTurn = resume ? engine.resume({ yieldAt, signal: ctrl.signal, onAmbiguous }) : null;
      if (!fxTurn) {
        if (resume) {
          await streamer.finish().catch(() => {});
          await ctx.runMutation(components.agentV2.workflow.commitStep, {
            userId,
            threadId,
            assistantMessageId,
            order,
            status: "success",
            content: "",
            model: MODEL_ID,
            provider: "openrouter",
            finishReason: "stop",
          });
          return { kind: "done" as const };
        }
        fxTurn = engine.prompt(promptBlocks, {
          turnId: `order_${order}_s${stepIndex}`,
          yieldAt,
          signal: ctrl.signal,
          onAmbiguous,
        });
      }

      for await (const ev of fxTurn) {
        if (ev.type === "reasoning_delta") {
          await flushText();
          if (!reasoningId) {
            reasoningId = `reasoning-${stepIndex + 1}-${++reasoningSeq}`;
            await streamer.addParts([{ type: "reasoning-start", id: reasoningId }]);
          }
          currentReasoning += ev.delta;
          await streamer.addParts([{ type: "reasoning-delta", id: reasoningId, delta: ev.delta }]);
        } else if (ev.type === "text_delta") {
          await flushReasoning();
          if (!textId) {
            textId = `text-${stepIndex + 1}-${++textSeq}`;
            await streamer.addParts([{ type: "text-start", id: textId }]);
          }
          currentText += ev.delta;
          await streamer.addParts([{ type: "text-delta", id: textId, delta: ev.delta }]);
        } else if (ev.type === "tool_start") {
          await flushReasoning();
          await flushText();
          const input = ev.input ?? (ev.inputTruncated ? { preview: ev.inputPreview } : {});
          parts.push({ type: "tool-call", toolCallId: ev.id, toolName: ev.name, input });
          await streamer.addParts([
            { type: "tool-input-available", toolCallId: ev.id, toolName: ev.name, input },
          ]);
        } else if (ev.type === "tool_end") {
          let output: unknown = ev.content ?? "";
          if (typeof ev.content === "string") {
            try {
              output = JSON.parse(ev.content);
            } catch {
              /* keep string */
            }
          }
          toolResults.push({
            toolCallId: ev.id,
            toolName: ev.name,
            output,
            isError: ev.isError,
          });
          await streamer.addParts([
            ev.isError
              ? {
                  type: "tool-output-error",
                  toolCallId: ev.id,
                  errorText: typeof output === "string" ? output : JSON.stringify(output),
                }
              : { type: "tool-output-available", toolCallId: ev.id, output },
          ]);
          lastPoll = Date.now();
          if (ctrl.signal.aborted || (await pollControl())) {
            fxTurn.cancel();
            ctrl.abort(STOPPED_TEXT);
            break;
          }
          if (Date.now() >= yieldAt) {
            handedOff = true;
            fxTurn.cancel({ reason: "handoff" });
            break;
          }
        }

        if (
          ctrl.signal.aborted ||
          (Date.now() - lastPoll >= HALT_POLL_MS && ((lastPoll = Date.now()), await pollControl()))
        ) {
          fxTurn.cancel();
          ctrl.abort(STOPPED_TEXT);
          break;
        }
      }

      await flushReasoning();
      await flushText();

      if (ctrl.signal.aborted || (await pollControl())) {
        await fxTurn.result.catch(() => null);
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }

      const res = await fxTurn.result.catch((err) => {
        if (handedOff) return { stopReason: "yielded" as const, usage: {} };
        throw err;
      });
      if (!handedOff && res.stopReason === "cancelled") {
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }

      await streamer.finish().catch(() => {});
      const usagePayload = formatStepUsage(stepUsage);
      const content = formatAssistantContent(parts);

      if (res.stopReason === "refused") {
        await ctx.runMutation(components.agentV2.workflow.commitStep, {
          userId,
          threadId,
          assistantMessageId,
          order,
          status: "failed",
          content: typeof content === "string" && !content ? REFUSED_TEXT : content,
          error: REFUSED_TEXT,
          model: MODEL_ID,
          provider: "openrouter",
          finishReason: "content-filter",
          ...(usagePayload ? { usage: usagePayload } : {}),
          ...(toolResults.length > 0 ? { toolResults } : {}),
        });
        return { kind: "done" as const };
      }

      const shouldYield = handedOff || res.stopReason === "yielded";
      const shouldContinueOutput =
        res.stopReason === "max_output_tokens" && outputContinuations < MAX_OUTPUT_CONTINUATIONS;

      if (shouldYield || shouldContinueOutput) {
        const committed = await ctx.runMutation(components.agentV2.workflow.commitStep, {
          userId,
          threadId,
          assistantMessageId,
          order,
          status: "success",
          content,
          model: MODEL_ID,
          provider: "openrouter",
          finishReason: shouldYield ? "tool-calls" : "length",
          ...(usagePayload ? { usage: usagePayload } : {}),
          ...(toolResults.length > 0 ? { toolResults } : {}),
          ...(activeOrder > order ? { activeOrder } : {}),
          createNextPending: true,
        });
        if (!committed.committed || !committed.nextAssistantMessageId) return { kind: "done" as const };
        return {
          kind: "continue" as const,
          userMessageId,
          assistantMessageId: committed.nextAssistantMessageId,
          order: activeOrder,
          nextStepIndex: stepIndex + 1,
          resume: shouldYield,
          outputContinuations: shouldContinueOutput ? outputContinuations + 1 : outputContinuations,
        };
      }

      // Check for queued user messages that arrived while this turn was finishing.
      const postState = await ctx.runQuery(components.agentV2.workflow.getTurnContext, {
        threadId,
        assistantMessageId,
        afterOrder: activeOrder,
      });
      if (postState.stopped) return { kind: "done" as const };
      const nextQueued = postState.queuedUserMessages.find((m) => !steeredIds.has(m.id));

      const committed = await ctx.runMutation(components.agentV2.workflow.commitStep, {
        userId,
        threadId,
        assistantMessageId,
        order,
        status: "success",
        content,
        model: MODEL_ID,
        provider: "openrouter",
        finishReason: mapFinishReason(res.stopReason),
        ...(usagePayload ? { usage: usagePayload } : {}),
        ...(toolResults.length > 0 ? { toolResults } : {}),
        ...(activeOrder > order ? { activeOrder } : {}),
        ...(nextQueued ? { createNextPending: true, nextOrder: nextQueued.order } : {}),
      });
      if (nextQueued && committed.committed && committed.nextAssistantMessageId) {
        return {
          kind: "continue" as const,
          userMessageId: nextQueued.id,
          assistantMessageId: committed.nextAssistantMessageId,
          order: nextQueued.order,
          nextStepIndex: stepIndex + 1,
          resume: false,
          outputContinuations: 0,
        };
      }

      return { kind: "done" as const };
    } catch (err) {
      await fxTurn?.result.catch(() => null);
      if (err instanceof FxFencedError) {
        await streamer.fail("Session handed off").catch(() => {});
        return { kind: "done" as const };
      }
      if (ctrl.signal.aborted || (await pollControl().catch(() => false))) {
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }
      const message = err instanceof Error ? err.message : FAIL_TEXT;
      await streamer.fail(message).catch(() => {});
      if (err instanceof ConvexError) {
        const errText = typeof err.data === "string" ? err.data : message;
        await ctx.runMutation(components.agentV2.workflow.commitStep, {
          userId,
          threadId,
          assistantMessageId,
          order,
          status: "failed",
          content: errText,
          error: errText,
          model: MODEL_ID,
          provider: "openrouter",
          finishReason: "error",
        });
        return { kind: "done" as const };
      }
      throw err;
    } finally {
      await Promise.allSettled(pendingSettles);
      await engine.close().catch(() => {});
    }
  },
});
