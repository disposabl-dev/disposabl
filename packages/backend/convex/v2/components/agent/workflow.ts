import { abortStream, compressUIMessageChunks, DeltaStreamer } from "@convex-dev/agent";
import { defineWorkflow, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { getServiceToken, getServiceUrl } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import { internalAction, internalMutation, type ActionCtx, type MutationCtx } from "./_generated/server.js";

const GATEWAY_HOST = "https://ai-gateway.convex.dev";
const MODEL_ID = "subquadratic/subq-savant-1.5";
const STOPPED_TEXT = "Stopped by user";
const FAIL_TEXT = "Generation failed";
const ATTACHMENTS_ERR = "Attachments are not supported yet";
const EMPTY_PROMPT_ERR = "No prompt text to answer";
const HALT_POLL_MS = 1_500;
const MAX_STEPS = 8;

const turnArgs = { userId: v.string(), threadId: v.string(), userMessageId: v.string(), assistantMessageId: v.string(), order: v.number() };
const stepOutcome = v.union(
  v.object({ kind: v.literal("done") }),
  v.object({ kind: v.literal("continue"), nextStepIndex: v.number(), accumulated: v.string() }),
);
const hasFilePart = (content: unknown) =>
  Array.isArray(content) && content.some((p) => p && typeof p === "object" && (p as { type?: string }).type === "file");

const extractText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => {
      if (!p || typeof p !== "object") return "";
      const part = p as { type?: string; text?: string; filename?: string; mediaType?: string };
      return part.type === "text" ? String(part.text ?? "") : part.type === "file" ? `[Attachment: ${part.filename ?? part.mediaType ?? "file"}]` : "";
    })
    .filter(Boolean)
    .join("\n");
};

async function isStopped(ctx: ActionCtx, threadId: string, assistantMessageId: string) {
  const [msg] = await ctx.runQuery(components.agent.messages.getMessagesByIds, { messageIds: [assistantMessageId], threadId });
  return !msg || msg.status !== "pending";
}

async function finalizeMessage(
  ctx: Pick<MutationCtx, "runQuery" | "runMutation">,
  args: { threadId: string; assistantMessageId: string; status: "success" | "failed"; content: string; error?: string },
) {
  const [msg] = await ctx.runQuery(components.agent.messages.getMessagesByIds, { messageIds: [args.assistantMessageId], threadId: args.threadId });
  if (!msg || msg.status !== "pending") return false;
  await ctx.runMutation(components.agent.messages.updateMessage, {
    messageId: args.assistantMessageId,
    patch: { status: args.status, ...(args.error !== undefined ? { error: args.error } : {}), message: { role: "assistant", content: args.content } },
  });
  return true;
}

export const finalize = internalMutation({
  args: { threadId: v.string(), assistantMessageId: v.string(), status: v.union(v.literal("success"), v.literal("failed")), content: v.string(), error: v.optional(v.string()) },
  returns: v.boolean(),
  handler: finalizeMessage,
});

export const run = defineWorkflow(components.workflow, { args: turnArgs, returns: v.null() }).handler(async (step, args) => {
  let stepIndex = 0;
  let accumulated = "";
  for (;;) {
    const out = await step.runAction(
      internal.workflow.runStep,
      { ...args, stepIndex, ...(accumulated ? { accumulated } : {}) },
      { retry: { maxAttempts: 3, initialBackoffMs: 1_000, base: 2 } },
    );
    if (out.kind !== "continue") break;
    stepIndex = out.nextStepIndex;
    accumulated = out.accumulated;
  }
  return null;
});

