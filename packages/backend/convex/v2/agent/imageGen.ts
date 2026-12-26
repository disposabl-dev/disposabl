"use node";
import { ConvexError } from "convex/values";
import type { FxHostTool } from "libfx";
import { posix } from "node:path";
import { env, type ActionCtx } from "../../_generated/server";
import { reserve } from "../billing";
import { STOPPED_TEXT } from "../components/agent/constants";
import { detectImageMime, type SandboxFileBridge } from "./sandbox";

const OPENROUTER_IMAGES_URL = "https://openrouter.ai/api/v1/images";
// Google Nano Banana 3 — live OpenRouter /api/v1/images ZDR-verified Google Vertex endpoint with
// native opaque/transparent backgrounds, crisp icon/text fidelity, 14 aspect ratios, and editing (~$0.03-0.04/1K image).
export const IMAGE_GEN_MODEL_ID = "google/gemini-nano-banana-3";
export const IMAGE_GEN_ESTIMATED_COST_NANOS = 40_000_000; // $0.04 fallback estimate for 1K image
const IMAGE_GEN_TIMEOUT_MS = 90_000;
const MAX_PROMPT_CHARS = 4_000;
const MAX_REFERENCE_IMAGES = 4;
const MAX_GENERATED_IMAGE_BYTES = 10 * 1024 * 1024;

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
export type ImageAspectRatio = (typeof ALLOWED_ASPECT_RATIOS)[number];

export const ALLOWED_RESOLUTIONS = ["1K", "2K"] as const;
export type ImageResolution = (typeof ALLOWED_RESOLUTIONS)[number];

export const ALLOWED_BACKGROUNDS = ["auto", "opaque", "transparent"] as const;
export type ImageBackground = (typeof ALLOWED_BACKGROUNDS)[number];

export const ALLOWED_OUTPUT_FORMATS = ["png", "jpeg", "webp"] as const;
export type ImageOutputFormat = (typeof ALLOWED_OUTPUT_FORMATS)[number];

const ASPECT_RATIO_SET = new Set<string>(ALLOWED_ASPECT_RATIOS);
const RESOLUTION_SET = new Set<string>(ALLOWED_RESOLUTIONS);
const BACKGROUND_SET = new Set<string>(ALLOWED_BACKGROUNDS);
const FORMAT_SET = new Set<string>(ALLOWED_OUTPUT_FORMATS);

export type ImageGenToolInput = {
  prompt: string;
  outputPath: string;
  aspectRatio?: ImageAspectRatio;
  resolution?: ImageResolution;
  background?: ImageBackground;
  outputFormat?: ImageOutputFormat;
  referencePaths?: string[];
};

export type ImageGenToolOutput = {
  path: string;
  mimeType: string;
  bytes: number;
  aspectRatio: ImageAspectRatio;
  resolution: ImageResolution;
  model: string;
  zdr: true;
  summary: string;
};

export type ImageGenToolOptions = {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
  runId: string;
  appId?: string;
  apiKey: string;
  referer?: string;
  isHalted: () => Promise<boolean>;
  files: SandboxFileBridge;
  fetchImpl?: typeof fetch;
  reserveImpl?: typeof reserve;
};

type OpenRouterImageResponse = {
  data?: Array<{ b64_json?: unknown; media_type?: unknown }>;
  usage?: {
    cost?: unknown;
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
  };
};

function redactApiKey(text: string, apiKey: string): string {
  const secret = apiKey.trim();
  if (!secret) return text;
  let clean = text;
  for (const token of [secret, Buffer.from(secret, "utf8").toString("base64")]) {
    if (token && clean.includes(token)) clean = clean.split(token).join("[REDACTED]");
  }
  return clean;
}

export function resolveOutputFormat(outputPath: string, explicit?: unknown): ImageOutputFormat {
  if (explicit !== undefined) {
    const normalized = typeof explicit === "string" ? explicit.trim().toLowerCase() : "";
    if (!FORMAT_SET.has(normalized)) {
      throw new Error(`Unsupported outputFormat. Use one of: ${ALLOWED_OUTPUT_FORMATS.join(", ")}.`);
    }
    return normalized as ImageOutputFormat;
  }
  const lower = outputPath.trim().toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "jpeg";
  if (lower.endsWith(".webp")) return "webp";
  return "png";
}

