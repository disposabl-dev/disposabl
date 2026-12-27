import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  cubicleBoxName,
  cubicleBoxRef,
  CubicleClient,
  CubicleError,
  cubicleTemplateBoxName,
  isIncompatibleMemoryError,
} from "../convex/agent/cubicleClient";
import { detectImageMime, SANDBOX_IDLE_SECONDS, stopCanvasSandbox } from "../convex/agent/sandbox";
import type { ActionCtx } from "../convex/_generated/server";
import type { Id } from "../convex/_generated/dataModel";
import { formatProviderLabel, resolveSandboxProvider, sandboxRefFor } from "../convex/agent/sandboxProvider";
import {
  buildPreviewHeaders,
  buildTunnelWsTarget,
  parseSimPassthroughArgs,
  pickCanvasOpenUrl,
  resolveCanvasSubcommand,
} from "../../cli/canvas.mjs";
import { validateSimArgs } from "../../../scripts/disposabl-canvas";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("sandboxProvider env switch", () => {
  test("defaults to boat and switches cleanly to cubicle", () => {
    expect(resolveSandboxProvider(undefined)).toBe("boat");
    expect(resolveSandboxProvider("")).toBe("boat");
    expect(resolveSandboxProvider("boat")).toBe("boat");
    expect(resolveSandboxProvider("BOAT")).toBe("boat");
    expect(resolveSandboxProvider("cubicle")).toBe("cubicle");
    expect(resolveSandboxProvider(" Cubicle ")).toBe("cubicle");
    expect(formatProviderLabel("boat")).toBe("Boat");
    expect(formatProviderLabel("cubicle")).toBe("Cubicle");
    expect(() => resolveSandboxProvider("modal")).toThrow(/DISPOSABL_SANDBOX_PROVIDER/);
  });

  test("sandboxRefFor uses stable environment key regardless of provider (no snapshot UUIDs)", () => {
    expect(sandboxRefFor("user123", "boat")).toEqual({
      ownerId: "user123",
      key: "user123:disposabl-environment",
    });
    expect(sandboxRefFor("user123", "cubicle")).toEqual({
      ownerId: "user123",
      key: "user123:disposabl-environment",
    });
  });
});

describe("cubicleBoxName, template refs & error helpers", () => {
  test("produces deterministic valid Cubicle Box names and template Box refs", () => {
    const a = cubicleBoxName("jd7abc123", "jd7abc123:disposabl-environment");
    const b = cubicleBoxName("jd7abc123", "jd7abc123:disposabl-environment");
    const c = cubicleBoxName("jd7xyz999", "jd7xyz999:disposabl-environment");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);

    const tmpl = cubicleTemplateBoxName("disposabl-environment");
    expect(tmpl).toBe("disposabl-template-disposabl-environment");
    expect(tmpl).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);
    expect(cubicleBoxRef(tmpl)).toBe("disposabl-template-disposabl-environment");
    expect(cubicleBoxRef(tmpl, "disposabl")).toBe("disposabl/disposabl-template-disposabl-environment");
    expect(cubicleBoxRef("acme/custom", "disposabl")).toBe("acme/custom");
  });

  test("detects incompatible saved-memory errors for disk-boot fallback", () => {
    expect(isIncompatibleMemoryError(new CubicleError(409, "conflict", "nope", { reason: "box_no_memory" }))).toBe(true);
    expect(isIncompatibleMemoryError(new CubicleError(409, "conflict", "Saved memory is incompatible"))).toBe(true);
    expect(isIncompatibleMemoryError(new CubicleError(503, "capacity", "host full"))).toBe(false);
  });
});

