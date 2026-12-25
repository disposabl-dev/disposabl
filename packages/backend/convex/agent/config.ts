import type { FxCustomProviderDefinition, FxCustomProviderModel, FxModelOptions } from "libfx";

export { BASE_INSTRUCTIONS } from "../v2/components/agent/constants";

export const MODEL_ID = "subquadratic/subq-savant-1.5";
export const MODEL_CONTEXT_WINDOW = 4_194_304;
export const SANDBOX_SNAPSHOT = "disposabl-environment";

export const MODELS = {
  main: { id: MODEL_ID, effort: "max" } satisfies FxModelOptions,
  vision: MODEL_ID,
  title: MODEL_ID,
  webSearch: MODEL_ID,
} as const;

const efforts = { low: { reasoning_effort: "low" }, medium: { reasoning_effort: "medium" }, high: { reasoning_effort: "high" }, max: { reasoning_effort: "max" } };
const spec = (contextWindow: number, maxOutputTokens: number): FxCustomProviderModel => ({ contextWindow, maxOutputTokens, supportsToolUse: true, supportsVision: true, outputLimitField: "max_completion_tokens", reasoningEfforts: efforts });
const SAVANT_SPEC = spec(MODEL_CONTEXT_WINDOW, 32_768), DEFAULT_SPEC = spec(200_000, 32_768);

export function buildConvexGatewayProvider(baseUrl: string, extraIds: readonly string[] = []): FxCustomProviderDefinition {
  const models: Record<string, FxCustomProviderModel> = { [MODEL_ID]: SAVANT_SPEC };
  for (const id of [MODELS.main.id, MODELS.vision, MODELS.title, MODELS.webSearch, ...extraIds]) if (id && !Object.hasOwn(models, id)) models[id] = DEFAULT_SPEC;
  return { name: "convexGateway", baseUrl: baseUrl.replace(/\/+$/, ""), models, modelDefaults: DEFAULT_SPEC, titleModel: MODELS.title, visionModel: MODELS.vision };
}
