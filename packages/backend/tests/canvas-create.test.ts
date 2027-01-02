import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Id } from "../convex/_generated/dataModel";
import {
  CANVAS_STUDIO_PROXY_MARKER,
  CANVAS_STUDIO_PROXY_SCRIPT,
  CANVAS_STUDIO_PROXY_VERSION,
} from "../convex/agent/canvasStudioProxy";
import { createAppTool } from "../convex/agent/createApp";
import { studioPreviewReady } from "../convex/agent/sandboxCore";
import {
  journalDropsCheckpoint,
  journalTail,
  journalWriteKey,
} from "../convex/components/agent/journal";

test("studio requires a ready board through the authenticated guest route", async () => {
  const preview = { url: "https://preview.example/", token: "test-token" };
  for (const [response, ready] of [
    [new Response("Guest port unavailable", { status: 502 }), false],
    [new Response("Private preview"), false],
    [Response.json({ ok: true, boardReady: false }), false],
    [Response.json({ ok: true, boardReady: true }), true],
  ] as const) {
    const request = async (url: URL, init: RequestInit) => {
      expect(url.href).toBe("https://preview.example/__proxy_health");
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({ "X-Cubicle-Preview-Token": preview.token });
      return response;
    };
    expect(await studioPreviewReady(preview, request as typeof fetch)).toBe(ready);
  }
});

test("new app retries reuse the request key and cannot override the signed-in account", async () => {
  const calls: unknown[] = [];
  const ctx = {
    runAction: async (_ref: unknown, args: unknown) => {
      calls.push(args);
      return { status: "ready", slug: "orbit" };
    },
  } as Parameters<typeof createAppTool>[0];
  const create = (message: string, stopped = false) =>
    createAppTool(ctx, "owner" as Id<"users">, message, async () => stopped);
  const tool = create("msg1");
  const context = { signal: new AbortController().signal } as Parameters<typeof tool.execute>[1];
  const input = {
    name: "Orbit",
    platforms: ["web", "ios", "android"] as ("web" | "ios" | "android")[],
    userId: "other",
    visibility: "public",
    idempotencyKey: "forged",
  };
  expect(await tool.execute(input, context)).toMatchObject({ status: "ready" });
  await create("msg1").execute({ ...input, name: " orbit " }, context);
  await create("msg2").execute(input, context);
  expect(calls[0]).toEqual({
    userId: "owner",
    visibility: "private",
    name: "Orbit",
    platforms: input.platforms,
    idempotencyKey: "chat:msg1:orbit",
  });
  expect(calls[1]).toMatchObject({ idempotencyKey: "chat:msg1:orbit" });
  expect(calls[2]).toMatchObject({ idempotencyKey: "chat:msg2:orbit" });
  // Steered follow-up message advances the dynamic message id so a later same-name request gets a distinct key
  let activeMsg = "msg-steered-1";
  const dynamicTool = createAppTool(
    ctx,
    "owner" as Id<"users">,
    () => activeMsg,
    async () => false,
  );
  await dynamicTool.execute(input, context);
  activeMsg = "msg-steered-2";
  await dynamicTool.execute(input, context);
  expect(calls[3]).toMatchObject({ idempotencyKey: "chat:msg-steered-1:orbit" });
  expect(calls[4]).toMatchObject({ idempotencyKey: "chat:msg-steered-2:orbit" });
  await expect(create("msg3", true).execute(input, context)).rejects.toThrow();
  expect(calls).toHaveLength(5);
});

test("journal recovery drops oversized checkpoints on full reset until superseded", () => {
  const k1 = journalWriteKey("t1", "a", "none");
  const k2 = journalWriteKey("t2", "b", "tail");
  const k3 = journalWriteKey("t3", "c", "full");
  const rows = [
    { seq: 1, idempotencyKey: k1 },
    { seq: 2, idempotencyKey: k2 },
  ];
  expect(journalTail(rows).map((r) => r.seq)).toEqual([2]);
  expect(journalDropsCheckpoint(rows, "1")).toBe(false);
  const fullRows = [...rows, { seq: 3, idempotencyKey: k3 }, { seq: 4, idempotencyKey: k1 }];
  expect(journalTail(fullRows).map((r) => r.seq)).toEqual([3, 4]);
  expect(journalDropsCheckpoint(fullRows, "2")).toBe(true);
  // A later tail reset before saveCheckpoint advances must NOT resurrect the oversized checkpoint
  const afterLaterTailReset = [...fullRows, { seq: 5, idempotencyKey: k2 }];
  expect(journalDropsCheckpoint(afterLaterTailReset, "2")).toBe(true);
  // Once a fresh checkpoint advances through seq 4, the old checkpoint is gone
  expect(journalDropsCheckpoint(afterLaterTailReset, "4")).toBe(false);
});

