"use node";
import { reserve } from "../lib/budget";
import { trimOutput } from "../lib/sandboxCommon";
import type { WebSearchInput, WebSearchOptions, WebSearchResult, WebSearchSource } from "./webSearch";
const PARALLEL_SEARCH_URL = "https://api.parallel.ai/v1/search";
const PARALLEL_SEARCH_MODEL = "parallel/search";
const PARALLEL_SEARCH_COST_NANOS = 5_000_000; // $0.005 per Parallel Search API request
const MAX_BUDGET_TEXT = 8000;
export async function searchViaParallelDirect(
  input: WebSearchInput,
  opts: WebSearchOptions & { apiKey: string; maxResults: number },
): Promise<WebSearchResult> {
  const appId = typeof opts.metadata?.appId === "string" ? opts.metadata.appId : undefined;
  const t0 = Date.now();
  const settleOnce = await reserve(opts.ctx, {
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
  const includeDomains = input.allowedDomains;
  const excludeDomains = input.excludeDomains;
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
      .filter((r): r is { url: string; title?: string; excerpts?: string[]; publish_date?: string } =>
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
          [`[${idx + 1}] ${s.title} (${s.url})`, s.excerpt ? s.excerpt : ""].filter(Boolean).join("\n"),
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