describe("CubicleClient", () => {
  test("creates Box with Idempotency-Key and omits baseImage when snapshotId is supplied", async () => {
    const seen: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
    const client = new CubicleClient({
      apiKey: "cbk_test",
      apiUrl: "https://api.cubicle.test",
      fetchImpl: (async (url, init) => {
        seen.push({
          url: String(url),
          method: init?.method ?? "GET",
          headers: new Headers(init?.headers),
          body: String(init?.body ?? ""),
        });
        return jsonResponse({
          id: "box-1",
          name: "dsp-test",
          org: { id: "o1", name: "acme" },
          size: "default",
          baseImage: "ubuntu-ci",
          isDesktop: false,
          environment: null,
          labels: {},
          state: "running",
          memorySaved: false,
          failure: null,
          pauseOnIdleSeconds: 3600,
          lastActivityAt: null,
          pauseAt: null,
          expiresAt: null,
          sourceSnapshotId: "snap-1",
          ssh: { user: "cubicle", host: null, command: null, hostname: null, hostKey: null },
          createdAt: "2026-12-23T00:00:00Z",
        });
      }) as typeof fetch,
    });

    const box = await client.createBox({
      name: "dsp-test",
      snapshotId: "snap-1",
      baseImage: "ubuntu-ci",
      pauseOnIdleSeconds: 3600,
      wait: true,
    });
    expect(box.id).toBe("box-1");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://api.cubicle.test/v1/boxes");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer cbk_test");
    expect(seen[0]!.headers.get("idempotency-key")).toBeTruthy();
    const sent = JSON.parse(seen[0]!.body);
    expect(sent.snapshotId).toBe("snap-1");
    expect(sent.baseImage).toBeUndefined();
    expect(sent.pauseOnIdleSeconds).toBe(3600);
  });

  test("execCommand uses inline wait <=60s and falls back to streams when output is null", async () => {
    const client = new CubicleClient({
      apiKey: "cbk_test",
      apiUrl: "https://api.cubicle.test",
      fetchImpl: (async (url) => {
        const u = String(url);
        if (u.endsWith("/commands")) {
          return jsonResponse({
            id: "cmd-1",
            state: "complete",
            exitCode: 0,
            failure: null,
            outputTruncated: false,
            stdout: null,
            stderr: null,
          });
        }
        if (u.endsWith("/stdout")) return new Response("streamed-out", { status: 200 });
        if (u.endsWith("/stderr")) return new Response("streamed-err", { status: 200 });
        return jsonResponse({}, 404);
      }) as typeof fetch,
    });

    const res = await client.execCommand("box-1", { argv: ["bash", "-lc", "echo hi"], timeoutSeconds: 30 });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("streamed-out");
    expect(res.stderr).toBe("streamed-err");
  });

  test("execCommand runs async + polls when timeoutSeconds > 60", async () => {
    let polls = 0;
    const client = new CubicleClient({
      apiKey: "cbk_test",
      apiUrl: "https://api.cubicle.test",
      fetchImpl: (async (url, init) => {
        const u = String(url);
        if (u.endsWith("/commands") && init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          expect(body.wait).toBe(false);
          return jsonResponse({
            id: "cmd-async",
            state: "running",
            exitCode: null,
            failure: null,
            outputTruncated: false,
            stdout: null,
            stderr: null,
          }, 202);
        }
        if (u.endsWith("/commands/cmd-async")) {
          polls++;
          return jsonResponse({
            id: "cmd-async",
            state: polls >= 1 ? "complete" : "running",
            exitCode: 0,
            failure: null,
            outputTruncated: false,
          });
        }
        if (u.endsWith("/commands/cmd-async/stdout")) return new Response("done-long", { status: 200 });
        if (u.endsWith("/commands/cmd-async/stderr")) return new Response("", { status: 200 });
        return jsonResponse({}, 404);
      }) as typeof fetch,
    });

    const res = await client.execCommand("box-1", { argv: ["bash", "-lc", "sleep 1"], timeoutSeconds: 180 });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("done-long");
    expect(polls).toBeGreaterThanOrEqual(1);
  });

  test("retries 429 rate limits honoring retryAfterSeconds", async () => {
    let calls = 0;
    const client = new CubicleClient({
      apiKey: "cbk_test",
      apiUrl: "https://api.cubicle.test",
      maxRateLimitRetries: 1,
      fetchImpl: (async () => {
        calls++;
        if (calls === 1) {
          return jsonResponse({ error: { code: "rate_limited", message: "slow down", retryAfterSeconds: 0.01 } }, 429);
        }
        return jsonResponse({ items: [{ port: 7670, url: "https://p.cubicle.test", createdAt: "", expiresAt: null }] });
      }) as typeof fetch,
    });

    const previews = await client.listPreviews("box-1");
    expect(calls).toBe(2);
    expect(previews[0]?.port).toBe(7670);
  });

  test("retries transient 500 and 409 retry responses on safe requests", async () => {
    let calls = 0;
    const client = new CubicleClient({
      apiKey: "cbk_test",
      apiUrl: "https://api.cubicle.test",
      maxTransientRetries: 2,
      retryBaseDelayMs: 1,
      fetchImpl: (async () => {
        calls++;
        if (calls === 1) {
          return jsonResponse({ error: { code: "internal", message: "internal error" } }, 500);
        }
        if (calls === 2) {
          return jsonResponse({ error: { code: "conflict", reason: "retry", message: "try again" } }, 409);
        }
        return jsonResponse({
          id: "box-tmpl",
          name: "disposabl-template-disposabl-environment",
          org: { id: "o1", name: "acme" },
          size: "default",
          baseImage: "ubuntu-ci",
          isDesktop: false,
          environment: null,
          labels: {},
          state: "paused",
          memorySaved: true,
          failure: null,
          pauseOnIdleSeconds: 1800,
          lastActivityAt: null,
          pauseAt: null,
          expiresAt: null,
          sourceSnapshotId: null,
          ssh: { user: "cubicle", host: null, command: null, hostname: null, hostKey: null },
          createdAt: "2026-12-23T00:00:00Z",
        });
      }) as typeof fetch,
    });

    const box = await client.getBox("disposabl-template-disposabl-environment");
    expect(calls).toBe(3);
    expect(box?.id).toBe("box-tmpl");
    expect(box?.memorySaved).toBe(true);
  });

  test("forkBox calls POST /v1/boxes/{box}/fork with Idempotency-Key and label cleanup", async () => {
    const seen: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
    const client = new CubicleClient({
      apiKey: "cbk_test",
      apiUrl: "https://api.cubicle.test",
      fetchImpl: (async (url, init) => {
        seen.push({
          url: String(url),
          method: init?.method ?? "GET",
          headers: new Headers(init?.headers),
          body: String(init?.body ?? ""),
        });
        return jsonResponse({
          id: "box-fork-1",
          name: "dsp-user-1",
          org: { id: "o1", name: "acme" },
          size: "default",
          baseImage: "ubuntu-ci",
          isDesktop: false,
          environment: null,
          labels: { app: "disposabl", owner: "u1" },
          state: "running",
          memorySaved: false,
          failure: null,
          pauseOnIdleSeconds: 3600,
          lastActivityAt: null,
          pauseAt: null,
          expiresAt: null,
          sourceSnapshotId: null,
          forkedFrom: { boxId: "box-tmpl", boxName: "disposabl-template-disposabl-environment", memorySaved: true },
          ssh: { user: "cubicle", host: null, command: null, hostname: null, hostKey: null },
          createdAt: "2026-12-24T00:00:00Z",
        });
      }) as typeof fetch,
    });

    const forked = await client.forkBox("acme/disposabl-template-disposabl-environment", {
      name: "dsp-user-1",
      pauseOnIdleSeconds: 3600,
      labels: { app: "disposabl", owner: "u1", role: null },
      wait: true,
    });
    expect(forked.id).toBe("box-fork-1");
    expect(forked.forkedFrom?.memorySaved).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url).toBe("https://api.cubicle.test/v1/boxes/acme%2Fdisposabl-template-disposabl-environment/fork");
    expect(seen[0]!.headers.get("idempotency-key")).toBeTruthy();
    const sent = JSON.parse(seen[0]!.body);
    expect(sent.name).toBe("dsp-user-1");
    expect(sent.labels).toEqual({ app: "disposabl", owner: "u1", role: null });
    expect(sent.includeMemory).toBeUndefined();
  });
});