export const runStep = internalAction({
  args: { ...turnArgs, stepIndex: v.number(), accumulated: v.optional(v.string()) },
  returns: stepOutcome,
  handler: async (ctx, { userId, threadId, userMessageId, assistantMessageId, order, stepIndex, accumulated = "" }) => {
    if (await isStopped(ctx, threadId, assistantMessageId)) return { kind: "done" as const };
    const history = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
      threadId,
      upToAndIncludingMessageId: userMessageId,
      order: "desc",
      paginationOpts: { cursor: null, numItems: 20 },
    });
    const promptMsg = history.page.find((m) => m._id === userMessageId);
    if (hasFilePart(promptMsg?.message?.content)) {
      await ctx.runMutation(internal.workflow.finalize, { threadId, assistantMessageId, status: "failed", content: ATTACHMENTS_ERR, error: ATTACHMENTS_ERR });
      return { kind: "done" as const };
    }
    const chatMessages = history.page
      .filter((m) => m._id !== assistantMessageId && (m.message?.role === "user" || m.message?.role === "assistant"))
      .reverse()
      .map((m) => ({ role: m.message!.role as "user" | "assistant", content: extractText(m.message?.content) }))
      .filter((m) => m.content.length > 0);
    if (accumulated) chatMessages.push({ role: "assistant", content: accumulated });
    if (chatMessages.length === 0) {
      await ctx.runMutation(internal.workflow.finalize, { threadId, assistantMessageId, status: "failed", content: EMPTY_PROMPT_ERR, error: EMPTY_PROMPT_ERR });
      return { kind: "done" as const };
    }

    const rawUrl = await getServiceUrl("ai-gateway").catch(() => "");
    const baseUrl = (rawUrl || GATEWAY_HOST).replace(/\/+$/, "");
    const ctrl = new AbortController();
    const streamer = new DeltaStreamer(
      components.agent,
      ctx,
      { throttleMs: 150, compress: compressUIMessageChunks, abortSignal: ctrl.signal, onAsyncAbort: async (r) => ctrl.abort(r) },
      { threadId, userId, order, stepOrder: stepIndex + 1, agentName: "Disposabl", model: MODEL_ID, provider: "convexGateway", format: "UIMessageChunk" },
    );

    let text = accumulated;
    let textId: string | null = null;
    let finishReason: string | null = null;
    let lastPoll = Date.now();
    try {
      await streamer.getStreamId();
      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { Authorization: `Bearer ${await getServiceToken("ai-gateway")}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: MODEL_ID, stream: true, session_id: threadId, user: userId, messages: chatMessages }),
      });
      if (!res.ok || !res.body) throw new Error(`Gateway error (${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        buf += done ? `${decoder.decode()}\n` : decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          const json = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }> };
          const choice = json.choices?.[0];
          const delta = choice?.delta?.content;
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          if (delta) {
            if (!textId) {
              textId = `text-${stepIndex + 1}`;
              await streamer.addParts([{ type: "text-start", id: textId }]);
            }
            text += delta;
            await streamer.addParts([{ type: "text-delta", id: textId, delta }]);
          }
        }
        if (done) break;
        if (ctrl.signal.aborted || (Date.now() - lastPoll >= HALT_POLL_MS && ((lastPoll = Date.now()), await isStopped(ctx, threadId, assistantMessageId)))) {
          ctrl.abort(STOPPED_TEXT);
          await reader.cancel().catch(() => {});
          break;
        }
      }

      if (ctrl.signal.aborted || (await isStopped(ctx, threadId, assistantMessageId))) {
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }
      if (!finishReason) throw new Error("Incomplete response: missing finish_reason");
      if (textId) await streamer.addParts([{ type: "text-end", id: textId }]);
      await streamer.finish().catch(() => {});
      if (finishReason === "length" && stepIndex + 1 < MAX_STEPS) {
        return { kind: "continue" as const, nextStepIndex: stepIndex + 1, accumulated: text };
      }
      await ctx.runMutation(internal.workflow.finalize, { threadId, assistantMessageId, status: "success", content: text });
      return { kind: "done" as const };
    } catch (err) {
      if (ctrl.signal.aborted || (await isStopped(ctx, threadId, assistantMessageId))) {
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }
      await streamer.fail(err instanceof Error ? err.message : FAIL_TEXT).catch(() => {});
      throw err;
    }
  },
});

export const finished = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object(turnArgs) },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { threadId, assistantMessageId, order } }) => {
    await ctx.scheduler.runAfter(86_400_000, components.workflow.workflow.cleanup, { workflowId });
    if (result.kind === "success") return null;
    await abortStream(ctx, components.agent, { threadId, order, reason: FAIL_TEXT }).catch(() => {});
    await finalizeMessage(ctx, { threadId, assistantMessageId, status: "failed", content: FAIL_TEXT, error: FAIL_TEXT });
    return null;
  },
});