export function normalizeImageGenOptions(input: ImageGenToolInput): {
  prompt: string;
  outputPath: string;
  aspectRatio: ImageAspectRatio;
  resolution: ImageResolution;
  background: ImageBackground;
  outputFormat: ImageOutputFormat;
  referencePaths: string[];
} {
  const prompt = typeof input?.prompt === "string" ? input.prompt.trim().slice(0, MAX_PROMPT_CHARS) : "";
  if (!prompt) throw new Error("Image prompt cannot be empty.");

  const outputPath = typeof input?.outputPath === "string" ? input.outputPath.trim() : "";
  const normalizedTarget = outputPath
    ? posix.normalize(outputPath === "~" ? "/" : outputPath.startsWith("~/") ? `/${outputPath.slice(2)}` : outputPath)
    : "";
  if (
    !outputPath ||
    outputPath.includes("\0") ||
    outputPath.endsWith("/") ||
    outputPath === "~" ||
    /(?:^|\/)\.\.?$/.test(outputPath) ||
    normalizedTarget === "/" ||
    normalizedTarget === "." ||
    normalizedTarget === ".."
  ) {
    throw new Error(
      "Provide a valid file path for outputPath (for example, ~/workspace/app/apps/app/public/app-icon.png).",
    );
  }

  const aspectRatio = input?.aspectRatio ?? "1:1";
  if (typeof aspectRatio !== "string" || !ASPECT_RATIO_SET.has(aspectRatio)) {
    throw new Error(`Unsupported aspectRatio. Use one of: ${ALLOWED_ASPECT_RATIOS.join(", ")}.`);
  }

  const resolution = input?.resolution ?? "1K";
  if (typeof resolution !== "string" || !RESOLUTION_SET.has(resolution)) {
    throw new Error(`Unsupported resolution. Use one of: ${ALLOWED_RESOLUTIONS.join(", ")}.`);
  }

  const background = input?.background ?? "auto";
  if (typeof background !== "string" || !BACKGROUND_SET.has(background)) {
    throw new Error(`Unsupported background. Use one of: ${ALLOWED_BACKGROUNDS.join(", ")}.`);
  }

  const outputFormat = resolveOutputFormat(outputPath, input?.outputFormat);
  if (background === "transparent" && outputFormat === "jpeg") {
    throw new Error("Transparent background requires png or webp outputFormat (use a .png or .webp outputPath).");
  }

  const rawRefs = input?.referencePaths;
  let referencePaths: string[] = [];
  if (rawRefs !== undefined) {
    if (!Array.isArray(rawRefs)) throw new Error("referencePaths must be an array of sandbox file paths.");
    if (rawRefs.length > MAX_REFERENCE_IMAGES) {
      throw new Error(`At most ${MAX_REFERENCE_IMAGES} referencePaths can be provided.`);
    }
    referencePaths = rawRefs
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      .map((p) => p.trim());
    if (referencePaths.length !== rawRefs.length) {
      throw new Error("Each entry in referencePaths must be a non-empty file path.");
    }
  }

  return { prompt, outputPath, aspectRatio, resolution, background, outputFormat, referencePaths };
}

