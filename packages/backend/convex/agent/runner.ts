"use node";
import { compressUIMessageChunks, DeltaStreamer, type AgentComponent } from "@convex-dev/agent";
import type { UIMessageChunk } from "ai";
import { ConvexError, v } from "convex/values";
import {
  createFxEngine,
  FxFencedError,
  type FxEngineTurn,
  type FxPromptBlock,
  type FxStopReason,
  type Persistence,
} from "libfx";
import { components, internal } from "../_generated/api";
import { internalAction, type ActionCtx } from "../_generated/server";
import { journalWriteKey, type JournalRecoveryMode } from "../components/agent/journal";
import { BASE_INSTRUCTIONS, FAIL_TEXT, STOPPED_TEXT } from "../components/agent/constants";
import { convexErrorMessage, detectImageMime } from "../lib/core";
import { createAppTool } from "./createApp";
import { createImageGenerationTool } from "./imageGen";
import {
  createOpenRouterRuntime,
  formatUpstreamProviderError,
  MODEL_ID,
  type StepUsage,
} from "./openRouter";
import { createSandboxRuntime, prepareTurn } from "./sandbox";
import {
  createParallelWebSearchTool,
  getParallelApiKey,
  shouldUseDirectParallelSearch,
} from "./webSearch";

const INLINE_MAX = 32 * 1024,
  YIELD_BUDGET_MS = 270_000,
  TOOLS_PER_STEP = 12,
  HALT_POLL_MS = 1_500,
  MAX_OUTPUT_CONTINUATIONS = 16,
  REFUSED_TEXT = "Request was refused by the model.";
const toBuf = (b: Uint8Array) =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

async function buildPromptBlocks(
  ctx: ActionCtx,
  userId: string,
  content: unknown,
): Promise<FxPromptBlock[]> {
  if (typeof content === "string")
    return content.trim() ? [{ type: "text", text: content.trim() }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = await Promise.all(
    content.map(async (part): Promise<FxPromptBlock | null> => {
      if (!part || typeof part !== "object") return null;
      const rec = part as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string")
        return rec.text.trim() ? { type: "text", text: rec.text } : null;
      if (rec.type !== "file") return null;
      const fileId = (rec.data as { reference?: { disposabl?: string } } | undefined)?.reference
        ?.disposabl;
      if (!fileId) return null;
      const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
      const mediaType =
        (typeof rec.mediaType === "string" ? rec.mediaType : info.contentType) ||
        "application/octet-stream";
      if (/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) {
        const res = await fetch(info.url, {
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer()),
            mimeType = detectImageMime(bytes);
          if (mimeType) return { type: "image", data: bytes, mimeType };
        }
      }
      return {
        type: "text",
        text: `[Attached file (${mediaType}): ${typeof rec.filename === "string" ? rec.filename : fileId} (fileId: ${fileId}) — ${info.url}]`,
      };
    }),
  );
  return blocks.filter((b): b is FxPromptBlock => b !== null);
}

const createPersistence = (ctx: ActionCtx, threadId: string, turnId: string) => {
  let recoveryMode: JournalRecoveryMode = "none";
  let cursor: string | null = null;
  let bytes = 0;

  const fetchBytes = async (url: string) => {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`Blob download failed (${r.status})`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const uploadBlob = async (buf: ArrayBuffer) => {
    const url = await ctx.runMutation(components.agent.persistence.generateUploadUrl, {});
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: buf,
      signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) throw new Error(`Blob upload failed (${r.status})`);
    const { storageId } = (await r.json()) as { storageId?: string };
    if (!storageId) throw new Error("Blob upload response missing storageId");
    return storageId;
  };
  const deleteBlob = (storageId: string) =>
    ctx.runMutation(components.agent.persistence.deleteUpload, { storageId }).catch(() => {});
  const store: Persistence = {
    async load() {
      const state = await ctx.runQuery(components.agent.persistence.load, { threadId });
      const head = state.records.at(-1)?.cursor ?? state.checkpointThrough;
      if (recoveryMode !== "none" && cursor !== head)
        throw new FxFencedError("Journal changed during recovery");
      cursor = head;
      const includeCheckpoint = recoveryMode !== "full";
      const [cpData, journal] = await Promise.all([
        includeCheckpoint && state.checkpointUrl && state.checkpointThrough
          ? fetchBytes(state.checkpointUrl)
          : Promise.resolve(undefined),
        Promise.all(
          (recoveryMode !== "none" ? [] : state.records).map(async (r) => {
            const bytes = r.data
              ? new Uint8Array(r.data)
              : r.url
                ? await fetchBytes(r.url)
                : undefined;
            return bytes ? { cursor: r.cursor, data: bytes } : null;
          }),
        ),
      ]);
      const valid = journal.filter(
        (x): x is { cursor: string; data: Uint8Array<ArrayBuffer> } => x !== null,
      );
      return {
        ...(cpData &&
          state.checkpointThrough && {
            checkpoint: { through: state.checkpointThrough, data: cpData },
          }),
        ...(valid.length && { journal: valid }),
        head,
      };
    },
    async append({ expected, idempotencyKey, data }) {
      const buf = toBuf(data),
        big = buf.byteLength > INLINE_MAX,
        storageId = big ? await uploadBlob(buf) : undefined;
      let res;
      try {
        res = await ctx.runMutation(components.agent.persistence.append, {
          threadId,
          expected,
          // A new prompt can atomically supersede an unreadable tail (or an
          // oversized checkpoint). Keep prior records until the next checkpoint.
          idempotencyKey: journalWriteKey(turnId, idempotencyKey, recoveryMode),
          ...(big ? { storageId } : { data: buf }),
        });
      } catch (err) {
        if (storageId) await deleteBlob(storageId);
        throw err;
      }
      if (!res.ok) throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
      recoveryMode = "none";
      bytes += data.byteLength;
      return { cursor: res.cursor };
    },
    async saveCheckpoint({ through, data }) {
      const storageId = await uploadBlob(toBuf(data));
      try {
        await ctx.runMutation(components.agent.persistence.saveCheckpoint, {
          threadId,
          through,
          storageId,
        });
      } catch (err) {
        await deleteBlob(storageId);
        throw err;
      }
    },
  };
  return {
    store,
    bytesWritten: () => bytes,
    recover: (dropCheckpoint = false) => {
      recoveryMode = dropCheckpoint ? "full" : "tail";
    },
  };
};

type AssistantPart =
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown };
type ToolResultRecord = { toolCallId: string; toolName: string; output: unknown; isError: boolean };
type TurnEvent = FxEngineTurn extends AsyncIterable<infer T> ? T : never;
type FinishReason =
  "stop" | "length" | "content-filter" | "tool-calls" | "error" | "other" | "interrupted";
