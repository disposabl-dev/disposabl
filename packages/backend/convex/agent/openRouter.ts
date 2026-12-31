"use node";
import { ConvexError } from "convex/values";
import type { FxCustomProviderDefinition, FxCustomProviderModel, FxFetch, FxObserve } from "libfx";
import { env, type ActionCtx } from "../_generated/server";
import { reserve } from "../billing";
import { formatUpstreamProviderError } from "../lib/aiTool";
import { hasNativeWebSearch } from "./webSearch";

export { formatUpstreamProviderError };

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const MODEL_ID = "google/gemini-helium";
const MODEL_SPEC: FxCustomProviderModel = {
  contextWindow: 1_048_576,
  maxOutputTokens: 128_000,
  supportsToolUse: true,
  supportsVision: true,
  outputLimitField: "max_tokens",
  reasoningEfforts: {
    low: { reasoning: { effort: "low" } },
    medium: { reasoning: { effort: "medium" } },
    high: { reasoning: { effort: "high" } },
    max: { reasoning: { effort: "max" } },
  },
};
export type StepUsage = {
  promptTokens: number;
  completionTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  hasAny: boolean;
};

export const hasDirectWebSearchTool = (tools: unknown[]) =>
  tools.some((t) =>
    Boolean(
      t &&
      typeof t === "object" &&
      ((t as { name?: unknown }).name === "web_search" ||
        (t as { function?: { name?: unknown } }).function?.name === "web_search"),
    ),
  );

export function injectWebSearchTool(tools: unknown[], model: string): unknown[] {
  if (
    tools.some(
      (t) =>
        t && typeof t === "object" && (t as { type?: string }).type === "openrouter:web_search",
    ) ||
    hasDirectWebSearchTool(tools)
  )
    return tools;
  return [
    ...tools,
    hasNativeWebSearch(model)
      ? { type: "openrouter:web_search" }
      : { type: "openrouter:web_search", parameters: { engine: "parallel" } },
  ];
}

const decodeBody = (body: RequestInit["body"]) =>
  typeof body === "string"
    ? body
    : body instanceof Uint8Array || body instanceof ArrayBuffer
      ? new TextDecoder().decode(body)
      : null;

function summarizeBudgetMessages(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-8).map((m) => {
    const rec = m && typeof m === "object" ? (m as Record<string, unknown>) : {};
    const text =
      typeof rec.content === "string"
        ? rec.content
        : Array.isArray(rec.content)
          ? rec.content
              .map((p) => {
                const part =
                  p && typeof p === "object" ? (p as { type?: string; text?: string }) : null;
                return !part
                  ? ""
                  : part.type === "text"
                    ? String(part.text ?? "")
                    : part.type
                      ? `[${part.type}]`
                      : "";
              })
              .filter(Boolean)
              .join(" ")
          : "";
    return {
      role: typeof rec.role === "string" ? rec.role : "user",
      content: text.slice(0, 2_000),
    };
  });
}

