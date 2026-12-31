import { ConvexError } from "convex/values";
import type { ActionCtx } from "../_generated/server";
import { reserve } from "../billing";
import { STOPPED_TEXT } from "../components/agent/constants";
import { redactSecrets } from "./core";

export type AiToolBaseOptions = {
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

export const UPSTREAM_PROVIDER_LIMIT_MSG =
  "The AI service is temporarily unavailable due to an upstream provider limit. Please try again shortly.";
export const UPSTREAM_RATE_LIMIT_MSG =
  "The AI service is temporarily rate-limited. Please try again in a moment.";
export const UPSTREAM_AUTH_ERROR_MSG =
  "The AI service is temporarily unavailable due to an authentication configuration issue. Please try again shortly.";
export const UPSTREAM_TEMP_ERROR_MSG =
  "The AI service hit a temporary upstream error. Please try again.";

const LIMIT_OR_QUOTA_RE =
  /insufficient|quota|budget|credit|key[ _-]?limit|limit[ _-]?exceeded|spending[ _-]?limit|balance|payment[ _-]?required|afford|billing/i;
const RATE_LIMIT_RE = /rate[ _-]?limit|too many requests|throttl/i;
const AUTH_ERROR_RE =
  /invalid[ _-]?api[ _-]?key|unauthorized|authentication|no cookie auth|expired[ _-]?key|missing[ _-]?key/i;
const CONTEXT_LIMIT_RE =
  /context[ _-]?(?:length|limit|window)|maximum context|token limit|payload too large/i;

function extractErrorSignal(rawBody: string): { code: number | null; text: string } {
  const trimmed = rawBody.trim();
  if (!trimmed) return { code: null, text: "" };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object") {
      const rec = parsed as Record<string, unknown>;
      const nested =
        rec.error && typeof rec.error === "object"
          ? (rec.error as Record<string, unknown>)
          : undefined;
      const meta =
        nested?.metadata && typeof nested.metadata === "object"
          ? (nested.metadata as Record<string, unknown>)
          : undefined;
      const rawCode = nested?.code ?? rec.code ?? rec.status;
      const code =
        typeof rawCode === "number" && Number.isFinite(rawCode)
          ? rawCode
          : typeof rawCode === "string" && /^\d{3}$/.test(rawCode)
            ? Number(rawCode)
            : null;
      const parts = [
        nested?.message,
        nested?.type,
        nested?.code,
        meta?.raw,
        meta?.message,
        rec.message,
        rec.type,
        rec.code,
      ]
        .filter((v): v is string | number => typeof v === "string" || typeof v === "number")
        .map(String);
      return { code, text: parts.join(" ") };
    }
  } catch {
    /* non-JSON body */
  }
  return { code: null, text: trimmed };
}

export function isUpstreamBudgetOrQuotaError(rawBody = ""): boolean {
  const { code, text } = extractErrorSignal(rawBody);
  return (
    code === 402 ||
    code === 403 ||
    (!RATE_LIMIT_RE.test(text) && LIMIT_OR_QUOTA_RE.test(text))
  );
}

export function formatUpstreamProviderError(status: number, rawBody = ""): string {
  const { code: parsedCode, text } = extractErrorSignal(rawBody);
  const isRate = RATE_LIMIT_RE.test(text);
  const isLimit = LIMIT_OR_QUOTA_RE.test(text);
  const isAuth = AUTH_ERROR_RE.test(text);

  if (status === 401 || parsedCode === 401 || (status === 403 && isAuth && !isLimit)) {
    return UPSTREAM_AUTH_ERROR_MSG;
  }
  if (
    status === 429 ||
    parsedCode === 429 ||
    (isRate && status !== 402 && status !== 403 && parsedCode !== 402 && parsedCode !== 403)
  ) {
    return UPSTREAM_RATE_LIMIT_MSG;
  }
  if (status === 402 || status === 403 || parsedCode === 402 || parsedCode === 403 || isLimit) {
    return UPSTREAM_PROVIDER_LIMIT_MSG;
  }
  if (status >= 500 || (parsedCode !== null && parsedCode >= 500)) {
    return UPSTREAM_TEMP_ERROR_MSG;
  }
  if (status === 413 || CONTEXT_LIMIT_RE.test(text)) {
    return "The request exceeded the AI model's size limit. Please shorten your prompt or start a new chat.";
  }
  if (status === 404 || parsedCode === 404) {
    return "The requested AI model is currently unavailable. Please try again shortly.";
  }
  if (status >= 400 && status < 500) {
    return "The AI service could not process this request. Please try again.";
  }
  if (status >= 200 && status < 300) {
    return "The AI service returned an empty response. Please try again.";
  }
  return UPSTREAM_TEMP_ERROR_MSG;
}

