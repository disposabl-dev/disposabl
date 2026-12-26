"use node";
import { ConvexError } from "convex/values";
import type { FxHostTool } from "libfx";
import { env, type ActionCtx } from "../../_generated/server";
import { reserve } from "../billing";
import { STOPPED_TEXT } from "../components/agent/constants";

const PARALLEL_SEARCH_URL = "https://api.parallel.ai/v1/search";
const PARALLEL_SEARCH_MODEL = "parallel/search";
const PARALLEL_SEARCH_COST_NANOS = 5_000_000; // $0.005 per Parallel Search API request
const PARALLEL_TIMEOUT_MS = 30_000;
const MAX_QUERY_CHARS = 200;
const MAX_OBJECTIVE_CHARS = 5_000;
const MAX_RESULTS_DEFAULT = 5;
const MAX_RESULTS_LIMIT = 10;
const MAX_DOMAINS = 10;
const MAX_EXCERPT_CHARS = 1_500;
const MAX_OUTPUT_CHARS = 12_000;
const MAX_BUDGET_TEXT = 8_000;

export const NATIVE_SEARCH_PROVIDERS = /^(openai|anthropic|google|x-ai|perplexity|meta|meta-llama)\//i;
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

export type ParallelWebSearchOptions = {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
  runId: string;
  appId?: string;
  apiKey: string;
  isHalted: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
  reserveImpl?: typeof reserve;
};

type ParallelApiResult = {
  title?: unknown;
  url?: unknown;
  excerpts?: unknown;
  publish_date?: unknown;
};

type ParallelApiResponse = {
  results?: unknown;
};

export const hasNativeWebSearch = (model: string): boolean => NATIVE_SEARCH_PROVIDERS.test(model.trim());

export const getParallelApiKey = (): string => env.PARALLEL_API_KEY?.trim() || "";

export const shouldUseDirectParallelSearch = (model: string, parallelApiKey = getParallelApiKey()): boolean =>
  Boolean(parallelApiKey.trim()) && !hasNativeWebSearch(model);

export function clampMaxResults(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return MAX_RESULTS_DEFAULT;
  return Math.max(1, Math.min(MAX_RESULTS_LIMIT, Math.floor(value)));
}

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
    if (!host || !VALID_DOMAIN.test(host)) continue;
    seen.add(host);
    if (seen.size >= MAX_DOMAINS) break;
  }
  return seen.size > 0 ? Array.from(seen) : undefined;
}

const trimOutput = (s: string) =>
  s.length <= MAX_OUTPUT_CHARS ? s : `${s.slice(0, 8_000)}\n…[truncated]…\n${s.slice(-4_000)}`;

function redactApiKey(text: string, apiKey: string): string {
  const secret = apiKey.trim();
  if (!secret) return text;
  let clean = text;
  for (const token of [secret, Buffer.from(secret, "utf8").toString("base64")]) {
    if (token && clean.includes(token)) clean = clean.split(token).join("[REDACTED]");
  }
  return clean;
}

