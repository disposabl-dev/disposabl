import { AIBudget } from "@convex-dev/ai-budget";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { components } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { modelId } from "./agents";

export const ai = new AIBudget(components.aiBudget, { defaultModel: modelId });

export function meteredModel(ctx: ActionCtx, userId: string) {
  // ai-budget declares the older SDK type, but wraps the installed AI SDK 7 model.
  return ai.languageModel(ctx, { userId, model: modelId }) as unknown as LanguageModelV4;
}
