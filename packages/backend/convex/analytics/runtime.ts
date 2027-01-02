import { PostHog } from "@posthog/convex";
import { v } from "convex/values";
import { components } from "../_generated/api";
import { env } from "../_generated/server";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

export function normalizePostHogHost(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return DEFAULT_POSTHOG_HOST;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return DEFAULT_POSTHOG_HOST;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return DEFAULT_POSTHOG_HOST;
  }
}

export type AnalyticsPublicConfig = {
  enabled: boolean;
  projectToken: string | null;
  host: string;
};

export const analyticsPublicConfigValidator = v.object({
  enabled: v.boolean(),
  projectToken: v.union(v.string(), v.null()),
  host: v.string(),
});

function isLoopbackServerUrl(raw?: string | null): boolean {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function isAnalyticsServerDisabled(
  source: {
    readonly POSTHOG_DISABLED?: string | undefined;
    readonly CONVEX_PREVIEW_NAME?: string | undefined;
    readonly DISPOSABL_ENV?: string | undefined;
    readonly CONVEX_SITE_URL?: string | undefined;
    readonly CONVEX_CLOUD_URL?: string | undefined;
    readonly NODE_ENV?: string | undefined;
  } = env,
): boolean {
  const disabled = (source.POSTHOG_DISABLED ?? "").trim().toLowerCase();
  if (disabled === "1" || disabled === "true" || disabled === "yes") return true;
  if ((source.CONVEX_PREVIEW_NAME ?? "").trim()) return true;
  const disposablEnv = (source.DISPOSABL_ENV ?? "").trim().toLowerCase();
  if (disposablEnv && disposablEnv !== "production") return true;
  if ((source.NODE_ENV ?? "").trim().toLowerCase() === "development") return true;
  if (isLoopbackServerUrl(source.CONVEX_SITE_URL)) return true;
  if (isLoopbackServerUrl(source.CONVEX_CLOUD_URL)) return true;
  return false;
}

export function resolveAnalyticsPublicConfig(
  source: {
    readonly POSTHOG_PROJECT_TOKEN?: string | undefined;
    readonly POSTHOG_HOST?: string | undefined;
    readonly POSTHOG_DISABLED?: string | undefined;
    readonly CONVEX_PREVIEW_NAME?: string | undefined;
    readonly DISPOSABL_ENV?: string | undefined;
    readonly CONVEX_SITE_URL?: string | undefined;
    readonly CONVEX_CLOUD_URL?: string | undefined;
    readonly NODE_ENV?: string | undefined;
  } = env,
): AnalyticsPublicConfig {
  const host = normalizePostHogHost(source.POSTHOG_HOST);
  if (isAnalyticsServerDisabled(source)) {
    return {
      enabled: false,
      projectToken: null,
      host,
    };
  }
  const token = (source.POSTHOG_PROJECT_TOKEN ?? "").trim();
  return {
    enabled: token.length > 0,
    projectToken: token.length > 0 ? token : null,
    host,
  };
}

export type AiGenerationEvent = {
  distinctId?: string;
  traceId: string;
  spanId?: string;
  parentId?: string;
  spanName?: string;
  model: string;
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  latencySeconds?: number;
  totalCostUsd?: number;
  httpStatus?: number;
  isError?: boolean;
  error?: string;
  properties?: Record<string, unknown>;
};

export function inferAiProvider(model: string, explicitProvider?: string): string {
  const clean = explicitProvider?.trim();
  if (clean) return clean;
  const trimmed = model.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0) return trimmed.slice(0, slash);
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("claude")) return "anthropic";
  if (lower.startsWith("gpt-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4")) {
    return "openai";
  }
  if (lower.startsWith("gemini")) return "google";
  return "unknown";
}