async function pickFreePort(): Promise<number> {
  const srv = http.createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const addr = srv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

test("canvasStudioProxy v5 caches board health, switches preferred workspace, and unbuffers streams", async () => {
  expect(CANVAS_STUDIO_PROXY_VERSION).toBe("v5");
  expect(CANVAS_STUDIO_PROXY_MARKER).toContain("v5");

  const tmpHome = mkdtempSync(join(tmpdir(), "dsp-studio-proxy-v4-"));
  const oldBoardPort = 8910 + Math.floor(Math.random() * 200);
  const proxyPort = await pickFreePort();
  const token = "b".repeat(48);
  let healthHits = 0;

  const oldBoard = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      healthHits += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, appId: "old-app" }));
      return;
    }
    if (req.url === "/api/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.write("data: hello\n\n");
      const timer = setTimeout(() => res.end("data: bye\n\n"), 80);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    if (req.url === "/api/live/stream?slot=ios-17-pro") {
      res.writeHead(200, {
        "Content-Type": "multipart/x-mixed-replace; boundary=canvasframe",
        "Cache-Control": "no-store",
      });
      res.write("--canvasframe\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\nJPEG\r\n");
      const timer = setTimeout(() => res.end(), 80);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    if (req.url === "/api/boom") {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "bad gateway" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, url: req.url }));
  });
  await new Promise<void>((r) => oldBoard.listen(oldBoardPort, "127.0.0.1", () => r()));

  const oldInstDir = join(tmpHome, "workspace", "old-app", ".disposabl", "canvas", "old-app");
  mkdirSync(oldInstDir, { recursive: true });
  writeFileSync(
    join(oldInstDir, "instance.json"),
    JSON.stringify({
      pid: process.pid,
      port: oldBoardPort,
      appId: "old-app",
      authToken: token,
    }),
  );

  // Create a second workspace ("new-app") with no running board yet.
  const newWsDir = join(tmpHome, "workspace", "new-app");
  const newKitDir = join(newWsDir, "node_modules", "@disposabl", "kit", "canvas");
  mkdirSync(newKitDir, { recursive: true });
  const startedMarker = join(tmpHome, "new-app-started.txt");
  writeFileSync(
    join(newWsDir, "disposabl.json"),
    JSON.stringify({ slug: "new-app", name: "New App" }),
  );
  writeFileSync(
    join(newKitDir, "index.mjs"),
    `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(startedMarker)}, "started");`,
  );

  const scriptFile = join(tmpHome, "proxy.mjs");
  writeFileSync(scriptFile, CANVAS_STUDIO_PROXY_SCRIPT, "utf8");
  const proc = spawn(process.execPath, [scriptFile], {
    env: { ...process.env, HOME: tmpHome, CANVAS_STUDIO_PROXY_PORT: String(proxyPort) },
    stdio: "ignore",
  });

  try {
    const base = `http://127.0.0.1:${proxyPort}`;
    let h: Record<string, unknown> | null = null;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const r = await fetch(`${base}/__proxy_health`).catch(() => null);
      if (r?.ok) {
        h = (await r.json()) as Record<string, unknown>;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(h).toMatchObject({ ok: true, version: "v5", boardReady: true, appId: "old-app" });

    // Requests within 3s reuse cached board instead of re-probing /api/health
    const hitsAfterBoot = healthHits;
    expect((await fetch(`${base}/api/ping`)).status).toBe(200);
    expect((await fetch(`${base}/api/ping`)).status).toBe(200);
    expect(healthHits).toBe(hitsAfterBoot);

    // Streaming endpoints set X-Accel-Buffering: no and stream immediately
    const sseRes = await fetch(`${base}/api/events`);
    expect(sseRes.headers.get("x-accel-buffering")).toBe("no");
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(await sseRes.text()).toContain("data: hello");

    const mjpegRes = await fetch(`${base}/api/live/stream?slot=ios-17-pro`);
    expect(mjpegRes.headers.get("x-accel-buffering")).toBe("no");
    expect(mjpegRes.headers.get("content-type")).toContain("multipart/x-mixed-replace");
    expect(await mjpegRes.text()).toContain("--canvasframe");

    // Upstream 502 invalidates board cache so next lookup re-probes /api/health
    expect((await fetch(`${base}/api/boom`)).status).toBe(502);
    expect((await fetch(`${base}/api/ping`)).status).toBe(200);
    expect(healthHits).toBe(hitsAfterBoot + 1);

    // Selecting "new-app" while only "old-app" runs must NOT stay stuck on "old-app"
    const selRes = await fetch(`${base}/__proxy_select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appSlug: "new-app", autoStart: true }),
    });
    expect(selRes.status).toBe(200);
    expect(await selRes.json()).toMatchObject({
      ok: true,
      version: "v5",
      boardReady: false,
      boardStarting: true,
      appId: null,
      workspaceFound: true,
    });

    const markerDeadline = Date.now() + 4000;
    while (Date.now() < markerDeadline && !existsSync(startedMarker)) {
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(existsSync(startedMarker)).toBe(true);
  } finally {
    proc.kill("SIGKILL");
    await new Promise<void>((r) => oldBoard.close(() => r()));
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
