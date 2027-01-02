import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { actionGeneric, defineSchema, queryGeneric } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { CubicleBox, CubiclePreview } from "../convex/agent/cubicleClient";
import {
  buildCanvasServiceHelperScript,
  buildCanvasStartCheckScript,
  buildCanvasStudioRefreshPreamble,
  CUBICLE_PEACH_KEY_FILE,
  startCanvasSandbox,
  statusCanvasSandbox,
  type StartCanvasSandboxDeps,
} from "../convex/agent/sandboxCore";
import { OUT_OF_CREDITS_MESSAGE } from "../convex/billing";
import { encodeUtf8Base64 } from "../convex/lib/core";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const USER_ID = "user_fast_connect_1" as Id<"users">;

function makeBox(overrides: Partial<CubicleBox> = {}): CubicleBox {
  return {
    id: overrides.id ?? "box-1",
    name: overrides.name ?? "disposabl-u1",
    org: { id: "org-1", name: "disposabl" },
    size: "default",
    baseImage: "ubuntu-ci",
    isDesktop: false,
    environment: null,
    labels: overrides.labels ?? { app: "disposabl", owner: USER_ID, session: "sid-existing" },
    state: overrides.state ?? "running",
    memorySaved: overrides.memorySaved ?? true,
    failure: overrides.failure ?? null,
    pauseOnIdleSeconds:
      overrides.pauseOnIdleSeconds !== undefined ? overrides.pauseOnIdleSeconds : 600,
    lastActivityAt: null,
    pauseAt: null,
    expiresAt: null,
    sourceSnapshotId: null,
    ssh: { user: "cubicle", host: null, command: null, hostname: null, hostKey: null },
    createdAt: "2026-12-30T00:00:00Z",
  };
}

function makeFakeActionCtx(opts?: {
  activeAgent?: boolean;
  boatRow?: { sandboxId: string; state: string } | null;
  onRunAction?: (fnName: string, args: Record<string, unknown>) => Promise<unknown>;
}) {
  const scheduled: Array<{ delayMs: number; args: unknown }> = [];
  const ctx = {
    runQuery: async (_ref: unknown, args: Record<string, unknown>) => {
      if ("userId" in args) return { isActive: Boolean(opts?.activeAgent) };
      if ("ownerId" in args && "key" in args) return opts?.boatRow ?? null;
      return null;
    },
    runAction: async (fnRef: unknown, args: Record<string, unknown>) => {
      const name = String(
        (fnRef as { [key: symbol]: unknown })?.[Symbol.for("functionName")] ?? "",
      );
      if (opts?.onRunAction) return opts.onRunAction(name, args);
      return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
    },
    scheduler: {
      runAfter: async (delayMs: number, _fn: unknown, args: unknown) => {
        scheduled.push({ delayMs, args });
      },
    },
  } as never;
  return { ctx, scheduled };
}

