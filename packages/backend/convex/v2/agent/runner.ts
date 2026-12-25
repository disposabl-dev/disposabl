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
import { components } from "../../_generated/api";
import { internalAction, type ActionCtx } from "../../_generated/server";
import { createOpenRouterRuntime, MODEL_ID, type StepUsage } from "./openRouter";
import { createBashTool, prepareTurn } from "./sandbox";

const INLINE_MAX = 32 * 1024;
const YIELD_BUDGET_MS = 270_000;
const HALT_POLL_MS = 1_500;
const MAX_OUTPUT_CONTINUATIONS = 16;
const STOPPED_TEXT = "Stopped by user";
const FAIL_TEXT = "Generation failed";
const REFUSED_TEXT = "Request was refused by the model.";
const BASE_INSTRUCTIONS = [
  "You are Disposabl, a software engineering assistant with access to a persistent Linux sandbox (`bash`) and live web search.",
  "Use the `disposabl` CLI (always pass `--no-update`) to provision and manage apps, branding/icons, previews, domains, and store publishing. Scaffold new apps inside persistent home storage (`~/workspace/app`) with `bunx create-disposabl-app@latest`.",
  "Follow the app's own installed docs instead of memorized recipes:",
  "- Read root `AGENTS.md`, `disposabl.json`, and `node_modules/@disposabl/kit/docs/what-to-use-when.md` first (plus `get-started.md` for new apps and `index.md` for all guides).",
  "- Read `apps/app/.one/docs/README.md` for One UI, native navigation (`<Tabs>`, `<Stack>`), and `one/game` APIs.",
  "- Read `packages/backend/node_modules/convex/docs/what-to-use-when.md` for Convex backend and state machine patterns.",
  "For newly scaffolded apps (or when `apps/app/public/app-icon.png` is still the default Disposabl starter icon), replace it with a bespoke 1024×1024 opaque PNG (< 1 MB) and upload it via `disposabl apps update-branding`; otherwise preserve existing app branding unless the user asks to change it. Run the checks in `verify-and-ship.md` (`bun run check`, `bun run lint`, `one check`, `one verify`).",
].join("\n");

const toBuf = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const detectImageMime = (b: Uint8Array): string | null =>
  b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    ? "image/png"
    : b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
      ? "image/jpeg"
      : b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38
        ? "image/gif"
        : b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
          ? "image/webp"
          : null;

async function buildPromptBlocks(ctx: ActionCtx, userId: string, content: unknown): Promise<FxPromptBlock[]> {
  if (typeof content === "string") return content.trim() ? [{ type: "text", text: content.trim() }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = await Promise.all(
    content.map(async (part): Promise<FxPromptBlock | null> => {
      if (!part || typeof part !== "object") return null;
      const rec = part as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string") return rec.text.trim() ? { type: "text", text: rec.text } : null;
      if (rec.type !== "file") return null;
      const fileId = (rec.data as { reference?: { disposabl?: string } } | undefined)?.reference?.disposabl;
      if (!fileId) return null;
      const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
      const mediaType = (typeof rec.mediaType === "string" ? rec.mediaType : info.contentType) || "application/octet-stream";
      if (/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) {
        const res = await fetch(info.url, { redirect: "error" });
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          const mimeType = detectImageMime(bytes);
          if (mimeType) return { type: "image", data: bytes, mimeType };
        }
      }
      const filename = typeof rec.filename === "string" ? rec.filename : fileId;
      return { type: "text", text: `[Attached file (${mediaType}): ${filename} (fileId: ${fileId}) — ${info.url}]` };
    }),
  );
  return blocks.filter((b): b is FxPromptBlock => b !== null);
}

