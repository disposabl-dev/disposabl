import { describe, expect, test } from "bun:test";
import type { ActionCtx } from "../convex/_generated/server";
import { hasDirectWebSearchTool, injectWebSearchTool, MODEL_ID } from "../convex/v2/agent/openRouter";
import {
  clampMaxResults,
  createParallelWebSearchTool,
  hasNativeWebSearch,
  normalizeDomains,
  shouldUseDirectParallelSearch,
} from "../convex/v2/agent/webSearch";

const fakeCtx = {} as ActionCtx;

describe("v2 web search routing", () => {
  test("uses direct Parallel only for non-native models when PARALLEL_API_KEY is set", () => {
    expect(hasNativeWebSearch(MODEL_ID)).toBe(false);
    expect(shouldUseDirectParallelSearch(MODEL_ID, "pk_live_123")).toBe(true);
    expect(shouldUseDirectParallelSearch(MODEL_ID, "")).toBe(false);
    expect(shouldUseDirectParallelSearch(MODEL_ID, "   ")).toBe(false);

    for (const nativeModel of [
      "openai/gpt-5",
      "anthropic/claude-sonnet-4",
      "google/gemini-2.5-pro",
      "x-ai/grok-4",
      "perplexity/sonar-pro",
      "meta/muse-ember-1.1",
      "meta-llama/llama-4-maverick",
    ]) {
      expect(hasNativeWebSearch(nativeModel)).toBe(true);
      expect(shouldUseDirectParallelSearch(nativeModel, "pk_live_123")).toBe(false);
    }
  });

  test("injectWebSearchTool skips openrouter:web_search when direct web_search tool is present", () => {
    const withDirectChatTool = [
      { type: "function", function: { name: "bash", parameters: {} } },
      { type: "function", function: { name: "web_search", parameters: {} } },
    ];
    expect(hasDirectWebSearchTool(withDirectChatTool)).toBe(true);
    expect(injectWebSearchTool(withDirectChatTool, MODEL_ID)).toEqual(withDirectChatTool);

    const withDirectFlatTool = [{ type: "function", name: "web_search" }];
    expect(hasDirectWebSearchTool(withDirectFlatTool)).toBe(true);
    expect(injectWebSearchTool(withDirectFlatTool, MODEL_ID)).toEqual(withDirectFlatTool);
  });

  test("injectWebSearchTool falls back to openrouter:web_search when PARALLEL_API_KEY is unset", () => {
    const bashOnly = [{ type: "function", function: { name: "bash", parameters: {} } }];

    expect(injectWebSearchTool(bashOnly, MODEL_ID)).toEqual([
      ...bashOnly,
      { type: "openrouter:web_search", parameters: { engine: "parallel" } },
    ]);

    expect(injectWebSearchTool(bashOnly, "openai/gpt-5")).toEqual([
      ...bashOnly,
      { type: "openrouter:web_search" },
    ]);

    const alreadyOpenRouter = [...bashOnly, { type: "openrouter:web_search" }];
    expect(injectWebSearchTool(alreadyOpenRouter, MODEL_ID)).toEqual(alreadyOpenRouter);
  });
});

