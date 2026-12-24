"use node";

import { compressUIMessageChunks, DeltaStreamer } from "@convex-dev/agent";
import { v } from "convex/values";
import { createFxEngine, FxFencedError, type FxEngineTurn, type Persistence } from "libfx";
import { components, internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel.js";
import { internalAction, type ActionCtx } from "./_generated/server.js";
import { resolveProvider } from "./provider.js";

const INLINE_MAX = 32 * 1024;
const YIELD_BUDGET_MS = 270_000;
const HALT_POLL_MS = 1_500;
const MAX_STEPS = 8;
const STOPPED_TEXT = "Stopped by user";
const FAIL_TEXT = "Generation failed";
const ATTACHMENTS_ERR = "Attachments are not supported yet";
const EMPTY_PROMPT_ERR = "No prompt text to answer";
const BASE_INSTRUCTIONS = "You are Disposabl, a helpful software engineering assistant.";

const turnArgs = {
  userId: v.string(),
  threadId: v.string(),
  userMessageId: v.string(),
  assistantMessageId: v.string(),
  order: v.number(),
};

const stepOutcome = v.union(
  v.object({ kind: v.literal("done") }),
  v.object({
    kind: v.literal("continue"),
    nextStepIndex: v.number(),
    resume: v.boolean(),
    accumulated: v.string(),
  }),
);

const toBuf = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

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

const createPersistence = (ctx: ActionCtx, threadId: string): Persistence => ({
  async load() {
    const state = await ctx.runQuery(internal.persistence.load, { threadId });
    const readBlob = async (id: Id<"_storage">) =>
      (await ctx.storage.get(id))?.arrayBuffer().then((b) => new Uint8Array(b));
    const [cpData, journal] = await Promise.all([
      state.checkpointStorageId && state.checkpointThrough
        ? readBlob(state.checkpointStorageId)
        : Promise.resolve(undefined),
      Promise.all(
        state.records.map(async (r) => {
          const bytes = r.data
            ? new Uint8Array(r.data)
            : r.storageId
              ? await readBlob(r.storageId)
              : undefined;
          return bytes ? { cursor: r.cursor, data: bytes } : null;
        }),
      ),
    ]);
    const valid = journal.filter((x): x is { cursor: string; data: Uint8Array<ArrayBuffer> } => x !== null);
    return {
      ...(cpData && state.checkpointThrough && { checkpoint: { through: state.checkpointThrough, data: cpData } }),
      ...(valid.length && { journal: valid }),
      head: state.headCursor,
    };
  },
  async append({ expected, idempotencyKey, data }) {
    const buf = toBuf(data);
    const big = buf.byteLength > INLINE_MAX;
    const storageId = big
      ? await ctx.storage.store(new Blob([buf], { type: "application/octet-stream" }))
      : undefined;
    const res = await ctx.runMutation(internal.persistence.append, {
      threadId,
      expected,
      idempotencyKey,
      ...(big ? { storageId } : { data: buf }),
    });
    if (!res.ok) throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
    return { cursor: res.cursor };
  },
  async saveCheckpoint({ through, data }) {
    const storageId = await ctx.storage.store(
      new Blob([toBuf(data)], { type: "application/octet-stream" }),
    );
    await ctx.runMutation(internal.persistence.saveCheckpoint, { threadId, through, storageId });
  },
});

async function isStopped(ctx: ActionCtx, threadId: string, assistantMessageId: string) {
  const [msg] = await ctx.runQuery(components.agent.messages.getMessagesByIds, {
    messageIds: [assistantMessageId],
    threadId,
  });
  return !msg || msg.status !== "pending";
}

export const runStep = internalAction({
  args: {
    ...turnArgs,
    stepIndex: v.number(),
    resume: v.boolean(),
    accumulated: v.optional(v.string()),
  },
  returns: stepOutcome,
  handler: async (
    ctx,
    { userId, threadId, userMessageId, assistantMessageId, order, stepIndex, resume, accumulated = "" },
  ) => {
    if (await isStopped(ctx, threadId, assistantMessageId)) return { kind: "done" as const };

    let promptText = accumulated ? "Continue." : "";
    if (!resume && !accumulated) {
      const [promptMsg] = await ctx.runQuery(components.agent.messages.getMessagesByIds, {
        messageIds: [userMessageId],
        threadId,
      });
      if (hasFilePart(promptMsg?.message?.content)) {
        await ctx.runMutation(internal.workflow.finalize, {
          threadId,
          assistantMessageId,
          status: "failed",
          content: ATTACHMENTS_ERR,
          error: ATTACHMENTS_ERR,
        });
        return { kind: "done" as const };
      }
      promptText = extractText(promptMsg?.message?.content).trim();
      if (!promptText) {
        await ctx.runMutation(internal.workflow.finalize, {
          threadId,
          assistantMessageId,
          status: "failed",
          content: EMPTY_PROMPT_ERR,
          error: EMPTY_PROMPT_ERR,
        });
        return { kind: "done" as const };
      }
    }

    const provider = await resolveProvider(threadId, userId);
    const engine = await createFxEngine({
      provider: provider.definition,
      model: provider.model,
      sessionId: threadId,
      instructions: BASE_INSTRUCTIONS,
      tools: [],
      credentials: provider.credentials,
      fetch: provider.fetch,
      persistence: createPersistence(ctx, threadId),
    });

    const yieldAt = Date.now() + YIELD_BUDGET_MS;
    const ctrl = new AbortController();
    let fxTurn: FxEngineTurn | null = null;
    const streamer = new DeltaStreamer(
      components.agent,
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
        model: provider.model.id,
        provider: provider.definition.name,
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
          await ctx.runMutation(internal.workflow.finalize, {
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
      if (res.stopReason === "yielded" && stepIndex + 1 < MAX_STEPS) {
        return { kind: "continue" as const, nextStepIndex: stepIndex + 1, resume: true, accumulated: text };
      }
      if (res.stopReason === "max_output_tokens" && stepIndex + 1 < MAX_STEPS) {
        return { kind: "continue" as const, nextStepIndex: stepIndex + 1, resume: false, accumulated: text };
      }

      await ctx.runMutation(internal.workflow.finalize, {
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
