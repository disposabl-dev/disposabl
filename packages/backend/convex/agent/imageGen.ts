"use node";
import { ConvexError } from "convex/values";
import type { FxHostTool } from "libfx";
import { posix } from "node:path";
import { env } from "../_generated/server";
import { STOPPED_TEXT } from "../components/agent/constants";
import { assertOkToolResponse, runBudgetedAiTool, type AiToolBaseOptions } from "../lib/aiTool";
import { detectImageMime } from "../lib/core";
import type { SandboxFileBridge } from "./sandbox";

export const IMAGE_GEN_MODEL_ID = "google/gemini-nano-banana-3",
  IMAGE_GEN_ESTIMATED_COST_NANOS = 40_000_000;
const IMAGE_GEN_TIMEOUT_MS = 90_000,
  MAX_GENERATED_IMAGE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_ASPECT_RATIOS = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
  "4:5",
  "5:4",
  "21:9",
] as const;
export const ALLOWED_RESOLUTIONS = ["1K", "2K"] as const;
export const ALLOWED_BACKGROUNDS = ["auto", "opaque", "transparent"] as const;
export const ALLOWED_OUTPUT_FORMATS = ["png", "jpeg", "webp"] as const;

export type ImageGenToolInput = {
  prompt: string;
  outputPath: string;
  aspectRatio?: (typeof ALLOWED_ASPECT_RATIOS)[number];
  resolution?: (typeof ALLOWED_RESOLUTIONS)[number];
  background?: (typeof ALLOWED_BACKGROUNDS)[number];
  outputFormat?: (typeof ALLOWED_OUTPUT_FORMATS)[number];
  referencePaths?: string[];
};
export type ImageGenToolOutput = {
  path: string;
  mimeType: string;
  bytes: number;
  aspectRatio: (typeof ALLOWED_ASPECT_RATIOS)[number];
  resolution: (typeof ALLOWED_RESOLUTIONS)[number];
  model: string;
  zdr: true;
  summary: string;
};
export type ImageGenToolOptions = AiToolBaseOptions & {
  referer?: string;
  files: SandboxFileBridge;
};

const pickEnum = <T extends string>(
  val: unknown,
  allowed: readonly T[],
  fallback: T,
  label: string,
): T => {
  const chosen = val ?? fallback;
  if (typeof chosen !== "string" || !(allowed as readonly string[]).includes(chosen))
    throw new Error(`Unsupported ${label}. Use one of: ${allowed.join(", ")}.`);
  return chosen as T;
};

export const resolveOutputFormat = (outputPath: string, explicit?: unknown) => {
  if (explicit !== undefined)
    return pickEnum(
      typeof explicit === "string" ? explicit.trim().toLowerCase() : "",
      ALLOWED_OUTPUT_FORMATS,
      "png",
      "outputFormat",
    );
  const lower = outputPath.trim().toLowerCase();
  return lower.endsWith(".jpg") || lower.endsWith(".jpeg")
    ? "jpeg"
    : lower.endsWith(".webp")
      ? "webp"
      : "png";
};