export function buildAiGenerationProperties(event: AiGenerationEvent): Record<string, unknown> {
  const provider = inferAiProvider(event.model, event.provider);
  return {
    $ai_trace_id: event.traceId,
    $ai_model: event.model,
    $ai_provider: provider,
    ...(event.spanId ? { $ai_span_id: event.spanId } : {}),
    ...(event.parentId ? { $ai_parent_id: event.parentId } : {}),
    ...(event.spanName ? { $ai_span_name: event.spanName } : {}),
    ...(typeof event.inputTokens === "number" && Number.isFinite(event.inputTokens)
      ? { $ai_input_tokens: event.inputTokens }
      : {}),
    ...(typeof event.outputTokens === "number" && Number.isFinite(event.outputTokens)
      ? { $ai_output_tokens: event.outputTokens }
      : {}),
    ...(typeof event.cachedInputTokens === "number" && Number.isFinite(event.cachedInputTokens)
      ? { $ai_cache_read_input_tokens: event.cachedInputTokens }
      : {}),
    ...(typeof event.cacheCreationInputTokens === "number" &&
    Number.isFinite(event.cacheCreationInputTokens)
      ? { $ai_cache_creation_input_tokens: event.cacheCreationInputTokens }
      : {}),
    ...(typeof event.latencySeconds === "number" && Number.isFinite(event.latencySeconds)
      ? { $ai_latency: event.latencySeconds }
      : {}),
    ...(typeof event.totalCostUsd === "number" && Number.isFinite(event.totalCostUsd)
      ? { $ai_total_cost_usd: event.totalCostUsd }
      : {}),
    ...(typeof event.httpStatus === "number" && Number.isFinite(event.httpStatus)
      ? { $ai_http_status: event.httpStatus }
      : {}),
    ...(event.isError !== undefined ? { $ai_is_error: event.isError } : {}),
    ...(event.error ? { $ai_error: event.error } : {}),
    ...(event.properties ?? {}),
  };
}

export type ApiRequestPlatform = "api" | "cli" | "sdk";
export type McpRequestPlatform = "mcp" | "claude-plugin" | "codex-plugin";

export function detectApiPlatform(request: Request): ApiRequestPlatform {
  const explicit = request.headers.get("x-disposabl-platform")?.trim().toLowerCase();
  if (explicit === "cli" || explicit === "sdk" || explicit === "api") return explicit;
  const ua = request.headers.get("user-agent") ?? "";
  if (/(?:^|\s|\S)-cli\/\d/i.test(ua) || /\bdisposabl-cli\b/i.test(ua)) return "cli";
  if (/(?:^|\s|\S)-sdk\/\d/i.test(ua) || /\bdisposabl-sdk\b/i.test(ua)) return "sdk";
  return "api";
}

export function detectMcpPlatform(
  clientId?: string | null,
  userAgent?: string | null,
): McpRequestPlatform {
  const combined = `${clientId ?? ""} ${userAgent ?? ""}`.toLowerCase();
  if (combined.includes("claude")) return "claude-plugin";
  if (combined.includes("codex") || combined.includes("chatgpt") || combined.includes("openai")) {
    return "codex-plugin";
  }
  return "mcp";
}

export function isRequestTelemetryOptedOut(request: Request): boolean {
  const header = request.headers.get("x-disposabl-telemetry")?.trim().toLowerCase();
  if (header === "off" || header === "0" || header === "false") return true;
  if (request.headers.get("dnt")?.trim() === "1") return true;
  return false;
}

type SchedulerCtx = Parameters<PostHog["capture"]>[0];

class DisposablBackendAnalytics extends PostHog {
  get enabled(): boolean {
    return !isAnalyticsServerDisabled(env) && Boolean((env.POSTHOG_PROJECT_TOKEN ?? "").trim());
  }

