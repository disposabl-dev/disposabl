import type { FxCustomProviderDefinition, FxCustomProviderModel, FxModelOptions } from "libfx";

export const MODEL_ID = "meta/muse-ember-1.1:free";
export const MODEL_CONTEXT_WINDOW = 1_048_576;

export type SubagentRole = "coder" | "research" | "qa" | "design";

/**
 * Per-action model configuration for the libfx harness running through Convex AI Gateway.
 * Swap any role independently without changing provider wiring or credentials.
 */
export const MODELS = {
  main: { id: MODEL_ID, effort: "max" } satisfies FxModelOptions,
  subagents: {
    coder: { id: MODEL_ID, effort: "high" },
    research: { id: MODEL_ID, effort: "medium" },
    qa: { id: MODEL_ID, effort: "high" },
    design: { id: MODEL_ID, effort: "high" },
  } satisfies Record<SubagentRole, FxModelOptions>,
  vision: MODEL_ID,
  title: MODEL_ID,
  webSearch: MODEL_ID,
} as const;

const MUSE_MODEL_SPEC: FxCustomProviderModel = {
  contextWindow: MODEL_CONTEXT_WINDOW,
  maxOutputTokens: 65_536,
  supportsToolUse: true,
  supportsVision: true,
  outputLimitField: "max_completion_tokens",
  reasoningEfforts: {
    low: { reasoning_effort: "low" },
    medium: { reasoning_effort: "medium" },
    high: { reasoning_effort: "high" },
    max: { reasoning_effort: "max" },
  },
};

const DEFAULT_CUSTOM_MODEL_SPEC: FxCustomProviderModel = {
  contextWindow: 200_000,
  maxOutputTokens: 32_768,
  supportsToolUse: true,
  supportsVision: true,
  outputLimitField: "max_completion_tokens",
  reasoningEfforts: {
    low: { reasoning_effort: "low" },
    medium: { reasoning_effort: "medium" },
    high: { reasoning_effort: "high" },
    max: { reasoning_effort: "max" },
  },
};

export function buildConvexGatewayProvider(
  baseUrl: string,
  extraModelIds: readonly string[] = [],
): FxCustomProviderDefinition {
  const models: Record<string, FxCustomProviderModel> = {
    [MODEL_ID]: MUSE_MODEL_SPEC,
  };
  for (const id of [
    MODELS.main.id,
    MODELS.vision,
    MODELS.title,
    MODELS.webSearch,
    ...Object.values(MODELS.subagents).map((m) => m.id),
    ...extraModelIds,
  ]) {
    if (id && !Object.hasOwn(models, id)) {
      models[id] = DEFAULT_CUSTOM_MODEL_SPEC;
    }
  }
  return {
    name: "convexGateway",
    baseUrl: baseUrl.replace(/\/+$/, ""),
    models,
    modelDefaults: DEFAULT_CUSTOM_MODEL_SPEC,
    titleModel: MODELS.title,
    visionModel: MODELS.vision,
  };
}
