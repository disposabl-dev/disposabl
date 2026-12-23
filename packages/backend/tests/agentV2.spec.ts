import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { ConvexError, v } from "convex/values";
import { describe, expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  buildAgentV2GatewayProvider,
  LEAD_BUILDER_INSTRUCTIONS,
  MODEL_CONTEXT_WINDOW,
  resolveAgentV2Models,
  STARTER_APP_ICON_SHA256,
  VERIFIER_INSTRUCTIONS,
} from "../convex/agentV2/config";
import { parseVerifierOutput } from "../convex/agentV2/runner";
import { MODEL_ID } from "../convex/agent/config";
import { api as compApi } from "../convex/components/agentV2/_generated/api";
import agentV2Schema from "../convex/components/agentV2/schema";
import { STOPPED_REASON } from "../convex/components/agentV2/state";
import schema from "../convex/schema";

const rootModules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const agentV2Modules = import.meta.glob("../convex/components/agentV2/**/*.{ts,js}");

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
  }),
};

const mockEmpty = { "./_generated/api.js": async () => ({}) };

function setupComponentTest() {
  return convexTest(agentV2Schema, agentV2Modules);
}

type MockFileEntry =
  | { kind: "ok"; url: string; contentType: string; size?: number }
  | { kind: "throw"; message: string };

function setupRootTest(opts?: { files?: Record<string, MockFileEntry> }) {
  const t = convexTest(schema, rootModules);
  registerStateMachines(t);

  const createdWorkflows: Array<{ id: string; args: unknown }> = [];
  const canceledWorkflowIds: string[] = [];
  let wfCounter = 0;

  const filesMap = opts?.files ?? {};

  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("staticHosting", defineSchema({}), mockEmpty);
  t.registerComponent("mcp", defineSchema({}), mockEmpty);
  t.registerComponent("files", defineSchema({}), {
    ...mockEmpty,
    "./lib.ts": async () => ({
      getFile: mutationGeneric({
        args: { userId: v.string(), fileId: v.string(), storageId: v.string() },
        handler: async () => null,
      }),
      fileInfo: queryGeneric({
        args: { userId: v.string(), fileId: v.string() },
        handler: async (_ctx, { fileId }) => {
          const entry = filesMap[fileId];
          if (!entry) throw new Error(`File not found: ${fileId}`);
          if (entry.kind === "throw") throw new Error(entry.message);
          return {
            url: entry.url,
            contentType: entry.contentType,
            ...(entry.size !== undefined && { size: entry.size }),
          };
        },
      }),
    }),
  });
  t.registerComponent("workflow", defineSchema({}), {
    ...mockEmpty,
    "./workflow.ts": async () => ({
      create: mutationGeneric({
        args: {
          workflowName: v.string(),
          workflowHandle: v.string(),
          workflowArgs: v.any(),
          maxParallelism: v.optional(v.number()),
          onComplete: v.optional(v.any()),
          startAsync: v.optional(v.boolean()),
          createOnly: v.optional(v.boolean()),
        },
        handler: async (_ctx, { workflowArgs }) => {
          wfCounter += 1;
          const id = `wf_mock_${wfCounter}`;
          createdWorkflows.push({ id, args: workflowArgs });
          return id;
        },
      }),
      cancel: mutationGeneric({
        args: { workflowId: v.string() },
        handler: async (_ctx, { workflowId }) => {
          canceledWorkflowIds.push(workflowId);
          return null;
        },
      }),
      cleanup: mutationGeneric({
        args: { workflowId: v.string() },
        handler: async () => true,
      }),
    }),
  });
  t.registerComponent("agentV2", agentV2Schema, agentV2Modules);

  return { t, createdWorkflows, canceledWorkflowIds };
}