  override async capture(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["capture"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.capture(ctx, args);
  }

  override async identify(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["identify"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.identify(ctx, args);
  }

  override async groupIdentify(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["groupIdentify"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.groupIdentify(ctx, args);
  }

  override async alias(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["alias"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.alias(ctx, args);
  }

  override async captureException(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["captureException"]>[1],
  ): Promise<void> {
    if (!this.enabled) return;
    await super.captureException(ctx, args);
  }

  override async reloadFeatureFlags(
    ctx: Parameters<PostHog["reloadFeatureFlags"]>[0],
  ): ReturnType<PostHog["reloadFeatureFlags"]> {
    if (!this.enabled) return { status: "skipped", reason: "disabled" };
    return super.reloadFeatureFlags(ctx);
  }

  override async getFeatureFlag(
    ctx: Parameters<PostHog["getFeatureFlag"]>[0],
    args: Parameters<PostHog["getFeatureFlag"]>[1],
  ): ReturnType<PostHog["getFeatureFlag"]> {
    if (!this.enabled) return undefined;
    return super.getFeatureFlag(ctx, args);
  }

  override async isFeatureEnabled(
    ctx: Parameters<PostHog["isFeatureEnabled"]>[0],
    args: Parameters<PostHog["isFeatureEnabled"]>[1],
  ): ReturnType<PostHog["isFeatureEnabled"]> {
    if (!this.enabled) return undefined;
    return super.isFeatureEnabled(ctx, args);
  }

  override async getFeatureFlagPayload(
    ctx: Parameters<PostHog["getFeatureFlagPayload"]>[0],
    args: Parameters<PostHog["getFeatureFlagPayload"]>[1],
  ): ReturnType<PostHog["getFeatureFlagPayload"]> {
    if (!this.enabled) return undefined;
    return super.getFeatureFlagPayload(ctx, args);
  }

  override async getFeatureFlagResult(
    ctx: Parameters<PostHog["getFeatureFlagResult"]>[0],
    args: Parameters<PostHog["getFeatureFlagResult"]>[1],
  ): ReturnType<PostHog["getFeatureFlagResult"]> {
    if (!this.enabled) return undefined;
    return super.getFeatureFlagResult(ctx, args);
  }

  override async getAllFlags(
    ctx: Parameters<PostHog["getAllFlags"]>[0],
    args: Parameters<PostHog["getAllFlags"]>[1],
  ): ReturnType<PostHog["getAllFlags"]> {
    if (!this.enabled) return {};
    return super.getAllFlags(ctx, args);
  }

  override async getAllFlagsAndPayloads(
    ctx: Parameters<PostHog["getAllFlagsAndPayloads"]>[0],
    args: Parameters<PostHog["getAllFlagsAndPayloads"]>[1],
  ): ReturnType<PostHog["getAllFlagsAndPayloads"]> {
    if (!this.enabled) return { featureFlags: {}, featureFlagPayloads: {} };
    return super.getAllFlagsAndPayloads(ctx, args);
  }

  override async evaluateFlag(
    ctx: Parameters<PostHog["evaluateFlag"]>[0],
    args: Parameters<PostHog["evaluateFlag"]>[1],
  ): ReturnType<PostHog["evaluateFlag"]> {
    if (!this.enabled) return null;
    return super.evaluateFlag(ctx, args);
  }

  override async evaluateFlagPayload(
    ctx: Parameters<PostHog["evaluateFlagPayload"]>[0],
    args: Parameters<PostHog["evaluateFlagPayload"]>[1],
  ): ReturnType<PostHog["evaluateFlagPayload"]> {
    if (!this.enabled) return null;
    return super.evaluateFlagPayload(ctx, args);
  }

  override async evaluateAllFlags(
    ctx: Parameters<PostHog["evaluateAllFlags"]>[0],
    args: Parameters<PostHog["evaluateAllFlags"]>[1],
  ): ReturnType<PostHog["evaluateAllFlags"]> {
    if (!this.enabled) return { featureFlags: {}, featureFlagPayloads: {} };
    return super.evaluateAllFlags(ctx, args);
  }

  async captureIfEnabled(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["capture"]>[1],
  ): Promise<void> {
    await this.capture(ctx, args);
  }

  async captureExceptionIfEnabled(
    ctx: SchedulerCtx,
    args: Parameters<PostHog["captureException"]>[1],
  ): Promise<void> {
    await this.captureException(ctx, args);
  }

  async captureAiGeneration(ctx: SchedulerCtx, event: AiGenerationEvent): Promise<void> {
    if (!this.enabled) return;
    await this.capture(ctx, {
      ...(event.distinctId ? { distinctId: event.distinctId } : {}),
      event: "$ai_generation",
      properties: buildAiGenerationProperties(event),
    });
  }
}

export const analytics = new DisposablBackendAnalytics(components.posthog);