export function normalizeImageGenOptions(input: ImageGenToolInput) {
  const prompt = typeof input?.prompt === "string" ? input.prompt.trim().slice(0, 4_000) : "";
  if (!prompt) throw new Error("Image prompt cannot be empty.");
  const outputPath = typeof input?.outputPath === "string" ? input.outputPath.trim() : "";
  const norm = outputPath
    ? posix.normalize(
        outputPath === "~"
          ? "/"
          : outputPath.startsWith("~/")
            ? `/${outputPath.slice(2)}`
            : outputPath,
      )
    : "";
  if (
    !outputPath ||
    outputPath.includes("\0") ||
    outputPath.endsWith("/") ||
    outputPath === "~" ||
    /(?:^|\/)\.\.?$/.test(outputPath) ||
    norm === "/" ||
    norm === "." ||
    norm === ".."
  ) {
    throw new Error(
      "Provide a valid file path for outputPath (for example, ~/workspace/app/apps/app/public/app-icon.png).",
    );
  }
  const aspectRatio = pickEnum(input?.aspectRatio, ALLOWED_ASPECT_RATIOS, "1:1", "aspectRatio");
  const resolution = pickEnum(input?.resolution, ALLOWED_RESOLUTIONS, "1K", "resolution");
  const background = pickEnum(input?.background, ALLOWED_BACKGROUNDS, "auto", "background");
  const outputFormat = resolveOutputFormat(outputPath, input?.outputFormat);
  if (background === "transparent" && outputFormat === "jpeg")
    throw new Error(
      "Transparent background requires png or webp outputFormat (use a .png or .webp outputPath).",
    );
  let referencePaths: string[] = [];
  if (input?.referencePaths !== undefined) {
    if (!Array.isArray(input.referencePaths))
      throw new Error("referencePaths must be an array of sandbox file paths.");
    if (input.referencePaths.length > 4)
      throw new Error("At most 4 referencePaths can be provided.");
    referencePaths = input.referencePaths
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      .map((p) => p.trim());
    if (referencePaths.length !== input.referencePaths.length)
      throw new Error("Each entry in referencePaths must be a non-empty file path.");
  }
  return { prompt, outputPath, aspectRatio, resolution, background, outputFormat, referencePaths };
}