describe("agentV2 local component lifecycle", () => {
  test("sendMessage creates a thread, persists user + queued assistant message, and returns shouldStartWorkflow: true", async () => {
    const t = setupComponentTest();
    const userId = "user_1";

    await expect(
      t.mutation(compApi.lib.sendMessage, { userId, text: "   " }),
    ).rejects.toThrow(ConvexError);

    const sent = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Build a clean notes app",
      model: MODEL_ID,
    });

    expect(sent.shouldStartWorkflow).toBe(true);
    expect(sent.steered).toBe(false);
    expect(sent.order).toBe(1);
    expect(sent.runSeq).toBe(1);
    expect(sent.assistantMessageId).toBeDefined();

    const state = await t.query(compApi.lib.getThreadState, { threadId: sent.threadId });
    expect(state).toMatchObject({
      userId,
      threadKey: "default",
      status: "running",
      activeOrder: 1,
      activeRunSeq: 1,
      lastUserOrder: 1,
      stoppedThroughOrder: 0,
      model: MODEL_ID,
    });

    const list = await t.query(compApi.lib.listMessages, { userId });
    expect(list.status).toBe("running");
    expect(list.isActive).toBe(true);
    expect(list.activeOrder).toBe(1);
    expect(list.messages).toHaveLength(2);
    expect(list.messages[0]).toMatchObject({
      id: sent.userMessageId,
      order: 1,
      role: "user",
      status: "completed",
      working: false,
      text: "Build a clean notes app",
    });
    expect(list.messages[1]).toMatchObject({
      id: sent.assistantMessageId,
      order: 1,
      role: "assistant",
      status: "queued",
      working: true,
      text: "",
    });
  });

  test("mid-run steering returns steered: true and claimSteeredMessages absorbs it and advances activeOrder", async () => {
    const t = setupComponentTest();
    const userId = "user_steer";

    const first = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Create a habit tracker",
    });
    expect(first.shouldStartWorkflow).toBe(true);

    // No steered messages yet
    const none = await t.mutation(compApi.lib.claimSteeredMessages, {
      threadId: first.threadId,
      runSeq: first.runSeq,
      afterOrder: first.order,
    });
    expect(none).toEqual({ halted: false, activeOrder: 1, messages: [] });

    // User sends two steering messages while running
    const steer1 = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Add dark mode support",
    });
    const steer2 = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "And weekly streak charts",
    });
    expect(steer1.steered).toBe(true);
    expect(steer1.shouldStartWorkflow).toBe(false);
    expect(steer1.order).toBe(2);
    expect(steer2.steered).toBe(true);
    expect(steer2.shouldStartWorkflow).toBe(false);
    expect(steer2.order).toBe(3);

    // Wrong runSeq is treated as halted
    const wrongSeq = await t.mutation(compApi.lib.claimSteeredMessages, {
      threadId: first.threadId,
      runSeq: first.runSeq + 99,
      afterOrder: 1,
    });
    expect(wrongSeq.halted).toBe(true);

    // Worker claims steered messages -> absorbs both and advances activeOrder to 3
    const claimed = await t.mutation(compApi.lib.claimSteeredMessages, {
      threadId: first.threadId,
      runSeq: first.runSeq,
      afterOrder: 1,
    });
    expect(claimed.halted).toBe(false);
    expect(claimed.activeOrder).toBe(3);
    expect(claimed.messages.map((m) => ({ order: m.order, text: m.text }))).toEqual([
      { order: 2, text: "Add dark mode support" },
      { order: 3, text: "And weekly streak charts" },
    ]);

    const state = await t.query(compApi.lib.getThreadState, { threadId: first.threadId });
    expect(state?.activeOrder).toBe(3);

    const msgs = await t.query(compApi.lib.listMessages, { userId });
    const latestAssistant = msgs.messages.find((m) => m.role === "assistant" && m.order === 3);
    expect(latestAssistant?.status).toBe("streaming");
  });

  test("stopMessage while running between steps (zero open streams) transitions running -> stopping, returns workflowIdToCancel, and marks assistant stopped", async () => {
    const t = setupComponentTest();
    const userId = "user_stop_between_steps";

    const sent = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Build a dashboard",
    });
    const bound = await t.mutation(compApi.lib.bindWorkflow, {
      threadId: sent.threadId,
      runSeq: sent.runSeq,
      workflowId: "wf_between_steps_1",
    });
    expect(bound).toBe(true);

    // Confirm there are ZERO open streams right now (between workflow steps)
    const activeStreams = await t.query(compApi.lib.getActiveStreamMeta, {
      userId,
      threadId: sent.threadId,
    });
    expect(activeStreams).toHaveLength(0);

    // Stop while running between steps
    const stopped = await t.mutation(compApi.lib.stopMessage, { userId });
    expect(stopped).toMatchObject({
      stopped: true,
      threadId: sent.threadId,
      workflowIdToCancel: "wf_between_steps_1",
      stoppedThroughOrder: 1,
      previousStatus: "running",
    });

    const state = await t.query(compApi.lib.getThreadState, { threadId: sent.threadId });
    expect(state?.status).toBe("stopping");
    expect(state?.stoppedThroughOrder).toBe(1);

    // Active assistant turn is immediately marked "stopped"
    const list = await t.query(compApi.lib.listMessages, { userId });
    const assistant = list.messages.find((m) => m.role === "assistant" && m.order === 1);
    expect(assistant?.status).toBe("stopped");
    expect(assistant?.error).toBe(STOPPED_REASON);
    expect(assistant?.working).toBe(false);

    // A late step trying to open a stream or claim steered messages is immediately aborted/halted
    const lateStream = await t.mutation(compApi.lib.openStream, {
      threadId: sent.threadId,
      streamId: "r1_o1_s1",
      order: 1,
      stepIndex: 1,
    });
    expect(lateStream).toEqual({ aborted: true });

    const lateClaim = await t.mutation(compApi.lib.claimSteeredMessages, {
      threadId: sent.threadId,
      runSeq: sent.runSeq,
      afterOrder: 1,
    });
    expect(lateClaim.halted).toBe(true);
  });

  test("post-stop follow-up message: stopped turn stays stopped (never 'Generation failed') and canceled workflow hands off to the new message", async () => {
    const t = setupComponentTest();
    const userId = "user_post_stop_followup";

    // 1. User sends initial prompt and workflow binds
    const first = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Build app A",
    });
    await t.mutation(compApi.lib.bindWorkflow, {
      threadId: first.threadId,
      runSeq: first.runSeq,
      workflowId: "wf_initial_1",
    });
    await t.mutation(compApi.lib.openStream, {
      threadId: first.threadId,
      streamId: "r1_o1_s0",
      order: 1,
      stepIndex: 0,
    });
    await t.mutation(compApi.lib.appendStreamDelta, {
      threadId: first.threadId,
      streamId: "r1_o1_s0",
      order: 1,
      stepIndex: 0,
      parts: [{ type: "text-delta", delta: "Starting app A..." }],
    });

    // 2. User clicks Stop -> transitions to "stopping", aborts stream, marks assistant order 1 "stopped"
    const stopRes = await t.mutation(compApi.lib.stopMessage, { userId });
    expect(stopRes.stopped).toBe(true);
    expect(stopRes.workflowIdToCancel).toBe("wf_initial_1");
    expect(stopRes.stoppedThroughOrder).toBe(1);

    // 3. Before the canceled workflow fires onWorkflowFinished, user sends a NEW follow-up message while status === "stopping"
    const followUp = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Actually build app B instead",
    });
    expect(followUp.steered).toBe(true);
    expect(followUp.shouldStartWorkflow).toBe(false);
    expect(followUp.order).toBe(2);

    // 4. Canceled workflow completes and calls onWorkflowFinished({ outcome: "canceled" })
    const decision = await t.mutation(compApi.lib.onWorkflowFinished, {
      threadId: first.threadId,
      runSeq: first.runSeq,
      outcome: "canceled",
      errorMessage: "Workflow canceled",
    });

    expect(decision).toEqual({
      action: "handoff",
      threadId: first.threadId,
      nextOrder: 2,
      nextPromptMessageId: followUp.userMessageId,
      nextRunSeq: 2,
    });

    // 5. Verify order 1 assistant turn stayed "stopped" with STOPPED_REASON (NOT "Generation failed"!)
    const list = await t.query(compApi.lib.listMessages, { userId });
    expect(list.status).toBe("running");
    expect(list.activeOrder).toBe(2);

    const firstAssistant = list.messages.find((m) => m.role === "assistant" && m.order === 1);
    expect(firstAssistant?.status).toBe("stopped");
    expect(firstAssistant?.error).toBe(STOPPED_REASON);
    expect(firstAssistant?.error).not.toContain("Generation failed");

    // 6. Verify order 2 has a fresh queued assistant turn ready for the handed-off workflow
    const secondAssistant = list.messages.find((m) => m.role === "assistant" && m.order === 2);
    expect(secondAssistant?.status).toBe("queued");
    expect(secondAssistant?.working).toBe(true);

    // 7. Verify deltas from order 1 were cleaned up
    const staleDeltas = await t.query(compApi.lib.getStreamDeltas, {
      userId,
      threadId: first.threadId,
      cursors: [{ streamId: "r1_o1_s0", afterSeq: 0 }],
    });
    expect(staleDeltas).toEqual([]);

    // 8. Verify stale runSeq from old workflow is ignored
    const ignored = await t.mutation(compApi.lib.onWorkflowFinished, {
      threadId: first.threadId,
      runSeq: first.runSeq,
      outcome: "failed",
      errorMessage: "Late error",
    });
    expect(ignored).toEqual({ action: "ignored" });
  });

  test("onWorkflowFinished handles failure without clobbering stopped turns and transitions to idle", async () => {
    const t = setupComponentTest();
    const userId = "user_failure_case";

    const sent = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Trigger an error",
    });
    const res = await t.mutation(compApi.lib.onWorkflowFinished, {
      threadId: sent.threadId,
      runSeq: sent.runSeq,
      outcome: "failed",
      errorMessage: "Gateway timeout",
    });
    expect(res.action).toBe("idle");

    const list = await t.query(compApi.lib.listMessages, { userId });
    expect(list.status).toBe("idle");
    expect(list.isActive).toBe(false);
    const assistant = list.messages.find((m) => m.role === "assistant" && m.order === 1);
    expect(assistant?.status).toBe("failed");
    expect(assistant?.error).toBe("Gateway timeout");
  });

  test("commitAssistantStep and getUsage accurately persist and accumulate last*, total*, and cacheHitRate", async () => {
    const t = setupComponentTest();
    const userId = "user_usage";

    const sent = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Compute usage metrics",
      model: "subquadratic/subq-savant-1.5",
    });

    // Step 1: 1000 input, 250 cached, 200 output, $0.015
    await t.mutation(compApi.lib.commitAssistantStep, {
      threadId: sent.threadId,
      order: 1,
      textDelta: "Part 1. ",
      status: "streaming",
      toolSteps: [
        { id: "tool_1", name: "bash", command: "bun test", state: "running" },
      ],
      usage: {
        inputTokens: 1000,
        cachedInputTokens: 250,
        outputTokens: 200,
        costUsd: 0.015,
      },
    });

    // Step 2: 3000 input, 2750 cached, 500 output, $0.025 + update tool_1 + add verification
    await t.mutation(compApi.lib.commitAssistantStep, {
      threadId: sent.threadId,
      order: 1,
      textDelta: "Part 2.",
      status: "completed",
      toolSteps: [
        { id: "tool_1", name: "bash", command: "bun test", state: "done", exitCode: 0, durationMs: 420 },
        { id: "tool_2", name: "verify_app", command: "verify", state: "done", durationMs: 1200 },
      ],
      verification: {
        verdict: "PASS",
        confidence: 96,
        autoMerged: true,
        summary: "All checks green.",
      },
      usage: {
        inputTokens: 3000,
        cachedInputTokens: 2750,
        outputTokens: 500,
        costUsd: 0.025,
      },
    });

    const usage = await t.query(compApi.lib.getUsage, {
      userId,
      defaultModel: "fallback-model",
      contextWindow: MODEL_CONTEXT_WINDOW,
    });
    expect(usage.model).toBe("subquadratic/subq-savant-1.5");
    expect(usage.contextWindow).toBe(MODEL_CONTEXT_WINDOW);
    expect(usage.lastInputTokens).toBe(3000);
    expect(usage.lastCachedInputTokens).toBe(2750);
    expect(usage.lastOutputTokens).toBe(500);
    expect(usage.lastCostUsd).toBeCloseTo(0.025, 6);
    expect(usage.totalInputTokens).toBe(4000);
    expect(usage.totalCachedInputTokens).toBe(3000);
    expect(usage.totalOutputTokens).toBe(700);
    expect(usage.totalCostUsd).toBeCloseTo(0.04, 6);
    expect(usage.cacheHitRate).toBeCloseTo(3000 / 4000, 6);

    const list = await t.query(compApi.lib.listMessages, { userId });
    const assistant = list.messages.find((m) => m.role === "assistant" && m.order === 1);
    expect(assistant?.text).toBe("Part 1. Part 2.");
    expect(assistant?.status).toBe("completed");
    expect(assistant?.toolSteps).toHaveLength(2);
    expect(assistant?.toolSteps[0]).toMatchObject({ id: "tool_1", state: "done", exitCode: 0 });
    expect(assistant?.verification).toEqual({
      verdict: "PASS",
      confidence: 96,
      autoMerged: true,
      summary: "All checks green.",
    });
  });

  test("stream lifecycle (openStream, appendStreamDelta, getActiveStreamMeta, getStreamDeltas) + delta cleanup on terminal completion", async () => {
    const t = setupComponentTest();
    const userId = "user_stream";

    const sent = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Stream some tokens",
    });

    const opened = await t.mutation(compApi.lib.openStream, {
      threadId: sent.threadId,
      streamId: "r1_o1_s0",
      order: 1,
      stepIndex: 0,
      model: MODEL_ID,
    });
    expect(opened).toEqual({ aborted: false });

    const d1 = await t.mutation(compApi.lib.appendStreamDelta, {
      threadId: sent.threadId,
      streamId: "r1_o1_s0",
      order: 1,
      stepIndex: 0,
      parts: [{ type: "text-delta", delta: "Hello " }],
    });
    const d2 = await t.mutation(compApi.lib.appendStreamDelta, {
      threadId: sent.threadId,
      streamId: "r1_o1_s0",
      order: 1,
      stepIndex: 0,
      parts: [{ type: "text-delta", delta: "world!" }],
    });
    expect(d1).toEqual({ aborted: false, seq: 1 });
    expect(d2).toEqual({ aborted: false, seq: 2 });

    // Meta reflects active stream and lastSeq
    const meta = await t.query(compApi.lib.getActiveStreamMeta, {
      userId,
      threadId: sent.threadId,
    });
    expect(meta).toEqual([
      { streamId: "r1_o1_s0", order: 1, stepIndex: 0, status: "streaming", lastSeq: 2 },
    ]);

    // Unauthorized user gets empty meta and deltas
    expect(
      await t.query(compApi.lib.getActiveStreamMeta, {
        userId: "other_user",
        threadId: sent.threadId,
      }),
    ).toEqual([]);
    expect(
      await t.query(compApi.lib.getStreamDeltas, {
        userId: "other_user",
        threadId: sent.threadId,
        cursors: [{ streamId: "r1_o1_s0", afterSeq: 0 }],
      }),
    ).toEqual([]);

    // Cursor sync: afterSeq: 0 gets seq 1 & 2; afterSeq: 1 gets only seq 2
    const allDeltas = await t.query(compApi.lib.getStreamDeltas, {
      userId,
      threadId: sent.threadId,
      cursors: [{ streamId: "r1_o1_s0", afterSeq: 0 }],
    });
    expect(allDeltas).toEqual([
      { streamId: "r1_o1_s0", seq: 1, parts: [{ type: "text-delta", delta: "Hello " }] },
      { streamId: "r1_o1_s0", seq: 2, parts: [{ type: "text-delta", delta: "world!" }] },
    ]);

    const incremental = await t.query(compApi.lib.getStreamDeltas, {
      userId,
      threadId: sent.threadId,
      cursors: [{ streamId: "r1_o1_s0", afterSeq: 1 }],
    });
    expect(incremental).toEqual([
      { streamId: "r1_o1_s0", seq: 2, parts: [{ type: "text-delta", delta: "world!" }] },
    ]);

    // Close stream + terminal commitAssistantStep cleans up streamDeltas
    await t.mutation(compApi.lib.closeStream, { streamId: "r1_o1_s0", status: "finished" });
    expect(
      await t.query(compApi.lib.getActiveStreamMeta, { userId, threadId: sent.threadId }),
    ).toEqual([]);

    await t.mutation(compApi.lib.commitAssistantStep, {
      threadId: sent.threadId,
      order: 1,
      replaceText: "Hello world!",
      status: "completed",
    });

    const afterCleanup = await t.query(compApi.lib.getStreamDeltas, {
      userId,
      threadId: sent.threadId,
      cursors: [{ streamId: "r1_o1_s0", afterSeq: 0 }],
    });
    expect(afterCleanup).toEqual([]);
  });

  test("multi-thread isolation (default vs app:abc) and resetThread cleanup", async () => {
    const t = setupComponentTest();
    const userId = "user_multithread";

    const defSent = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Message in default thread",
    });
    const appSent = await t.mutation(compApi.lib.sendMessage, {
      userId,
      threadKey: "app:abc",
      text: "Message in app:abc thread",
    });

    expect(defSent.threadId).not.toBe(appSent.threadId);

    // Log events + persistence journal on app:abc so we verify full cleanup on resetThread
    await t.mutation(compApi.events.logBatch, {
      events: [
        {
          threadId: appSent.threadId,
          userId,
          ts: Date.now(),
          category: "agent",
          event: "test_event",
        },
      ],
    });
    await t.mutation(compApi.persistence.append, {
      userId,
      threadId: appSent.threadId,
      expected: null,
      idempotencyKey: "k1",
      data: new Uint8Array([1, 2, 3]).buffer,
    });

    const threads = await t.query(compApi.lib.listThreads, { userId });
    expect(threads.map((th) => th.threadKey).sort()).toEqual(["app:abc", "default"]);

    const defMsgs = await t.query(compApi.lib.listMessages, { userId });
    const appMsgs = await t.query(compApi.lib.listMessages, { userId, threadKey: "app:abc" });
    expect(defMsgs.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual([
      "Message in default thread",
    ]);
    expect(appMsgs.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual([
      "Message in app:abc thread",
    ]);

    // Reset only app:abc -> default thread remains untouched
    const didReset = await t.mutation(compApi.lib.resetThread, { userId, threadKey: "app:abc" });
    expect(didReset.deleted).toBe(true);
    expect((await t.mutation(compApi.lib.resetThread, { userId, threadKey: "app:abc" })).deleted).toBe(false);

    const remainingThreads = await t.query(compApi.lib.listThreads, { userId });
    expect(remainingThreads.map((th) => th.threadKey)).toEqual(["default"]);
    expect(await t.query(compApi.lib.getThreadState, { threadId: appSent.threadId })).toBeNull();
    expect(await t.query(compApi.events.listRecent, { threadId: appSent.threadId })).toEqual([]);

    const defStillThere = await t.query(compApi.lib.listMessages, { userId });
    expect(defStillThere.messages).toHaveLength(2);
  });

  test("component-local persistence handles load, append fencing + idempotency, and saveCheckpoint journal pruning", async () => {
    const t = setupComponentTest();
    const userId = "user_persist";
    const { threadId } = await t.mutation(compApi.lib.sendMessage, {
      userId,
      text: "Init persistence thread",
    });

    // 1. Empty initial state
    const initial = await t.query(compApi.persistence.load, { threadId });
    expect(initial).toEqual({
      headCursor: null,
      checkpointThrough: null,
      checkpointStorageId: null,
      records: [],
    });

    // 2. Append seq 1 with expected: null
    const a1 = await t.mutation(compApi.persistence.append, {
      userId,
      threadId,
      expected: null,
      idempotencyKey: "turn1:step1",
      data: new Uint8Array([10, 20]).buffer,
    });
    expect(a1).toEqual({ ok: true, cursor: "1" });

    // 3. Duplicate idempotencyKey returns original cursor without duplicating
    const dup = await t.mutation(compApi.persistence.append, {
      userId,
      threadId,
      expected: null,
      idempotencyKey: "turn1:step1",
      data: new Uint8Array([10, 20]).buffer,
    });
    expect(dup).toEqual({ ok: true, cursor: "1" });

    // 4. Stale expected cursor is fenced
    const fenced = await t.mutation(compApi.persistence.append, {
      userId,
      threadId,
      expected: null,
      idempotencyKey: "turn1:step2-stale",
      data: new Uint8Array([30]).buffer,
    });
    expect(fenced).toEqual({ ok: false, fenced: true });

    // 5. Append seq 2 and seq 3 cleanly
    const a2 = await t.mutation(compApi.persistence.append, {
      userId,
      threadId,
      expected: "1",
      idempotencyKey: "turn1:step2",
      data: new Uint8Array([30, 40]).buffer,
    });
    const a3 = await t.mutation(compApi.persistence.append, {
      userId,
      threadId,
      expected: "2",
      idempotencyKey: "turn1:step3",
      data: new Uint8Array([50, 60]).buffer,
    });
    expect(a2).toEqual({ ok: true, cursor: "2" });
    expect(a3).toEqual({ ok: true, cursor: "3" });

    const beforeCheckpoint = await t.query(compApi.persistence.load, { threadId });
    expect(beforeCheckpoint.headCursor).toBe("3");
    expect(beforeCheckpoint.records.map((r) => r.cursor)).toEqual(["1", "2", "3"]);

    // 6. saveCheckpoint through "2" prunes journal seq <= 2 and preserves seq 3
    const cpStorageId = await t.run((ctx) =>
      ctx.storage.store(new Blob([new Uint8Array([99, 98])], { type: "application/octet-stream" })),
    );
    await t.mutation(compApi.persistence.saveCheckpoint, {
      userId,
      threadId,
      through: "2",
      storageId: cpStorageId,
    });

    const afterCheckpoint = await t.query(compApi.persistence.load, { threadId });
    expect(afterCheckpoint.headCursor).toBe("3");
    expect(afterCheckpoint.checkpointThrough).toBe("2");
    expect(afterCheckpoint.checkpointStorageId).toBe(cpStorageId);
    expect(afterCheckpoint.records.map((r) => r.cursor)).toEqual(["3"]);
    expect(new Uint8Array(afterCheckpoint.records[0]!.data!)).toEqual(new Uint8Array([50, 60]));
  });
});

