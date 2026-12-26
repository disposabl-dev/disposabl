import { describe, expect, test } from "bun:test";
import type { ActionCtx } from "../convex/_generated/server";
import { createImageGenerationTool, IMAGE_GEN_ESTIMATED_COST_NANOS, IMAGE_GEN_MODEL_ID, normalizeImageGenOptions, resolveOutputFormat, type ImageGenToolOptions } from "../convex/v2/agent/imageGen";
import type { SandboxFileBridge } from "../convex/v2/agent/sandbox";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const okJson = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const meta = (executionId: string) => ({ signal: new AbortController().signal, executionId, sessionId: "thread_1" });

function makeFixture(opts?: { files?: Partial<SandboxFileBridge>; fetchImpl?: typeof fetch; apiKey?: string }) {
  const state = { prepared: 0, readPaths: [] as string[], written: [] as Array<{ path: string; bytes: Uint8Array; opts?: { skipCreditCheck?: boolean } }>, reserved: [] as Array<Record<string, unknown>>, settled: [] as Array<Record<string, unknown>> };
  const files: SandboxFileBridge = {
    prepare: opts?.files?.prepare ?? (async () => { state.prepared++; }),
    readImage: opts?.files?.readImage ?? (async (path) => { state.readPaths.push(path); return { resolvedPath: `/home/cubicle/${path}`, mimeType: "image/png", bytes: PNG }; }),
    writeFile: opts?.files?.writeFile ?? (async (path, bytes, _s, wOpts) => { state.written.push({ path, bytes, opts: wOpts }); return { resolvedPath: `/home/cubicle/${path}` }; }),
  };
  const tool = createImageGenerationTool({
    ctx: {} as ActionCtx, userId: "user_1", threadId: "thread_1", runId: "run_1", appId: "app_1",
    apiKey: opts?.apiKey ?? "or_live_secret", referer: "https://disposabl.dev", isHalted: async () => false, files,
    reserveImpl: (async (_ctx, args) => { state.reserved.push(args as unknown as Record<string, unknown>); return async (u) => { state.settled.push(u as unknown as Record<string, unknown>); }; }) as ImageGenToolOptions["reserveImpl"],
    fetchImpl: opts?.fetchImpl,
  });
  return { tool, state };
}