export function createImageGenerationTool(
  options: ImageGenToolOptions,
): FxHostTool<ImageGenToolInput> {
  const fetchFn = options.fetchImpl ?? fetch,
    apiKey = options.apiKey.trim(),
    referer = options.referer ?? (env.CONVEX_SITE_URL || "https://disposabl.dev");
  return {
    name: "generate_image",
    idempotent: false,
    writes: true,
    description:
      'Generate or edit an image with Zero Data Retention (ZDR) and save it to a sandbox file (relative paths resolve from $HOME, not shell cwd — pass a full path like `~/workspace/app/apps/app/public/app-icon.png`). Supports `background: "opaque" | "transparent" | "auto"` and optional `referencePaths`.',
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Visual prompt (up to 4,000 chars)." },
        outputPath: {
          type: "string",
          description:
            "Sandbox file path (relative to $HOME), e.g. ~/workspace/app/apps/app/public/app-icon.png.",
        },
        aspectRatio: { type: "string", enum: [...ALLOWED_ASPECT_RATIOS] },
        resolution: { type: "string", enum: [...ALLOWED_RESOLUTIONS] },
        background: { type: "string", enum: [...ALLOWED_BACKGROUNDS] },
        outputFormat: { type: "string", enum: [...ALLOWED_OUTPUT_FORMATS] },
        referencePaths: {
          type: "array",
          items: { type: "string" },
          description: "Up to 4 sandbox image paths for edits/references.",
        },
      },
      required: ["prompt", "outputPath"],
    },
    execute: async (input, { signal, executionId }): Promise<ImageGenToolOutput> => {
      const checkHalt = async () => {
        if (signal.aborted || (await options.isHalted())) throw new ConvexError(STOPPED_TEXT);
      };
      await checkHalt();
      if (!apiKey) throw new Error("OPENROUTER_API_KEY is empty.");
      const norm = normalizeImageGenOptions(input);
      await options.files.prepare(signal);
      const refImages: Uint8Array[] = [];
      for (const p of norm.referencePaths) {
        await checkHalt();
        refImages.push((await options.files.readImage(p, signal)).bytes);
      }
      await checkHalt();

      const [{ createOpenRouter }, { generateImage }] = await Promise.all([
        import("@openrouter/ai-sdk-provider"),
        import("ai"),
      ]);
      const { bytes, mimeType } = await runBudgetedAiTool(
        {
          ...options,
          apiKey,
          model: IMAGE_GEN_MODEL_ID,
          action: "agent.v2.generate_image",
          provider: "openrouter",
          purpose: "generate_image",
          keyPrefix: "img",
          executionId,
          prompt: norm.prompt,
          estimatedCostNanos: IMAGE_GEN_ESTIMATED_COST_NANOS,
          timeoutMs: IMAGE_GEN_TIMEOUT_MS,
          timeoutLabel: "Image generation",
          allowDeferredDebit: true,
          signal,
        },
        async ({ requestSignal }) => {
          let costUsd: number | undefined,
            promptTokens: number | undefined,
            completionTokens: number | undefined;
          const trackedFetch: typeof fetch = async (req, init) => {
            const res = await assertOkToolResponse(
              await fetchFn(req, { ...init, redirect: "manual" }),
              "OpenRouter image generation",
              apiKey,
            );
            const u = (
              (await res
                .clone()
                .json()
                .catch(() => null)) as {
                usage?: { cost?: unknown; prompt_tokens?: unknown; completion_tokens?: unknown };
              } | null
            )?.usage;
            if (typeof u?.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0)
              costUsd = u.cost;
            if (typeof u?.prompt_tokens === "number" && Number.isFinite(u.prompt_tokens))
              promptTokens = u.prompt_tokens;
            if (typeof u?.completion_tokens === "number" && Number.isFinite(u.completion_tokens))
              completionTokens = u.completion_tokens;
            return res;
          };
          const openrouter = createOpenRouter({
            apiKey,
            headers: { "HTTP-Referer": referer, "X-Title": "Disposabl" },
            fetch: trackedFetch,
          });
          const { image, usage } = await generateImage({
            model: openrouter.imageModel(IMAGE_GEN_MODEL_ID, { user: options.userId }),
            prompt: refImages.length > 0 ? { text: norm.prompt, images: refImages } : norm.prompt,
            aspectRatio: norm.aspectRatio,
            n: 1,
            maxRetries: 0,
            abortSignal: requestSignal,
            providerOptions: {
              openrouter: {
                resolution: norm.resolution,
                background: norm.background,
                output_format: norm.outputFormat,
                response_format: "b64_json",
                provider: { zdr: true, data_collection: "deny" },
              },
            },
          });
          const outBytes = image.uint8Array;
          if (outBytes.byteLength === 0)
            throw new Error("OpenRouter image generation returned an empty image.");
          if (outBytes.byteLength > MAX_GENERATED_IMAGE_BYTES)
            throw new Error("Generated image exceeds the 10 MB limit.");
          const detected = detectImageMime(outBytes);
          if (!detected)
            throw new Error("OpenRouter image generation returned unrecognized image bytes.");
          return {
            value: { bytes: outBytes, mimeType: detected },
            settle: {
              promptTokens: promptTokens ?? usage.inputTokens,
              completionTokens: completionTokens ?? usage.outputTokens,
              costNanos:
                costUsd !== undefined ? Math.round(costUsd * 1e9) : IMAGE_GEN_ESTIMATED_COST_NANOS,
              responseText: `Generated ${detected} (${Math.max(1, Math.round(outBytes.byteLength / 1024))} KB) -> ${norm.outputPath}`,
            },
          };
        },
      );
      await checkHalt();
      const { resolvedPath } = await options.files.writeFile(norm.outputPath, bytes, signal, {
        skipCreditCheck: true,
      });
      return {
        path: resolvedPath,
        mimeType,
        bytes: bytes.byteLength,
        aspectRatio: norm.aspectRatio,
        resolution: norm.resolution,
        model: IMAGE_GEN_MODEL_ID,
        zdr: true,
        summary: `Generated ${mimeType} (${Math.max(1, Math.round(bytes.byteLength / 1024))} KB, ${norm.aspectRatio}, ${norm.resolution}, ZDR via ${IMAGE_GEN_MODEL_ID}) and saved to ${resolvedPath}`,
      };
    },
  };
}
