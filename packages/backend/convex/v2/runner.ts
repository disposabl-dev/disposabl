"use node";
import { compressUIMessageChunks, DeltaStreamer, type AgentComponent } from "@convex-dev/agent";
import { ConvexError, v } from "convex/values";
import { createFxEngine, FxFencedError, type FxEngineTurn, type FxPromptBlock } from "libfx";
import { components } from "../_generated/api";
import { internalAction } from "../_generated/server";

import { createOpenRouterRuntime, MODEL_ID, type StepUsage } from "./lib/openRouter";
import { prepareTurn } from "./lib/disposabl";
import { createPersistence, buildPromptBlocks } from "./lib/files";
import { createBashTool } from "./tools/bash";
import { createWebSearchTool } from "./tools/webSearch";

import { collectOutput, mapFinishReason, formatStepUsage, formatAssistantContent } from "./lib/output";

const YIELD_BUDGET_MS = 270_000;
const HALT_POLL_MS = 1_500;
const MAX_OUTPUT_CONTINUATIONS = 16;
const STOPPED_TEXT = "Stopped by user";
const FAIL_TEXT = "Generation failed";
const REFUSED_TEXT = "Request was refused by the model.";
const EMPTY_PROMPT_ERR = "No prompt text to answer";
const BASE_INSTRUCTIONS =
  "You are Disposabl, a helpful software engineering assistant with access to a persistent Linux sandbox via `bash` and live web search via `web_search`.";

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
    // Retry arguments are immutable. The committed successor and whether it
    // resumes libfx determine the same next step on both paths.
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
      ...(!resume && outputContinuations === 0 ? { userMessageId } : {}),
    });
    if (initialCtx.replay) return nextStep(initialCtx.replay);
    if (initialCtx.stopped || !initialCtx.streams) return { kind: "done" as const };

    const turn = { userId, threadId, assistantMessageId, order };
    const fail = async (error: string) => {
      await ctx.runMutation(components.agentV2.workflow.commitStep, {
        ...turn,
        status: "failed",
        content: error,
        error,
        finishReason: "error",
      });
      return { kind: "done" as const };
    };
    let login: Awaited<ReturnType<typeof prepareTurn>>;
    try {
      login = await prepareTurn(ctx, userId);
    } catch (err) {
      const error =
        err instanceof ConvexError && typeof err.data === "string"
          ? err.data
          : "Could not verify your account. Please retry.";
      return fail(error);
    }
    let promptBlocks: FxPromptBlock[] =
      outputContinuations > 0 ? [{ type: "text", text: "Continue." }] : [];
    if (!resume && outputContinuations === 0) {
      promptBlocks = await buildPromptBlocks(ctx, userId, initialCtx.promptContent);
      if (promptBlocks.length === 0) return fail(EMPTY_PROMPT_ERR);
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

    const ctrl = new AbortController();
    const stopped = async () =>
      ctrl.signal.aborted ||
      (await ctx.runQuery(components.agentV2.workflow.getTurnContext, { threadId, assistantMessageId }))
        .stopped;
    const openRouter = createOpenRouterRuntime({
      ctx,
      userId,
      threadId,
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
    const tools = [
      createBashTool({ ctx, userId, login, isHalted }),
      createWebSearchTool({
        ctx,
        userId,
        threadId,
        modelId: MODEL_ID,
        metadata: initialCtx.metadata,
        isHalted,
      }),
    ];
    const yieldAt = Date.now() + YIELD_BUDGET_MS;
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
    const streamComponent = { streams: initialCtx.streams } as unknown as AgentComponent;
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

    const output = collectOutput(streamer, stepIndex);
    const { parts, toolResults } = output;
    let activeOrder = order;
    let handedOff = false;
    let lastPoll = Date.now();
    const pollControl = async (): Promise<boolean> => {
      const state = await ctx.runQuery(components.agentV2.workflow.getTurnContext, {
        threadId,
        assistantMessageId,
        afterOrder: activeOrder,
      });
      if (state.stopped) return true;
      for (const queued of state.queuedUserMessages) {
        if (!fxTurn || !queued.content.trim()) break;
        try {
          await fxTurn.steer(queued.content, queued.id);
          activeOrder = queued.order;
        } catch {
          // Never advance past an input the engine did not accept.
          break;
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
            ...turn,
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
        await output.push(ev);
        if (ev.type === "tool_end") {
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

      await openRouter.drain();
      await output.flush();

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
      const content = formatAssistantContent(parts);
      const reply = {
        ...turn,
        content,
        model: MODEL_ID,
        provider: "openrouter",
        usage: formatStepUsage(stepUsage),
        toolResults,
        activeOrder,
      };

      if (res.stopReason === "refused") {
        await ctx.runMutation(components.agentV2.workflow.commitStep, {
          ...reply,
          status: "failed",
          content: content || REFUSED_TEXT,
          error: REFUSED_TEXT,
          finishReason: "content-filter",
        });
        return { kind: "done" as const };
      }

      const shouldYield = handedOff || res.stopReason === "yielded";
      const shouldContinueOutput =
        res.stopReason === "max_output_tokens" && outputContinuations < MAX_OUTPUT_CONTINUATIONS;

      if (shouldYield || shouldContinueOutput) {
        const committed = await ctx.runMutation(components.agentV2.workflow.commitStep, {
          ...reply,
          status: "success",
          finishReason: shouldYield ? "tool-calls" : "length",
          continuation: { resume: shouldYield },
        });
        if (!committed.committed || !committed.nextAssistantMessageId) return { kind: "done" as const };
        return nextStep({
          assistantMessageId: committed.nextAssistantMessageId,
          order: activeOrder,
          resume: shouldYield,
        });
      }

      // The workflow completion mutation atomically starts the next queued turn.
      await ctx.runMutation(components.agentV2.workflow.commitStep, {
        ...reply,
        status: "success",
        finishReason: mapFinishReason(res.stopReason),
      });
      return { kind: "done" as const };
    } catch (err) {
      fxTurn?.cancel();
      await fxTurn?.result.catch(() => null);
      if (err instanceof FxFencedError || (err instanceof Error && err.cause instanceof FxFencedError)) {
        await streamer.fail("Session handed off").catch(() => {});
        return { kind: "done" as const };
      }
      if (ctrl.signal.aborted || (await pollControl().catch(() => false))) {
        await streamer.fail(STOPPED_TEXT).catch(() => {});
        return { kind: "done" as const };
      }
      const cause = await openRouter.drain().then(
        () => err,
        (failure: unknown) => failure,
      );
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