export function createImageGenerationTool(options: ImageGenToolOptions): FxHostTool<ImageGenToolInput> {
  const fetchFn = options.fetchImpl ?? fetch;
  const reserveFn = options.reserveImpl ?? reserve;
  const apiKey = options.apiKey.trim();
  const referer = options.referer ?? (env.CONVEX_SITE_URL || "https://disposabl.dev");

  return {
    name: "generate_image",
    description:
      "Generate or edit an image with Zero Data Retention (ZDR) and save it directly to a file in the sandbox (relative paths resolve from sandbox $HOME, not the last shell cwd — pass a full path like `~/workspace/app/apps/app/public/app-icon.png` with `background: \"opaque\"` and `aspectRatio: \"1:1\"`, or transparent UI/game assets with `background: \"transparent\"`). Optionally pass `referencePaths` from the sandbox to edit or restyle existing images.",
    idempotent: false,
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Detailed visual prompt describing subject, composition, palette, lighting, and style (up to 4,000 characters).",
        },
        outputPath: {
          type: "string",
          description: "Destination file path in the sandbox (relative paths resolve from $HOME, not shell cwd), e.g. ~/workspace/app/apps/app/public/app-icon.png.",
        },
        aspectRatio: {
          type: "string",
          enum: [...ALLOWED_ASPECT_RATIOS],
          description: 'Aspect ratio of the generated image (default "1:1").',
        },
        resolution: {
          type: "string",
          enum: [...ALLOWED_RESOLUTIONS],
          description: 'Output resolution tier ("1K" default for icons/assets, or "2K" for large artwork).',
        },
        background: {
          type: "string",
          enum: [...ALLOWED_BACKGROUNDS],
          description: 'Background treatment: "opaque" (required for iOS/Android app icons), "transparent" (PNG/WebP sprites & logos), or "auto" (default).',
        },
        outputFormat: {
          type: "string",
          enum: [...ALLOWED_OUTPUT_FORMATS],
          description: 'Image encoding ("png", "jpeg", or "webp"). Defaults to matching outputPath extension or "png".',
        },
        referencePaths: {
          type: "array",
          items: { type: "string" },
          description: "Optional sandbox paths (up to 4) of existing images to edit or use as visual references.",
        },
      },
      required: ["prompt", "outputPath"],
    },
    execute: async (input, { signal, executionId }): Promise<ImageGenToolOutput> => {
      if (signal.aborted || (await options.isHalted())) throw new ConvexError(STOPPED_TEXT);
      if (!apiKey) throw new Error("OPENROUTER_API_KEY is empty.");

      const normalized = normalizeImageGenOptions(input);

      // Ensure the sandbox is ready and load any reference images BEFORE reserving credits or calling OpenRouter.
      await options.files.prepare(signal);
      const inputReferences: Array<{ type: "image_url"; image_url: { url: string } }> = [];
      for (const refPath of normalized.referencePaths) {
        if (signal.aborted || (await options.isHalted())) throw new ConvexError(STOPPED_TEXT);
        const refImg = await options.files.readImage(refPath, signal);
        inputReferences.push({
          type: "image_url",
          image_url: { url: `data:${refImg.mimeType};base64,${Buffer.from(refImg.bytes).toString("base64")}` },
        });
      }

      if (signal.aborted || (await options.isHalted())) throw new ConvexError(STOPPED_TEXT);

      const callKey = executionId.trim() || crypto.randomUUID().slice(0, 8);
      const settleOnce = await reserveFn(options.ctx, {
        userId: options.userId,
        model: IMAGE_GEN_MODEL_ID,
        action: "agent.v2.generate_image",
        messages: [{ role: "user", content: normalized.prompt.slice(0, 2_000) }],
        tags: [
          { dimension: "kind", value: "ai" },
          { dimension: "provider", value: "openrouter" },
          { dimension: "purpose", value: "generate_image" },
          { dimension: "thread", value: options.threadId },
          ...(options.appId ? [{ dimension: "app", value: options.appId }] : []),
        ],
        estimatedCostNanos: IMAGE_GEN_ESTIMATED_COST_NANOS,
        idempotencyKey: `v2:img:${options.threadId}:${options.runId}:${callKey}`,
        // Durable retryDeduct is scheduled atomically inside settle; allow saving the paid image
        // even if immediate credit debit has a transient delivery error.
        allowDeferredDebit: true,
      });

      const timeoutSignal = AbortSignal.timeout(IMAGE_GEN_TIMEOUT_MS);
      const requestSignal = AbortSignal.any([signal, timeoutSignal]);

      let bytes: Uint8Array;
      let mimeType: string;
      let costUsd: number | undefined;
      let promptTokens: number | undefined;
      let completionTokens: number | undefined;

      try {
        const res = await fetchFn(OPENROUTER_IMAGES_URL, {
          method: "POST",
          redirect: "manual",
          signal: requestSignal,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
            "HTTP-Referer": referer,
            "X-Title": "Disposabl",
          },
          body: JSON.stringify({
            model: IMAGE_GEN_MODEL_ID,
            prompt: normalized.prompt,
            n: 1,
            aspect_ratio: normalized.aspectRatio,
            resolution: normalized.resolution,
            background: normalized.background,
            output_format: normalized.outputFormat,
            // Force inline base64 + strict Zero Data Retention (no prompt logging, no training, no hosted URLs).
            response_format: "b64_json",
            provider: { zdr: true, data_collection: "deny" },
            user: options.userId,
            ...(inputReferences.length > 0 ? { input_references: inputReferences } : {}),
          }),
        });

        if (res.status >= 300 && res.status < 400) {
          throw new Error(`OpenRouter image generation rejected redirect (${res.status}).`);
        }
        if (!res.ok) {
          const detail = (await res.text().catch(() => "")).trim().slice(0, 300);
          const msg = detail
            ? `OpenRouter image generation failed (${res.status}): ${detail}`
            : `OpenRouter image generation failed (${res.status})`;
          throw new Error(redactApiKey(msg, apiKey));
        }

        const payload = (await res.json()) as OpenRouterImageResponse;
        const first = Array.isArray(payload?.data) ? payload.data[0] : undefined;
        const b64 = typeof first?.b64_json === "string" ? first.b64_json.trim() : "";
        if (!b64) {
          throw new Error("OpenRouter image generation returned no image data.");
        }

        const decoded = Buffer.from(b64, "base64");
        bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        if (bytes.byteLength === 0) {
          throw new Error("OpenRouter image generation returned an empty image.");
        }
        if (bytes.byteLength > MAX_GENERATED_IMAGE_BYTES) {
          throw new Error(
            `Generated image exceeds the ${Math.round(MAX_GENERATED_IMAGE_BYTES / (1024 * 1024))} MB limit.`,
          );
        }
        const detected = detectImageMime(bytes);
        if (!detected) {
          throw new Error("OpenRouter image generation returned unrecognized image bytes.");
        }
        mimeType = detected;

        const rawCost = payload?.usage?.cost;
        costUsd = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : undefined;
        promptTokens =
          typeof payload?.usage?.prompt_tokens === "number" && Number.isFinite(payload.usage.prompt_tokens)
            ? payload.usage.prompt_tokens
            : undefined;
        completionTokens =
          typeof payload?.usage?.completion_tokens === "number" && Number.isFinite(payload.usage.completion_tokens)
            ? payload.usage.completion_tokens
            : undefined;
      } catch (err) {
        if (signal.aborted) {
          await settleOnce({ error: STOPPED_TEXT }).catch(() => {});
          throw new ConvexError(STOPPED_TEXT);
        }
        const rawMsg = timeoutSignal.aborted
          ? `Image generation timed out after ${IMAGE_GEN_TIMEOUT_MS / 1_000}s.`
          : err instanceof Error
            ? err.message
            : String(err);
        const safeMsg = redactApiKey(rawMsg, apiKey);
        await settleOnce({ error: safeMsg }).catch(() => {});
        throw new Error(safeMsg, { cause: err });
      }

      // Settle immediately once OpenRouter delivers the generated image so sandbox write failures cannot lose billing.
      await settleOnce({
        promptTokens,
        completionTokens,
        costNanos: costUsd !== undefined ? Math.round(costUsd * 1e9) : IMAGE_GEN_ESTIMATED_COST_NANOS,
        responseText: `Generated ${mimeType} (${Math.max(1, Math.round(bytes.byteLength / 1024))} KB) -> ${normalized.outputPath}`,
      });

      if (signal.aborted || (await options.isHalted())) throw new ConvexError(STOPPED_TEXT);

      // Skip re-checking credit balance on post-settlement write so exhausting credits on this
      // image never discards an already-paid generation.
      const { resolvedPath } = await options.files.writeFile(normalized.outputPath, bytes, signal, {
        skipCreditCheck: true,
      });
      const kb = Math.max(1, Math.round(bytes.byteLength / 1024));
      const summary = `Generated ${mimeType} (${kb} KB, ${normalized.aspectRatio}, ${normalized.resolution}, ZDR via ${IMAGE_GEN_MODEL_ID}) and saved to ${resolvedPath}`;

      // Keep generated bytes strictly inside the ZDR boundary + sandbox filesystem (never auto-embed
      // into the main chat model's non-ZDR context or the 4 MiB libfx session journal).
      return {
        path: resolvedPath,
        mimeType,
        bytes: bytes.byteLength,
        aspectRatio: normalized.aspectRatio,
        resolution: normalized.resolution,
        model: IMAGE_GEN_MODEL_ID,
        zdr: true,
        summary,
      };
    },
  };
}