const createPersistence = (ctx: ActionCtx, threadId: string): Persistence => {
  const fetchBytes = async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Blob download failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const uploadBlob = async (buf: ArrayBuffer) => {
    const url = await ctx.runMutation(components.agentV2.persistence.generateUploadUrl, {});
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: buf });
    if (!res.ok) throw new Error(`Blob upload failed (${res.status})`);
    const { storageId } = (await res.json()) as { storageId?: string };
    if (!storageId) throw new Error("Blob upload response missing storageId");
    return storageId;
  };
  const deleteBlob = (storageId: string) =>
    ctx.runMutation(components.agentV2.persistence.deleteUpload, { storageId }).catch(() => {});

  return {
    async load() {
      const state = await ctx.runQuery(components.agentV2.persistence.load, { threadId });
      const [cpData, journal] = await Promise.all([
        state.checkpointUrl && state.checkpointThrough ? fetchBytes(state.checkpointUrl) : Promise.resolve(undefined),
        Promise.all(
          state.records.map(async (r) => {
            const bytes = r.data ? new Uint8Array(r.data) : r.url ? await fetchBytes(r.url) : undefined;
            return bytes ? { cursor: r.cursor, data: bytes } : null;
          }),
        ),
      ]);
      const valid = journal.filter((x): x is { cursor: string; data: Uint8Array<ArrayBuffer> } => x !== null);
      return {
        ...(cpData && state.checkpointThrough && { checkpoint: { through: state.checkpointThrough, data: cpData } }),
        ...(valid.length && { journal: valid }),
      };
    },
    async append({ expected, idempotencyKey, data }) {
      const buf = toBuf(data);
      const big = buf.byteLength > INLINE_MAX;
      const storageId = big ? await uploadBlob(buf) : undefined;
      let res;
      try {
        res = await ctx.runMutation(components.agentV2.persistence.append, {
          threadId,
          expected,
          idempotencyKey,
          ...(big ? { storageId } : { data: buf }),
        });
      } catch (err) {
        if (storageId) await deleteBlob(storageId);
        throw err;
      }
      if (!res.ok) throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
      return { cursor: res.cursor };
    },
    async saveCheckpoint({ through, data }) {
      const storageId = await uploadBlob(toBuf(data));
      try {
        await ctx.runMutation(components.agentV2.persistence.saveCheckpoint, { threadId, through, storageId });
      } catch (err) {
        await deleteBlob(storageId);
        throw err;
      }
    },
  };
};

type AssistantPart =
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown };
type ToolResultRecord = { toolCallId: string; toolName: string; output: unknown; isError: boolean };
type TurnEvent = FxEngineTurn extends AsyncIterable<infer T> ? T : never;
type FinishReason = "stop" | "length" | "content-filter" | "tool-calls" | "error" | "other" | "interrupted";

const mapFinishReason = (r: FxStopReason): FinishReason =>
  r === "end_turn" ? "stop" : r === "max_output_tokens" ? "length" : r === "refused" ? "content-filter" : r === "cancelled" ? "interrupted" : "other";

