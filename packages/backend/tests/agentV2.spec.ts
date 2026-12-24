import { vi, afterEach, beforeEach } from "vitest";
import * as disposabl from "../convex/v2/lib/disposabl";
import { spyOn, describe, expect, test, beforeAll, afterAll } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { AIBudget } from "@convex-dev/ai-budget";
import budget from "@convex-dev/ai-budget/test";
import agent from "@convex-dev/agent/test";
import workflow from "@convex-dev/workflow/test";
import { register } from "@convex-dev/state-machines/test";
import { api, internal, components } from "../convex/_generated/api";
import type { ActionCtx } from "../convex/_generated/server";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import agentSchema from "../convex/v2/components/agent/schema";
import { CHECK_INTERVAL, CREDIT } from "../convex/v2/billing";
import { prepareTurn } from "../convex/v2/lib/disposabl";
import { createOpenRouterRuntime, MODEL_ID, readUsage } from "../convex/v2/lib/openRouter";
import { createShell } from "../convex/v2/lib/sandbox";
import { webSearch } from "../convex/v2/tools/webSearch";

const root = import.meta.glob([
  "../convex/**/*.{js,ts}",
  "!../convex/v2/components/**",
  "!../convex/components/**",
]);
const local = import.meta.glob("../convex/v2/components/agent/**/*.ts");
async function setup() {
  const t = convexTest(schema, root);
  register(t);
  t.registerComponent("agentV2", agentSchema, local);
  register(t, "agentV2/stateMachines");
  agent.register(t, "agentV2/agent");
  workflow.register(t, "agentV2/workflow");
  budget.register(t, "aiBudget");
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: (_, args) => ({ userId: args.sessionId }),
      }),
    }),
  });
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  return { t, userId, client: t.withIdentity({ subject: userId }) };
}

