"use node";
import { ConvexError } from "convex/values";
import type { FxCustomProviderDefinition, FxCustomProviderModel, FxFetch, FxObserve } from "libfx";
import { env, type ActionCtx } from "../../_generated/server";
import { reserve } from "./budget";
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const MODEL_ID = "subquadratic/subq-savant-1.5";
const MODEL_CONTEXT_WINDOW = 4_194_304;
const MAX_BUDGET_TEXT = 8_000;
const REASONING_EFFORTS = {
  low: { reasoning: { effort: "low" } },
  medium: { reasoning: { effort: "medium" } },
  high: { reasoning: { effort: "high" } },
  max: { reasoning: { effort: "max" } },
};

// Setting contextWindow enables libfx's built-in automatic context compaction.
const OPENROUTER_MODEL_SPEC: FxCustomProviderModel = {
  contextWindow: MODEL_CONTEXT_WINDOW,
  maxOutputTokens: 32_768,
  supportsToolUse: true,
  supportsVision: true,
  outputLimitField: "max_tokens",
  reasoningEfforts: REASONING_EFFORTS,
};

export type StepUsage = {
  promptTokens: number;
  completionTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  hasAny: boolean;
};

const decodeBody = (body: RequestInit["body"]): string | null =>
  typeof body === "string"
    ? body
    : body instanceof Uint8Array || body instanceof ArrayBuffer
      ? new TextDecoder().decode(body)
      : null;

function summarizeBudgetMessages(rawMessages: unknown): Array<{ role: string; content: string }> {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages.slice(-8).map((m) => {
    const rec = m && typeof m === "object" ? (m as Record<string, unknown>) : {};
    const role = typeof rec.role === "string" ? rec.role : "user";
    const text =
      typeof rec.content === "string"
        ? rec.content
        : Array.isArray(rec.content)
          ? rec.content
              .map((p) => {
                if (!p || typeof p !== "object") return "";
                const part = p as { type?: string; text?: string };
                if (part.type === "text") return String(part.text ?? "");
                return part.type ? `[${part.type}]` : "";
              })
              .filter(Boolean)
              .join(" ")
          : "";
    return { role, content: text.slice(0, 2_000) };
  });
}