const mapFinishReason = (r: FxStopReason): FinishReason =>
  r === "end_turn"
    ? "stop"
    : r === "max_output_tokens"
      ? "length"
      : r === "refused"
        ? "content-filter"
        : r === "cancelled"
          ? "interrupted"
          : "other";

function collectOutput(streamer: DeltaStreamer<UIMessageChunk>, stepIndex: number) {
  const parts: AssistantPart[] = [],
    toolResults: ToolResultRecord[] = [];
  const open = {
    text: { seq: 0, id: null as string | null, buf: "" },
    reasoning: { seq: 0, id: null as string | null, buf: "" },
  };
  const flushKind = async (kind: "text" | "reasoning") => {
    const s = open[kind];
    if (s.id) {
      await streamer.addParts([
        kind === "text" ? { type: "text-end", id: s.id } : { type: "reasoning-end", id: s.id },
      ]);
      s.id = null;
    }
    if (s.buf) {
      parts.push({ type: kind, text: s.buf });
      s.buf = "";
    }
  };
  const pushDelta = async (kind: "text" | "reasoning", delta: string) => {
    await flushKind(kind === "text" ? "reasoning" : "text");
    const s = open[kind];
    if (!s.id) {
      s.id = `${kind}-${stepIndex + 1}-${++s.seq}`;
      await streamer.addParts([
        kind === "text" ? { type: "text-start", id: s.id } : { type: "reasoning-start", id: s.id },
      ]);
    }
    s.buf += delta;
    await streamer.addParts([
      kind === "text"
        ? { type: "text-delta", id: s.id, delta }
        : { type: "reasoning-delta", id: s.id, delta },
    ]);
  };
  return {
    parts,
    toolResults,
    flush: async () => {
      await flushKind("reasoning");
      await flushKind("text");
    },
    async push(ev: TurnEvent) {
      if (ev.type === "reasoning_delta") return pushDelta("reasoning", ev.delta);
      if (ev.type === "text_delta") return pushDelta("text", ev.delta);
      if (ev.type === "tool_start") {
        await flushKind("reasoning");
        await flushKind("text");
        const input = ev.input ?? (ev.inputTruncated ? { preview: ev.inputPreview } : {});
        parts.push({ type: "tool-call", toolCallId: ev.id, toolName: ev.name, input });
        await streamer.addParts([
          { type: "tool-input-available", toolCallId: ev.id, toolName: ev.name, input },
        ]);
      } else if (ev.type === "tool_end") {
        let output: unknown = ev.content ?? "";
        if (typeof ev.content === "string")
          try {
            output = JSON.parse(ev.content);
          } catch {
            /* keep string */
          }
        toolResults.push({ toolCallId: ev.id, toolName: ev.name, output, isError: ev.isError });
        await streamer.addParts([
          ev.isError
            ? {
                type: "tool-output-error",
                toolCallId: ev.id,
                errorText: typeof output === "string" ? output : JSON.stringify(output),
              }
            : { type: "tool-output-available", toolCallId: ev.id, output },
        ]);
      }
    },
  };
}