describe("agentV2 root API integration (pagination, fault-tolerant attachments, stop/handoff)", () => {
  test("listMessages paginates cleanly and resolves attachments fault-tolerantly when files.lib.fileInfo throws", async () => {
    const { t, createdWorkflows, canceledWorkflowIds } = setupRootTest({
      files: {
        file_good_png: {
          kind: "ok",
          url: "https://cdn.example.com/screen.png",
          contentType: "image/png",
          size: 1024,
        },
        file_broken_later: {
          kind: "ok",
          url: "https://cdn.example.com/temp.png",
          contentType: "image/png",
          size: 512,
        },
      },
    });

    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    // Send turn 1 with two attachments (both succeed at send time)
    const turn1 = await authed.mutation(api.agentV2.index.sendMessage, {
      message: "Turn 1 with screenshots",
      attachments: [
        { fileId: "file_good_png", filename: "screen.png" },
        { fileId: "file_broken_later", filename: "vanished.png" },
      ],
    });
    expect(turn1.order).toBe(1);
    expect(turn1.steered).toBe(false);
    expect(createdWorkflows).toHaveLength(1);

    // Complete turn 1 via workflow.finished
    await t.mutation(internal.agentV2.workflow.finished, {
      workflowId: createdWorkflows[0]!.id,
      result: { kind: "success", returnValue: null },
      context: {
        userId,
        threadId: turn1.threadId,
        promptMessageId: turn1.userMessageId,
        order: 1,
        runSeq: 1,
      },
    });

    // Send turn 2 and turn 3 to exercise pagination
    const turn2 = await authed.mutation(api.agentV2.index.sendMessage, {
      message: "Turn 2",
    });
    expect(turn2.order).toBe(2);
    await t.mutation(internal.agentV2.workflow.finished, {
      workflowId: createdWorkflows[1]!.id,
      result: { kind: "success", returnValue: null },
      context: {
        userId,
        threadId: turn2.threadId,
        promptMessageId: turn2.userMessageId,
        order: 2,
        runSeq: 2,
      },
    });

    const turn3 = await authed.mutation(api.agentV2.index.sendMessage, {
      message: "Turn 3",
    });
    expect(turn3.order).toBe(3);

    // Stop turn 3 via root stopMessage -> cancels workflow cleanly
    const stopped = await authed.mutation(api.agentV2.index.stopMessage, {});
    expect(stopped).toEqual({ stopped: true, stoppedThroughOrder: 3 });
    expect(canceledWorkflowIds).toEqual([createdWorkflows[2]!.id]);

    // Test pagination: 3 turns * 2 messages = 6 messages; limit: 2 returns latest turn (order 3) with hasMore: true
    const page1 = await authed.query(api.agentV2.index.listMessages, { limit: 2 });
    expect(page1.hasMore).toBe(true);
    expect(page1.messages.map((m) => `${m.order}:${m.role}`)).toEqual(["3:user", "3:assistant"]);

    // Page 2 with beforeOrder: 3 returns orders 1 & 2 (limit: 4) with hasMore: false
    const page2 = await authed.query(api.agentV2.index.listMessages, {
      limit: 4,
      beforeOrder: 3,
    });
    expect(page2.hasMore).toBe(false);
    expect(page2.messages.map((m) => `${m.order}:${m.role}`)).toEqual([
      "1:user",
      "1:assistant",
      "2:user",
      "2:assistant",
    ]);

    // Now test fault-tolerant attachment resolution when files.lib.fileInfo throws on one attachment
    const mutableFiles: Record<string, MockFileEntry> = {
      file_keep: {
        kind: "ok",
        url: "https://cdn.example.com/keep.png",
        contentType: "image/png",
        size: 128,
      },
      file_deleted_later: {
        kind: "ok",
        url: "https://cdn.example.com/gone.png",
        contentType: "image/png",
        size: 128,
      },
    };
    const { t: tMut, createdWorkflows: mutWfs } = setupRootTest({ files: mutableFiles });
    const uidMut = await tMut.run((ctx) => ctx.db.insert("users", {}));
    const authedMut = tMut.withIdentity({ subject: uidMut });

    const sentMut = await authedMut.mutation(api.agentV2.index.sendMessage, {
      message: "Two images",
      attachments: [
        { fileId: "file_keep", filename: "keep.png" },
        { fileId: "file_deleted_later", filename: "gone.png" },
      ],
    });
    expect(mutWfs).toHaveLength(1);

    // Simulate file_deleted_later throwing inside files.lib.fileInfo
    mutableFiles.file_deleted_later = { kind: "throw", message: "Storage object missing" };

    // listMessages MUST NOT throw — it drops the broken attachment and returns the valid one cleanly!
    const listed = await authedMut.query(api.agentV2.index.listMessages, {});
    const userMsg = listed.messages.find((m) => m.role === "user");
    expect(userMsg?.attachments).toEqual([
      {
        kind: "image",
        url: "https://cdn.example.com/keep.png",
        filename: "keep.png",
        mediaType: "image/png",
      },
    ]);

    // End-to-end post-stop handoff via root stopMessage -> sendMessage -> workflow.finished("canceled")
    await authedMut.mutation(api.agentV2.index.stopMessage, {});
    const postStopMsg = await authedMut.mutation(api.agentV2.index.sendMessage, {
      message: "Follow-up after stop",
    });
    expect(postStopMsg.steered).toBe(true);
    expect(postStopMsg.order).toBe(2);

    await tMut.mutation(internal.agentV2.workflow.finished, {
      workflowId: mutWfs[0]!.id,
      result: { kind: "canceled" },
      context: {
        userId: uidMut,
        threadId: sentMut.threadId,
        promptMessageId: sentMut.userMessageId,
        order: 1,
        runSeq: 1,
      },
    });
    // Workflow handoff started a second workflow for order 2!
    expect(mutWfs).toHaveLength(2);
    const statusAfterHandoff = await authedMut.query(api.agentV2.index.getStatus, {});
    expect(statusAfterHandoff).toMatchObject({
      threadId: sentMut.threadId,
      status: "running",
      isActive: true,
      activeOrder: 2,
    });
  });
});