function collectOutput(streamer: DeltaStreamer<UIMessageChunk>, stepIndex: number) {
  const parts: AssistantPart[] = [];
  const toolResults: ToolResultRecord[] = [];
  const open = { text: { seq: 0, id: null as string | null, buf: "" }, reasoning: { seq: 0, id: null as string | null, buf: "" } };
  const flushKind = async (kind: "text" | "reasoning") => {
    const slot = open[kind];
    if (slot.id) {
      await streamer.addParts([kind === "text" ? { type: "text-end", id: slot.id } : { type: "reasoning-end", id: slot.id }]);
      slot.id = null;
    }
    if (slot.buf) {
      parts.push({ type: kind, text: slot.buf });
      slot.buf = "";
    }
  };
  const pushDelta = async (kind: "text" | "reasoning", delta: string) => {
    await flushKind(kind === "text" ? "reasoning" : "text");
    const slot = open[kind];
    if (!slot.id) {
      slot.id = `${kind}-${stepIndex + 1}-${++slot.seq}`;
      await streamer.addParts([kind === "text" ? { type: "text-start", id: slot.id } : { type: "reasoning-start", id: slot.id }]);
    }
    slot.buf += delta;
    await streamer.addParts([kind === "text" ? { type: "text-delta", id: slot.id, delta } : { type: "reasoning-delta", id: slot.id, delta }]);
  };

  return {
    parts,
    toolResults,
    flush: async () => { await flushKind("reasoning"); await flushKind("text"); },
    async push(ev: TurnEvent) {
      if (ev.type === "reasoning_delta") return pushDelta("reasoning", ev.delta);
      if (ev.type === "text_delta") return pushDelta("text", ev.delta);
      if (ev.type === "tool_start") {
        await flushKind("reasoning");
        await flushKind("text");
        const input = ev.input ?? (ev.inputTruncated ? { preview: ev.inputPreview } : {});
        parts.push({ type: "tool-call", toolCallId: ev.id, toolName: ev.name, input });
        await streamer.addParts([{ type: "tool-input-available", toolCallId: ev.id, toolName: ev.name, input }]);
      } else if (ev.type === "tool_end") {
        let output: unknown = ev.content ?? "";
        if (typeof ev.content === "string") {
          try { output = JSON.parse(ev.content); } catch { /* keep string */ }
        }
        toolResults.push({ toolCallId: ev.id, toolName: ev.name, output, isError: ev.isError });
        await streamer.addParts([
          ev.isError
            ? { type: "tool-output-error", toolCallId: ev.id, errorText: typeof output === "string" ? output : JSON.stringify(output) }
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
  handler: async (ctx, { userId, threadId, userMessageId, assistantMessageId, order, stepIndex, resume, outputContinuations }) => {
    const done = { kind: "done" as const };
    const nextStep = (next: { assistantMessageId: string; order: number; resume: boolean }) => ({
      kind: "continue" as const,
      userMessageId,
      ...next,
      nextStepIndex: stepIndex + 1,
      outputContinuations: outputContinuations + (next.resume ? 0 : 1),
    });
    const initialCtx = await ctx.runQuery(components.agentV2.workflow.getTurnContext, {
      threadId,
      assistantMessageId,
      includeStreams: true,
      ...(!resume && outputContinuations === 0 && { userMessageId }),
    });
    if (initialCtx.replay) return nextStep(initialCtx.replay);
    if (initialCtx.stopped || !initialCtx.streams) return done;

    const turn = { userId, threadId, assistantMessageId, order };
    const commit = (args: {
      status: "success" | "failed";
      content: string | AssistantPart[];
      finishReason: FinishReason;
      error?: string;
      usage?: { promptTokens: number; completionTokens: number; totalTokens: number; cachedInputTokens?: number; reasoningTokens?: number };
      toolResults?: ToolResultRecord[];
      continuation?: { resume: boolean };
      activeOrder?: number;
    }) =>
      ctx.runMutation(components.agentV2.workflow.commitStep, {
        ...turn,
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
      return fail(err instanceof ConvexError && typeof err.data === "string" ? err.data : "Could not verify your account. Please retry.");
    }

    let promptBlocks: FxPromptBlock[] = outputContinuations > 0 ? [{ type: "text", text: "Continue." }] : [];
    if (!resume && outputContinuations === 0) {
      promptBlocks = await buildPromptBlocks(ctx, userId, initialCtx.promptContent);
      if (promptBlocks.length === 0) return fail("No prompt text to answer");
    }

    const appId = typeof initialCtx.metadata?.appId === "string" && initialCtx.metadata.appId.trim() ? initialCtx.metadata.appId.trim() : undefined;
    const stepUsage: StepUsage = { promptTokens: 0, completionTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, hasAny: false };
    const ctrl = new AbortController();
    const stopped = async () =>
      ctrl.signal.aborted || (await ctx.runQuery(components.agentV2.workflow.getTurnContext, { threadId, assistantMessageId })).stopped;
    const runId = crypto.randomUUID().slice(0, 12);
    const openRouter = createOpenRouterRuntime({
      ctx,
      userId,
      threadId,
      runId,
      order,
      stepIndex,
      appId,
      usage: stepUsage,
      checkStopped: async () => { if (await stopped()) throw new ConvexError(STOPPED_TEXT); },
    });
    const isHalted = async () => { await openRouter.drain(); return stopped(); };
    const yieldAt = Date.now() + YIELD_BUDGET_MS;
    const engine = await createFxEngine({
      provider: openRouter.definition,
      model: { id: MODEL_ID, effort: "max" },
      sessionId: threadId,
      instructions: BASE_INSTRUCTIONS,
      tools: [createBashTool({ ctx, userId, login, isHalted })],
      credentials: async () => ({ apiKey: openRouter.apiKey }),
      fetch: openRouter.fetch,
      observe: openRouter.observe,
      persistence: createPersistence(ctx, threadId),
    });

    let fxTurn: FxEngineTurn | null = null;
    const streamer = new DeltaStreamer(
      { streams: initialCtx.streams } as unknown as AgentComponent,
      ctx,
      {
        throttleMs: 150,
        compress: compressUIMessageChunks,
        abortSignal: ctrl.signal,
        onAsyncAbort: async (reason) => { fxTurn?.cancel(); ctrl.abort(reason); },
      },
      { threadId, userId, order, stepOrder: stepIndex + 1, agentName: "Disposabl", model: MODEL_ID, provider: "openrouter", format: "UIMessageChunk" },
    );
    const failStream = async (reason: string) => { await streamer.fail(reason).catch(() => {}); return done; };

    const output = collectOutput(streamer, stepIndex);
    let activeOrder = order;
    let handedOff = false;
    let lastPoll = Date.now();
    const pollControl = async () => {
      const state = await ctx.runQuery(components.agentV2.workflow.getTurnContext, { threadId, assistantMessageId, afterOrder: activeOrder });
      if (state.stopped) return true;
      for (const q of state.queuedUserMessages) {
        if (!fxTurn || !q.content.trim()) break;
        try { await fxTurn.steer(q.content, q.id); activeOrder = q.order; } catch { break; }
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
          await commit({ status: "success", content: "", finishReason: "stop" });
          return done;
        }
        fxTurn = engine.prompt(promptBlocks, { turnId: `order_${order}_s${stepIndex}`, yieldAt, signal: ctrl.signal, onAmbiguous });
      }

      for await (const ev of fxTurn) {
        await output.push(ev);
        if (ev.type === "tool_end") {
          lastPoll = Date.now();
          if (ctrl.signal.aborted || (await pollControl())) { fxTurn.cancel(); ctrl.abort(STOPPED_TEXT); break; }
          if (Date.now() >= yieldAt) { handedOff = true; fxTurn.cancel({ reason: "handoff" }); break; }
        }
        if (ctrl.signal.aborted || (Date.now() - lastPoll >= HALT_POLL_MS && ((lastPoll = Date.now()), await pollControl()))) {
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

      const res = await fxTurn.result.catch((err) => {
        if (handedOff) return { stopReason: "yielded" as const, usage: {} };
        throw err;
      });
      if (!handedOff && res.stopReason === "cancelled") return failStream(STOPPED_TEXT);

      await streamer.finish().catch(() => {});
      const { parts, toolResults } = output;
      const content = parts.length === 0 ? "" : parts.length === 1 && parts[0].type === "text" ? parts[0].text : parts;
      const usage = stepUsage.hasAny
        ? {
            promptTokens: stepUsage.promptTokens,
            completionTokens: stepUsage.completionTokens,
            totalTokens: stepUsage.promptTokens + stepUsage.completionTokens,
            ...(stepUsage.cachedInputTokens > 0 && { cachedInputTokens: stepUsage.cachedInputTokens }),
            ...(stepUsage.reasoningTokens > 0 && { reasoningTokens: stepUsage.reasoningTokens }),
          }
        : undefined;
      if (res.stopReason === "refused") {
        await commit({ status: "failed", content: content || REFUSED_TEXT, error: REFUSED_TEXT, finishReason: "content-filter", usage, toolResults, activeOrder });
        return done;
      }

      const shouldYield = handedOff || res.stopReason === "yielded";
      const shouldContinueOutput = res.stopReason === "max_output_tokens" && outputContinuations < MAX_OUTPUT_CONTINUATIONS;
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
        return nextStep({ assistantMessageId: committed.nextAssistantMessageId, order: activeOrder, resume: shouldYield });
      }

      await commit({ status: "success", content, finishReason: mapFinishReason(res.stopReason), usage, toolResults, activeOrder });
      return done;
    } catch (err) {
      fxTurn?.cancel();
      await fxTurn?.result.catch(() => null);
      if (err instanceof FxFencedError || (err instanceof Error && err.cause instanceof FxFencedError)) return failStream("Session handed off");
      if (ctrl.signal.aborted || (await pollControl().catch(() => false))) return failStream(STOPPED_TEXT);
      const cause = await openRouter.drain().then(() => err, (failure: unknown) => failure);
      if (cause instanceof ConvexError && typeof cause.data === "string") {
        await streamer.fail(cause.data).catch(() => {});
        return fail(cause.data);
      }
      await streamer.fail(FAIL_TEXT).catch(() => {});
      throw cause;
    } finally {
      await openRouter.drain().catch(() => {});
      await engine.close().catch(() => {});
    }
  },
});