describe("v2 image detection & setup script", () => {
  test("detectImageMime identifies PNG, JPEG, GIF, WebP and rejects non-images", () => {
    expect(detectImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(detectImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe("image/gif");
    expect(
      detectImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    ).toBe("image/webp");
    expect(detectImageMime(new TextEncoder().encode("<html>not an image</html>"))).toBeNull();
  });

  test("setup-disposabl-sandbox.sh passes bash -n and handles both user and cubicle", () => {
    const scriptPath = resolve(import.meta.dir, "../../../scripts/sandbox/setup-disposabl-sandbox.sh");
    const script = readFileSync(scriptPath, "utf8");
    const res = Bun.spawnSync(["bash", "-n"], {
      stdin: Buffer.from(script, "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(res.exitCode).toBe(0);
    expect(script).toContain('SB_USER="cubicle"');
    expect(script).toContain('SB_USER="user"');
    expect(script).toContain("peach serve --quiet");
    expect(script).toContain("playwright-core");
    expect(script).toContain("disposabl-canvas.service");
    expect(script).toContain("visual-capture");
    // Must upgrade an existing Peach CLI before attempting `peach runtime install`.
    const upgradeIdx = script.indexOf('"$SB_HOME/.local/bin/peach" upgrade');
    const runtimeIdx = script.indexOf("/usr/local/bin/peach runtime install");
    expect(upgradeIdx).toBeGreaterThan(-1);
    expect(runtimeIdx).toBeGreaterThan(upgradeIdx);
  });
});

describe("CLI canvas auth & 1:1 simulator passthrough helpers", () => {
  test("uses X-Cubicle-Preview-Token + browserUrl for Cubicle and cookie/query for Boat", () => {
    const cub = {
      provider: "cubicle",
      authMode: "cubicle_token",
      hostOrigin: "https://box-7670.preview.cubicle.sh",
      canvasUrl: "https://box-7670.preview.cubicle.sh",
      browserUrl: "https://box-7670.preview.cubicle.sh/#token=cbp_abc",
      previewToken: "cbp_abc",
    };
    expect(buildPreviewHeaders(cub)).toEqual({ "X-Cubicle-Preview-Token": "cbp_abc" });
    expect(buildTunnelWsTarget(cub, 3100)).toEqual({
      url: "wss://box-7670.preview.cubicle.sh/tunnel?port=3100",
      options: { headers: { "X-Cubicle-Preview-Token": "cbp_abc" } },
    });
    expect(pickCanvasOpenUrl(cub)).toBe("https://box-7670.preview.cubicle.sh/#token=cbp_abc");

    const boat = {
      provider: "boat",
      authMode: "boat_cookie",
      hostOrigin: "https://p.boat.dev",
      query: "?token=xyz",
      canvasUrl: "https://p.boat.dev?token=xyz",
      cookie: "_port_auth=123",
    };
    expect(buildPreviewHeaders(boat)).toEqual({ Cookie: "_port_auth=123" });
    expect(buildTunnelWsTarget(boat, 3100)).toEqual({
      url: "wss://p.boat.dev/tunnel?port=3100&token=xyz",
      options: undefined,
    });
    expect(pickCanvasOpenUrl(boat)).toBe("https://p.boat.dev?token=xyz");
  });

  test("resolveCanvasSubcommand treats leading start flags as implicit start while preserving sim flags", () => {
    expect(resolveCanvasSubcommand([])).toEqual({ sub: "start", args: [] });
    expect(resolveCanvasSubcommand(["--open"])).toEqual({ sub: "start", args: ["--open"] });
    expect(resolveCanvasSubcommand(["--json"])).toEqual({ sub: "start", args: ["--json"] });
    expect(resolveCanvasSubcommand(["--ttl", "3600"])).toEqual({ sub: "start", args: ["--ttl", "3600"] });
    expect(resolveCanvasSubcommand(["--ttl=3600", "--open"])).toEqual({ sub: "start", args: ["--ttl=3600", "--open"] });
    expect(resolveCanvasSubcommand(["--slots", "all", "get", "errors"])).toEqual({
      sub: "--slots",
      args: ["all", "get", "errors"],
    });
    expect(resolveCanvasSubcommand(["describe"])).toEqual({ sub: "describe", args: [] });
  });

  test("parseSimPassthroughArgs maps default slot, explicit slot, --slot, and --slots cleanly", () => {
    expect(parseSimPassthroughArgs(["describe"])).toEqual({ id: "ios-17-pro", args: ["describe"] });
    expect(parseSimPassthroughArgs(["and-pixel-10", "do", "tap-text", "Continue"])).toEqual({
      id: "and-pixel-10",
      args: ["do", "tap-text", "Continue"],
    });
    expect(parseSimPassthroughArgs(["--slot", "ios-16", "settings", "--theme", "dark"])).toEqual({
      id: "ios-16",
      args: ["settings", "--theme", "dark"],
    });
    expect(parseSimPassthroughArgs(["--slots=all", "get", "errors", "5"])).toEqual({
      slots: "all",
      args: ["get", "errors", "5"],
    });
  });

  test("validateSimArgs allowlists per-simulator verbs and blocks host verbs and daemon flags", () => {
    expect(validateSimArgs(["describe"])).toEqual({ ok: true, args: ["describe"] });
    expect(validateSimArgs(["device", "posture", "open"])).toEqual({ ok: true, args: ["device", "posture", "open"] });
    expect(validateSimArgs(["login"]).ok).toBe(false);
    expect(validateSimArgs(["upgrade"]).ok).toBe(false);
    expect(validateSimArgs(["serve"]).ok).toBe(false);
    expect(validateSimArgs(["describe", "--sim", "other"]).ok).toBe(false);
    expect(validateSimArgs(["describe", "--port=9999"]).ok).toBe(false);
    expect(validateSimArgs([]).ok).toBe(false);
  });
});

describe("sandbox idle auto-stop and 10-minute default TTL", () => {
  test("defaults sandbox idle TTL to 10 minutes (600s) and stops only when both agent and Canvas are idle", async () => {
    expect(SANDBOX_IDLE_SECONDS).toBe(600);

    const savedProvider = process.env.DISPOSABL_SANDBOX_PROVIDER;
    const savedKey = process.env.CUBICLE_API_KEY;
    const savedUrl = process.env.CUBICLE_API_URL;
    const originalFetch = globalThis.fetch;

    process.env.DISPOSABL_SANDBOX_PROVIDER = "cubicle";
    process.env.CUBICLE_API_KEY = "cbk_test_idle";
    process.env.CUBICLE_API_URL = "https://api.cubicle.test";

    let paused = false;
    let resumed = false;
    let boxState: "running" | "starting" = "running";
    let boxSession = "s1";
    let changeSessionDuringProbe = false;
    let probeMode: "json" | "legacy_json" | "not_running" | "error" = "json";
    let activeClients = 0;
    let activeTunnels: number[] = [];
    let activeAgent = false;
    let activateAgentDuringProbe = false;
    let activateAgentDuringPause = false;
    let revokedKey = false;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/boxes/")) {
        return jsonResponse({
          id: "box-idle-1",
          name: "dsp-user-idle",
          org: { id: "o1", name: "acme" },
          size: "default",
          baseImage: "ubuntu-ci",
          isDesktop: false,
          environment: null,
          labels: { app: "disposabl", owner: "user_idle_1", session: boxSession },
          pauseOnIdleSeconds: 600,
          state: boxState,
          ssh: { host: null, port: null, user: "cubicle", hostKey: null },
          createdAt: "2026-12-27T00:00:00Z",
          updatedAt: "2026-12-27T00:00:00Z",
        });
      }
      if (method === "POST" && url.endsWith("/commands")) {
        if (activateAgentDuringProbe) activeAgent = true;
        if (changeSessionDuringProbe) boxSession = "s2";
        if (probeMode === "error") {
          return jsonResponse({ id: "cmd-health-err", state: "complete", exitCode: 28, stdout: "", stderr: "timeout" });
        }
        return jsonResponse({
          id: "cmd-health-1",
          state: "complete",
          exitCode: 0,
          stdout:
            probeMode === "not_running"
              ? "__NOT_RUNNING__"
              : probeMode === "legacy_json"
                ? JSON.stringify({ ok: true, tunnels: activeTunnels, items: [] })
                : JSON.stringify({ ok: true, clients: activeClients, tunnels: activeTunnels, items: [] }),
          stderr: "",
        });
      }
      if (method === "PATCH" && url.includes("/boxes/box-idle-1")) {
        return jsonResponse({
          id: "box-idle-1",
          name: "dsp-user-idle",
          org: { id: "o1", name: "acme" },
          size: "default",
          baseImage: "ubuntu-ci",
          isDesktop: false,
          environment: null,
          labels: { app: "disposabl", owner: "user_idle_1" },
          pauseOnIdleSeconds: 600,
          state: boxState,
          ssh: { host: null, port: null, user: "cubicle", hostKey: null },
          createdAt: "2026-12-27T00:00:00Z",
          updatedAt: "2026-12-27T00:00:00Z",
        });
      }
      if (method === "POST" && url.endsWith("/pause")) {
        paused = true;
        if (activateAgentDuringPause) activeAgent = true;
        return jsonResponse({ id: "box-idle-1", state: "paused" });
      }
      if (method === "POST" && url.endsWith("/start")) {
        resumed = true;
        return jsonResponse({ id: "box-idle-1", state: "running" });
      }
      return new Response(`Unexpected ${method} ${url}`, { status: 500 });
    }) as typeof fetch;

    const fakeCtx = {
      runQuery: async () => ({ isActive: activeAgent }),
      runMutation: async () => {
        revokedKey = true;
        return null;
      },
    } as unknown as ActionCtx;

    try {
      const userId = "user_idle_1" as Id<"users">;

      // Non-ready booting state -> refuses to stop
      boxState = "starting";
      const whenStarting = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenStarting.stopped).toBe(false);
      expect(paused).toBe(false);
      boxState = "running";

      // Active agent -> refuses to stop
      activeAgent = true;
      activeClients = 0;
      activeTunnels = [];
      const whenAgentBusy = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenAgentBusy.stopped).toBe(false);
      expect(paused).toBe(false);

      // Active Canvas tunnel -> refuses to stop
      activeAgent = false;
      activeClients = 0;
      activeTunnels = [3100];
      const whenCanvasBusy = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenCanvasBusy.stopped).toBe(false);
      expect(paused).toBe(false);

      // Active Canvas browser client (without local tunnel) -> auto-stop refuses to pause
      activeAgent = false;
      activeClients = 1;
      activeTunnels = [];
      probeMode = "json";
      const whenBrowserOpen = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenBrowserOpen.stopped).toBe(false);
      expect(paused).toBe(false);
      activeClients = 0;

      // Legacy Canvas daemon without `clients` field in /health -> fails closed on auto-stop
      probeMode = "legacy_json";
      const whenLegacyCanvas = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenLegacyCanvas.stopped).toBe(false);
      expect(paused).toBe(false);

      // Failed / timed-out Canvas probe -> auto-stop skips pausing active Canvas
      activeAgent = false;
      activeTunnels = [];
      probeMode = "error";
      const whenProbeFailed = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenProbeFailed.stopped).toBe(false);
      expect(paused).toBe(false);

      // Session rotated mid-probe -> fresh getCubicle check in stopProvider aborts pause
      probeMode = "json";
      changeSessionDuringProbe = true;
      const whenSessionRotated = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenSessionRotated.stopped).toBe(false);
      expect(paused).toBe(false);
      changeSessionDuringProbe = false;
      boxSession = "s1";

      // Follow-up turn starts mid-probe -> re-check after probe aborts pause and key revocation
      probeMode = "not_running";
      activateAgentDuringProbe = true;
      const whenRaceTurnStarted = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenRaceTurnStarted.stopped).toBe(false);
      expect(paused).toBe(false);
      expect(revokedKey).toBe(false);
      activateAgentDuringProbe = false;

      // Follow-up turn starts mid-pause -> immediately resumes sandbox and skips key revocation
      activeAgent = false;
      probeMode = "not_running";
      activateAgentDuringPause = true;
      const whenRaceDuringPause = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenRaceDuringPause.stopped).toBe(false);
      expect(resumed).toBe(true);
      expect(revokedKey).toBe(false);
      activateAgentDuringPause = false;
      paused = false;

      // Both idle and Canvas confirmed not running (curl exit 7) -> pauses Cubicle and revokes key
      activeAgent = false;
      activeTunnels = [];
      probeMode = "not_running";
      const whenIdle = await stopCanvasSandbox(fakeCtx, userId, { auto: true });
      expect(whenIdle).toEqual({ ok: true, stopped: true });
      expect(paused).toBe(true);
      expect(revokedKey).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
      if (savedProvider === undefined) delete process.env.DISPOSABL_SANDBOX_PROVIDER;
      else process.env.DISPOSABL_SANDBOX_PROVIDER = savedProvider;
      if (savedKey === undefined) delete process.env.CUBICLE_API_KEY;
      else process.env.CUBICLE_API_KEY = savedKey;
      if (savedUrl === undefined) delete process.env.CUBICLE_API_URL;
      else process.env.CUBICLE_API_URL = savedUrl;
    }
  });
});
