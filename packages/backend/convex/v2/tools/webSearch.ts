"use node";

import { AIBudget } from "@convex-dev/ai-budget";
import { ConvexError } from "convex/values";
import type { FxHostTool } from "libfx";
import { components } from "../../_generated/api";
import { env, type ActionCtx } from "../../_generated/server";
import { trimOutput } from "../lib/sandboxCommon";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const PARALLEL_SEARCH_URL = "https://api.parallel.ai/v1/search";
const PARALLEL_SEARCH_MODEL = "parallel/search";
const PARALLEL_SEARCH_COST_NANOS = 5_000_000; // $0.005 per Parallel Search API request
const MAX_BUDGET_TEXT = 8_000;

const NATIVE_WEB_SEARCH_PREFIXES = [
  "openai/",
  "anthropic/",
  "google/",
  "perplexity/",
  "x-ai/",
  "meta/",
  "meta-llama/",
];

export type WebSearchEngine =
  | "native"
  | "parallel-direct"
  | "openrouter-parallel"
  | "openrouter-exa";

export type WebSearchSource = {
  title: string;
  url: string;
  excerpt?: string;
  publishDate?: string;
};

export type WebSearchInput = {
  query: string;
  objective?: string;
  maxResults?: number;
  allowedDomains?: string[];
  excludeDomains?: string[];
};

export type WebSearchResult = {
  query: string;
  engine: WebSearchEngine;
  model?: string;
  answer: string;
  sources: WebSearchSource[];
};

export type WebSearchOptions = {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
  modelId: string;
  metadata?: Record<string, unknown>;
  isHalted?: () => Promise<boolean> | boolean;
  signal?: AbortSignal;
  executionId?: string;
};

export type CreateWebSearchToolOptions = Omit<WebSearchOptions, "signal" | "executionId">;

/**
 * Returns true for models whose upstream provider exposes native built-in web search
 * on OpenRouter (e.g. Meta's native search on Ember 1.1, OpenAI, Anthropic, Google,
 * Perplexity, xAI). Models without native search skip directly to Parallel.
 */
export function hasNativeWebSearch(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return false;
  if (NATIVE_WEB_SEARCH_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  if (/(^|[/-])ember([/-]|$)/.test(normalized)) return true;
  return false;
}

function cleanDomains(domains?: string[]): string[] | undefined {
  if (!domains?.length) return undefined;
  const cleaned = domains
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d.length > 0 && d.length <= 253);
  return cleaned.length > 0 ? cleaned.slice(0, 20) : undefined;
}

