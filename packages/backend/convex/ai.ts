import { AIBudget } from "@convex-dev/ai-budget";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { components } from "./_generated/api";
import { env } from "./_generated/server";
import { CHAT_MODEL_ID } from "./agents";
import type { ActionCtx } from "./_generated/server";

/**
 * AI spend metering via the `@convex-dev/ai-budget` component (the
 * Convex-native cost component): every generation made through
 * `ai.languageModel(ctx, { userId, model })` is tracked, priced from the
 * gateway's real per-request cost, and rolled up per user by the
 * component itself — no app-side tables, counters, or pricing math.
 * Totals are read back reactively with `ai.users.get` (see users.ts).
 */
export const ai = new AIBudget(components.aiBudget, {
  defaultModel: env.EMBER_MODEL_ID ?? CHAT_MODEL_ID,
});

/**
 * Per-user metered model for one generation (chat or title).
 *
 * ai-budget's published types were built against AI SDK v5
 * (`LanguageModelV2`), while `@convex-dev/agent` requires AI SDK v7
 * models — but at runtime `ai.languageModel` is
 * `wrapLanguageModel(...)` from the installed `ai@7`, which returns a
 * v4-spec model (verified: specificationVersion "v4"). The cast here
 * is the single bridge between the two typings.
 */
export function meteredModel(
  ctx: ActionCtx,
  opts: { userId: string; model: string },
): LanguageModelV4 {
  return ai.languageModel(ctx, opts) as unknown as LanguageModelV4;
}