function makeCubicleCanvasClient(
  overrides: Partial<NonNullable<StartCanvasSandboxDeps["cubicleClient"]>> = {},
) {
  const calls: string[] = [];
  const execCommands: string[] = [];
  const writtenFiles: Array<{ path: string; content: string }> = [];
  const updatePatches: Array<Record<string, unknown>> = [];
  const previewUrl = "https://7670-box-1.cubiclebox.sh";
  const browserUrl = "https://7670-box-1.cubiclebox.sh/?token=tok-123";
  const cachedPreview = JSON.stringify({
    port: 7670,
    url: previewUrl,
    browserUrl,
    token: "tok-123",
  });
  const client: NonNullable<StartCanvasSandboxDeps["cubicleClient"]> = {
    getBox: async () => {
      calls.push("getBox");
      return null;
    },
    deleteBox: async (id) => {
      calls.push(`deleteBox:${id}`);
    },
    startBox: async (id) => {
      calls.push(`startBox:${id}`);
      return makeBox({ id, state: "running" });
    },
    pauseBox: async (id) => {
      calls.push(`pauseBox:${id}`);
      return makeBox({ id, state: "paused" });
    },
    waitForBoxState: async (id) => {
      calls.push(`waitForBoxState:${id}`);
      return makeBox({ id, state: "running" });
    },
    updateBox: async (id, patch) => {
      calls.push(`updateBox:${id}`);
      updatePatches.push(patch as Record<string, unknown>);
      return makeBox({
        id,
        state: "running",
        labels: {
          app: "disposabl",
          owner: USER_ID,
          session: "sid-existing",
          ...(patch.labels as Record<string, string>),
        },
        pauseOnIdleSeconds: patch.pauseOnIdleSeconds ?? 600,
      });
    },
    writeFile: async (id, path, content) => {
      calls.push(`writeFile:${id}:${path}`);
      writtenFiles.push({ path, content });
    },
    readFile: async (id, path) => {
      calls.push(`readFile:${id}:${path}`);
      return cachedPreview;
    },
    execCommand: async (id, opts) => {
      calls.push(`execCommand:${id}`);
      execCommands.push(opts.argv[2] ?? opts.argv.join(" "));
      return {
        id: "cmd-1",
        exitCode: 0,
        timedOut: false,
        stdout: "",
        stderr: "",
        outputTruncated: false,
        state: "complete",
        failure: null,
      };
    },
    listPreviews: async (id): Promise<CubiclePreview[]> => {
      calls.push(`listPreviews:${id}`);
      return [{ port: 7670, url: previewUrl, createdAt: "2026-12-30T00:00:00Z", expiresAt: null }];
    },
    createPreview: async (id) => {
      calls.push(`createPreview:${id}`);
      return {
        port: 7670,
        url: previewUrl,
        browserUrl,
        token: "tok-new",
        createdAt: "2026-12-30T00:00:00Z",
        expiresAt: null,
      };
    },
    ...overrides,
  };
  return { client, calls, execCommands, writtenFiles, updatePatches, previewUrl, browserUrl };
}

