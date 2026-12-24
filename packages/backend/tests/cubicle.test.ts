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
  type CubicleBox,
} from "../convex/agent/cubicleClient";
import {
  bootstrapFreshCubicleBaseBox,
  buildEnvFileContent,
  provisionCubicleBox,
  runCubicleBootstrapAndToolchainSync,
  wrapShellCommand,
} from "../convex/agent/sandbox";
import { formatProviderLabel, resolveSandboxProvider, sandboxRefFor } from "../convex/agent/sandboxProvider";
import {
  buildPreviewHeaders,
  buildTunnelWsTarget,
  pickCanvasOpenUrl,
} from "../../cli/devices.mjs";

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

describe("provisionCubicleBox & secret-free bootstrap", () => {
  const sampleBox = (overrides: Partial<CubicleBox> = {}): CubicleBox => ({
    id: "box-new",
    name: "dsp-u1",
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
    ssh: { user: "cubicle", host: null, command: null, hostname: null, hostKey: null },
    createdAt: "2026-12-24T00:00:00Z",
    ...overrides,
  });

  test("forks template Box by name and clears template labels", async () => {
    let seenRef = "";
    let seenLabels: Record<string, string | null> | undefined;
    const res = await provisionCubicleBox(
      {
        forkBox: async (ref, params) => {
          seenRef = ref;
          seenLabels = params?.labels;
          return sampleBox({ id: "box-forked" });
        },
        createBox: async () => {
          throw new Error("should not call createBox");
        },
        getBox: async () => null,
      },
      {
        boxName: "dsp-u1",
        ownerId: "u1",
        templateBoxRef: "disposabl-template-disposabl-environment",
        size: "default",
        baseImage: "ubuntu-ci",
        pauseOnIdleSeconds: 3600,
      },
    );
    expect(res.source).toBe("template_fork");
    expect(res.box.id).toBe("box-forked");
    expect(seenRef).toBe("disposabl-template-disposabl-environment");
    expect(seenLabels?.owner).toBe("u1");
    expect(seenLabels?.role).toBeNull();
    expect(seenLabels?.template).toBeNull();
  });

  test("falls back to disk fork on incompatible memory error", async () => {
    const includeMemArgs: Array<boolean | undefined> = [];
    const res = await provisionCubicleBox(
      {
        forkBox: async (_ref, params) => {
          includeMemArgs.push(params?.includeMemory);
          if (includeMemArgs.length === 1) {
            throw new CubicleError(409, "conflict", "Saved memory is incompatible", { reason: "box_no_memory" });
          }
          return sampleBox({ id: "box-disk-fork" });
        },
        createBox: async () => {
          throw new Error("should not call createBox");
        },
        getBox: async () => null,
      },
      {
        boxName: "dsp-u1",
        ownerId: "u1",
        templateBoxRef: "disposabl-template-disposabl-environment",
        size: "default",
        baseImage: "ubuntu-ci",
        pauseOnIdleSeconds: 3600,
      },
    );
    expect(res.source).toBe("template_disk_fork");
    expect(res.box.id).toBe("box-disk-fork");
    expect(includeMemArgs).toEqual([undefined, false]);
  });

  test("falls back to fresh baseImage Box when template Box is missing (404)", async () => {
    let createdBase: string | undefined;
    const res = await provisionCubicleBox(
      {
        forkBox: async () => {
          throw new CubicleError(404, "not_found", "template missing");
        },
        createBox: async (params) => {
          createdBase = params.baseImage;
          return sampleBox({ id: "box-fresh" });
        },
        getBox: async () => null,
      },
      {
        boxName: "dsp-u1",
        ownerId: "u1",
        templateBoxRef: "disposabl-template-disposabl-environment",
        size: "default",
        baseImage: "ubuntu-ci",
        pauseOnIdleSeconds: 3600,
      },
    );
    expect(res.source).toBe("base_image");
    expect(res.box.id).toBe("box-fresh");
    expect(createdBase).toBe("ubuntu-ci");
  });

  test("adopts existing Box when fork hits 409 name_taken", async () => {
    const res = await provisionCubicleBox(
      {
        forkBox: async () => {
          throw new CubicleError(409, "conflict", "name exists", { reason: "name_taken" });
        },
        createBox: async () => {
          throw new Error("should not call createBox");
        },
        getBox: async (ref) => sampleBox({ id: "box-existing", name: ref }),
      },
      {
        boxName: "dsp-u1",
        ownerId: "u1",
        templateBoxRef: "disposabl-template-disposabl-environment",
        size: "default",
        baseImage: "ubuntu-ci",
        pauseOnIdleSeconds: 3600,
      },
    );
    expect(res.source).toBe("adopted");
    expect(res.box.id).toBe("box-existing");
  });

  test("retries transient 409 box_busy before falling back to baseImage", async () => {
    let attempts = 0;
    const res = await provisionCubicleBox(
      {
        forkBox: async () => {
          attempts++;
          if (attempts < 3) {
            throw new CubicleError(409, "conflict", "box busy", { reason: "box_busy" });
          }
          return sampleBox({ id: "box-after-busy" });
        },
        createBox: async () => {
          throw new Error("should not call createBox");
        },
        getBox: async () => null,
      },
      {
        boxName: "dsp-u1",
        ownerId: "u1",
        templateBoxRef: "disposabl-template-disposabl-environment",
        size: "default",
        baseImage: "ubuntu-ci",
        pauseOnIdleSeconds: 3600,
        busyRetryDelayMs: 1,
      },
    );
    expect(attempts).toBe(3);
    expect(res.source).toBe("template_fork");
    expect(res.box.id).toBe("box-after-busy");
  });

  test("bootstrapFreshCubicleBaseBox runs setup-disposabl-sandbox.sh with PEACH_CANVAS_URL", async () => {
    const commands: string[][] = [];
    await bootstrapFreshCubicleBaseBox(
      {
        execCommand: async (_boxId, params) => {
          commands.push(params.argv);
          return {
            id: "cmd-setup",
            exitCode: 0,
            timedOut: false,
            stdout: "[disposabl-setup] OK",
            stderr: "",
            outputTruncated: false,
            state: "complete",
            failure: null,
          };
        },
      },
      "box-fresh",
    );
    expect(commands).toHaveLength(1);
    const script = commands[0]!.join(" ");
    expect(script).toContain("setup-disposabl-sandbox.sh");
    expect(script).toContain("PEACH_CANVAS_URL=");
    expect(script).toContain("SANDBOX_USER=cubicle");
  });

  test("runCubicleBootstrapAndToolchainSync passes PEACH_API_KEY via /files and never in command argv", async () => {
    const written: Array<{ path: string; content: string }> = [];
    const commands: string[][] = [];
    await runCubicleBootstrapAndToolchainSync(
      {
        writeFile: async (_boxId, path, content) => {
          written.push({ path, content: String(content) });
        },
        execCommand: async (_boxId, params) => {
          commands.push(params.argv);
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
      },
      "box-1",
      { peachKey: "pk_super_secret_value", bootstrapBridge: true },
    );

    expect(written).toEqual([{ path: "/dev/shm/.peach-init.key", content: "pk_super_secret_value" }]);
    expect(commands).toHaveLength(1);
    const argvJoined = commands[0]!.join(" ");
    expect(argvJoined).not.toContain("pk_super_secret_value");
    expect(argvJoined).not.toContain(Buffer.from("pk_super_secret_value", "utf8").toString("base64"));
    expect(argvJoined).toContain("/usr/local/sbin/peach-bridge-bootstrap");
    expect(argvJoined).toContain("/dev/shm/.peach-init.key");
  });
});

describe("shell wrappers, env file & setup script", () => {
  test("buildEnvFileContent safely single-quotes values and skips invalid keys", () => {
    const content = buildEnvFileContent({
      GH_TOKEN: "abc'def",
      "bad-key": "ignored",
      PEACH_AGENT: "1",
    });
    expect(content).toContain("export GH_TOKEN='abc'\\''def'");
    expect(content).toContain("export PEACH_AGENT='1'");
    expect(content).not.toContain("bad-key");
  });

  test("wrapShellCommand supports PTY wrapping and ephemeral env sourcing", () => {
    const plain = wrapShellCommand("echo ok", { sourceEnvFile: true });
    expect(plain).toContain("/dev/shm/disposabl-env.sh");
    expect(plain).toContain("echo ok");

    const pty = wrapShellCommand("echo tty", { pty: true, sourceEnvFile: true });
    expect(pty).toContain("script -qefc");
    expect(pty).toContain("pty.spawn");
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
    expect(script).toContain("peach-canvas.service");
    expect(script).toContain("visual-capture");
    // Must upgrade an existing Peach CLI before attempting `peach runtime install`.
    const upgradeIdx = script.indexOf('"$SB_HOME/.local/bin/peach" upgrade');
    const runtimeIdx = script.indexOf("/usr/local/bin/peach runtime install");
    expect(upgradeIdx).toBeGreaterThan(-1);
    expect(runtimeIdx).toBeGreaterThan(upgradeIdx);
  });
});

describe("CLI devices auth helpers", () => {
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
});