export function createOpenRouterRuntime(p: {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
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
  const apiKey = env.OPENROUTER_API_KEY.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is empty.");
  const referer = env.CONVEX_SITE_URL || "https://disposabl.dev";

  let callSeq = 0;
  let activePurpose = "agent";

  const observe: FxObserve = {
    onEvent(ev) {
      if (ev.type === "model.start") {
        activePurpose = ev.data.purpose;
      }
    },
  };

  let pending: Promise<void> = Promise.resolve();
  let failure: Error | undefined;
  const drain = async () => {
    await pending;
    if (failure) throw failure;
  };
  const trackedFetch: FxFetch = async (input, init) => {
    await drain();
    await p.checkStopped();
    const headers = new Headers(init?.headers);
    headers.set("HTTP-Referer", referer);
    headers.set("X-Title", "Disposabl");

    if (input.split("?")[0] !== OPENROUTER_BASE_URL + "/chat/completions" || !init?.body) {
      throw new Error("Unrecognized model request.");
    }

    const purpose = activePurpose;
    const seq = ++callSeq;

    let model = MODEL_ID;
    let budgetMessages: Array<{ role: string; content: string }> = [];
    let nextBody: RequestInit["body"] = init.body;

    const raw = decodeBody(init.body);
    if (raw) {
      try {
        const body = JSON.parse(raw) as Record<string, unknown>;
        if (typeof body.model === "string" && body.model.trim()) model = body.model.trim();
        budgetMessages = summarizeBudgetMessages(body.messages);
        Object.assign(body, {
          user: p.userId,
          prompt_cache_key: p.threadId,
          usage: { include: true },
          ...(body.stream === true && { stream_options: { include_usage: true } }),
          cache_control: body.cache_control ?? { type: "ephemeral" },
          ...(Array.isArray(body.tools) &&
            body.tools.length > 0 &&
            body.tool_choice === undefined && { tool_choice: "auto" }),
        });
        nextBody = JSON.stringify(body);
      } catch {
        /* pass through */
      }
    }

    const tags = [
      { dimension: "kind", value: "ai" },
      { dimension: "provider", value: "openrouter" },
      { dimension: "purpose", value: purpose },
      { dimension: "thread", value: p.threadId },
      ...(p.appId ? [{ dimension: "app", value: p.appId }] : []),
    ];

    const settleOnce = await reserve(p.ctx, {
      userId: p.userId,
      model,
      action: `agent.v2.${purpose}`,
      messages: budgetMessages,
      tags,
      idempotencyKey: `v2:${p.threadId}:o${p.order}:s${p.stepIndex}:c${seq}`,
    });
    let res: Response;
    try {
      res = await fetch(input, { ...init, headers, body: nextBody, redirect: "manual" });
    } catch (err) {
      await settleOnce({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    }

    if (!res.ok || !res.body) {
      const errText = await res
        .clone()
        .text()
        .catch(() => "");
      await settleOnce({ error: `HTTP ${res.status}: ${errText.slice(0, 300)}` });
      return res;
    }

    // Observe a separate branch: libfx may stop consuming as soon as it sees [DONE].
    pending = readUsage(res.clone(), p.usage, settleOnce).catch((err) => {
      failure = err instanceof Error ? err : new Error("Usage settlement failed");
    });
    return res;
  };
  return {
    apiKey,
    observe,
    // libfx maps a rejected fetch to HostStreamFailed. Keep the actionable
    // admission error for the worker, and refuse any in-turn retries.
    fetch: async (input, init) => {
      try {
        return await trackedFetch(input, init);
      } catch (error) {
        if (error instanceof ConvexError) failure = error;
        throw error;
      }
    },
    drain,
    definition: {
      name: "openrouter",
      baseUrl: OPENROUTER_BASE_URL,
      models: { [MODEL_ID]: OPENROUTER_MODEL_SPEC },
      modelDefaults: OPENROUTER_MODEL_SPEC,
      titleModel: MODEL_ID,
      visionModel: MODEL_ID,
    },
  };
}

export async function readUsage(
  res: Response,
  usage: StepUsage,
  settle: Awaited<ReturnType<typeof reserve>>,
) {
  type Chunk = {
    usage?: UsageShape;
    choices?: Array<{ message?: { content?: string }; delta?: { content?: string } }>;
  };
  type UsageShape = {
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };

  let latest: UsageShape = {};
  let text = "";
  let error: string | undefined;
  function take(chunk: Chunk) {
    if (chunk.usage) latest = { ...latest, ...chunk.usage };
    const first = chunk.choices?.[0];
    text = (text + (first?.delta?.content ?? first?.message?.content ?? "")).slice(0, MAX_BUDGET_TEXT);
  }
  function line(raw: string) {
    if (!raw.startsWith("data:")) return;
    const data = raw.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      take(JSON.parse(data));
    } catch {
      /* Ignore non-JSON keepalives. */
    }
  }
  try {
    if (res.headers.get("content-type")?.includes("text/event-stream") && res.body) {
      let buffer = "";
      const decoder = new TextDecoder();
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const parts = (buffer + decoder.decode(value, { stream: true })).split(/\r?\n/);
        buffer = parts.pop() ?? "";
        for (const chunk of parts) line(chunk);
      }
      line(buffer + decoder.decode());
    } else take((await res.json()) as Chunk);
  } catch {
    error = "Incomplete provider response";
  }
  const { prompt_tokens: promptTokens, completion_tokens: completionTokens, cost } = latest;
  const cachedTokens = latest.prompt_tokens_details?.cached_tokens;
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
