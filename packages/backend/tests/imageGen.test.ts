import { describe, expect, test } from "bun:test";
import type { ActionCtx } from "../convex/_generated/server";
import {
  createImageGenerationTool,
  IMAGE_GEN_ESTIMATED_COST_NANOS,
  IMAGE_GEN_MODEL_ID,
  normalizeImageGenOptions,
  resolveOutputFormat,
} from "../convex/v2/agent/imageGen";
import type { SandboxFileBridge } from "../convex/v2/agent/sandbox";

const fakeCtx = {} as ActionCtx;
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function makeFiles(overrides?: Partial<SandboxFileBridge>): {
  files: SandboxFileBridge;
  preparedCount: { value: number };
  written: Array<{ path: string; bytes: Uint8Array; opts?: { skipCreditCheck?: boolean } }>;
  readPaths: string[];
} {
  const preparedCount = { value: 0 };
  const written: Array<{ path: string; bytes: Uint8Array; opts?: { skipCreditCheck?: boolean } }> = [];
  const readPaths: string[] = [];
  const files: SandboxFileBridge = {
    prepare:
      overrides?.prepare ??
      (async () => {
        preparedCount.value++;
      }),
    readImage:
      overrides?.readImage ??
      (async (path) => {
        readPaths.push(path);
        return { resolvedPath: `/home/cubicle/${path}`, mimeType: "image/png", bytes: PNG_BYTES };
      }),
    writeFile:
      overrides?.writeFile ??
      (async (path, bytes, _signal, opts) => {
        written.push({ path, bytes, opts });
        return { resolvedPath: `/home/cubicle/${path}` };
      }),
  };
  return { files, preparedCount, written, readPaths };
}