describe("v2 ZDR image generation tool", () => {
  test("validates options, infers output format, and enforces transparent alpha compatibility", () => {
    expect([resolveOutputFormat("icon.png"), resolveOutputFormat("hero.JPEG"), resolveOutputFormat("s.webp"), resolveOutputFormat("icon", "webp")]).toEqual(["png", "jpeg", "webp", "webp"]);
    expect(normalizeImageGenOptions({ prompt: "  minimal sunrise icon  ", outputPath: "apps/app/public/app-icon.png", background: "opaque" })).toEqual({
      prompt: "minimal sunrise icon", outputPath: "apps/app/public/app-icon.png", aspectRatio: "1:1", resolution: "1K", background: "opaque", outputFormat: "png", referencePaths: [],
    });
    expect(() => normalizeImageGenOptions({ prompt: "   ", outputPath: "a.png" })).toThrow(/empty/i);
    for (const bad of ["", "dir/", ".", "..", "~", "~/", "/", "foo/.", "foo/.."]) expect(() => normalizeImageGenOptions({ prompt: "logo", outputPath: bad })).toThrow(/outputPath/i);
    expect(() => normalizeImageGenOptions({ prompt: "sticker", outputPath: "sticker.jpg", background: "transparent" })).toThrow(/Transparent background requires png or webp/i);
    expect(() => normalizeImageGenOptions({ prompt: "logo", outputPath: "a.png", referencePaths: ["1", "2", "3", "4", "5"] })).toThrow(/At most 4/i);
  });

  test("calls OpenRouter /api/v1/images via AI SDK generateImage with ZDR + b64_json, settles exact cost, writes file, and returns metadata only", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fx = makeFixture({
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), init });
        return okJson({ created: 1766700000, data: [{ b64_json: Buffer.from(WEBP).toString("base64"), media_type: "image/webp" }], usage: { prompt_tokens: 42, completion_tokens: 1120, total_tokens: 1162, cost: 0.0342 } });
      }) as typeof fetch,
    });

    const result = await fx.tool.execute({ prompt: "Coral wave icon", outputPath: "workspace/app/apps/app/public/app-icon.webp", aspectRatio: "1:1", resolution: "1K", background: "opaque", referencePaths: ["drafts/sketch.png"] }, meta("img_1"));
    expect(fx.state.prepared).toBe(1);
    expect(fx.state.readPaths).toEqual(["drafts/sketch.png"]);
    expect(calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/images", init: { method: "POST", redirect: "manual" } });
    const headers = new Headers(calls[0].init?.headers);
    expect([headers.get("authorization"), headers.get("http-referer"), headers.get("x-title")]).toEqual(["Bearer or_live_secret", "https://disposabl.dev", "Disposabl"]);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      model: IMAGE_GEN_MODEL_ID, prompt: "Coral wave icon", n: 1, aspect_ratio: "1:1", resolution: "1K", background: "opaque", output_format: "webp", response_format: "b64_json",
      provider: { zdr: true, data_collection: "deny" }, user: "user_1",
      input_references: [{ type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}` } }],
    });
    expect(fx.state.reserved[0]).toMatchObject({ model: IMAGE_GEN_MODEL_ID, idempotencyKey: "v2:img:thread_1:run_1:img_1", allowDeferredDebit: true });
    expect(fx.state.settled[0]).toMatchObject({ costNanos: 34_200_000, promptTokens: 42, completionTokens: 1120 });
    expect(fx.state.written).toEqual([{ path: "workspace/app/apps/app/public/app-icon.webp", bytes: WEBP, opts: { skipCreditCheck: true } }]);
    expect(result).toMatchObject({ path: "/home/cubicle/workspace/app/apps/app/public/app-icon.webp", mimeType: "image/webp", bytes: WEBP.byteLength, aspectRatio: "1:1", resolution: "1K", model: IMAGE_GEN_MODEL_ID, zdr: true });
    expect(JSON.stringify(result)).not.toContain(Buffer.from(WEBP).toString("base64"));
  });

  test("fails fast before billing on prepare/reference errors, settles fallback before write errors, redacts 401s, and rejects redirects and invalid bytes", async () => {
    const prepFail = makeFixture({ files: { prepare: async () => { throw new Error("Sandbox unavailable"); } } });
    await expect(prepFail.tool.execute({ prompt: "icon", outputPath: "icon.png" }, meta("prep"))).rejects.toThrow("Sandbox unavailable");
    expect(prepFail.state.reserved).toHaveLength(0);

    const refFail = makeFixture({ files: { readImage: async () => { throw new Error("File not found: missing.png"); } } });
    await expect(refFail.tool.execute({ prompt: "edit", outputPath: "out.png", referencePaths: ["missing.png"] }, meta("ref"))).rejects.toThrow("File not found: missing.png");
    expect(refFail.state.reserved).toHaveLength(0);

    const writeFail = makeFixture({
      files: { writeFile: async () => { throw new Error("Sandbox disk full"); } },
      fetchImpl: (async () => okJson({ data: [{ b64_json: Buffer.from(PNG).toString("base64") }] })) as typeof fetch,
    });
    await expect(writeFail.tool.execute({ prompt: "icon", outputPath: "icon.png" }, meta("write"))).rejects.toThrow("Sandbox disk full");
    expect(writeFail.state.settled[0]?.costNanos).toBe(IMAGE_GEN_ESTIMATED_COST_NANOS);
    expect(writeFail.state.settled[0]?.error).toBeUndefined();

    const err401 = makeFixture({ apiKey: "or_leak_secret_xyz", fetchImpl: (async () => new Response("invalid key or_leak_secret_xyz", { status: 401 })) as typeof fetch });
    await expect(err401.tool.execute({ prompt: "icon", outputPath: "icon.png" }, meta("401"))).rejects.toThrow("OpenRouter image generation failed (401): invalid key [REDACTED]");
    expect(String(err401.state.settled[0]?.error)).not.toContain("or_leak_secret_xyz");

    const redir = makeFixture({ fetchImpl: (async () => new Response(null, { status: 302, headers: { Location: "https://evil.example" } })) as typeof fetch });
    await expect(redir.tool.execute({ prompt: "icon", outputPath: "icon.png" }, meta("302"))).rejects.toThrow(/rejected redirect/i);

    const badBytes = makeFixture({ fetchImpl: (async () => okJson({ data: [{ b64_json: Buffer.from("not-an-image").toString("base64") }] })) as typeof fetch });
    await expect(badBytes.tool.execute({ prompt: "icon", outputPath: "icon.png" }, meta("bad"))).rejects.toThrow(/unrecognized image bytes/i);
  });
});
