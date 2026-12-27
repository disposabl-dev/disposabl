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

export async function assertOkToolResponse(
  res: Response,
  label: string,
  apiKey: string,
): Promise<Response> {
  if (res.status >= 300 && res.status < 400)
    throw new Error(`${label} rejected redirect (${res.status}).`);
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).trim().slice(0, 300);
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