export async function assertOkToolResponse(
  res: Response,
  label: string,
  apiKey: string,
): Promise<Response> {
  if (res.status >= 300 && res.status < 400)
    throw new Error(`${label} rejected redirect (${res.status}).`);
  if (!res.ok) {
    const rawBody = (await res.text().catch(() => "")).trim();
    if (
      res.status === 401 ||
      res.status === 402 ||
      res.status === 403 ||
      res.status === 429 ||
      res.status >= 500 ||
      isUpstreamBudgetOrQuotaError(rawBody)
    ) {
      throw new Error(redactSecrets(formatUpstreamProviderError(res.status, rawBody), [apiKey]));
    }
    const detail = redactSecrets(rawBody, [apiKey]).slice(0, 300);
    throw new Error(
      redactSecrets(
        detail ? `${label} failed (${res.status}): ${detail}` : `${label} failed (${res.status})`,
        [apiKey],
      ),
    );
  }
  return res;
}

type SettleUsage = Parameters<Awaited<ReturnType<typeof reserve>>>[0];

export async function runBudgetedAiTool<T>(
  opts: AiToolBaseOptions & {
    model: string;
    action: string;
    provider: string;
    purpose: string;
    keyPrefix: string;
    executionId: string;
    prompt: string;
    estimatedCostNanos: number;
    timeoutMs: number;
    timeoutLabel: string;
    allowDeferredDebit?: boolean;
    signal: AbortSignal;
  },
  run: (ctx: { requestSignal: AbortSignal }) => Promise<{ value: T; settle: SettleUsage }>,
): Promise<T> {
  const settleOnce = await (opts.reserveImpl ?? reserve)(opts.ctx, {
    userId: opts.userId,
    model: opts.model,
    action: opts.action,
    messages: [{ role: "user", content: opts.prompt.slice(0, 2_000) }],
    tags: [
      { dimension: "kind", value: "ai" },
      { dimension: "provider", value: opts.provider },
      { dimension: "purpose", value: opts.purpose },
      { dimension: "thread", value: opts.threadId },
      ...(opts.appId ? [{ dimension: "app", value: opts.appId }] : []),
    ],
    estimatedCostNanos: opts.estimatedCostNanos,
    idempotencyKey: `v2:${opts.keyPrefix}:${opts.threadId}:${opts.runId}:${opts.executionId.trim() || crypto.randomUUID().slice(0, 8)}`,
    ...(opts.allowDeferredDebit ? { allowDeferredDebit: true } : {}),
  });
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  let result: { value: T; settle: SettleUsage };
  try {
    result = await run({ requestSignal: AbortSignal.any([opts.signal, timeout]) });
  } catch (err) {
    if (opts.signal.aborted) {
      await settleOnce({ error: STOPPED_TEXT }).catch(() => {});
      throw new ConvexError(STOPPED_TEXT);
    }
    const safeMsg = redactSecrets(
      timeout.aborted
        ? `${opts.timeoutLabel} timed out after ${opts.timeoutMs / 1_000}s.`
        : err instanceof Error
          ? err.message
          : String(err),
      [opts.apiKey],
    );
    await settleOnce({ error: safeMsg }).catch(() => {});
    throw new Error(safeMsg, { cause: err });
  }
  await settleOnce(result.settle);
  return result.value;
}