export function createOpenRouterRuntime(p: {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
  runId: string;
  order: number;
  stepIndex: number;
  appId?: string;
  usage: StepUsage;
  checkStopped: () => Promise<void>;
}): {
  definition: FxCustomProviderDefinition;
  apiKey: string;
  drain: () => Promise<void>;
  fetch: FxFetch;
  observe: FxObserve;
} {
  const apiKey = env.OPENROUTER_API_KEY.trim(),
    referer = env.CONVEX_SITE_URL || "https://disposabl.dev";
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is empty.");
  let callSeq = 0,
    activePurpose = "agent",
    failure: Error | undefined;
  const pending = new Set<Promise<void>>();
  const drain = async () => {
    while (pending.size > 0) await Promise.all([...pending]);
    if (failure) throw failure;
  };

  const trackedFetch: FxFetch = async (input, init) => {
    await drain();
    await p.checkStopped();
    const headers = new Headers(init?.headers);
    headers.set("HTTP-Referer", referer);
    headers.set("X-Title", "Disposabl");
    if (input.split("?")[0] !== `${OPENROUTER_BASE_URL}/chat/completions` || !init?.body)
      throw new Error("Unrecognized model request.");

    const purpose = activePurpose,
      seq = ++callSeq,
      raw = decodeBody(init.body);
    let model = MODEL_ID,
      budgetMessages: Array<{ role: string; content: string }> = [],
      nextBody: RequestInit["body"] = init.body;
    if (raw) {
      try {
        const body = JSON.parse(raw) as Record<string, unknown>;
        if (typeof body.model === "string" && body.model.trim()) model = body.model.trim();
        budgetMessages = summarizeBudgetMessages(body.messages);
        const baseTools = Array.isArray(body.tools) ? [...body.tools] : [],
          tools = purpose === "agent" ? injectWebSearchTool(baseTools, model) : baseTools;
        Object.assign(body, {
          user: p.userId,
          prompt_cache_key: p.threadId,
          usage: { include: true },
          ...(body.stream === true && { stream_options: { include_usage: true } }),
          cache_control: body.cache_control ?? { type: "ephemeral" },
          ...(tools.length > 0 && {
            tools,
            ...(body.tool_choice === undefined && { tool_choice: "auto" }),
          }),
        });
        nextBody = JSON.stringify(body);
      } catch {
        /* pass through */
      }
    }

    const settleOnce = await reserve(p.ctx, {
      userId: p.userId,
      model,
      action: `agent.v2.${purpose}`,
      messages: budgetMessages,
      tags: [
        { dimension: "kind", value: "ai" },
        { dimension: "provider", value: "openrouter" },
        { dimension: "purpose", value: purpose },
        { dimension: "thread", value: p.threadId },
        ...(p.appId ? [{ dimension: "app", value: p.appId }] : []),
      ],
      idempotencyKey: `v2:${p.threadId}:o${p.order}:s${p.stepIndex}:${p.runId}:c${seq}`,
    });

    let res: Response;
    try {
      res = await fetch(input, { ...init, headers, body: nextBody, redirect: "manual" });
    } catch (err) {
      await settleOnce({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
    if (!res.ok || !res.body) {
      const rawErrorBody = await res
        .clone()
        .text()
        .catch(() => "");
      await settleOnce({
        error: `HTTP ${res.status}: ${rawErrorBody.slice(0, 300)}`,
      });
      throw new ConvexError(formatUpstreamProviderError(res.status, rawErrorBody));
    }
    const task = readUsage(res.clone(), p.usage, settleOnce)
      .catch((err) => {
        failure ??= err instanceof Error ? err : new Error("Usage settlement failed");
      })
      .finally(() => {
        pending.delete(task);
      });
    pending.add(task);
    return res;
  };

  return {
    apiKey,
    drain,
    observe: {
      onEvent(ev) {
        if (ev.type === "model.start") activePurpose = ev.data.purpose;
      },
    },
    fetch: async (input, init) => {
      try {
        return await trackedFetch(input, init);
      } catch (error) {
        if (error instanceof ConvexError) failure = error;
        throw error;
      }
    },
    definition: {
      name: "openrouter",
      baseUrl: OPENROUTER_BASE_URL,
      models: { [MODEL_ID]: MODEL_SPEC },
      modelDefaults: MODEL_SPEC,
      titleModel: MODEL_ID,
      visionModel: MODEL_ID,
    },
  };
}

async function readUsage(
  res: Response,
  usage: StepUsage,
  settle: Awaited<ReturnType<typeof reserve>>,
) {
  type UsageShape = {
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  type Chunk = {
    usage?: UsageShape;
    choices?: Array<{ message?: { content?: string }; delta?: { content?: string } }>;
  };
  let latest: UsageShape = {},
    text = "",
    error: string | undefined;
  const take = (c: Chunk) => {
    if (c.usage) latest = { ...latest, ...c.usage };
    const f = c.choices?.[0];
    text = (text + (f?.delta?.content ?? f?.message?.content ?? "")).slice(0, 8_000);
  };
  const line = (raw: string) => {
    if (!raw.startsWith("data:")) return;
    const d = raw.slice(5).trim();
    if (d && d !== "[DONE]")
      try {
        take(JSON.parse(d) as Chunk);
      } catch {
        /* keepalive */
      }
  };
  try {
    if (res.headers.get("content-type")?.includes("text/event-stream") && res.body) {
      let buf = "";
      const dec = new TextDecoder(),
        reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const parts = (buf + dec.decode(value, { stream: true })).split(/\r?\n/);
        buf = parts.pop() ?? "";
        parts.forEach(line);
      }
      line(buf + dec.decode());
    } else take((await res.json()) as Chunk);
  } catch {
    error = "Incomplete provider response";
  }

  const { prompt_tokens: promptTokens, completion_tokens: completionTokens, cost } = latest,
    cachedTokens = latest.prompt_tokens_details?.cached_tokens;
  usage.promptTokens += promptTokens ?? 0;
  usage.completionTokens += completionTokens ?? 0;
  usage.cachedInputTokens += cachedTokens ?? 0;
  usage.reasoningTokens += latest.completion_tokens_details?.reasoning_tokens ?? 0;
  usage.hasAny ||= promptTokens !== undefined || completionTokens !== undefined;
  await settle({
    promptTokens,
    completionTokens,
    cachedTokens,
    cachedWriteTokens: latest.prompt_tokens_details?.cache_write_tokens,
    costNanos:
      typeof cost === "number" && Number.isFinite(cost) && cost >= 0
        ? Math.round(cost * 1e9)
        : undefined,
    responseText: text,
    error,
  });
}