describe("agentV2 config and parseVerifierOutput", () => {
  test("resolveAgentV2Models honors env overrides and falls back to MODEL_ID", () => {
    const defaults = resolveAgentV2Models();
    expect(defaults.lead).toEqual({ id: MODEL_ID, effort: "max" });
    expect(defaults.verifier).toEqual({ id: MODEL_ID, effort: "high" });
    expect(defaults.vision).toBe(MODEL_ID);
    expect(defaults.title).toBe(MODEL_ID);

    const leadOverride = resolveAgentV2Models({ AGENT_V2_MODEL: "  anthropic/claude-opus-4-6  " });
    expect(leadOverride.lead).toEqual({ id: "anthropic/claude-opus-4-6", effort: "max" });
    expect(leadOverride.verifier).toEqual({ id: "anthropic/claude-opus-4-6", effort: "high" });
    expect(leadOverride.vision).toBe("anthropic/claude-opus-4-6");

    const bothOverride = resolveAgentV2Models({
      AGENT_V2_MODEL: "openai/gpt-5.4",
      AGENT_V2_VERIFIER_MODEL: "anthropic/claude-sonnet-4-6",
    });
    expect(bothOverride.lead.id).toBe("openai/gpt-5.4");
    expect(bothOverride.verifier.id).toBe("anthropic/claude-sonnet-4-6");

    const provider = buildAgentV2GatewayProvider("https://ai-gateway.convex.dev/v1///", bothOverride);
    expect(provider.baseUrl).toBe("https://ai-gateway.convex.dev/v1");
    expect(provider.models[MODEL_ID]?.contextWindow).toBe(MODEL_CONTEXT_WINDOW);
    expect(provider.models["openai/gpt-5.4"]).toBeDefined();
    expect(provider.models["anthropic/claude-sonnet-4-6"]).toBeDefined();
  });

  test("LEAD_BUILDER_INSTRUCTIONS and VERIFIER_INSTRUCTIONS stay lean with zero stale theme.css or @disposabl/kit/client/ui", () => {
    expect(LEAD_BUILDER_INSTRUCTIONS.length).toBeLessThan(4096);
    expect(LEAD_BUILDER_INSTRUCTIONS).not.toContain("theme.css");
    expect(LEAD_BUILDER_INSTRUCTIONS).not.toContain("@disposabl/kit/client/ui");
    expect(VERIFIER_INSTRUCTIONS).not.toContain("theme.css");
    expect(VERIFIER_INSTRUCTIONS).not.toContain("@disposabl/kit/client/ui");
    expect(LEAD_BUILDER_INSTRUCTIONS).toContain("AGENTS.md");
    expect(LEAD_BUILDER_INSTRUCTIONS).toContain("verify_app");
    expect(LEAD_BUILDER_INSTRUCTIONS).toContain(STARTER_APP_ICON_SHA256);
    expect(VERIFIER_INSTRUCTIONS).toContain(STARTER_APP_ICON_SHA256);
  });

  test("parseVerifierOutput parses clean/wrapped JSON and falls back cleanly on malformed output", () => {
    const clean = parseVerifierOutput(
      JSON.stringify({
        verdict: "PASS",
        confidence: 94.6,
        protectedVeto: false,
        p0Blockers: [],
        fixes: ["Minor spacing polish"],
        summary: "Looks great on all targets.",
      }),
    );
    expect(clean).toEqual({
      verdict: "PASS",
      confidence: 95,
      protectedVeto: false,
      p0Blockers: [],
      fixes: ["Minor spacing polish"],
      summary: "Looks great on all targets.",
    });

    const wrapped = parseVerifierOutput(
      'Here is my audit:\n```json\n{"verdict":"REVISE","confidence":140,"protectedVeto":true,"p0Blockers":["Touches schema.ts"],"fixes":["Review schema"],"summary":"Protected surface touched."}\n```',
    );
    expect(wrapped).toEqual({
      verdict: "REVISE",
      confidence: 100,
      protectedVeto: true,
      p0Blockers: ["Touches schema.ts"],
      fixes: ["Review schema"],
      summary: "Protected surface touched.",
    });

    const malformed = parseVerifierOutput("Sorry, I could not finish inspecting the files.");
    expect(malformed).toEqual({
      verdict: "REVISE",
      confidence: 0,
      protectedVeto: false,
      p0Blockers: ["Verifier did not return valid JSON report."],
      fixes: [],
      summary: "Sorry, I could not finish inspecting the files.",
    });

    const brokenJson = parseVerifierOutput("{verdict: PASS, broken");
    expect(brokenJson.verdict).toBe("REVISE");
    expect(brokenJson.confidence).toBe(0);
    expect(brokenJson.p0Blockers).toEqual(["Verifier did not return valid JSON report."]);
  });
});