export const runStep = internalAction({
  args: {
    userId: v.id("users"),
    threadId: v.string(),
    userMessageId: v.string(),
    assistantMessageId: v.string(),
    order: v.number(),
    stepIndex: v.number(),
    resume: v.boolean(),
    outputContinuations: v.number(),
  },
  returns: v.union(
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
  ),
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
    const done = { kind: "done" as const };
    let activeOrder = order,
      activeUserMessageId = userMessageId,
      yieldRequested = false,
      continuing = false,
      lastPoll = Date.now();
    const nextStep = (next: {
      assistantMessageId: string;
      order: number;
      resume: boolean;
      userMessageId?: string;
    }) => ({
      kind: "continue" as const,
      userMessageId: next.userMessageId ?? activeUserMessageId,
      assistantMessageId: next.assistantMessageId,
      order: next.order,
      resume: next.resume,
      nextStepIndex: stepIndex + 1,
      outputContinuations: outputContinuations + (next.resume ? 0 : 1),
    });
    const initialCtx = await ctx.runQuery(components.agent.workflow.getTurnContext, {
      threadId,
      assistantMessageId,
      includeStreams: true,
      ...(!resume && outputContinuations === 0 && { userMessageId }),
    });
    if (initialCtx.replay) return nextStep(initialCtx.replay);
    if (initialCtx.stopped || !initialCtx.streams) return done;

    const commit = (args: {
      status: "success" | "failed";
      content: string | AssistantPart[];
      finishReason: FinishReason;
      error?: string;
      usage?: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        cachedInputTokens?: number;
        reasoningTokens?: number;
      };
      toolResults?: ToolResultRecord[];
      continuation?: { resume: boolean };
      activeOrder?: number;
    }) =>
      ctx.runMutation(components.agent.workflow.commitStep, {
        userId,
        threadId,
        assistantMessageId,
        order,
        model: MODEL_ID,
        provider: "openrouter",
        ...args,
      });
    const fail = async (error: string) => {
      await commit({ status: "failed", content: error, error, finishReason: "error" });
      return done;
    };

    let login: Awaited<ReturnType<typeof prepareTurn>>;
    try {
      login = await prepareTurn(ctx, userId);
    } catch (err) {
      return fail(convexErrorMessage(err) ?? "Could not verify your account. Please retry.");
    }

    let promptBlocks: FxPromptBlock[] =
      outputContinuations > 0 ? [{ type: "text", text: "Continue." }] : [];
    if (!resume && outputContinuations === 0) {
      promptBlocks = await buildPromptBlocks(ctx, userId, initialCtx.promptContent);
      if (promptBlocks.length === 0) return fail("No prompt text to answer");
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
    const ctrl = new AbortController(),
      runId = crypto.randomUUID().slice(0, 12);
    const stopped = async () =>
      ctrl.signal.aborted ||
      (
        await ctx.runQuery(components.agent.workflow.getTurnContext, {
          threadId,
          assistantMessageId,
        })
      ).stopped;
    const openRouter = createOpenRouterRuntime({
      ctx,
      userId,
      threadId,
      runId,
      order,
      stepIndex,
      appId,
      usage: stepUsage,
      checkStopped: async () => {
        if (await stopped()) throw new ConvexError(STOPPED_TEXT);
      },
    });
    const isHalted = async () => {
      await openRouter.drain();
      return stopped();
    };
    const sandbox = createSandboxRuntime({ ctx, userId, login, isHalted }),
      parallelApiKey = getParallelApiKey();
    const tools = [
      createAppTool(ctx, userId, () => activeUserMessageId, isHalted),
      ...sandbox.tools,
      createImageGenerationTool({
        ctx,
        userId,
        threadId,
        runId,
        appId,
        apiKey: openRouter.apiKey,
        isHalted,
        files: sandbox.files,
      }),
      ...(shouldUseDirectParallelSearch(MODEL_ID, parallelApiKey)
        ? [
            createParallelWebSearchTool({
              ctx,
              userId,
              threadId,
              runId,
              appId,
              apiKey: parallelApiKey,
              isHalted,
            }),
          ]
        : []),
    ];
    const yieldAt = Date.now() + YIELD_BUDGET_MS;
    const turnId = `order_${order}_s${stepIndex}`;
    const journal = createPersistence(ctx, threadId, turnId);
    const openEngine = () => createFxEngine({
      provider: openRouter.definition,
      model: { id: MODEL_ID, effort: "high" },
      sessionId: threadId,
      instructions: BASE_INSTRUCTIONS,
      tools,
      credentials: async () => ({ apiKey: openRouter.apiKey }),
      fetch: openRouter.fetch,
      observe: openRouter.observe,
      persistence: journal.store,
      checkpointAfterBytes: 256 * 1024,
    });

    let engine: Awaited<ReturnType<typeof openEngine>> | undefined;
    let fxTurn: FxEngineTurn | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const streamer = new DeltaStreamer(
      { streams: initialCtx.streams } as unknown as AgentComponent,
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
    const failStream = async (reason: string) => {
        await streamer.fail(reason).catch(() => {});
        return done;
      },
      output = collectOutput(streamer, stepIndex);
    const pollControl = async () => {
      const state = await ctx.runQuery(components.agent.workflow.getTurnContext, {
        threadId,
        assistantMessageId,
        afterOrder: activeOrder,
      });
      if (state.stopped) return true;
      for (const q of state.queuedUserMessages) {
        if (!fxTurn || !q.content.trim()) break;
        try {
          await fxTurn.steer(q.content, q.id);
          activeOrder = q.order;
        } catch {
          break;
        }
      }
      return false;
    };

    try {
      try {
        engine = await openEngine();
      } catch (err) {
        const isTooLarge = (e: unknown) =>
          e instanceof Error && "code" in e && e.code === "FX_JOURNAL_TOO_LARGE";
        if (!isTooLarge(err)) throw err;
        // Never replay a continuation as a new prompt. User-visible messages
        // and files survive independently of the engine's private journal.
        if (resume || outputContinuations > 0)
          return fail(
            "This run grew too large. Send a new message to continue from your saved files.",
          );
        journal.recover(false);
        try {
          engine = await openEngine();
        } catch (cpErr) {
          if (!isTooLarge(cpErr)) throw cpErr;
          // The saved checkpoint itself exceeded libfx's limit; start a clean
          // engine state while preserving existing workspace files and apps.
          journal.recover(true);
          engine = await openEngine();
        }
        promptBlocks.unshift({
          type: "text",
          text: "The previous run exceeded its history limit. Inspect the existing workspace and app records before continuing. Do not repeat provisioning.",
        });
      }
      await streamer.getStreamId();
      const onAmbiguous = () => undefined;
      fxTurn = resume ? engine.resume({ yieldAt, signal: ctrl.signal, onAmbiguous }) : null;
      if (!fxTurn) {
        if (resume) {
          await streamer.finish().catch(() => {});
          await commit({ status: "success", content: "", finishReason: "stop" });
          return done;
        }
        fxTurn = engine.prompt(promptBlocks, {
          turnId,
          yieldAt,
          signal: ctrl.signal,
          onAmbiguous,
        });
      }
      const requestYield = () => {
        if (yieldRequested || !fxTurn) return;
        yieldRequested = true;
        void fxTurn.yield().catch(() => { yieldRequested = false; });
      };
      deadline = setTimeout(requestYield, Math.max(0, yieldAt - Date.now()));
      for await (const ev of fxTurn) {
        // Advance create_app's request key only when libfx actually injects the
        // steered user message into the turn (after any in-flight tool batch).
        if (ev.type === "user_message" && typeof ev.id === "string" && ev.id) {
          activeUserMessageId = ev.id;
        }
        await output.push(ev);
        if (ev.type === "tool_end") {
          lastPoll = Date.now();
          if (ctrl.signal.aborted || (await pollControl())) {
            fxTurn.cancel();
            ctrl.abort(STOPPED_TEXT);
            break;
          }
          if (Date.now() >= yieldAt || output.toolResults.length >= TOOLS_PER_STEP ||
              journal.bytesWritten() >= 512 * 1024) requestYield();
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
      await openRouter.drain();
      await output.flush();
      if (ctrl.signal.aborted || (await pollControl())) {
        await fxTurn.result.catch(() => null);
        return failStream(STOPPED_TEXT);
      }
      const res = await fxTurn.result;
      if (res.stopReason === "cancelled") return failStream(STOPPED_TEXT);
      const turnOutcome = res as { stopReason: string; error?: unknown };
      if (turnOutcome.stopReason === "error" || turnOutcome.error) {
        const rawErr =
          turnOutcome.error instanceof Error
            ? turnOutcome.error.message
            : typeof turnOutcome.error === "string"
              ? turnOutcome.error
              : turnOutcome.error &&
                  typeof turnOutcome.error === "object" &&
                  "message" in turnOutcome.error &&
                  typeof (turnOutcome.error as { message?: unknown }).message === "string"
                ? (turnOutcome.error as { message: string }).message
                : "";
        const statusMatch = /\b([45]\d{2})\b/.exec(rawErr);
        const extractedStatus = statusMatch ? Number(statusMatch[1]) : 0;
        const safeErr =
          convexErrorMessage(turnOutcome.error) ??
          (extractedStatus >= 400 ||
          /\{|out of credits|quota|budget|credit|key[ _-]?limit|rate[ _-]?limit|insufficient|openrouter|upstream/i.test(
            rawErr,
          )
            ? formatUpstreamProviderError(extractedStatus, rawErr)
            : FAIL_TEXT);
        await streamer.fail(safeErr).catch(() => {});
        return fail(safeErr);
      }

      await streamer.finish().catch(() => {});
      const { parts, toolResults } = output,
        content =
          parts.length === 0
            ? ""
            : parts.length === 1 && parts[0].type === "text"
              ? parts[0].text
              : parts;
      const usage = stepUsage.hasAny
        ? {
            promptTokens: stepUsage.promptTokens,
            completionTokens: stepUsage.completionTokens,
            totalTokens: stepUsage.promptTokens + stepUsage.completionTokens,
            ...(stepUsage.cachedInputTokens > 0 && {
              cachedInputTokens: stepUsage.cachedInputTokens,
            }),
            ...(stepUsage.reasoningTokens > 0 && { reasoningTokens: stepUsage.reasoningTokens }),
          }
        : undefined;
      if (res.stopReason === "refused") {
        await commit({
          status: "failed",
          content: content || REFUSED_TEXT,
          error: REFUSED_TEXT,
          finishReason: "content-filter",
          usage,
          toolResults,
          activeOrder,
        });
        return done;
      }

      const shouldYield = res.stopReason === "yielded",
        shouldContinueOutput =
          res.stopReason === "max_output_tokens" && outputContinuations < MAX_OUTPUT_CONTINUATIONS;
      if (shouldYield || shouldContinueOutput) {
        const committed = await commit({
          status: "success",
          content,
          finishReason: shouldYield ? "tool-calls" : "length",
          usage,
          toolResults,
          activeOrder,
          continuation: { resume: shouldYield },
        });
        if (!committed.committed || !committed.nextAssistantMessageId) return done;
        continuing = true;
        return nextStep({
          assistantMessageId: committed.nextAssistantMessageId,
          order: activeOrder,
          resume: shouldYield,
        });
      }
      await commit({
        status: "success",
        content,
        finishReason: mapFinishReason(res.stopReason),
        usage,
        toolResults,
        activeOrder,
      });
      return done;
    } catch (err) {
      fxTurn?.cancel();
      await fxTurn?.result.catch(() => null);
      if (
        err instanceof FxFencedError ||
        (err instanceof Error && err.cause instanceof FxFencedError)
      )
        return failStream("Session handed off");
      if (ctrl.signal.aborted || (await pollControl().catch(() => false)))
        return failStream(STOPPED_TEXT);
      const cause = await openRouter.drain().then(
        () => err,
        (failure: unknown) => failure,
      );
      const safeMsg = convexErrorMessage(cause);
      if (safeMsg !== null) {
        await streamer.fail(safeMsg).catch(() => {});
        return fail(safeMsg);
      }
      await streamer.fail(FAIL_TEXT).catch(() => {});
      throw cause;
    } finally {
      await openRouter.drain().catch(() => {});
      clearTimeout(deadline);
      await engine?.close().catch(() => {});
      if (!continuing)
        await ctx.scheduler
          .runAfter(5_000, internal.agent.sandbox.stopIfIdle, { userId })
          .catch(() => {});
    }
  },
});
