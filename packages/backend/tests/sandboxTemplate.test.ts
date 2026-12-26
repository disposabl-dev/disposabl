import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { internal } from "../convex/_generated/api";
import type { ActionCtx } from "../convex/_generated/server";
import {
  buildTemplateSyncCommand,
  cleanupCubicleTemplate,
  refreshCubicleTemplate,
  TEMPLATE_PEACH_KEY_FILE,
  TEMPLATE_SCRUB_CMD,
  waitForBoatTemplateReady,
} from "../convex/v2/agent/sandbox";
import { TOOLCHAIN_SYNC_KEY_FILE, TOOLCHAIN_SYNC_PATH } from "../convex/v2/agent/toolchainSync";

function assertValidBash(script: string) {
  const res = Bun.spawnSync(["bash", "-n"], {
    stdin: Buffer.from(script, "utf8"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(`Invalid bash syntax:\n${res.stderr.toString()}`);
  }
}

describe("sandbox template refresh", () => {
  test("TEMPLATE_PEACH_KEY_FILE uses /tmp so Boat /files API allows writing it", () => {
    expect(TEMPLATE_PEACH_KEY_FILE.startsWith("/tmp/")).toBe(true);
    expect(TEMPLATE_PEACH_KEY_FILE.startsWith("/dev/shm/")).toBe(false);
    expect(TEMPLATE_SCRUB_CMD).toContain(TEMPLATE_PEACH_KEY_FILE);
    expect(TEMPLATE_SCRUB_CMD).toContain(TOOLCHAIN_SYNC_KEY_FILE);
  });

  test("buildTemplateSyncCommand produces valid bash and cleans up staged key before setup and on EXIT", () => {
    for (const user of ["user", "cubicle"] as const) {
      for (const needsFullSetup of [false, true]) {
        const withKey = buildTemplateSyncCommand({ user, needsFullSetup, setupSha: "deadbeef12345678", hasPeachKey: true });
        assertValidBash(withKey);

        const trapIdx = withKey.indexOf("trap cleanup EXIT");
        const chmodIdx = withKey.indexOf(`chmod 0600 '${TEMPLATE_PEACH_KEY_FILE}'`);
        const moveIdx = withKey.indexOf(`rm -f "$1"' _ '${TEMPLATE_PEACH_KEY_FILE}' '${TOOLCHAIN_SYNC_KEY_FILE}'`);
        const syncIdx = withKey.indexOf(`sudo '${TOOLCHAIN_SYNC_PATH}' --force --no-restart`);

        expect(trapIdx).toBeGreaterThan(-1);
        expect(chmodIdx).toBeGreaterThan(trapIdx);
        expect(moveIdx).toBeGreaterThan(chmodIdx);
        expect(syncIdx).toBeGreaterThan(moveIdx);

        if (needsFullSetup) {
          const setupIdx = withKey.indexOf("bash /tmp/setup-disposabl-sandbox.sh");
          expect(setupIdx).toBeGreaterThan(moveIdx);
        }

        const withoutKey = buildTemplateSyncCommand({ user, needsFullSetup, setupSha: "deadbeef12345678", hasPeachKey: false });
        assertValidBash(withoutKey);
        expect(withoutKey).toContain("trap cleanup EXIT");
        expect(withoutKey).not.toContain(`chmod 0600 '${TEMPLATE_PEACH_KEY_FILE}'`);
      }
    }
  });

  test("waitForBoatTemplateReady returns immediately when already ready", async () => {
    let polls = 0;
    const row = await waitForBoatTemplateReady(
      { state: "ready" },
      async () => {
        polls++;
        return { state: "ready" };
      },
      { sleepFn: async () => {} },
    );
    expect(row.state).toBe("ready");
    expect(polls).toBe(0);
  });

  test("waitForBoatTemplateReady polls with capped exponential backoff until ready", async () => {
    const states = ["provisioning", "provisioning", "provisioned", "provisioned", "ready"];
    const delays: number[] = [];
    let idx = 0;

    const row = await waitForBoatTemplateReady(
      { state: "creating" },
      async () => ({ state: states[idx++]! }),
      {
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(row.state).toBe("ready");
    expect(delays).toEqual([250, 500, 1_000, 2_000, 2_000]);
  });

  test("waitForBoatTemplateReady throws on broken state, missing row, or timeout", async () => {
    await expect(
      waitForBoatTemplateReady(
        { state: "creating" },
        async () => ({ state: "cancelled", lastError: "no capacity" }),
        { sleepFn: async () => {} },
      ),
    ).rejects.toThrow(/entered cancelled: no capacity/);

    await expect(
      waitForBoatTemplateReady(
        { state: "creating" },
        async () => null,
        { sleepFn: async () => {} },
      ),
    ).rejects.toThrow(/disappeared/);

    await expect(
      waitForBoatTemplateReady(
        { state: "provisioning" },
        async () => ({ state: "provisioning" }),
        { timeoutMs: -1, sleepFn: async () => {} },
      ),
    ).rejects.toThrow(/Timed out/);
  });

  test("refreshBoatTemplate never calls boat.refresh during readiness polling", () => {
    const source = readFileSync(resolve(import.meta.dir, "../convex/v2/agent/sandbox.ts"), "utf8");
    const start = source.indexOf("export const refreshBoatTemplate = internalAction(");
    const end = source.indexOf("export const cleanupCubicleTemplate = internalAction(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const body = source.slice(start, end);
    expect(body).toContain("waitForBoatTemplateReady");
    expect(body).toContain("components.boat.sandboxes.get");
    expect(body).not.toContain("boat.refresh(");
    expect(body).not.toContain("/dev/shm/");
  });
});

type ActionHandler<Args, Res> = { _handler: (ctx: ActionCtx, args: Args) => Promise<Res> };

const runCleanupCubicleTemplate = (
  cleanupCubicleTemplate as unknown as ActionHandler<{ boxId: string; deleteBox: boolean; attempt?: number }, void>
)._handler;

const runRefreshCubicleTemplate = (
  refreshCubicleTemplate as unknown as ActionHandler<{ force?: boolean }, unknown>
)._handler;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeCubicleBox(overrides: Partial<{ id: string; state: string; labels: Record<string, string>; memorySaved: boolean }> = {}) {
  return {
    id: overrides.id ?? "box-tmpl-1",
    name: "disposabl-template-disposabl-environment",
    org: { id: "org-1", name: "disposabl" },
    size: "default",
    baseImage: "ubuntu-ci",
    isDesktop: false,
    environment: null,
    labels: overrides.labels ?? {
      app: "disposabl",
      role: "template",
      template: "disposabl-environment",
      setup_sha: "oldsha",
    },
    state: overrides.state ?? "paused",
    memorySaved: overrides.memorySaved ?? true,
    failure: null,
    pauseOnIdleSeconds: 1800,
    lastActivityAt: null,
    pauseAt: null,
    expiresAt: null,
    sourceSnapshotId: null,
    ssh: { user: "cubicle", host: null, command: null, hostname: null, hostKey: null },
    createdAt: "2026-12-25T00:00:00Z",
  };
}

function createMockActionCtx() {
  const scheduled: Array<{ delayMs: number; fn: unknown; args: unknown }> = [];
  const mutations: Array<{ fn: unknown; args: unknown }> = [];
  let nextJob = 1;
  const ctx = {
    scheduler: {
      runAfter: async (delayMs: number, fn: unknown, args: unknown) => {
        scheduled.push({ delayMs, fn, args });
        return `job-${nextJob++}`;
      },
    },
    runMutation: async (fn: unknown, args: unknown) => {
      mutations.push({ fn, args });
      return null;
    },
  } as unknown as ActionCtx;
  return { ctx, scheduled, mutations };
}

describe("Cubicle template cleanup & refresh scrub safety", () => {
  const ENV_KEYS = ["CUBICLE_API_KEY", "CUBICLE_API_URL", "CUBICLE_ORG", "PEACH_API_KEY"] as const;
  let savedEnv: Record<string, string | undefined>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    originalFetch = globalThis.fetch;
    process.env.CUBICLE_API_KEY = "cbk_test";
    process.env.CUBICLE_API_URL = "https://api.cubicle.test";
    delete process.env.CUBICLE_ORG;
    process.env.PEACH_API_KEY = "pk_test_secret";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  function installRefreshMockFetch(opts: {
    scrubOutcome: "ok" | "fail" | "timeout";
    syncOutcome?: "ok" | "fail";
    throwOnKeyWrite?: boolean;
  }) {
    const pauseCalls: Array<{ includeMemory?: boolean; wait?: boolean }> = [];
    const writtenPaths: string[] = [];
    let scrubCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.includes("raw.githubusercontent.com")) {
        return new Response("#!/usr/bin/env bash\necho setup\n", { status: 200 });
      }
      if (method === "GET" && url === "https://api.cubicle.test/v1/boxes/disposabl-template-disposabl-environment") {
        return jsonResponse(makeCubicleBox({ state: "paused" }));
      }
      if (method === "POST" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1/start") {
        return jsonResponse(makeCubicleBox({ state: "running" }));
      }
      if (method === "GET" && url.startsWith("https://api.cubicle.test/v1/snapshots")) {
        return jsonResponse({ items: [] });
      }
      if (method === "PUT" && url.startsWith("https://api.cubicle.test/v1/boxes/box-tmpl-1/files")) {
        const filePath = new URL(url).searchParams.get("path") ?? "";
        writtenPaths.push(filePath);
        if (opts.throwOnKeyWrite && filePath === TEMPLATE_PEACH_KEY_FILE) {
          return jsonResponse({ error: { code: "bad_request", message: "disk write error" } }, 400);
        }
        return new Response(null, { status: 204 });
      }
      if (method === "POST" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1/commands") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { argv?: string[] };
        const script = body.argv?.[2] ?? "";
        if (script === TEMPLATE_SCRUB_CMD) {
          scrubCalls++;
          if (opts.scrubOutcome === "ok") {
            return jsonResponse({ id: "cmd-scrub", state: "complete", exitCode: 0, failure: null, outputTruncated: false, stdout: "", stderr: "" });
          }
          if (opts.scrubOutcome === "timeout") {
            return jsonResponse({ id: "cmd-scrub", state: "timeout", exitCode: null, failure: "timed out", outputTruncated: false, stdout: "", stderr: "" });
          }
          return jsonResponse({ id: "cmd-scrub", state: "complete", exitCode: 1, failure: null, outputTruncated: false, stdout: "", stderr: "scrub failed" });
        }
        if (script.includes("SETUP_SHA=")) {
          return jsonResponse({
            id: "cmd-probe",
            state: "complete",
            exitCode: 0,
            failure: null,
            outputTruncated: false,
            stdout: "ONE=1.0.0\nPEACH=peach v1.0.0 runtime v1.0.0\nPW=/home/cubicle/.peach/playwright-core/package.json\nSYNC=ok\nSETUP_SHA=oldsha\n",
            stderr: "",
          });
        }
        const ok = (opts.syncOutcome ?? "fail") === "ok";
        return jsonResponse({
          id: "cmd-sync",
          state: "complete",
          exitCode: ok ? 0 : 1,
          failure: null,
          outputTruncated: false,
          stdout: "",
          stderr: ok ? "" : "sync failed",
        });
      }
      if (method === "POST" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1/pause") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { includeMemory?: boolean; wait?: boolean };
        pauseCalls.push(body);
        return jsonResponse(makeCubicleBox({ state: "paused", memorySaved: Boolean(body.includeMemory) }));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    return { pauseCalls, writtenPaths, getScrubCalls: () => scrubCalls };
  }

  test("cleanupCubicleTemplate retries without calling pauseBox when scrub exits non-zero", async () => {
    const pauseCalls: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1") {
        return jsonResponse(makeCubicleBox({ state: "running" }));
      }
      if (method === "POST" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1/commands") {
        return jsonResponse({ id: "cmd-scrub", state: "complete", exitCode: 1, failure: null, outputTruncated: false, stdout: "", stderr: "rm failed" });
      }
      if (method === "POST" && url.endsWith("/pause")) {
        pauseCalls.push(url);
        return jsonResponse(makeCubicleBox({ state: "paused" }));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const { ctx, scheduled } = createMockActionCtx();
    await runCleanupCubicleTemplate(ctx, { boxId: "box-tmpl-1", deleteBox: false });

    expect(pauseCalls).toHaveLength(0);
    expect(scheduled).toEqual([
      {
        delayMs: 30_000,
        fn: internal.v2.agent.sandbox.cleanupCubicleTemplate,
        args: { boxId: "box-tmpl-1", deleteBox: false, attempt: 1 },
      },
    ]);
  });

  test("cleanupCubicleTemplate retries without calling pauseBox when scrub times out", async () => {
    const pauseCalls: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1") {
        return jsonResponse(makeCubicleBox({ state: "running" }));
      }
      if (method === "POST" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1/commands") {
        return jsonResponse({ id: "cmd-scrub", state: "timeout", exitCode: null, failure: "timed out", outputTruncated: false, stdout: "", stderr: "" });
      }
      if (method === "POST" && url.endsWith("/pause")) {
        pauseCalls.push(url);
        return jsonResponse(makeCubicleBox({ state: "paused" }));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const { ctx, scheduled } = createMockActionCtx();
    await runCleanupCubicleTemplate(ctx, { boxId: "box-tmpl-1", deleteBox: false, attempt: 2 });

    expect(pauseCalls).toHaveLength(0);
    expect(scheduled).toEqual([
      {
        delayMs: 90_000,
        fn: internal.v2.agent.sandbox.cleanupCubicleTemplate,
        args: { boxId: "box-tmpl-1", deleteBox: false, attempt: 3 },
      },
    ]);
  });

  test("cleanupCubicleTemplate pauses with includeMemory: false after successful scrub", async () => {
    const pauseBodies: Array<{ includeMemory?: boolean; wait?: boolean }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1") {
        return jsonResponse(makeCubicleBox({ state: "running" }));
      }
      if (method === "POST" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1/commands") {
        return jsonResponse({ id: "cmd-scrub", state: "complete", exitCode: 0, failure: null, outputTruncated: false, stdout: "", stderr: "" });
      }
      if (method === "POST" && url === "https://api.cubicle.test/v1/boxes/box-tmpl-1/pause") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { includeMemory?: boolean; wait?: boolean };
        pauseBodies.push(body);
        return jsonResponse(makeCubicleBox({ state: "paused", memorySaved: false }));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const { ctx, scheduled } = createMockActionCtx();
    await runCleanupCubicleTemplate(ctx, { boxId: "box-tmpl-1", deleteBox: false });

    expect(pauseBodies).toEqual([{ includeMemory: false, wait: true }]);
    expect(scheduled).toHaveLength(0);
  });

  test("refreshCubicleTemplate schedules cleanup without calling pauseBox when scrub fails after key staging", async () => {
    const mock = installRefreshMockFetch({ scrubOutcome: "fail", syncOutcome: "fail" });
    const { ctx, scheduled } = createMockActionCtx();

    await expect(runRefreshCubicleTemplate(ctx, {})).rejects.toThrow(/Cubicle template command failed/);

    expect(mock.writtenPaths).toContain(TEMPLATE_PEACH_KEY_FILE);
    expect(mock.getScrubCalls()).toBe(1);
    expect(mock.pauseCalls).toHaveLength(0);
    expect(scheduled.filter((s) => s.delayMs === 30_000)).toEqual([
      {
        delayMs: 30_000,
        fn: internal.v2.agent.sandbox.cleanupCubicleTemplate,
        args: { boxId: "box-tmpl-1", deleteBox: false },
      },
    ]);
  });

  test("refreshCubicleTemplate schedules cleanup without calling pauseBox when scrub times out after key staging", async () => {
    const mock = installRefreshMockFetch({ scrubOutcome: "timeout", syncOutcome: "fail" });
    const { ctx, scheduled } = createMockActionCtx();

    await expect(runRefreshCubicleTemplate(ctx, {})).rejects.toThrow(/Cubicle template command failed/);

    expect(mock.writtenPaths).toContain(TEMPLATE_PEACH_KEY_FILE);
    expect(mock.getScrubCalls()).toBe(1);
    expect(mock.pauseCalls).toHaveLength(0);
    expect(scheduled.filter((s) => s.delayMs === 30_000)).toEqual([
      {
        delayMs: 30_000,
        fn: internal.v2.agent.sandbox.cleanupCubicleTemplate,
        args: { boxId: "box-tmpl-1", deleteBox: false },
      },
    ]);
  });

  test("refreshCubicleTemplate schedules cleanup without calling pauseBox when key writeFile throws and scrub fails", async () => {
    const mock = installRefreshMockFetch({ scrubOutcome: "fail", throwOnKeyWrite: true });
    const { ctx, scheduled } = createMockActionCtx();

    await expect(runRefreshCubicleTemplate(ctx, {})).rejects.toThrow(/disk write error/);

    expect(mock.writtenPaths).toContain(TEMPLATE_PEACH_KEY_FILE);
    expect(mock.getScrubCalls()).toBe(1);
    expect(mock.pauseCalls).toHaveLength(0);
    expect(scheduled.filter((s) => s.delayMs === 30_000)).toEqual([
      {
        delayMs: 30_000,
        fn: internal.v2.agent.sandbox.cleanupCubicleTemplate,
        args: { boxId: "box-tmpl-1", deleteBox: false },
      },
    ]);
  });

  test("refreshCubicleTemplate permits pauseBox (includeMemory: false) after successful scrub following key staging failure", async () => {
    const mock = installRefreshMockFetch({ scrubOutcome: "ok", syncOutcome: "fail" });
    const { ctx, scheduled } = createMockActionCtx();

    await expect(runRefreshCubicleTemplate(ctx, {})).rejects.toThrow(/Cubicle template command failed/);

    expect(mock.writtenPaths).toContain(TEMPLATE_PEACH_KEY_FILE);
    expect(mock.getScrubCalls()).toBe(1);
    expect(mock.pauseCalls).toEqual([{ includeMemory: false, wait: true }]);
    expect(scheduled.filter((s) => s.delayMs === 30_000)).toHaveLength(0);
  });
});