describe("v2 ZDR image generation tool", () => {
  test("validates options, infers output format, and enforces transparent alpha compatibility", () => {
    expect(resolveOutputFormat("apps/app/public/app-icon.png")).toBe("png");
    expect(resolveOutputFormat("hero.jpg")).toBe("jpeg");
    expect(resolveOutputFormat("hero.JPEG")).toBe("jpeg");
    expect(resolveOutputFormat("sprite.webp")).toBe("webp");
    expect(resolveOutputFormat("icon", "webp")).toBe("webp");

    expect(
      normalizeImageGenOptions({
        prompt: "  minimal sunrise app icon  ",
        outputPath: "apps/app/public/app-icon.png",
        background: "opaque",
      }),
    ).toEqual({
      prompt: "minimal sunrise app icon",
      outputPath: "apps/app/public/app-icon.png",
      aspectRatio: "1:1",
      resolution: "1K",
      background: "opaque",
      outputFormat: "png",
      referencePaths: [],
    });

    expect(() => normalizeImageGenOptions({ prompt: "   ", outputPath: "a.png" })).toThrow(/empty/i);
    for (const badPath of ["", "dir/", ".", "..", "~", "~/", "/", "foo/.", "foo/.."]) {
      expect(() => normalizeImageGenOptions({ prompt: "logo", outputPath: badPath })).toThrow(/outputPath/i);
    }
    expect(() =>
      normalizeImageGenOptions({
        prompt: "sticker",
        outputPath: "sticker.jpg",
        background: "transparent",
      }),
    ).toThrow(/Transparent background requires png or webp/i);
    expect(() =>
      normalizeImageGenOptions({
        prompt: "logo",
        outputPath: "a.png",
        referencePaths: ["1.png", "2.png", "3.png", "4.png", "5.png"],
      }),
    ).toThrow(/At most 4/i);
  });

  test("calls OpenRouter /api/v1/images with ZDR + inline b64_json, settles exact cost, writes sandbox file, and returns metadata without leaking bytes outside ZDR", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const reserved: Array<Record<string, unknown>> = [];
    const settled: Array<Record<string, unknown>> = [];
    const { files, preparedCount, written, readPaths } = makeFiles();

    const tool = createImageGenerationTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      appId: "app_1",
      apiKey: "or_live_secret",
      referer: "https://disposabl.dev",
      isHalted: async () => false,
      files,
      reserveImpl: (async (_ctx, args) => {
        reserved.push(args as unknown as Record<string, unknown>);
        return async (usage) => {
          settled.push(usage as unknown as Record<string, unknown>);
        };
      }) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response(
          JSON.stringify({
            created: 1766700000,
            data: [{ b64_json: Buffer.from(WEBP_BYTES).toString("base64"), media_type: "image/webp" }],
            usage: { prompt_tokens: 42, completion_tokens: 1120, total_tokens: 1162, cost: 0.0342 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const result = await tool.execute(
      {
        prompt: "Crisp coral wave app icon, flat vector minimal style",
        outputPath: "workspace/app/apps/app/public/app-icon.webp",
        aspectRatio: "1:1",
        resolution: "1K",
        background: "opaque",
        referencePaths: ["drafts/sketch.png"],
      },
      { signal: new AbortController().signal, executionId: "img_1", sessionId: "thread_1" },
    );

    expect(preparedCount.value).toBe(1);
    expect(readPaths).toEqual(["drafts/sketch.png"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/images");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.redirect).toBe("manual");
    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get("authorization")).toBe("Bearer or_live_secret");
    expect(headers.get("http-referer")).toBe("https://disposabl.dev");
    expect(headers.get("x-title")).toBe("Disposabl");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      model: IMAGE_GEN_MODEL_ID,
      prompt: "Crisp coral wave app icon, flat vector minimal style",
      n: 1,
      aspect_ratio: "1:1",
      resolution: "1K",
      background: "opaque",
      output_format: "webp",
      response_format: "b64_json",
      provider: { zdr: true, data_collection: "deny" },
      user: "user_1",
      input_references: [
        {
          type: "image_url",
          image_url: { url: `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}` },
        },
      ],
    });

    expect(reserved).toHaveLength(1);
    expect(reserved[0].model).toBe(IMAGE_GEN_MODEL_ID);
    expect(reserved[0].idempotencyKey).toBe("v2:img:thread_1:run_1:img_1");
    expect(reserved[0].allowDeferredDebit).toBe(true);
    expect(settled).toHaveLength(1);
    expect(settled[0].costNanos).toBe(34_200_000);
    expect(settled[0].promptTokens).toBe(42);
    expect(settled[0].completionTokens).toBe(1120);

    expect(written).toHaveLength(1);
    expect(written[0].path).toBe("workspace/app/apps/app/public/app-icon.webp");
    expect(Array.from(written[0].bytes)).toEqual(Array.from(WEBP_BYTES));
    expect(written[0].opts).toEqual({ skipCreditCheck: true });

    expect(result).toEqual({
      path: "/home/cubicle/workspace/app/apps/app/public/app-icon.webp",
      mimeType: "image/webp",
      bytes: WEBP_BYTES.byteLength,
      aspectRatio: "1:1",
      resolution: "1K",
      model: IMAGE_GEN_MODEL_ID,
      zdr: true,
      summary: expect.stringContaining("/home/cubicle/workspace/app/apps/app/public/app-icon.webp"),
    });
    expect("images" in result).toBe(false);
    expect(JSON.stringify(result)).not.toContain(Buffer.from(WEBP_BYTES).toString("base64"));
  });

  test("fails fast on sandbox prepare error before reserving credits", async () => {
    let reservedCount = 0;
    const tool = createImageGenerationTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "or_live_secret",
      referer: "https://disposabl.dev",
      isHalted: async () => false,
      files: makeFiles({
        prepare: async () => {
          throw new Error("Sandbox unavailable");
        },
      }).files,
      reserveImpl: (async () => {
        reservedCount++;
        return async () => {};
      }) as typeof import("../convex/v2/billing").reserve,
    });

    await expect(
      tool.execute(
        { prompt: "app icon", outputPath: "workspace/app/icon.png" },
        { signal: new AbortController().signal, executionId: "img_prep_fail", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("Sandbox unavailable");
    expect(reservedCount).toBe(0);
  });

  test("settles fallback cost before sandbox write so write failures never lose billing", async () => {
    const settled: Array<Record<string, unknown>> = [];
    const { files } = makeFiles({
      writeFile: async () => {
        throw new Error("Sandbox disk full");
      },
    });

    const tool = createImageGenerationTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "or_live_secret",
      referer: "https://disposabl.dev",
      isHalted: async () => false,
      files,
      reserveImpl: (async () => async (usage) => {
        settled.push(usage as unknown as Record<string, unknown>);
      }) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ data: [{ b64_json: Buffer.from(PNG_BYTES).toString("base64") }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    });

    await expect(
      tool.execute(
        { prompt: "app icon", outputPath: "icon.png" },
        { signal: new AbortController().signal, executionId: "img_write_fail", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("Sandbox disk full");

    expect(settled).toHaveLength(1);
    expect(settled[0].costNanos).toBe(IMAGE_GEN_ESTIMATED_COST_NANOS);
    expect(settled[0].error).toBeUndefined();
  });

  test("redacts API key on HTTP errors, rejects redirects and invalid image bytes, and fails fast on missing references before billing", async () => {
    let reservedCount = 0;
    const missingRefTool = createImageGenerationTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "or_secret_123",
      referer: "https://disposabl.dev",
      isHalted: async () => false,
      files: makeFiles({
        readImage: async () => {
          throw new Error("File not found: missing.png");
        },
      }).files,
      reserveImpl: (async () => {
        reservedCount++;
        return async () => {};
      }) as typeof import("../convex/v2/billing").reserve,
    });

    await expect(
      missingRefTool.execute(
        { prompt: "edit", outputPath: "out.png", referencePaths: ["missing.png"] },
        { signal: new AbortController().signal, executionId: "img_missing", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("File not found: missing.png");
    expect(reservedCount).toBe(0);

    const settledErr: Array<Record<string, unknown>> = [];
    const errTool = createImageGenerationTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "or_leak_secret_xyz",
      referer: "https://disposabl.dev",
      isHalted: async () => false,
      files: makeFiles().files,
      reserveImpl: (async () => async (usage) => {
        settledErr.push(usage as unknown as Record<string, unknown>);
      }) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async () =>
        new Response("invalid key or_leak_secret_xyz", { status: 401 })) as typeof fetch,
    });

    await expect(
      errTool.execute(
        { prompt: "icon", outputPath: "icon.png" },
        { signal: new AbortController().signal, executionId: "img_401", sessionId: "thread_1" },
      ),
    ).rejects.toThrow("OpenRouter image generation failed (401): invalid key [REDACTED]");
    expect(String(settledErr[0]?.error)).not.toContain("or_leak_secret_xyz");

    const redirectTool = createImageGenerationTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "or_key",
      referer: "https://disposabl.dev",
      isHalted: async () => false,
      files: makeFiles().files,
      reserveImpl: (async () => async () => {}) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async () =>
        new Response(null, { status: 302, headers: { Location: "https://evil.example" } })) as typeof fetch,
    });

    await expect(
      redirectTool.execute(
        { prompt: "icon", outputPath: "icon.png" },
        { signal: new AbortController().signal, executionId: "img_302", sessionId: "thread_1" },
      ),
    ).rejects.toThrow(/rejected redirect/i);

    const badBytesTool = createImageGenerationTool({
      ctx: fakeCtx,
      userId: "user_1",
      threadId: "thread_1",
      runId: "run_1",
      apiKey: "or_key",
      referer: "https://disposabl.dev",
      isHalted: async () => false,
      files: makeFiles().files,
      reserveImpl: (async () => async () => {}) as typeof import("../convex/v2/billing").reserve,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ data: [{ b64_json: Buffer.from("not-an-image").toString("base64") }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    });

    await expect(
      badBytesTool.execute(
        { prompt: "icon", outputPath: "icon.png" },
        { signal: new AbortController().signal, executionId: "img_bad", sessionId: "thread_1" },
      ),
    ).rejects.toThrow(/unrecognized image bytes/i);
  });
});
