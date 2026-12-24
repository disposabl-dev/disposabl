import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { vi } from "vitest";
import type { ActionCtx } from "../convex/_generated/server";
import type { Id } from "../convex/_generated/dataModel";
import { CubicleClient, type CubicleBox } from "../convex/agent/cubicleClient";
import { boat } from "../convex/v2/lib/boat";
import { createShell } from "../convex/v2/lib/sandbox";
import { MODEL_ID } from "../convex/v2/lib/openRouter";
import { webSearch } from "../convex/v2/tools/webSearch";
import { getFunctionName } from "convex/server";

const userId = "test-user" as Id<"users">;
const originalFetch = globalThis.fetch;
const getBalance = async () => ({ enabled: true, allowed: true, balance: 10 });
const result = { stdout: "OK", stderr: "", exitCode: 0, timedOut: false };
describe("v2 tools", () => {
  const vars = [
    "PARALLEL_API_KEY",
    "OPENROUTER_API_KEY",
    "DISPOSABL_SANDBOX_PROVIDER",
    "CUBICLE_API_KEY",
    "PEACH_API_KEY",
  ];
  const saved = vars.map((name) => process.env[name]);
  beforeEach(() => {
    process.env.PARALLEL_API_KEY = "test-parallel";
    process.env.OPENROUTER_API_KEY = "test-openrouter";
    process.env.CUBICLE_API_KEY = "test-cubicle";
    delete process.env.PEACH_API_KEY;
    globalThis.fetch = vi.fn(async () => {
      throw Error("Unexpected outbound request");
    });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vars.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
    vi.restoreAllMocks();
  });
  for (const model of [MODEL_ID, "openai/test"]) {
    test(model + " chooses native search when supported and direct Parallel otherwise", async () => {
      const native = model === "openai/test";
      const ctx = {
        runQuery: async () => 0,
        runAction: getBalance,
        runMutation: async () => ({ allowed: true, requestId: "req", warnings: [], notices: [] }),
      } as unknown as ActionCtx;
      const requests: string[] = [];
      globalThis.fetch = vi.fn(async (url, init) => {
        requests.push(String(url));
        if (native) {
          expect(JSON.parse(String(init?.body)).plugins[0].engine).toBe("native");
          return Response.json({
            choices: [{ message: { content: "answer" } }],
            usage: { cost: 0.004 },
          });
        }
        expect(new Headers(init?.headers).get("x-api-key")).toBe("test-parallel");
        return Response.json({
          results: [{ title: "Source", url: "https://example.com", excerpts: ["answer"] }],
        });
      });
      const search = await webSearch(
        { query: "find docs" },
        { ctx, userId, threadId: "thread", modelId: model },
      );
      expect(requests).toEqual([
        native ? "https://openrouter.ai/api/v1/chat/completions" : "https://api.parallel.ai/v1/search",
      ]);
      expect(search.engine).toBe(native ? "native" : "parallel-direct");
      expect(search.answer).toContain("answer");
    });
  }
  for (const provider of ["boat", "cubicle"] as const) {
    test(provider + " resumes once on first bash, reuses login, and redacts credentials", async () => {
      process.env.DISPOSABL_SANDBOX_PROVIDER = provider;
      const token = "test-github-token";
      const login = vi.fn(async () => ({ GH_TOKEN: token }));
      const ctx = {
        runAction: getBalance,
        runQuery: async (ref) => {
          try {
            const name = getFunctionName(ref);
            if (name.endsWith(":lease")) return null;
            if (name.endsWith(":outstanding")) return 0;
          } catch {}
          return { sandboxId: "box", state: "archived" };
        },
        runMutation: async () => null,
      } as ActionCtx;
      const box = { id: "box", state: "paused", labels: { owner: userId } } as CubicleBox;
      const client = CubicleClient.prototype;
      const cubicleGet = spyOn(client, "getBox").mockResolvedValue(box);
      const start = spyOn(client, "startBox").mockResolvedValue({ ...box, state: "running" });
      const resume = spyOn(boat, "resume").mockResolvedValue({
        sandboxId: "box",
        state: "ready",
      } as never);
      const output = { ...result, stdout: token, stderr: Buffer.from(token).toString("base64") };
      spyOn(boat, "exec").mockResolvedValue(output as never);
      spyOn(client, "execCommand").mockResolvedValue(output as never);
      const shell = createShell({ ctx, userId, login, isHalted: async () => false });
      expect(login).not.toHaveBeenCalled();
      expect(cubicleGet).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
      for (let i = 0; i < 2; i++) {
        const out = await shell({ command: "pwd" }, new AbortController().signal);
        expect(out).toMatchObject({ provider, stdout: "[REDACTED]", stderr: "[REDACTED]" });
      }
      expect(login).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(provider === "cubicle" ? 1 : 0);
      expect(resume).toHaveBeenCalledTimes(provider === "boat" ? 1 : 0);
    });
  }
});
