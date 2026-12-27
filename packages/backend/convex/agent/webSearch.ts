"use node";
import { ConvexError } from "convex/values";
import type { FxHostTool } from "libfx";
import { env } from "../_generated/server";
import { STOPPED_TEXT } from "../components/agent/constants";
import { assertOkToolResponse, runBudgetedAiTool, type AiToolBaseOptions } from "../lib/aiTool";
import { trimOutput } from "../lib/core";

const PARALLEL_SEARCH_URL = "https://api.parallel.ai/v1/search",
  PARALLEL_SEARCH_COST_NANOS = 5_000_000,
  PARALLEL_TIMEOUT_MS = 30_000;
export const NATIVE_SEARCH_PROVIDERS =
  /^(openai|anthropic|google|x-ai|perplexity|meta|meta-llama)\//i;
const VALID_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

export type WebSearchToolInput = {
  query: string;
  objective?: string;
  maxResults?: number;
  allowedDomains?: string[];
  excludeDomains?: string[];
};
export type WebSearchSource = {
  title: string;
  url: string;
  excerpt?: string;
  publishDate?: string;
};
export type WebSearchToolOutput = {
  query: string;
  engine: "parallel-direct";
  answer: string;
  sources: WebSearchSource[];
};
export type ParallelWebSearchOptions = AiToolBaseOptions;

export const hasNativeWebSearch = (model: string) => NATIVE_SEARCH_PROVIDERS.test(model.trim());
export const getParallelApiKey = () => env.PARALLEL_API_KEY?.trim() || "";
export const shouldUseDirectParallelSearch = (model: string, key = getParallelApiKey()) =>
  Boolean(key.trim()) && !hasNativeWebSearch(model);
export const clampMaxResults = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(1, Math.min(10, Math.floor(v))) : 5;

export function normalizeDomains(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const host = entry
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split(/[/?#:]/)[0]
      ?.replace(/^\.+|\.+$/g, "");
    if (host && VALID_DOMAIN.test(host)) seen.add(host);
    if (seen.size >= 10) break;
  }
  return seen.size > 0 ? Array.from(seen) : undefined;
}

export function createParallelWebSearchTool(
  options: ParallelWebSearchOptions,
): FxHostTool<WebSearchToolInput> {
  const fetchFn = options.fetchImpl ?? fetch,
    apiKey = options.apiKey.trim();
  return {
    name: "web_search",
    idempotent: true,
    writes: false,
    description:
      "Search the live web using Parallel Search and return ranked sources with extracted excerpts. Use for up-to-date docs, package versions, APIs, and current facts.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Short keyword search query (up to 200 characters).",
        },
        objective: {
          type: "string",
          description: "Optional natural-language intent to rank and focus excerpts.",
        },
        maxResults: {
          type: "integer",
          description: "Maximum results to return (1–10, default 5).",
        },
        allowedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional allowlist of domains (e.g. docs.convex.dev).",
        },
        excludeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional denylist of domains to exclude.",
        },
      },
      required: ["query"],
    },
    execute: async (input, { signal, executionId }): Promise<WebSearchToolOutput> => {
      if (signal.aborted || (await options.isHalted())) throw new ConvexError(STOPPED_TEXT);
      if (!apiKey) throw new Error("PARALLEL_API_KEY is empty.");
      const query = typeof input?.query === "string" ? input.query.trim().slice(0, 200) : "";
      if (!query) throw new Error("Search query cannot be empty.");
      const objective =
        typeof input?.objective === "string" && input.objective.trim()
          ? input.objective.trim().slice(0, 5_000)
          : undefined;
      const maxResults = clampMaxResults(input?.maxResults),
        include = normalizeDomains(input?.allowedDomains),
        exclude = normalizeDomains(input?.excludeDomains);
      const sourcePolicy =
        include || exclude
          ? {
              ...(include && { include_domains: include }),
              ...(exclude && { exclude_domains: exclude }),
            }
          : undefined;

      return runBudgetedAiTool(
        {
          ...options,
          apiKey,
          model: "parallel/search",
          action: "agent.v2.web_search",
          provider: "parallel",
          purpose: "web_search",
          keyPrefix: "ws",
          executionId,
          prompt: objective ? `${query}\n${objective}` : query,
          estimatedCostNanos: PARALLEL_SEARCH_COST_NANOS,
          timeoutMs: PARALLEL_TIMEOUT_MS,
          timeoutLabel: "Parallel Search",
          signal,
        },
        async ({ requestSignal }) => {
          const res = await assertOkToolResponse(
            await fetchFn(PARALLEL_SEARCH_URL, {
              method: "POST",
              redirect: "manual",
              signal: requestSignal,
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
                "x-api-key": apiKey,
              },
              body: JSON.stringify({
                search_queries: [query],
                ...(objective && { objective }),
                advanced_settings: {
                  max_results: maxResults,
                  ...(sourcePolicy && { source_policy: sourcePolicy }),
                },
              }),
            }),
            "Parallel Search",
            apiKey,
          );
          const rawResults = (await res.json()) as {
            results?: Array<{
              title?: unknown;
              url?: unknown;
              excerpts?: unknown;
              publish_date?: unknown;
            }>;
          };
          const sources: WebSearchSource[] = [];
          for (const item of Array.isArray(rawResults?.results) ? rawResults.results : []) {
            if (sources.length >= maxResults) break;
            const url = typeof item?.url === "string" ? item.url.trim() : "";
            if (!url) continue;
            const title =
              typeof item.title === "string" && item.title.trim() ? item.title.trim() : url;
            const excerpt = Array.isArray(item.excerpts)
              ? item.excerpts
                  .filter((e): e is string => typeof e === "string" && e.trim().length > 0)
                  .map((e) => e.trim())
                  .join("\n")
                  .slice(0, 1_500)
              : "";
            const publishDate =
              typeof item.publish_date === "string" && item.publish_date.trim()
                ? item.publish_date.trim()
                : undefined;
            sources.push({
              title,
              url,
              ...(excerpt && { excerpt }),
              ...(publishDate && { publishDate }),
            });
          }
          const answer = trimOutput(
            sources
              .map((s, i) =>
                [`[${i + 1}] ${s.title} (${s.url})`, s.excerpt ?? ""].filter(Boolean).join("\n"),
              )
              .join("\n\n") || "No results found.",
          );
          return {
            value: { query, engine: "parallel-direct" as const, answer, sources },
            settle: { costNanos: PARALLEL_SEARCH_COST_NANOS, responseText: answer.slice(0, 8_000) },
          };
        },
      );
    },
  };
}
