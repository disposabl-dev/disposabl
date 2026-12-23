import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  cubicleBoxName,
  CubicleClient,
  CubicleError,
  isIncompatibleMemoryError,
} from "../convex/agent/cubicleClient";
import { buildEnvFileContent, wrapShellCommand } from "../convex/agent/sandbox";
import { formatProviderLabel, resolveSandboxProvider } from "../convex/agent/sandboxProvider";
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
});

describe("cubicleBoxName & error helpers", () => {
  test("produces deterministic valid Cubicle Box names", () => {
    const a = cubicleBoxName("jd7abc123", "jd7abc123:disposabl-environment");
    const b = cubicleBoxName("jd7abc123", "jd7abc123:disposabl-environment");
    const c = cubicleBoxName("jd7xyz999", "jd7xyz999:disposabl-environment");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);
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