export function createParallelWebSearchTool(options: ParallelWebSearchOptions): FxHostTool<WebSearchToolInput> {
  const fetchFn = options.fetchImpl ?? fetch;
  const reserveFn = options.reserveImpl ?? reserve;
  const apiKey = options.apiKey.trim();

  return {
    name: "web_search",
    description:
      "Search the live web using Parallel Search and return ranked sources with extracted excerpts. Use for up-to-date docs, package versions, APIs, and current facts.",
    idempotent: true,
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Short keyword search query (up to 200 characters)." },
        objective: { type: "string", description: "Optional natural-language intent to rank and focus excerpts." },
        maxResults: { type: "integer", description: "Maximum results to return (1–10, default 5)." },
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

      const query = typeof input?.query === "string" ? input.query.trim().slice(0, MAX_QUERY_CHARS) : "";
      if (!query) throw new Error("Search query cannot be empty.");

      const objective =
        typeof input?.objective === "string" && input.objective.trim()
          ? input.objective.trim().slice(0, MAX_OBJECTIVE_CHARS)
          : undefined;
      const maxResults = clampMaxResults(input?.maxResults);
      const includeDomains = normalizeDomains(input?.allowedDomains);
      const excludeDomains = normalizeDomains(input?.excludeDomains);
      const sourcePolicy =
        includeDomains || excludeDomains
          ? {
              ...(includeDomains ? { include_domains: includeDomains } : {}),
              ...(excludeDomains ? { exclude_domains: excludeDomains } : {}),
            }
          : undefined;

      const callKey = executionId.trim() || crypto.randomUUID().slice(0, 8);
      const settleOnce = await reserveFn(options.ctx, {
        userId: options.userId,
        model: PARALLEL_SEARCH_MODEL,
        action: "agent.v2.web_search",
        messages: [{ role: "user", content: objective ? `${query}\n${objective}`.slice(0, 2_000) : query }],
        tags: [
          { dimension: "kind", value: "ai" },
          { dimension: "provider", value: "parallel" },
          { dimension: "purpose", value: "web_search" },
          { dimension: "thread", value: options.threadId },
          ...(options.appId ? [{ dimension: "app", value: options.appId }] : []),
        ],
        estimatedCostNanos: PARALLEL_SEARCH_COST_NANOS,
        idempotencyKey: `v2:ws:${options.threadId}:${options.runId}:${callKey}`,
      });

      const timeoutSignal = AbortSignal.timeout(PARALLEL_TIMEOUT_MS);
      const requestSignal = AbortSignal.any([signal, timeoutSignal]);

      let payload: ParallelApiResponse;
      try {
        const res = await fetchFn(PARALLEL_SEARCH_URL, {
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
            ...(objective ? { objective } : {}),
            // Parallel GA /v1/search (V1SearchRequest, additionalProperties: false) requires max_results and
            // source_policy under advanced_settings; v1beta top-level fields return 422 (docs.parallel.ai/search/search-migration-guide).
            advanced_settings: {
              max_results: maxResults,
              ...(sourcePolicy ? { source_policy: sourcePolicy } : {}),
            },
          }),
        });

        if (res.status >= 300 && res.status < 400) {
          throw new Error(`Parallel Search rejected redirect (${res.status}).`);
        }
        if (!res.ok) {
          const detail = (await res.text().catch(() => "")).trim().slice(0, 300);
          const msg = detail ? `Parallel Search failed (${res.status}): ${detail}` : `Parallel Search failed (${res.status})`;
          throw new Error(redactApiKey(msg, apiKey));
        }

        payload = (await res.json()) as ParallelApiResponse;
      } catch (err) {
        if (signal.aborted) {
          await settleOnce({ error: STOPPED_TEXT }).catch(() => {});
          throw new ConvexError(STOPPED_TEXT);
        }
        const rawMsg = timeoutSignal.aborted
          ? `Parallel Search timed out after ${PARALLEL_TIMEOUT_MS / 1_000}s.`
          : err instanceof Error
            ? err.message
            : String(err);
        const safeMsg = redactApiKey(rawMsg, apiKey);
        await settleOnce({ error: safeMsg }).catch(() => {});
        throw new Error(safeMsg, { cause: err });
      }

      const rawResults = Array.isArray(payload?.results) ? (payload.results as ParallelApiResult[]) : [];
      const sources: WebSearchSource[] = [];
      for (const item of rawResults) {
        if (sources.length >= maxResults) break;
        const url = typeof item?.url === "string" ? item.url.trim() : "";
        if (!url) continue;
        const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : url;
        const excerpt = Array.isArray(item.excerpts)
          ? item.excerpts
              .filter((e): e is string => typeof e === "string" && e.trim().length > 0)
              .map((e) => e.trim())
              .join("\n")
              .slice(0, MAX_EXCERPT_CHARS)
          : "";
        const publishDate =
          typeof item.publish_date === "string" && item.publish_date.trim() ? item.publish_date.trim() : undefined;
        sources.push({
          title,
          url,
          ...(excerpt ? { excerpt } : {}),
          ...(publishDate ? { publishDate } : {}),
        });
      }

      const answer = trimOutput(
        sources
          .map((s, idx) => [`[${idx + 1}] ${s.title} (${s.url})`, s.excerpt ?? ""].filter(Boolean).join("\n"))
          .join("\n\n") || "No results found.",
      );

      await settleOnce({
        costNanos: PARALLEL_SEARCH_COST_NANOS,
        responseText: answer.slice(0, MAX_BUDGET_TEXT),
      });

      return { query, engine: "parallel-direct", answer, sources };
    },
  };
}