async function searchViaParallelDirect(
  input: WebSearchInput,
  opts: WebSearchOptions & { apiKey: string; maxResults: number },
): Promise<WebSearchResult> {
  const aiBudget = new AIBudget(components.aiBudget, { defaultModel: PARALLEL_SEARCH_MODEL });
  const appId = typeof opts.metadata?.appId === "string" ? opts.metadata.appId : undefined;
  const t0 = Date.now();
  const begun = await aiBudget.begin(opts.ctx, {
    userId: opts.userId,
    model: PARALLEL_SEARCH_MODEL,
    action: "agent.v2.web_search",
    messages: [{ role: "user", content: input.query.slice(0, 2_000) }],
    tags: [
      { dimension: "kind", value: "ai" },
      { dimension: "provider", value: "parallel" },
      { dimension: "purpose", value: "web_search" },
      { dimension: "engine", value: "parallel-direct" },
      { dimension: "thread", value: opts.threadId },
      ...(appId ? [{ dimension: "app", value: appId }] : []),
    ],
    estimatedCostNanos: PARALLEL_SEARCH_COST_NANOS,
    idempotencyKey: `v2:ws:${opts.threadId}:${opts.executionId ?? t0}:parallel-direct`,
  });
  if (!begun.allowed) {
    throw new ConvexError(begun.reason || "AI budget limit reached.");
  }

  let settled = false;
  const settleOnce = async (data: {
    costNanos?: number;
    responseText?: string;
    error?: string;
  }) => {
    if (settled) return;
    settled = true;
    await aiBudget
      .settle(opts.ctx, {
        requestId: begun.requestId,
        latencyMs: Date.now() - t0,
        ...(data.costNanos !== undefined ? { costNanos: data.costNanos } : {}),
        ...(data.responseText ? { responseText: data.responseText } : {}),
        ...(data.error ? { error: data.error.slice(0, 400) } : {}),
      })
      .catch(() => {});
  };

  const includeDomains = cleanDomains(input.allowedDomains);
  const excludeDomains = cleanDomains(input.excludeDomains);
  const sourcePolicy =
    includeDomains || excludeDomains
      ? {
          ...(includeDomains ? { include_domains: includeDomains } : {}),
          ...(excludeDomains ? { exclude_domains: excludeDomains } : {}),
        }
      : undefined;

  try {
    const res = await fetch(PARALLEL_SEARCH_URL, {
      method: "POST",
      redirect: "manual",
      signal: opts.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-api-key": opts.apiKey,
      },
      body: JSON.stringify({
        search_queries: [input.query.slice(0, 200)],
        ...(input.objective?.trim() ? { objective: input.objective.trim().slice(0, 5_000) } : {}),
        advanced_settings: {
          max_results: opts.maxResults,
          ...(sourcePolicy ? { source_policy: sourcePolicy } : {}),
        },
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const msg = `Parallel Search failed (${res.status}): ${text.slice(0, 300)}`;
      await settleOnce({ error: msg });
      throw new Error(msg);
    }

    const json = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        excerpts?: string[];
        publish_date?: string;
      }>;
    };

    const sources: WebSearchSource[] = (json.results ?? [])
      .filter(
        (r): r is { url: string; title?: string; excerpts?: string[]; publish_date?: string } =>
          Boolean(r?.url),
      )
      .slice(0, opts.maxResults)
      .map((r) => {
        const excerpt = Array.isArray(r.excerpts)
          ? r.excerpts
              .filter((e) => typeof e === "string" && e.trim())
              .join("\n")
              .trim()
          : "";
        return {
          title: r.title?.trim() || r.url,
          url: r.url,
          ...(excerpt ? { excerpt: excerpt.slice(0, 1_500) } : {}),
          ...(r.publish_date ? { publishDate: r.publish_date } : {}),
        };
      });

    const answer = trimOutput(
      sources
        .map((s, idx) =>
          [`[${idx + 1}] ${s.title} (${s.url})`, s.excerpt ? s.excerpt : ""]
            .filter(Boolean)
            .join("\n"),
        )
        .join("\n\n") || "No results found.",
    );

    await settleOnce({
      costNanos: PARALLEL_SEARCH_COST_NANOS,
      responseText: answer.slice(0, MAX_BUDGET_TEXT),
    });

    return {
      query: input.query,
      engine: "parallel-direct",
      answer,
      sources,
    };
  } catch (err) {
    await settleOnce({ error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

type OpenRouterWebResponse = {
  choices?: Array<{
    message?: {
      content?: string;
      annotations?: Array<{
        type?: string;
        url_citation?: { title?: string; url?: string; content?: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  };
};

class OpenRouterSearchError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "OpenRouterSearchError";
    this.status = status;
  }
}

async function searchViaOpenRouter(
  input: WebSearchInput,
  opts: WebSearchOptions & {
    engine: "native" | "parallel" | "exa";
    maxResults: number;
  },
): Promise<WebSearchResult> {
  const apiKey = env.OPENROUTER_API_KEY.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is empty.");

  const aiBudget = new AIBudget(components.aiBudget, { defaultModel: opts.modelId });
  const appId = typeof opts.metadata?.appId === "string" ? opts.metadata.appId : undefined;
  const tags = [
    { dimension: "kind", value: "ai" },
    { dimension: "provider", value: "openrouter" },
    { dimension: "purpose", value: "web_search" },
    { dimension: "engine", value: opts.engine },
    { dimension: "thread", value: opts.threadId },
    ...(appId ? [{ dimension: "app", value: appId }] : []),
  ];

  const t0 = Date.now();
  const begun = await aiBudget.begin(opts.ctx, {
    userId: opts.userId,
    model: opts.modelId,
    action: "agent.v2.web_search",
    messages: [{ role: "user", content: input.query.slice(0, 2_000) }],
    tags,
    idempotencyKey: `v2:ws:${opts.threadId}:${opts.executionId ?? t0}:${opts.engine}`,
  });
  if (!begun.allowed) {
    throw new ConvexError(begun.reason || "AI budget limit reached.");
  }

  let settled = false;
  const settleOnce = async (data: {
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
    await aiBudget
      .settle(opts.ctx, {
        requestId: begun.requestId,
        latencyMs: Date.now() - t0,
        ...(data.promptTokens !== undefined ? { promptTokens: data.promptTokens } : {}),
        ...(data.completionTokens !== undefined ? { completionTokens: data.completionTokens } : {}),
        ...(data.cachedTokens !== undefined ? { cachedTokens: data.cachedTokens } : {}),
        ...(data.cachedWriteTokens !== undefined
          ? { cachedWriteTokens: data.cachedWriteTokens }
          : {}),
        ...(data.costNanos !== undefined ? { costNanos: data.costNanos } : {}),
        ...(data.responseText ? { responseText: data.responseText } : {}),
        ...(data.error ? { error: data.error.slice(0, 400) } : {}),
      })
      .catch(() => {});
  };

  const includeDomains = cleanDomains(input.allowedDomains);
  const excludeDomains = cleanDomains(input.excludeDomains);
  const plugin: Record<string, unknown> = {
    id: "web",
    engine: opts.engine,
    max_results: opts.maxResults,
    ...(opts.engine !== "native" && includeDomains ? { include_domains: includeDomains } : {}),
    ...(opts.engine !== "native" && excludeDomains ? { exclude_domains: excludeDomains } : {}),
  };

  const userContent = input.objective?.trim()
    ? `${input.query}\n\nGoal: ${input.objective.trim()}`
    : input.query;

  try {
    const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: "POST",
      redirect: "manual",
      signal: opts.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://disposabl.dev",
        "X-Title": "Disposabl",
      },
      body: JSON.stringify({
        model: opts.modelId,
        user: opts.userId,
        usage: { include: true },
        ...(opts.engine === "native" ? { web_search_options: { search_context_size: "medium" } } : {}),
        plugins: [plugin],
        messages: [
          {
            role: "system",
            content: "Return concise, factual answers with versions, dates, and cited URLs.",
          },
          { role: "user", content: userContent },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      await settleOnce({ error: `HTTP ${res.status}: ${errText.slice(0, 300)}` });
      throw new OpenRouterSearchError(
        res.status,
        `OpenRouter web search (${opts.engine}) failed (${res.status}): ${errText.slice(0, 300)}`,
      );
    }

    const json = (await res.json()) as OpenRouterWebResponse;
    const msg = json.choices?.[0]?.message;
    const content = msg?.content?.trim() ?? "";
    const u = json.usage;
    const costNanos =
      typeof u?.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0
        ? Math.round(u.cost * 1e9)
        : undefined;

    await settleOnce({
      ...(typeof u?.prompt_tokens === "number" ? { promptTokens: u.prompt_tokens } : {}),
      ...(typeof u?.completion_tokens === "number"
        ? { completionTokens: u.completion_tokens }
        : {}),
      ...(typeof u?.prompt_tokens_details?.cached_tokens === "number"
        ? { cachedTokens: u.prompt_tokens_details.cached_tokens }
        : {}),
      ...(typeof u?.prompt_tokens_details?.cache_write_tokens === "number"
        ? { cachedWriteTokens: u.prompt_tokens_details.cache_write_tokens }
        : {}),
      ...(costNanos !== undefined ? { costNanos } : {}),
      ...(content ? { responseText: content.slice(0, MAX_BUDGET_TEXT) } : {}),
    });

    const sources: WebSearchSource[] = (msg?.annotations ?? [])
      .filter((a) => a.type === "url_citation" && a.url_citation?.url)
      .map((a) => ({
        title: a.url_citation!.title?.trim() || a.url_citation!.url!,
        url: a.url_citation!.url!,
        ...(a.url_citation!.content ? { excerpt: a.url_citation!.content.slice(0, 1_500) } : {}),
      }));

    return {
      query: input.query,
      engine:
        opts.engine === "native"
          ? "native"
          : opts.engine === "parallel"
            ? "openrouter-parallel"
            : "openrouter-exa",
      model: opts.modelId,
      answer: trimOutput(content),
      sources,
    };
  } catch (err) {
    await settleOnce({ error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

/**
 * Executes a web search with automatic engine selection:
 * 1. Native provider web search when the active model supports it (e.g. Meta's native search
 *    on Ember 1.1, OpenAI, Anthropic, Google, Perplexity, xAI) and no domain filters require
 *    engine-level filtering.
 * 2. Direct Parallel AI Search API (`api.parallel.ai/v1/search`) when `PARALLEL_API_KEY` is set.
 * 3. OpenRouter Parallel search plugin (`engine: "parallel"`), falling back to `"exa"` if needed.
 */
export async function webSearch(
  input: WebSearchInput,
  opts: WebSearchOptions,
): Promise<WebSearchResult> {
  const query = input.query.trim();
  if (!query) throw new ConvexError("Web search query cannot be empty.");

  const maxResults = Math.max(1, Math.min(10, Math.floor(input.maxResults ?? 5)));
  const normalizedInput: WebSearchInput = { ...input, query };
  const hasDomainFilters = Boolean(
    cleanDomains(input.allowedDomains) || cleanDomains(input.excludeDomains),
  );

  const stoppedResult = (): WebSearchResult => ({
    query,
    engine: hasNativeWebSearch(opts.modelId) && !hasDomainFilters ? "native" : "openrouter-parallel",
    answer: "Stopped before web search started.",
    sources: [],
  });
  const checkHalted = async () => {
    opts.signal?.throwIfAborted();
    return Boolean(await opts.isHalted?.());
  };

  if (await checkHalted()) return stoppedResult();

  // 1. Prefer built-in native web search when the active model supports it and no domain
  // restrictions were requested (native search ignores include_domains/exclude_domains).
  if (hasNativeWebSearch(opts.modelId) && !hasDomainFilters) {
    try {
      return await searchViaOpenRouter(normalizedInput, {
        ...opts,
        engine: "native",
        maxResults,
      });
    } catch (err) {
      if (opts.signal?.aborted || err instanceof ConvexError) throw err;
      if (await checkHalted()) return stoppedResult();
      // If the upstream endpoint rejects native search (400/404/422), fall through to Parallel.
      if (!(err instanceof OpenRouterSearchError) || ![400, 404, 422].includes(err.status)) {
        throw err;
      }
    }
  }

  // 2. Use direct Parallel AI Search API when PARALLEL_API_KEY is configured (uses Parallel credits directly).
  const parallelKey = env.PARALLEL_API_KEY?.trim();
  if (parallelKey) {
    try {
      return await searchViaParallelDirect(normalizedInput, {
        ...opts,
        apiKey: parallelKey,
        maxResults,
      });
    } catch (err) {
      if (opts.signal?.aborted || err instanceof ConvexError) throw err;
      if (await checkHalted()) return stoppedResult();
      // Fall through to OpenRouter Parallel plugin if direct Parallel fails.
    }
  }

  // 3. Default OpenRouter fallback: Parallel search engine, with Exa fallback if unavailable.
  try {
    return await searchViaOpenRouter(normalizedInput, {
      ...opts,
      engine: "parallel",
      maxResults,
    });
  } catch (err) {
    if (opts.signal?.aborted || err instanceof ConvexError) throw err;
    if (await checkHalted()) return stoppedResult();
    return await searchViaOpenRouter(normalizedInput, {
      ...opts,
      engine: "exa",
      maxResults,
    });
  }
}

export function createWebSearchTool(
  opts: CreateWebSearchToolOptions,
): FxHostTool<WebSearchInput> {
  return {
    name: "web_search",
    description:
      "Search the live web for up-to-date documentation, APIs, versions, news, or facts. Uses the active model's native built-in web search when supported, and falls back to Parallel search otherwise.",
    idempotent: true,
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Concise search query." },
        objective: {
          type: "string",
          description: "Optional natural-language goal to guide relevance ranking.",
        },
        maxResults: {
          type: "integer",
          description: "Maximum number of results to return (1–10, default 5).",
        },
        allowedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of domains to restrict results to.",
        },
        excludeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of domains to exclude from results.",
        },
      },
      required: ["query"],
    },
    async execute(input, { signal, executionId }): Promise<WebSearchResult> {
      signal.throwIfAborted();
      if (await opts.isHalted?.()) {
        return {
          query: input.query,
          engine: hasNativeWebSearch(opts.modelId) ? "native" : "openrouter-parallel",
          answer: "Stopped before web search started.",
          sources: [],
        };
      }
      return webSearch(input, { ...opts, signal, executionId });
    },
  };
}