describe("Canvas daemon auto-upgrade capabilities & check script invariants", () => {
  test("helper script and studio refresh preamble require canvasAuth, frameless, and peachState capabilities and pass bash -n", () => {
    const helper = buildCanvasServiceHelperScript();
    const preamble = buildCanvasStudioRefreshPreamble();

    for (const cap of [
      '"canvasRoute":true',
      '"stream":true',
      '"canvasAuth":true',
      '"frameless":true',
      '"peachState":true',
    ]) {
      expect(helper).toContain(cap);
      expect(preamble).toContain(cap);
    }
    for (const diskMarker of [
      "canvasRoute: true",
      '"canvas-route"',
      '"/api/stream"',
      "canvasAuth: true",
      '"/api/canvas-auth"',
      "frameless: true",
      "peachState: true",
    ]) {
      expect(helper).toContain(diskMarker);
    }

    const variants = [
      buildCanvasStartCheckScript({ provider: "cubicle", peachKey: "pk_test", fastCheckOnly: true }),
      buildCanvasStartCheckScript({
        provider: "cubicle",
        peachKey: "pk_test",
        triggerToolchainSync: true,
      }),
      buildCanvasStartCheckScript({
        provider: "cubicle",
        peachKey: "pk_test",
        triggerToolchainSync: false,
      }),
      buildCanvasStartCheckScript({ provider: "cubicle", peachKey: "", triggerToolchainSync: true }),
      buildCanvasStartCheckScript({
        provider: "boat",
        peachKey: "pk_test",
        triggerToolchainSync: true,
      }),
      buildCanvasStartCheckScript({ provider: "boat", peachKey: "", triggerToolchainSync: false }),
    ];

    for (const script of [helper, preamble, ...variants]) {
      const check = Bun.spawnSync(["bash", "-n"], { stdin: new TextEncoder().encode(script) });
      expect(check.exitCode).toBe(0);
    }

    // Cubicle check scripts must never inline the raw or base64 PEACH_API_KEY in shell arguments.
    const cubicleScript = buildCanvasStartCheckScript({
      provider: "cubicle",
      peachKey: "super-secret-peach-key",
      triggerToolchainSync: true,
    });
    expect(cubicleScript).not.toContain("super-secret-peach-key");
    expect(cubicleScript).not.toContain(encodeUtf8Base64("super-secret-peach-key"));
    expect(cubicleScript).toContain(`trap 'rm -f "${CUBICLE_PEACH_KEY_FILE}"' EXIT`);
    expect(cubicleScript).toContain(`chmod 0600 '${CUBICLE_PEACH_KEY_FILE}'`);
    expect(cubicleScript).toContain(") </dev/null >/dev/null 2>&1 9>&- || true");
  });

  test("health_has_route_cap rejects payloads missing canvasAuth, frameless, or peachState, and runtime_matches_disk uses pure bash fast path", () => {
    const helper = buildCanvasServiceHelperScript();
    const runCapCheck = (payload: Record<string, unknown>) =>
      Bun.spawnSync(["bash", "-c", `${helper}\nhealth_has_route_cap "$1"`, "_", JSON.stringify(payload)])
        .exitCode;

    expect(
      runCapCheck({
        ok: true,
        apiSim: true,
        capabilities: {
          canvasRoute: true,
          stream: true,
          canvasAuth: true,
          frameless: true,
          peachState: true,
        },
      }),
    ).toBe(0);
    expect(
      runCapCheck({
        ok: true,
        apiSim: true,
        capabilities: { canvasRoute: true, stream: true, canvasAuth: true, frameless: true },
      }),
    ).not.toBe(0);
    expect(
      runCapCheck({
        ok: true,
        apiSim: true,
        capabilities: { canvasRoute: true, stream: true, canvasAuth: true, peachState: true },
      }),
    ).not.toBe(0);
    expect(
      runCapCheck({
        ok: true,
        apiSim: true,
        capabilities: { canvasRoute: true, stream: true, frameless: true, peachState: true },
      }),
    ).not.toBe(0);

    // Verify pure-bash activeRuntime matching without needing python3 when compact or spaced JSON matches.
    const dir = mkdtempSync(join(tmpdir(), "dsp-rt-check-"));
    try {
      const daemonJson = join(dir, "daemon.json");
      writeFileSync(daemonJson, JSON.stringify({ activeRuntime: "peach-2027.01.1" }));
      const checkCompact = Bun.spawnSync([
        "bash",
        "-c",
        `disk_rt="$1"; f="$2"; grep -Fq -- "\\"activeRuntime\\":\\"$disk_rt\\"" "$f" || grep -Fq -- "\\"activeRuntime\\": \\"$disk_rt\\"" "$f"`,
        "_",
        "peach-2027.01.1",
        daemonJson,
      ]);
      expect(checkCompact.exitCode).toBe(0);

      writeFileSync(daemonJson, '{ "activeRuntime": "peach-2027.01.1" }');
      const checkSpaced = Bun.spawnSync([
        "bash",
        "-c",
        `disk_rt="$1"; f="$2"; grep -Fq -- "\\"activeRuntime\\":\\"$disk_rt\\"" "$f" || grep -Fq -- "\\"activeRuntime\\": \\"$disk_rt\\"" "$f"`,
        "_",
        "peach-2027.01.1",
        daemonJson,
      ]);
      expect(checkSpaced.exitCode).toBe(0);

      const checkPrefixMismatch = Bun.spawnSync([
        "bash",
        "-c",
        `disk_rt="$1"; f="$2"; grep -Fq -- "\\"activeRuntime\\":\\"$disk_rt\\"" "$f" || grep -Fq -- "\\"activeRuntime\\": \\"$disk_rt\\"" "$f"`,
        "_",
        "peach-2027.01",
        daemonJson,
      ]);
      expect(checkPrefixMismatch.exitCode).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("statusCanvasSandbox direct attach credentials", () => {
  test("returns Cubicle attach creds in parallel with health probe ONLY when ready and all required caps are present", async () => {
    const runningBox = makeBox({ id: "box-ready", state: "running" });
    let execInFlight = false;
    let previewRanConcurrentlyWithExec = false;

    const fullHealth = JSON.stringify({
      ok: true,
      apiSim: true,
      capabilities: {
        canvasRoute: true,
        stream: true,
        canvasAuth: true,
        frameless: true,
        peachState: true,
      },
      clients: 0,
      tunnels: [4321],
      items: [{ id: "ios-17-pro", name: "iPhone 17 Pro", platform: "ios", status: "ready" }],
    });

    const { client, previewUrl, browserUrl } = makeCubicleCanvasClient({
      execCommand: async () => {
        execInFlight = true;
        await new Promise((r) => setTimeout(r, 20));
        execInFlight = false;
        return {
          id: "cmd-health",
          exitCode: 0,
          timedOut: false,
          stdout: fullHealth,
          stderr: "",
          outputTruncated: false,
          state: "complete",
          failure: null,
        };
      },
      readFile: async () => {
        if (execInFlight) previewRanConcurrentlyWithExec = true;
        return JSON.stringify({ port: 7670, url: previewUrl, browserUrl, token: "tok-123" });
      },
    });
    const { ctx } = makeFakeActionCtx({ activeAgent: false });

    const res = await statusCanvasSandbox(ctx, USER_ID, {
      provider: "cubicle",
      cubicleClient: client,
      getCubicle: async () => runningBox,
    });

    expect(previewRanConcurrentlyWithExec).toBe(true);
    expect(res).toEqual({
      running: true,
      canvasReady: true,
      state: "running",
      provider: "cubicle",
      sandboxId: "box-ready",
      activeAgent: false,
      tunnels: [4321],
      slots: [
        {
          id: "ios-17-pro",
          name: "iPhone 17 Pro",
          platform: "ios",
          status: "ready",
          appLabel: null,
          posture: null,
        },
      ],
      canvasUrl: previewUrl,
      browserUrl,
      previewToken: "tok-123",
      authMode: "cubicle_token",
    });
  });

  test("omits attach creds when running Cubicle daemon is stale (missing frameless, canvasAuth, or peachState) or unready", async () => {
    const runningBox = makeBox({ id: "box-stale", state: "running" });
    const { ctx } = makeFakeActionCtx();

    for (const healthPayload of [
      JSON.stringify({
        ok: true,
        apiSim: true,
        capabilities: { canvasRoute: true, stream: true, canvasAuth: true, frameless: true },
        clients: 0,
        tunnels: [],
        items: [],
      }),
      JSON.stringify({
        ok: true,
        apiSim: true,
        capabilities: { canvasRoute: true, stream: true, canvasAuth: true, peachState: true },
        clients: 0,
        tunnels: [],
        items: [],
      }),
      JSON.stringify({
        ok: true,
        apiSim: true,
        capabilities: { canvasRoute: true, stream: true, frameless: true, peachState: true },
        clients: 0,
        tunnels: [],
        items: [],
      }),
      JSON.stringify({
        ok: true,
        apiSim: false,
        capabilities: {
          canvasRoute: true,
          stream: true,
          canvasAuth: true,
          frameless: true,
          peachState: true,
        },
        clients: 0,
        tunnels: [],
        items: [],
      }),
      "__NOT_RUNNING__",
    ]) {
      const { client } = makeCubicleCanvasClient({
        execCommand: async () => ({
          id: "cmd-health",
          exitCode: 0,
          timedOut: false,
          stdout: healthPayload,
          stderr: "",
          outputTruncated: false,
          state: "complete",
          failure: null,
        }),
      });
      const res = await statusCanvasSandbox(ctx, USER_ID, {
        provider: "cubicle",
        cubicleClient: client,
        getCubicle: async () => runningBox,
      });
      expect(res.running).toBe(true);
      expect(res.canvasReady).toBe(healthPayload !== "__NOT_RUNNING__");
      expect("canvasUrl" in res).toBe(false);
      expect("browserUrl" in res).toBe(false);
      expect("previewToken" in res).toBe(false);
      expect("authMode" in res).toBe(false);
    }
  });

  test("omits attach creds and skips createPreview when peach-bridge or reload status is degraded", async () => {
    const runningBox = makeBox({ id: "box-degraded", state: "running" });
    const { ctx } = makeFakeActionCtx();
    const fullHealth = JSON.stringify({
      ok: true,
      apiSim: true,
      capabilities: {
        canvasRoute: true,
        stream: true,
        canvasAuth: true,
        frameless: true,
        peachState: true,
      },
      clients: 0,
      tunnels: [],
      items: [],
    });
    let probedCmd = "";
    const { client, calls } = makeCubicleCanvasClient({
      readFile: async () => {
        throw new Error("no cache");
      },
      execCommand: async (_boxId, req) => {
        probedCmd = req.argv[2] ?? "";
        return {
          id: "cmd-degraded",
          exitCode: 0,
          timedOut: false,
          stdout: `${fullHealth}\n__CANVAS_ATTACH_DEGRADED__`,
          stderr: "",
          outputTruncated: false,
          state: "complete",
          failure: null,
        };
      },
    });

    const res = await statusCanvasSandbox(ctx, USER_ID, {
      provider: "cubicle",
      cubicleClient: client,
      getCubicle: async () => runningBox,
    });

    expect(probedCmd).toContain("/dev/tcp/127.0.0.1/7668");
    expect(probedCmd).toContain("/var/lib/disposabl/canvas-reload.pending");
    expect(res.running).toBe(true);
    expect(res.canvasReady).toBe(true);
    expect("canvasUrl" in res).toBe(false);
    expect("previewToken" in res).toBe(false);
    expect("authMode" in res).toBe(false);
    expect(calls.some((c) => c.startsWith("createPreview:"))).toBe(false);
    expect(calls.some((c) => c.startsWith("writeFile:"))).toBe(false);
  });

  test("does not run exec or preview lookup when Cubicle sandbox is paused/stopped", async () => {
    const pausedBox = makeBox({ id: "box-paused", state: "paused" });
    const { client, calls } = makeCubicleCanvasClient();
    const { ctx } = makeFakeActionCtx();

    const res = await statusCanvasSandbox(ctx, USER_ID, {
      provider: "cubicle",
      cubicleClient: client,
      getCubicle: async () => pausedBox,
    });

    expect(res).toEqual({
      running: false,
      canvasReady: false,
      state: "paused",
      provider: "cubicle",
      sandboxId: "box-paused",
      activeAgent: false,
      tunnels: [],
      slots: [],
    });
    expect(calls).toEqual([]);
  });

  test("internal.canvas.status validates Boat attach creds via Convex returns validator", async () => {
    const prevProvider = process.env.DISPOSABL_SANDBOX_PROVIDER;
    process.env.DISPOSABL_SANDBOX_PROVIDER = "boat";
    try {
      const t = convexTest(schema, modules);
      registerStateMachines(t);
      rateLimiterTest.register(t);
      t.registerComponent("agent", defineSchema({}), {
        "./_generated/api.js": async () => ({}),
        "./messages.ts": async () => ({
          getStatus: queryGeneric({
            args: { userId: v.string() },
            handler: async () => ({ isActive: false }),
          }),
        }),
      });
      t.registerComponent("boat", defineSchema({}), {
        "./_generated/api.js": async () => ({}),
        "./sandboxes.ts": async () => ({
          get: queryGeneric({
            args: { ownerId: v.string(), key: v.string() },
            handler: async () => ({ sandboxId: "sb_boat_1", state: "ready" }),
          }),
        }),
        "./exec.ts": async () => ({
          exec: actionGeneric({
            args: {
              ownerId: v.string(),
              key: v.string(),
              command: v.string(),
              timeoutSeconds: v.optional(v.number()),
            },
            handler: async () => ({
              exitCode: 0,
              timedOut: false,
              stdout: JSON.stringify({
                ok: true,
                apiSim: true,
                capabilities: {
                  canvasRoute: true,
                  stream: true,
                  canvasAuth: true,
                  frameless: true,
                  peachState: true,
                },
                clients: 0,
                tunnels: [],
                items: [],
              }),
              stderr: "",
            }),
          }),
          host: actionGeneric({
            args: {
              ownerId: v.string(),
              key: v.string(),
              port: v.number(),
              public: v.optional(v.boolean()),
              title: v.optional(v.string()),
            },
            handler: async () => ({ url: "https://boat-canvas.example/?token=boat-tok" }),
          }),
        }),
      });

      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const status = await t.action(internal.canvas.status, { userId });
      expect(status).toEqual({
        running: true,
        canvasReady: true,
        state: "ready",
        provider: "boat",
        sandboxId: "sb_boat_1",
        activeAgent: false,
        tunnels: [],
        slots: [],
        canvasUrl: "https://boat-canvas.example/?token=boat-tok",
        authMode: "boat_cookie",
      });
    } finally {
      if (prevProvider === undefined) delete process.env.DISPOSABL_SANDBOX_PROVIDER;
      else process.env.DISPOSABL_SANDBOX_PROVIDER = prevProvider;
    }
  });
});

describe("startCanvasSandbox fast-connect optimizations & safety invariants", () => {
  let prevSnapshot: string | undefined;
  beforeEach(() => {
    prevSnapshot = process.env.DISPOSABL_SANDBOX_PROVIDER;
  });
  afterEach(() => {
    if (prevSnapshot === undefined) delete process.env.DISPOSABL_SANDBOX_PROVIDER;
    else process.env.DISPOSABL_SANDBOX_PROVIDER = prevSnapshot;
  });

  test("warm Cubicle fast path parallelizes checkCredits+getCubicle and exec+preview, skipping writeFile and duplicate updateTtl", async () => {
    const warmBox = makeBox({ id: "box-warm", state: "running", pauseOnIdleSeconds: 600 });
    let creditsInFlight = false;
    let getCubicleRanConcurrently = false;
    let execInFlight = false;
    let previewRanConcurrently = false;

    const { client, calls, execCommands, writtenFiles, previewUrl, browserUrl } =
      makeCubicleCanvasClient({
        execCommand: async (id, opts) => {
          calls.push(`execCommand:${id}`);
          execCommands.push(opts.argv[2] ?? "");
          execInFlight = true;
          await new Promise((r) => setTimeout(r, 20));
          execInFlight = false;
          return {
            id: "cmd-fast",
            exitCode: 0,
            timedOut: false,
            stdout: "",
            stderr: "",
            outputTruncated: false,
            state: "complete",
            failure: null,
          };
        },
        readFile: async (id, path) => {
          calls.push(`readFile:${id}:${path}`);
          if (execInFlight) previewRanConcurrently = true;
          return JSON.stringify({ port: 7670, url: previewUrl, browserUrl, token: "tok-123" });
        },
      });
    const { ctx } = makeFakeActionCtx();

    const result = await startCanvasSandbox(ctx, USER_ID, 600, {
      provider: "cubicle",
      peachApiKey: "pk_live_test",
      cubicleClient: client,
      checkCredits: async () => {
        creditsInFlight = true;
        await new Promise((r) => setTimeout(r, 20));
        creditsInFlight = false;
      },
      getCubicle: async () => {
        if (creditsInFlight) getCubicleRanConcurrently = true;
        return warmBox;
      },
    });

    expect(getCubicleRanConcurrently).toBe(true);
    expect(previewRanConcurrently).toBe(true);
    expect(writtenFiles).toEqual([]);
    expect(calls.filter((c) => c.startsWith("updateBox:"))).toEqual([]);
    expect(calls.filter((c) => c.startsWith("execCommand:"))).toHaveLength(1);
    expect(execCommands[0]).toContain("exit 42");
    expect(execCommands[0]).not.toContain("kick_toolchain_sync");
    expect(result).toMatchObject({
      canvasUrl: previewUrl,
      browserUrl,
      previewToken: "tok-123",
      authMode: "cubicle_token",
      provider: "cubicle",
      sandboxId: "box-warm",
      ttlSeconds: 600,
    });
  });

  test("warm Cubicle falls back to writeFile + full bootstrap check when fast check exits 42, and updates mismatched TTL in parallel", async () => {
    const warmBox = makeBox({ id: "box-stale-warm", state: "running", pauseOnIdleSeconds: 600 });
    let execCount = 0;
    let execInFlight = false;
    let ttlRanConcurrently = false;

    const { client, calls, execCommands, writtenFiles, updatePatches } = makeCubicleCanvasClient({
      execCommand: async (id, opts) => {
        calls.push(`execCommand:${id}`);
        execCommands.push(opts.argv[2] ?? "");
        execCount++;
        if (execCount === 1) {
          execInFlight = true;
          await new Promise((r) => setTimeout(r, 20));
          execInFlight = false;
          return {
            id: "cmd-fast-42",
            exitCode: 42,
            timedOut: false,
            stdout: "",
            stderr: "",
            outputTruncated: false,
            state: "complete",
            failure: null,
          };
        }
        return {
          id: "cmd-full",
          exitCode: 0,
          timedOut: false,
          stdout: "",
          stderr: "",
          outputTruncated: false,
          state: "complete",
          failure: null,
        };
      },
      updateBox: async (id, patch) => {
        calls.push(`updateBox:${id}`);
        updatePatches.push(patch as Record<string, unknown>);
        if (execInFlight) ttlRanConcurrently = true;
        return makeBox({ id, state: "running", pauseOnIdleSeconds: patch.pauseOnIdleSeconds ?? 600 });
      },
    });
    const { ctx } = makeFakeActionCtx();

    const result = await startCanvasSandbox(ctx, USER_ID, 1800, {
      provider: "cubicle",
      peachApiKey: "pk_live_test",
      cubicleClient: client,
      checkCredits: async () => {},
      getCubicle: async () => warmBox,
    });

    expect(ttlRanConcurrently).toBe(true);
    expect(execCount).toBe(2);
    expect(execCommands[0]).toContain("exit 42");
    expect(execCommands[1]).toContain("ensure_latest_canvas_script");
    expect(writtenFiles).toEqual([{ path: CUBICLE_PEACH_KEY_FILE, content: "pk_live_test" }]);
    expect(updatePatches).toEqual([{ pauseOnIdleSeconds: 1800 }]);
    expect(result.ttlSeconds).toBe(1800);
  });

  test("resumed Cubicle box skips duplicate ensureCubicle exec, combines session+TTL in one updateBox, and runs check+preview in parallel", async () => {
    const pausedBox = makeBox({ id: "box-paused", state: "paused", pauseOnIdleSeconds: 600 });
    let readyStepInFlight = false;
    let previewRanConcurrently = false;

    const { client, calls, execCommands, writtenFiles, updatePatches, previewUrl, browserUrl } =
      makeCubicleCanvasClient({
        writeFile: async (id, path, content) => {
          calls.push(`writeFile:${id}:${path}`);
          writtenFiles.push({ path, content });
          readyStepInFlight = true;
          await new Promise((r) => setTimeout(r, 15));
        },
        execCommand: async (id, opts) => {
          calls.push(`execCommand:${id}`);
          execCommands.push(opts.argv[2] ?? "");
          readyStepInFlight = true;
          await new Promise((r) => setTimeout(r, 15));
          readyStepInFlight = false;
          return {
            id: "cmd-resume",
            exitCode: 0,
            timedOut: false,
            stdout: "",
            stderr: "",
            outputTruncated: false,
            state: "complete",
            failure: null,
          };
        },
        readFile: async (id, path) => {
          calls.push(`readFile:${id}:${path}`);
          if (readyStepInFlight) previewRanConcurrently = true;
          return JSON.stringify({ port: 7670, url: previewUrl, browserUrl, token: "tok-123" });
        },
      });
    const { ctx, scheduled } = makeFakeActionCtx();

    const result = await startCanvasSandbox(ctx, USER_ID, 1200, {
      provider: "cubicle",
      peachApiKey: "pk_resume_key",
      cubicleClient: client,
      checkCredits: async () => {},
      getCubicle: async () => pausedBox,
    });

    expect(calls).toContain("startBox:box-paused");
    expect(calls.filter((c) => c.startsWith("updateBox:"))).toHaveLength(1);
    expect(updatePatches[0]).toMatchObject({ pauseOnIdleSeconds: 1200 });
    expect(typeof (updatePatches[0]?.labels as Record<string, string>)?.session).toBe("string");
    // Only ONE writeFile and ONE execCommand total (no duplicate ensureCubicle 25s exec!)
    expect(writtenFiles).toEqual([{ path: CUBICLE_PEACH_KEY_FILE, content: "pk_resume_key" }]);
    expect(calls.filter((c) => c.startsWith("execCommand:"))).toHaveLength(1);
    expect(execCommands[0]).toContain("kick_toolchain_sync");
    expect(previewRanConcurrently).toBe(true);
    expect(scheduled).toHaveLength(1);
    expect(result.ttlSeconds).toBe(1200);
  });

  test("checkCredits fails closed BEFORE starting, resuming, creating, or mutating any Cubicle sandbox", async () => {
    const pausedBox = makeBox({ id: "box-no-credits", state: "paused" });
    const { client, calls } = makeCubicleCanvasClient();
    const { ctx, scheduled } = makeFakeActionCtx();

    await expect(
      startCanvasSandbox(ctx, USER_ID, 600, {
        provider: "cubicle",
        peachApiKey: "pk_secret",
        cubicleClient: client,
        checkCredits: async () => {
          throw new ConvexError(OUT_OF_CREDITS_MESSAGE);
        },
        getCubicle: async () => pausedBox,
      }),
    ).rejects.toThrow(OUT_OF_CREDITS_MESSAGE);

    // Also verify OUT_OF_CREDITS wins even if parallel getCubicle rejects.
    await expect(
      startCanvasSandbox(ctx, USER_ID, 600, {
        provider: "cubicle",
        peachApiKey: "pk_secret",
        cubicleClient: client,
        checkCredits: async () => {
          throw new ConvexError(OUT_OF_CREDITS_MESSAGE);
        },
        getCubicle: async () => {
          throw new Error("Cubicle network error");
        },
      }),
    ).rejects.toThrow(OUT_OF_CREDITS_MESSAGE);

    expect(calls).toEqual([]);
    expect(scheduled).toEqual([]);
  });

  test("stops a newly resumed Cubicle box if readiness check fails", async () => {
    const pausedBox = makeBox({ id: "box-fail-ready", state: "paused" });
    const { client, calls } = makeCubicleCanvasClient({
      execCommand: async (id) => {
        calls.push(`execCommand:${id}`);
        return {
          id: "cmd-fail",
          exitCode: 1,
          timedOut: false,
          stdout: "",
          stderr: "not ready",
          outputTruncated: false,
          state: "complete",
          failure: null,
        };
      },
    });
    const { ctx } = makeFakeActionCtx();

    await expect(
      startCanvasSandbox(ctx, USER_ID, 600, {
        provider: "cubicle",
        peachApiKey: "pk_fail_key",
        cubicleClient: client,
        checkCredits: async () => {},
        getCubicle: async () => pausedBox,
      }),
    ).rejects.toThrow(/did not become ready/i);

    expect(calls).toContain("startBox:box-fail-ready");
    expect(calls).toContain("pauseBox:box-fail-ready");
  });

  test("Boat startCanvasSandbox skips duplicate ensureBoat post-start exec and runs updateTtl + host in parallel", async () => {
    const execCalls: string[] = [];
    let updateInFlight = false;
    let hostRanConcurrentlyWithUpdate = false;

    const { ctx } = makeFakeActionCtx({
      boatRow: { sandboxId: "sb_boat_archived", state: "archived" },
      onRunAction: async (name, args) => {
        if ("options" in args) {
          return { sandboxId: "sb_boat_archived", state: "ready" };
        }
        if ("command" in args) {
          execCalls.push(String(args.command));
          return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
        }
        if ("ttlSeconds" in args) {
          updateInFlight = true;
          await new Promise((r) => setTimeout(r, 20));
          updateInFlight = false;
          return null;
        }
        return name;
      },
    });

    const result = await startCanvasSandbox(ctx, USER_ID, 900, {
      provider: "boat",
      peachApiKey: "pk_boat_key",
      checkCredits: async () => {},
      hostBoat: async () => {
        if (updateInFlight) hostRanConcurrentlyWithUpdate = true;
        return { url: "https://boat-7670.example/?t=1" };
      },
    });

    expect(execCalls).toHaveLength(1);
    expect(execCalls[0]).toContain("kick_toolchain_sync");
    expect(hostRanConcurrentlyWithUpdate).toBe(true);
    expect(result).toMatchObject({
      canvasUrl: "https://boat-7670.example/?t=1",
      authMode: "boat_cookie",
      provider: "boat",
      sandboxId: "sb_boat_archived",
      ttlSeconds: 900,
    });
  });
});