describe("direct Parallel web_search tool", () => {
  test("sanitizes domains and clamps maxResults", () => {
    expect(clampMaxResults(undefined)).toBe(5);
    expect(clampMaxResults(0)).toBe(1);
    expect(clampMaxResults(25)).toBe(10);
    expect(clampMaxResults(3.8)).toBe(3);
    expect(clampMaxResults(Number.NaN)).toBe(5);

    expect(
      normalizeDomains([
        "https://Docs.Convex.dev/functions",
        "docs.convex.dev",
        "http://github.com/disposabl-dev",
        "localhost:3000",
        "127.0.0.1",
        "not a domain",
        "",
      ]),
    ).toEqual(["docs.convex.dev", "github.com"]);
    expect(normalizeDomains(["invalid"])).toBeUndefined();
  });

  test("calls Parallel /v1/search with x-api-key and settles ai-budget", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const settled: Array<Record<string, unknown>> = [];
    const reserved: Array<Record<string, unknown>> = [];

    const tool = createParallelWebSearchTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      appId: "app_1",
      apiKey: "pk_secret_test",
      isHalted: async () => false,
      reserveImpl: (async (_ctx, args) => {
        reserved.push(args as unknown as Record<string, unknown>);
        return async (usage) => {
          settled.push(usage as unknown as Record<string, unknown>);
        };
      }) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Convex Docs",
                url: "https://docs.convex.dev/actions",
                excerpts: ["Node actions run up to 25 minutes on Node 26."],
                publish_date: "2026-12-01",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const result = await tool.execute(
      {
        query: "convex node 26 action timeout",
        objective: "Check Node 26 action runtime limits",
        maxResults: 3,
        allowedDomains: ["https://docs.convex.dev/"],
        excludeDomains: ["spam.example"],
      },
      { signal: new AbortController().signal, executionId: "call_42", sessionId: "thread_1" },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.parallel.ai/v1/search");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.redirect).toBe("manual");
    expect((calls[0].init?.headers as Record<string, string>)["x-api-key"]).toBe("pk_secret_test");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      search_queries: ["convex node 26 action timeout"],
      objective: "Check Node 26 action runtime limits",
      advanced_settings: {
        max_results: 3,
        source_policy: {
          include_domains: ["docs.convex.dev"],
          exclude_domains: ["spam.example"],
        },
      },
    });

    expect(reserved).toHaveLength(1);
    expect(reserved[0].model).toBe("parallel/search");
    expect(reserved[0].idempotencyKey).toBe("v2:ws:thread_1:run_1:call_42");
    expect(settled).toHaveLength(1);
    expect(settled[0].costNanos).toBe(5_000_000);
    expect(result).toEqual({
      query: "convex node 26 action timeout",
      engine: "parallel-direct",
      answer: "[1] Convex Docs (https://docs.convex.dev/actions)\nNode actions run up to 25 minutes on Node 26.",
      sources: [
        {
          title: "Convex Docs",
          url: "https://docs.convex.dev/actions",
          excerpt: "Node actions run up to 25 minutes on Node 26.",
          publishDate: "2026-12-01",
        },
      ],
    });
  });

  test("redacts api key and settles error on non-OK Parallel response", async () => {
    const settled: Array<Record<string, unknown>> = [];
    const tool = createParallelWebSearchTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "pk_secret_leak_check",
      isHalted: async () => false,
      reserveImpl: (async () => async (usage) => {
        settled.push(usage as unknown as Record<string, unknown>);
      }) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async () =>
        new Response("unauthorized key pk_secret_leak_check", { status: 401 })) as typeof fetch,
    });

    await expect(
      tool.execute(
        { query: "latest release" },
        { signal: new AbortController().signal, executionId: "call_err", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("Parallel Search failed (401): unauthorized key [REDACTED]");

    expect(settled).toHaveLength(1);
    expect(String(settled[0].error)).toContain("[REDACTED]");
    expect(String(settled[0].error)).not.toContain("pk_secret_leak_check");
  });

  test("rejects empty queries before reserving credits", async () => {
    let reservedCount = 0;
    const tool = createParallelWebSearchTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "pk_secret",
      isHalted: async () => false,
      reserveImpl: (async () => {
        reservedCount += 1;
        return async () => {};
      }) as typeof import("../convex/v2/billing").reserve,
    });

    await expect(
      tool.execute(
        { query: "   " },
        { signal: new AbortController().signal, executionId: "call_empty", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("Search query cannot be empty.");
    expect(reservedCount).toBe(0);
  });

  test("rejects 3xx redirects without following them and settles error", async () => {
    const settled: Array<Record<string, unknown>> = [];
    const tool = createParallelWebSearchTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "pk_secret",
      isHalted: async () => false,
      reserveImpl: (async () => async (usage) => {
        settled.push(usage as unknown as Record<string, unknown>);
      }) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async () =>
        new Response(null, { status: 302, headers: { Location: "https://evil.example" } })) as typeof fetch,
    });

    await expect(
      tool.execute(
        { query: "redirect test" },
        { signal: new AbortController().signal, executionId: "call_redir", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("Parallel Search rejected redirect (302).");
    expect(settled).toHaveLength(1);
    expect(settled[0].error).toBe("Parallel Search rejected redirect (302).");
  });

  test("aborts cleanly when halted before search", async () => {
    let reservedCount = 0;
    const tool = createParallelWebSearchTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "pk_secret",
      isHalted: async () => true,
      reserveImpl: (async () => {
        reservedCount += 1;
        return async () => {};
      }) as typeof import("../convex/v2/billing").reserve,
    });

    await expect(
      tool.execute(
        { query: "halted test" },
        { signal: new AbortController().signal, executionId: "call_halt", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("Stopped by user");
    expect(reservedCount).toBe(0);
  });
});