describe("v2 agent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const oldKey = process.env.OPENROUTER_API_KEY;
  beforeAll(() => {
    process.env.OPENROUTER_API_KEY = "test-only";
  });
  afterAll(() => {
    if (oldKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = oldKey;
  });

  test("the user message survives a blocked turn and belongs to its sender", async () => {
    const { t, userId, client } = await setup();
    const sent = await client.mutation(api.v2.agent.sendMessage, { message: "Make an app" });
    const { threadId } = sent;
    const snapshot = await client.query(api.v2.agent.getMessages, { threadId });
    expect(snapshot.page.some((m) => m.role === "user")).toBeTrue();
    const otherId = await t.run((ctx) => ctx.db.insert("users", {}));
    const other = t.withIdentity({ subject: otherId });
    expect((await other.query(api.v2.agent.getMessages, { threadId })).page).toEqual([]);
    expect(await other.mutation(api.v2.agent.stopMessage, { threadId })).toBeFalse();
    const { steered, ...ids } = sent;
    expect(steered).toBeFalse();
    await t.action(internal.v2.runner.runStep, {
      ...ids,
      userId,
      order: 0,
      stepIndex: 0,
      resume: false,
      outputContinuations: 0,
    });
    const after = await client.query(api.v2.agent.getMessages, { threadId });
    expect(JSON.stringify(after.page)).toContain("Connect GitHub");
    expect(JSON.stringify(after.page)).toContain("Make an app");
  });
  test("streams a libfx reply, commits it once and accounts for OpenRouter usage", async () => {
    const { client, userId, t } = await setup();
    const { steered, ...ids } = await client.mutation(api.v2.agent.sendMessage, {
      message: "Say hello",
    });
    const login = spyOn(disposabl, "prepareTurn").mockResolvedValue(async () => {
      throw Error("unexpected shell");
    });
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input) => {
      calls.push(String(input));
      const chunk = {
        id: "generation",
        model: "subquadratic/subq-savant-1.5",
        object: "chat.completion.chunk",
        choices: [
          { index: 0, delta: { role: "assistant", content: "Hello there" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 9, completion_tokens: 2, cost: 0.003 },
      };
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    });
    try {
      const { activeOrder } = await client.query(api.v2.agent.getStatus, { threadId: ids.threadId });
      const step = {
        ...ids,
        userId,
        order: activeOrder!,
        stepIndex: 0,
        resume: false,
        outputContinuations: 0,
      };
      for (let i = 0; i < 2; i++)
        expect(await t.action(internal.v2.runner.runStep, step)).toEqual({ kind: "done" });
      expect(calls).toEqual(["https://openrouter.ai/api/v1/chat/completions"]);
      const after = await client.query(api.v2.agent.getMessages, { threadId: ids.threadId });
      expect(JSON.stringify(after.page)).toContain("Hello there");
      const row = await t.run((ctx) => ctx.db.query("agentUsageV2").unique());
      expect(row?.remainder).toBe(3_000_000);
      expect(row?.sandbox).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
      login.mockRestore();
    }
  });
  test("a blocked ai-budget model ends the pending turn before any outbound request", async () => {
    const { t, client, userId } = await setup();
    const { steered, ...ids } = await client.mutation(api.v2.agent.sendMessage, { message: "Build" });
    await t.run((ctx) =>
      ctx.runMutation(components.aiBudget.lib.setModelPolicy, { mode: "denylist", models: [MODEL_ID] }),
    );
    const login = spyOn(disposabl, "prepareTurn").mockResolvedValue(async () => {
      throw Error("unexpected shell");
    });
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      throw Error("unexpected provider request");
    });
    try {
      const { activeOrder } = await client.query(api.v2.agent.getStatus, { threadId: ids.threadId });
      const result = await t.action(internal.v2.runner.runStep, {
        ...ids,
        userId,
        order: activeOrder!,
        stepIndex: 0,
        resume: false,
        outputContinuations: 0,
      });
      expect(result.kind).toBe("done");
      expect(globalThis.fetch).not.toHaveBeenCalled();
      const after = await client.query(api.v2.agent.getMessages, { threadId: ids.threadId });
      expect(JSON.stringify(after.page)).toContain("denied");
    } finally {
      globalThis.fetch = original;
      login.mockRestore();
    }
  });
  test("a debit blocks the next model step before the external ledger catches up", async () => {
    const { t, userId } = await setup();
    const ctx = {
      runQuery: (ref, args) => t.run((db) => db.runQuery(ref, args)),
      runMutation: (ref, args) => t.run((db) => db.runMutation(ref, args)),
      runAction: async () => ({ enabled: true, allowed: true, balance: 1 }),
    } as ActionCtx;
    const runtime = createOpenRouterRuntime({
      ctx,
      userId,
      threadId: "thread",
      order: 0,
      stepIndex: 0,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        hasAny: false,
      },
      checkStopped: async () => {},
    });
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      Response.json({ usage: { cost: 0.01, prompt_tokens: 10, completion_tokens: 10 } }),
    );
    try {
      const call = () =>
        runtime.fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          body: JSON.stringify({ model: MODEL_ID, messages: [] }),
        });
      await call();
      await expect(call()).rejects.toThrow("Out of credits");
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const row = await t.run((db) => db.db.query("agentUsageV2").unique());
      expect(Object.values(row!.pending)).toEqual([1]);
    } finally {
      globalThis.fetch = original;
    }
  });
  test("web search rechecks balance on fallback and bills the successful result", async () => {
    const { t, userId } = await setup();
    const balance = vi.fn(async () => ({ enabled: true, allowed: true, balance: 10 }));
    const ctx = {
      runQuery: (ref, args) => t.run((db) => db.runQuery(ref, args)),
      runMutation: (ref, args) => t.run((db) => db.runMutation(ref, args)),
      runAction: balance,
    } as ActionCtx;
    const original = globalThis.fetch;
    const oldParallel = process.env.PARALLEL_API_KEY;
    delete process.env.PARALLEL_API_KEY;
    const engines: string[] = [];
    globalThis.fetch = vi.fn(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      engines.push(body.plugins[0].engine);
      if (engines.length === 1) return new Response("Not available", { status: 404 });
      return Response.json({
        choices: [
          {
            message: {
              content: "Result",
              annotations: [
                { type: "url_citation", url_citation: { url: "https://example.com", title: "Example" } },
              ],
            },
          },
        ],
        usage: { cost: 0.002 },
      });
    });
    try {
      const result = await webSearch(
        { query: "Search docs" },
        { ctx, userId, threadId: "thread", executionId: "x".repeat(150), modelId: MODEL_ID },
      );
      expect(result.sources[0].title).toBe("Example");
      expect(engines).toEqual(["parallel", "exa"]);
      expect(balance).toHaveBeenCalledTimes(2);
      expect((await t.run((db) => db.db.query("agentUsageV2").unique()))?.remainder).toBe(2_000_000);
    } finally {
      globalThis.fetch = original;
      if (oldParallel !== undefined) process.env.PARALLEL_API_KEY = oldParallel;
    }
  });
  test("deduplicates journal writes and fences competing workers", async () => {
    const { client, userId, t } = await setup();
    const { threadId } = await client.mutation(api.v2.agent.sendMessage, { message: "Build" });
    const append = (idempotencyKey: string) =>
      t.run((ctx) =>
        ctx.runMutation(components.agentV2.persistence.append, {
          userId,
          threadId,
          expected: null,
          idempotencyKey,
          data: new ArrayBuffer(1),
        }),
      );
    expect(await append("a")).toMatchObject({ ok: true, cursor: "1" });
    expect(await append("a")).toMatchObject({ ok: true, cursor: "1" });
    expect(await append("b")).toMatchObject({ ok: false, fenced: true });
  });
  test("skips an interval when the provider has already suspended the sandbox", async () => {
    const { t, userId } = await setup();
    const through = Date.now() - CHECK_INTERVAL;
    const id = await t.run((ctx) =>
      ctx.db.insert("agentUsageV2", {
        userId,
        pending: {},
        remainder: 0,
        sandbox: { provider: "cubicle", touched: through, through },
      }),
    );
    await t.mutation(internal.v2.billing.checkpoint, { userId, through, running: false, balance: 100 });
    const row = await t.run((ctx) => ctx.db.get("agentUsageV2", id));
    expect(row?.sandbox?.stopping).toBeTrue();
    expect(row?.pending).toEqual({});
  });
  test("stop fences a late assistant commit", async () => {
    const { t, client, userId } = await setup();
    const { threadId, assistantMessageId } = await client.mutation(api.v2.agent.sendMessage, {
      message: "Build",
    });
    expect(await client.mutation(api.v2.agent.stopMessage, { threadId })).toBeTrue();
    const late = await t.run((ctx) =>
      ctx.runMutation(components.agentV2.workflow.commitStep, {
        userId,
        threadId,
        assistantMessageId,
        order: 0,
        content: "late",
        status: "success",
      }),
    );
    expect(late.committed).toBeFalse();
  });
  test("checks credits before looking up connections or launching either tool", async () => {
    const userId = "user" as Id<"users">;
    const calls: string[] = [];
    const ctx = {
      runAction: async () => {
        calls.push("balance");
        return { enabled: true, allowed: false, balance: 0 };
      },
      runQuery: async () => {
        calls.push("pending");
        return 0;
      },
    } as unknown as ActionCtx;
    const shell = createShell({
      ctx,
      userId,
      login: async () => {
        throw Error("unexpected login");
      },
      isHalted: async () => false,
    });
    expect(calls).toEqual([]);
    await expect(prepareTurn(ctx, userId)).rejects.toThrow("Out of credits");
    await expect(shell({ command: "pwd" }, new AbortController().signal)).rejects.toThrow(
      "Out of credits",
    );
    await expect(
      webSearch({ query: "One" }, { ctx, userId, threadId: "thread", modelId: "openai/test" }),
    ).rejects.toThrow("Out of credits");
    expect(calls).toEqual(["pending", "balance", "pending", "balance", "pending", "balance"]);
  });
  test("preserves the final streamed cost across split SSE frames", async () => {
    const usage = {
      promptTokens: 0,
      completionTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      hasAny: false,
    };
    const body = new ReadableStream({
      start(controller) {
        for (const chunk of [
          'data: {"choices":[{"delta":{"content":"hi"}}]}\r\n',
          'data: {"usa',
          'ge":{"cost":0.012,"prompt_tokens":42,"completion_tokens":4}}',
        ])
          controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    const results: unknown[] = [];
    await readUsage(
      new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
      usage,
      async (r) => {
        results.push(r);
      },
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      costNanos: 12_000_000,
      responseText: "hi",
      promptTokens: 42,
      completionTokens: 4,
    });
  });
  test("settles fractional credits exactly once without a legacy thread", async () => {
    const { t, userId } = await setup();
    const ai = new AIBudget(components.aiBudget);
    for (let i = 0; i < 3; i++) {
      const start = await t.run((ctx) =>
        ai.begin(ctx, { userId, model: "test/model", estimatedCostNanos: 4_000_000 }),
      );
      if (!start.allowed) throw Error("not admitted");
      const args = { userId, requestId: start.requestId, costNanos: 4_000_000, latencyMs: 1 };
      await t.mutation(internal.v2.billing.settle, args);
      await t.mutation(internal.v2.billing.settle, args);
    }
    const row = await t.run((ctx) => ctx.db.query("agentUsageV2").unique());
    expect(row?.remainder).toBe(2_000_000);
    expect(CREDIT).toBe(10_000_000);
    expect(await t.run((ctx) => ctx.db.query("agentThreads").first())).toBeNull();
  });
  for (const provider of ["boat", "cubicle"] as const)
    test(provider + " charges one ten-minute interval and stops at zero", async () => {
      const { t, userId } = await setup();
      const through = Date.now() - CHECK_INTERVAL;
      const id = await t.run((ctx) =>
        ctx.db.insert("agentUsageV2", {
          userId,
          pending: {},
          remainder: 0,
          sandbox: { provider, touched: Date.now(), through },
        }),
      );
      for (let i = 0; i < 2; i++)
        await t.mutation(internal.v2.billing.checkpoint, {
          userId,
          through,
          balance: 10,
          running: true,
        });
      const row = await t.run((ctx) => ctx.db.get("agentUsageV2", id));
      expect(row?.sandbox?.through).toBe(through + CHECK_INTERVAL);
      expect(row?.sandbox?.stopping).toBeTrue();
    });
});
