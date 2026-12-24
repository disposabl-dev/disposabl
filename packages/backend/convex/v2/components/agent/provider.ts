import { getServiceToken, getServiceUrl } from "convex/server";
import type {
  FxApiKeyCredentials,
  FxCustomProviderDefinition,
  FxCustomProviderModel,
  FxFetch,
  FxModelOptions,
} from "libfx";
import { env } from "./_generated/server.js";

const GATEWAY_HOST = "https://ai-gateway.convex.dev";
const DEFAULT_GATEWAY_MODEL = "subquadratic/subq-savant-1.5";
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-sonnet-4.5";

const EFFORTS = {
  low: { reasoning_effort: "low" },
  medium: { reasoning_effort: "medium" },
  high: { reasoning_effort: "high" },
  max: { reasoning_effort: "max" },
};

const GATEWAY_DEFAULT_SPEC: FxCustomProviderModel = {
  contextWindow: 200_000,
  maxOutputTokens: 32_768,
  supportsToolUse: true,
  supportsVision: true,
  outputLimitField: "max_completion_tokens",
  reasoningEfforts: EFFORTS,
};

const SAVANT_SPEC: FxCustomProviderModel = {
  ...GATEWAY_DEFAULT_SPEC,
  contextWindow: 4_194_304,
};

const OPENROUTER_DEFAULT_SPEC: FxCustomProviderModel = {
  contextWindow: 200_000,
  maxOutputTokens: 32_768,
  supportsToolUse: true,
  supportsVision: true,
  outputLimitField: "max_tokens",
};

export type ResolvedProvider = {
  definition: FxCustomProviderDefinition;
  model: FxModelOptions;
  credentials: () => Promise<FxApiKeyCredentials>;
  fetch: FxFetch;
};

const decodeBody = (body: RequestInit["body"]): string | null =>
  typeof body === "string"
    ? body
    : body instanceof Uint8Array || body instanceof ArrayBuffer
      ? new TextDecoder().decode(body)
      : null;

export async function resolveProvider(
  threadId: string,
  userId: string,
): Promise<ResolvedProvider> {
  const kind = env.AGENT_PROVIDER ?? "convex-gateway";

  if (kind === "openrouter") {
    const apiKey = env.OPENROUTER_API_KEY?.trim();
    if (!apiKey) throw new Error("OPENROUTER_API_KEY is required when AGENT_PROVIDER=openrouter.");
    const modelId = env.AGENT_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
    const baseUrl = (env.OPENROUTER_BASE_URL?.trim() || OPENROUTER_BASE_URL).replace(/\/+$/, "");
    const referer = env.CONVEX_SITE_URL || "https://disposabl.dev";
    return {
      definition: {
        name: "openrouter",
        baseUrl,
        models: { [modelId]: OPENROUTER_DEFAULT_SPEC },
        modelDefaults: OPENROUTER_DEFAULT_SPEC,
        titleModel: modelId,
        visionModel: modelId,
      },
      model: { id: modelId },
      credentials: async () => ({ apiKey }),
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("HTTP-Referer", referer);
        headers.set("X-Title", "Disposabl");
        let nextInit: RequestInit = { ...init, headers };
        if (input.endsWith("/chat/completions") && init?.body) {
          const raw = decodeBody(init.body);
          if (raw) {
            try {
              const body = JSON.parse(raw) as Record<string, unknown>;
              body.user = userId;
              nextInit = { ...nextInit, body: JSON.stringify(body) };
            } catch {
              /* pass through */
            }
          }
        }
        return fetch(input, nextInit);
      },
    };
  }

  const rawUrl = await getServiceUrl("ai-gateway").catch(() => "");
  const baseUrl = `${(rawUrl || GATEWAY_HOST).replace(/\/+$/, "")}/v1`;
  const modelId = env.AGENT_MODEL?.trim() || DEFAULT_GATEWAY_MODEL;
  const spec = modelId === DEFAULT_GATEWAY_MODEL ? SAVANT_SPEC : GATEWAY_DEFAULT_SPEC;
  return {
    definition: {
      name: "convexGateway",
      baseUrl,
      models: { [modelId]: spec },
      modelDefaults: GATEWAY_DEFAULT_SPEC,
      titleModel: modelId,
      visionModel: modelId,
    },
    model: { id: modelId, effort: "max" },
    credentials: async () => ({ apiKey: await getServiceToken("ai-gateway") }),
    fetch: async (input, init) => {
      let nextInit = init;
      if (input.endsWith("/chat/completions") && init?.body) {
        const raw = decodeBody(init.body);
        if (raw) {
          try {
            const body = JSON.parse(raw) as Record<string, unknown>;
            Object.assign(body, {
              session_id: threadId,
              prompt_cache_key: threadId,
              user: userId,
              cache_control: body.cache_control ?? { type: "ephemeral" },
            });
            nextInit = { ...init, body: JSON.stringify(body) };
          } catch {
            /* pass through */
          }
        }
      }
      return fetch(input, nextInit);
    },
  };
}
