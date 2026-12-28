#!/usr/bin/env bun
/** Disposabl Canvas — 10-device local simulator canvas (4 iOS + 4 Android + 2 Foldable iPhone Duos). */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { ServerWebSocket } from "bun";

export type Posture = "closed" | "book" | "open" | "laptop" | "tent";
export type Platform = "ios" | "android" | "duo";
export type DeviceSlot = {
  id: string;
  name: string;
  platform: Platform;
  device: string;
  spec: string;
  ptW: number;
  ptH: number;
  posture?: Posture;
  foldable?: boolean;
};

export const SLOTS: DeviceSlot[] = (
  [
    ["ios-17-pro", "iPhone 17 Pro", "ios", "iphone-17-pro", "402×874", 402, 874],
    ["ios-16", "iPhone 16", "ios", "iphone-16", "393×852", 393, 852],
    ["ios-se", "iPhone SE", "ios", "iphone-se", "375×667", 375, 667],
    ["ios-ipad-11", 'iPad Pro 11"', "ios", "ipad-pro-11", "834×1210", 834, 1210],
    ["and-pixel-10", "Pixel 10", "android", "pixel-10", "360×808", 360, 808],
    ["and-pixel-8-3btn", "Pixel 8 (3-Btn)", "android", "pixel-8-three-button", "411×914", 411, 914],
    ["and-s24", "Galaxy S24", "android", "galaxy-s24", "360×780", 360, 780],
    ["and-s24-ultra", "Galaxy S24 Ultra", "android", "galaxy-s24-ultra", "384×832", 384, 832],
    [
      "ios-duo-closed",
      "iPhone Duo (Closed)",
      "duo",
      "iphone-duo",
      "466×678 · closed",
      466,
      678,
      "closed",
    ],
    ["ios-duo-book", "iPhone Duo (Book)", "duo", "iphone-duo", "951×669 · book", 951, 669, "book"],
  ] as const
).map(([id, name, platform, device, spec, ptW, ptH, posture]) => ({
  id,
  name,
  platform,
  device,
  spec,
  ptW,
  ptH,
  ...(posture ? { posture, foldable: true } : {}),
}));

export const SLOT_IDS = new Set(SLOTS.map((s) => s.id));
export const POSTURES = new Set<Posture>(["closed", "book", "open", "laptop", "tent"]);
export const SIM_VERBS = new Set([
  "describe",
  "do",
  "find",
  "assert",
  "get",
  "device",
  "settings",
  "permissions",
  "location",
  "push",
  "state",
  "defaults",
  "reset",
  "camera",
  "perf",
  "shell",
  "mode",
  "wait",
  "storage",
  "test",
]);
const MUTATING_VERBS = new Set([
  "do",
  "device",
  "settings",
  "permissions",
  "location",
  "push",
  "defaults",
  "reset",
  "camera",
  "shell",
  "mode",
  "storage",
]);
const FORBIDDEN_FLAGS = new Set(["--sim", "--port", "--bridge-port"]);
const SERVER_VALUE_FLAGS = new Set([
  "--port",
  "--bridge-port",
  "--max-active",
  "--host",
  "--app-port",
  "--app-name",
  "--resolution",
  "--project-root",
]);
const SERVER_FLAGS = new Set([...SERVER_VALUE_FLAGS, "--no-open", "--open"]);

export function resolveSlotSelection<T extends { id: string; platform: Platform }>(
  items: readonly T[],
  sel: string | string[] | undefined,
): T[] {
  if (sel == null || sel === "all") return [...items];
  const parts = (Array.isArray(sel) ? sel : [sel])
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return [];
  const byId = new Map(items.map((i) => [i.id, i])),
    out: T[] = [],
    seen = new Set<string>();
  const add = (i: T) => {
    if (!seen.has(i.id)) {
      seen.add(i.id);
      out.push(i);
    }
  };
  for (const tok of parts) {
    if (tok === "all") items.forEach(add);
    else if (tok === "ios" || tok === "android" || tok === "duo")
      items.forEach((i) => {
        if (i.platform === tok) add(i);
      });
    else {
      const m = byId.get(tok);
      if (m) add(m);
    }
  }
  return out;
}

export function poolConcurrency(maxActive: number, totalSlots: number, targetCount: number) {
  if (targetCount <= 0) return 0;
  const cap = maxActive >= totalSlots ? 4 : Math.max(1, Math.min(2, maxActive - 1));
  return Math.min(cap, targetCount);
}

export function selectEvictionVictims<
  T extends {
    slot: { id: string };
    context?: unknown;
    status: string;
    appTarget: string | null;
    lastUsedAt: number;
  },
>(slots: Iterable<T>, targetId: string, maxActive: number): T[] {
  const live = [...slots].filter((s) => Boolean(s.context) && s.slot.id !== targetId);
  const excess = live.length - (maxActive - 1);
  if (excess <= 0) return [];
  return live
    .filter((s) => s.status !== "booting")
    .sort(
      (a, b) =>
        Number(Boolean(a.appTarget)) - Number(Boolean(b.appTarget)) || a.lastUsedAt - b.lastUsedAt,
    )
    .slice(0, excess);
}

export function buildChromiumLaunchArgs(platform: string, spki?: string): string[] {
  return [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--auto-accept-this-tab-capture",
    "--js-flags=--no-concurrent-marking",
    ...(platform === "linux"
      ? [
          "--enable-unsafe-webgpu",
          "--enable-unsafe-swiftshader",
          "--use-gl=angle",
          "--use-angle=swiftshader",
          "--enable-features=CDPScreenshotNewSurface,Vulkan",
          "--use-vulkan=swiftshader",
          "--use-webgpu-adapter=swiftshader",
          "--disable-vulkan-surface",
          "--ignore-gpu-blocklist",
          "--disable-lcd-text",
          "--font-render-hinting=none",
        ]
      : [
          "--use-angle=metal",
          "--enable-gpu",
          "--enable-gpu-rasterization",
          "--ignore-gpu-blocklist",
          "--enable-unsafe-webgpu",
        ]),
    ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []),
  ];
}

export function validateSimArgs(
  raw: unknown,
): { ok: true; args: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || !raw.length)
    return { ok: false, error: "Non-empty simulator args[] array is required." };
  const args: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.length || item.includes("\0"))
      return { ok: false, error: "Simulator args must be non-empty strings without NUL bytes." };
    if (FORBIDDEN_FLAGS.has(item) || /^--(sim|port|bridge-port)=/.test(item))
      return {
        ok: false,
        error: `Flag "${item}" is managed by Disposabl Canvas and cannot be overridden.`,
      };
    args.push(item);
  }
  return SIM_VERBS.has(args[0]!)
    ? { ok: true, args }
    : { ok: false, error: `Unsupported simulator command "${args[0]}".` };
}

const HOME = os.homedir(),
  RUNTIME_HOME = process.env.PEACH_HOME || path.join(HOME, ".peach");
const RUNTIME_BIN = existsSync(path.join(HOME, ".local/bin/peach"))
  ? path.join(HOME, ".local/bin/peach")
  : existsSync("/usr/local/bin/peach")
    ? "/usr/local/bin/peach"
    : "peach";
const ENV_WITH_PATH = {
  ...process.env,
  PATH: `${path.join(HOME, ".bun/bin")}:${path.join(HOME, ".local/bin")}:/usr/local/bin:${process.env.PATH ?? ""}`,
};
const getFlag = (argv: string[], name: string) => {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith(`${name}=`)) return a.slice(name.length + 1) || undefined;
    if (a === name) return argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[i + 1] : undefined;
  }
  return undefined;
};
const readFirstJson = <T>(paths: string[]): { data: T; file: string } | null => {
  for (const file of paths)
    if (existsSync(file))
      try {
        return { data: JSON.parse(readFileSync(file, "utf8")) as T, file };
      } catch {}
  return null;
};
async function runRuntime(
  args: string[],
  timeoutMs = 25000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const proc = Bun.spawn([RUNTIME_BIN, ...args], {
      env: ENV_WITH_PATH,
      stdout: "pipe",
      stderr: "pipe",
    }),
    timer = setTimeout(() => proc.kill("SIGTERM"), timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { ok: code === 0, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

const HELP = `Disposabl Canvas — 10-device local simulator canvas (4 iOS + 4 Android + 2 Foldable Duos)
Usage:
  disposabl-canvas [serve] [--port 7670] [--app-port <port>] [--resolution low|medium|high] [--max-active <n>] [--no-open]
  disposabl-canvas status|load|clear|capture|record|stop [options]
  disposabl-canvas [slotId] <sim-cmd> [args...] | --slots <sel> <sim-cmd> [args...]`;

async function runLocalCli(rawArgv: string[]) {
  const first = rawArgv[0];
  if (first === "-h" || first === "--help" || first === "help") {
    console.log(HELP);
    process.exit(0);
  }
  const port = Number(getFlag(rawArgv, "--port") ?? 7670),
    base = `http://127.0.0.1:${port}`;
  const api = async <T = unknown>(route: string, body?: unknown): Promise<T> => {
    const res = await fetch(
      `${base}${route}`,
      body === undefined
        ? undefined
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json as { error?: string }).error || `HTTP ${res.status}`);
    return json as T;
  };
  try {
    if (first === "status") {
      const data = await api<{
        bridgePort: number;
        items: Array<{
          id: string;
          simId: string | null;
          status: string;
          appLabel: string | null;
          posture: string | null;
        }>;
      }>("/health");
      if (rawArgv.includes("--json")) console.log(JSON.stringify(data, null, 2));
      else {
        console.log(`Disposabl Canvas (:${port}, bridge :${data.bridgePort})`);
        for (const it of data.items)
          console.log(
            `  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${(it.appLabel ?? "Blank Home").padEnd(16)} ${it.simId ?? "-"}${it.posture ? ` [${it.posture}]` : ""}`,
          );
      }
    } else if (first === "load") {
      const target = rawArgv[1];
      if (!target || target.startsWith("--"))
        throw new Error(
          "Usage: disposabl-canvas load <port|url> [--slots ...] [--app-name <name>]",
        );
      console.log(
        JSON.stringify(
          await api("/api/load", {
            target,
            slots: getFlag(rawArgv, "--slots") ?? "all",
            appName: getFlag(rawArgv, "--app-name"),
          }),
          null,
          2,
        ),
      );
    } else if (first === "clear")
      console.log(
        JSON.stringify(
          await api("/api/clear", { slots: getFlag(rawArgv, "--slots") ?? "all" }),
          null,
          2,
        ),
      );
    else if (first === "capture") {
      const res = await api<{ files: Array<{ id: string; path: string; bytes: number }> }>(
        "/api/capture",
        {
          dir: getFlag(rawArgv, "--dir") ?? "/tmp/disposabl-canvas-shots",
          slots: getFlag(rawArgv, "--slots") ?? "all",
          fresh: rawArgv.includes("--fresh"),
        },
      );
      for (const f of res.files)
        console.log(`${f.id}\t${f.path}\t(${Math.round(f.bytes / 1024)} KB)`);
    } else if (first === "record") {
      const id = rawArgv[1] && !rawArgv[1].startsWith("--") ? rawArgv[1] : "ios-17-pro",
        duration = Math.max(2, Math.min(30, Number(getFlag(rawArgv, "--duration") ?? 5) || 5));
      const res = await api<{ id: string; path: string; bytes: number }>("/api/record", {
        id,
        output: getFlag(rawArgv, "--output") ?? "/tmp/disposabl-canvas.mp4",
        duration,
      });
      console.log(`${res.id}\t${res.path}\t(${Math.round(res.bytes / 1024)} KB)`);
    } else if (first === "stop") {
      await api("/api/stop", {}).catch(() => {});
      console.log(`Stopped Disposabl Canvas on :${port}.`);
    } else {
      let id: string | undefined,
        slots: string | undefined,
        i = 0;
      for (; i < rawArgv.length; i++) {
        const a = rawArgv[i]!;
        const opt = /^--(port|slot|slots)(?:=(.*))?$/.exec(a);
        if (opt && (opt[2] !== undefined || rawArgv[i + 1])) {
          const val = opt[2] ?? rawArgv[++i]!;
          if (opt[1] === "slot") id = val;
          else if (opt[1] === "slots") slots = val;
        } else if (!id && !slots && SLOT_IDS.has(a)) {
          id = a;
        } else break;
      }
      const simArgs = rawArgv.slice(i);
      if (!simArgs.length) throw new Error(HELP);
      const res = await api<{ ok: boolean; results: Array<{ id: string; output: string }> }>(
        "/api/sim",
        { ...(slots ? { slots } : { id: id ?? "ios-17-pro" }), args: simArgs },
      );
      if (res.results.length === 1) {
        const out = res.results[0]!.output.trim();
        if (out) console.log(out);
      } else
        for (const r of res.results)
          console.log(`=== ${r.id} ===\n${r.output.trim() || "(no output)"}`);
      if (!res.ok) process.exit(1);
    }
    process.exit(0);
  } catch (err) {
    console.error(
      `disposabl-canvas ${first} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}

function startCanvasServer(rawArgv: string[]) {
  const args = rawArgv[0] === "serve" ? rawArgv.slice(1) : rawArgv;
  const appTarget: string | null =
    getFlag(args, "--app-port") ??
    args.find((a, i) => /^\d+$/.test(a) && !SERVER_VALUE_FLAGS.has(args[i - 1] ?? "")) ??
    null;
  const appName = getFlag(args, "--app-name") ?? null,
    canvasPort = Number(getFlag(args, "--port") ?? 7670),
    bridgePort = Number(getFlag(args, "--bridge-port") ?? 7668);
  const canvasHost =
    getFlag(args, "--host") ?? (process.platform === "linux" ? "0.0.0.0" : "127.0.0.1");
  const resolution = (getFlag(args, "--resolution") ??
    (process.platform === "linux" ? "low" : "medium")) as "low" | "medium" | "high";
  const shouldOpen = args.includes("--open")
    ? true
    : args.includes("--no-open")
      ? false
      : process.platform === "darwin";
  const maxActive = Math.max(
    1,
    Math.min(
      SLOTS.length,
      Number(getFlag(args, "--max-active") ?? (os.totalmem() >= 14 * 1024 ** 3 ? SLOTS.length : 4)),
    ),
  );

  type PwPage = {
    goto: (u: string, o?: Record<string, unknown>) => Promise<unknown>;
    title: () => Promise<string>;
    bringToFront: () => Promise<void>;
    screenshot: (o?: Record<string, unknown>) => Promise<Buffer>;
    close: () => Promise<void>;
  };
  type PwContext = { newPage: () => Promise<PwPage>; close: () => Promise<void> };
  type PwBrowser = {
    newContext: (o: Record<string, unknown>) => Promise<PwContext>;
    close: () => Promise<void>;
  };
  type SlotState = {
    slot: DeviceSlot;
    context?: PwContext;
    page?: PwPage;
    simId: string | null;
    status: "idle" | "booting" | "ready" | "standby" | "error";
    appTarget: string | null;
    appLabel: string | null;
    posture?: Posture;
    ptW: number;
    ptH: number;
    error?: string;
    lastErrors: string;
    lastUsedAt: number;
    touched: boolean;
    loadGen: number;
    frameBase64?: string;
    frameHash?: bigint;
    busy: Promise<void>;
  };
  type WsData = { kind: "ui" } | { kind: "tunnel"; port: number; tunnelId: string };
  type TunnelEntry = {
    port: number;
    tunnelId: string;
    ws: ServerWebSocket<WsData>;
    proxy: ReturnType<typeof Bun.serve>;
    pending: Map<
      string,
      {
        resolve: (r: Response) => void;
        reject: (e: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    >;
  };

  const PRIMARY_HOT_IDS = new Set(["ios-17-pro", "and-pixel-10", "ios-duo-closed", "ios-duo-book"]);
  const HOP_HEADERS = new Set([
    "host",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "content-encoding",
    "accept-encoding",
  ]);
  const slotStates = new Map<string, SlotState>(
    SLOTS.map((slot) => [
      slot.id,
      {
        slot,
        simId: null,
        status: "idle",
        appTarget: null,
        appLabel: null,
        posture: slot.posture,
        ptW: slot.ptW,
        ptH: slot.ptH,
        lastErrors: "no errors captured",
        lastUsedAt: 0,
        touched: false,
        loadGen: 0,
        busy: Promise.resolve(),
      },
    ]),
  );
  const clients = new Set<ServerWebSocket<WsData>>(),
    tunnels = new Map<number, TunnelEntry>();
  let focusedSlotId: string | null = null,
    sharedBrowser: PwBrowser | null = null,
    browserLaunchPromise: Promise<void> | null = null,
    shuttingDown = false,
    contextGate: Promise<void> = Promise.resolve();
  const withContextGate = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = contextGate.then(fn, fn);
    contextGate = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  let bridgeMeta: {
    bridgePort: number;
    activeRuntime: string;
    spki?: string;
    fetchProxyPort?: number;
  } | null = null;

  const enqueueSlot = <T>(id: string, fn: (st: SlotState) => Promise<T>): Promise<T> => {
    const st = slotStates.get(id)!,
      next = st.busy.then(
        () => fn(st),
        () => fn(st),
      );
    st.busy = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const runPool = async (slots: SlotState[], worker: (st: SlotState) => Promise<void>) => {
    let i = 0;
    const ordered =
      maxActive >= SLOTS.length
        ? slots
        : [
            ...slots.filter((s) => !PRIMARY_HOT_IDS.has(s.slot.id)),
            ...slots.filter((s) => PRIMARY_HOT_IDS.has(s.slot.id)),
          ];
    await Promise.all(
      Array.from({ length: poolConcurrency(maxActive, SLOTS.length, ordered.length) }, async () => {
        while (i < ordered.length) await worker(ordered[i++]!);
      }),
    );
  };
  const resolveSlots = (sel: string | string[] | undefined) =>
    resolveSlotSelection(SLOTS, sel).map((slot) => slotStates.get(slot.id)!);
  const serializeSlot = (st: SlotState, includeFrame = false) => ({
    id: st.slot.id,
    name: st.slot.name,
    platform: st.slot.platform,
    device: st.slot.device,
    simId: st.simId,
    status: st.status,
    appTarget: st.appTarget,
    appLabel: st.appLabel,
    posture: st.posture ?? null,
    ptW: st.ptW,
    ptH: st.ptH,
    error: st.error ?? null,
    ...(includeFrame ? { frame: st.frameBase64 ?? null } : {}),
  });
  const pushSlot = (st: SlotState, includeFrame = false) => {
    const payload = JSON.stringify({ type: "slot", ...serializeSlot(st, includeFrame) });
    for (const ws of clients)
      try {
        ws.send(payload);
      } catch {
        clients.delete(ws);
      }
  };
  const runSim = (simId: string, simArgs: string[], timeoutMs = 25000) =>
    runRuntime(["--sim", simId, "--port", String(bridgeMeta!.bridgePort), ...simArgs], timeoutMs);

  function stopTunnel(
    port: number,
    optsStop?: {
      expectedWs?: ServerWebSocket<WsData>;
      expectedTunnelId?: string;
      closeReason?: string;
    },
  ): boolean {
    const entry = tunnels.get(port);
    if (
      !entry ||
      (optsStop?.expectedWs && entry.ws !== optsStop.expectedWs) ||
      (optsStop?.expectedTunnelId && entry.tunnelId !== optsStop.expectedTunnelId)
    )
      return false;
    tunnels.delete(port);
    try {
      entry.proxy.stop(true);
    } catch {}
    for (const p of entry.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("Reverse tunnel disconnected"));
    }
    entry.pending.clear();
    if (optsStop?.closeReason) {
      try {
        entry.ws.send(JSON.stringify({ type: "stopped", port, reason: optsStop.closeReason }));
      } catch {}
      try {
        entry.ws.close(1000, optsStop.closeReason.slice(0, 120));
      } catch {}
    }
    return true;
  }

  function startTunnel(port: number, tunnelId: string, ws: ServerWebSocket<WsData>) {
    stopTunnel(port, { closeReason: `Replaced by a newer tunnel on port ${port}` });
    const pending: TunnelEntry["pending"] = new Map();
    const proxy = Bun.serve({
      port,
      hostname: "127.0.0.1",
      idleTimeout: 60,
      async fetch(req) {
        if (tunnels.get(port)?.ws !== ws)
          return new Response("Reverse tunnel not connected", { status: 502 });
        const reqUrl = new URL(req.url),
          id = crypto.randomUUID(),
          headers: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          if (!HOP_HEADERS.has(k.toLowerCase())) headers[k] = v;
        });
        const bodyBase64 =
          req.method !== "GET" && req.method !== "HEAD"
            ? Buffer.from(await req.arrayBuffer()).toString("base64")
            : "";
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve(new Response("Reverse tunnel request timed out", { status: 504 }));
          }, 45000);
          pending.set(id, { resolve, reject, timer });
          try {
            ws.send(
              JSON.stringify({
                type: "req",
                id,
                method: req.method,
                path: reqUrl.pathname + reqUrl.search,
                headers,
                bodyBase64,
              }),
            );
          } catch {
            clearTimeout(timer);
            pending.delete(id);
            resolve(new Response("Reverse tunnel send failed", { status: 502 }));
          }
        });
      },
    });
    tunnels.set(port, { port, tunnelId, ws, proxy, pending });
    ws.send(JSON.stringify({ type: "ready", port, tunnelId }));
  }

  function readBridgeMetadata() {
    const found = readFirstJson<{ bridgePort?: number; activeRuntime?: string }>([
      path.join(RUNTIME_HOME, "daemon.json"),
      "/run/peachd/daemon.json",
      "/var/lib/peachd/.peach/daemon.json",
    ]);
    const resolvedPort = found?.data.bridgePort ?? bridgePort,
      daemonDir = found ? path.dirname(found.file) : RUNTIME_HOME;
    let activeRuntime = found?.data.activeRuntime ?? "";
    if (!activeRuntime && existsSync(path.join(RUNTIME_HOME, "runtimes")))
      activeRuntime =
        readdirSync(path.join(RUNTIME_HOME, "runtimes"))
          .filter((d) => !d.startsWith("."))
          .sort()
          .at(-1) ?? "";
    if (!activeRuntime)
      throw new Error(`No installed simulator runtime found under ${RUNTIME_HOME}/runtimes.`);
    const ft = readFirstJson<{ spki?: string; port?: number }>([
      path.join(daemonDir, "fetch-transport", `${resolvedPort}.json`),
      path.join(RUNTIME_HOME, "fetch-transport", `${resolvedPort}.json`),
      `/run/peachd/fetch-transport-${resolvedPort}.json`,
    ])?.data;
    return { bridgePort: resolvedPort, activeRuntime, spki: ft?.spki, fetchProxyPort: ft?.port };
  }

  function buildTargetUrl(
    meta: NonNullable<typeof bridgeMeta>,
    slot: DeviceSlot,
    posture: Posture | undefined,
    target: string | null,
  ) {
    const baseOrigin = `http://${Buffer.from(meta.activeRuntime).toString("hex")}.runtime.localhost:${meta.bridgePort}`;
    const qs = new URLSearchParams({
      device: slot.device,
      renderResolution: resolution,
      orientation: posture === "open" ? "landscape" : "portrait",
      landscapeSide: "left",
    });
    if (posture) {
      qs.set("posture", posture);
      qs.set("rest", posture);
    }
    if (meta.fetchProxyPort) qs.set("fetchProxyOrigin", `https://127.0.0.1:${meta.fetchProxyPort}`);
    if (!target) return `${baseOrigin}/?${qs}`;
    if (/^\d+$/.test(target)) {
      qs.set("bundle", `http://127.0.0.1:${target}/native.bundle?host=peach&hot=false`);
      return `${baseOrigin}/rn/${target}?${qs}`;
    }
    const u = new URL(target);
    qs.set(
      "bundle",
      u.pathname && u.pathname !== "/"
        ? target
        : `${target.replace(/\/+$/, "")}/native.bundle?host=peach&hot=false`,
    );
    return `${baseOrigin}${u.port ? `/rn/${u.port}` : "/rn"}?${qs}`;
  }

  async function ensureSharedBrowser() {
    if (sharedBrowser && bridgeMeta) return;
    if (browserLaunchPromise) return browserLaunchPromise;
    browserLaunchPromise = (async () => {
      for (let i = 0; i < 40 && !bridgeMeta; i++) {
        try {
          const meta = readBridgeMetadata();
          if (
            await fetch(`http://127.0.0.1:${meta.bridgePort}/`, {
              signal: AbortSignal.timeout(1000),
            }).catch(() => null)
          ) {
            bridgeMeta = meta;
            break;
          }
        } catch {}
        await Bun.sleep(500);
      }
      bridgeMeta ??= readBridgeMetadata();
      const pwBase = path.join(RUNTIME_HOME, "playwright-core"),
        pwVer = existsSync(pwBase)
          ? readdirSync(pwBase)
              .filter((d) => existsSync(path.join(pwBase, d, "node_modules/playwright-core")))
              .sort()
              .at(-1)
          : undefined;
      if (!pwVer) throw new Error(`Playwright not found under ${pwBase}.`);
      const { chromium } = createRequire(import.meta.url)(
        path.join(pwBase, pwVer, "node_modules/playwright-core"),
      ) as { chromium: { launch: (o: Record<string, unknown>) => Promise<PwBrowser> } };
      sharedBrowser = await chromium.launch({
        headless: true,
        args: buildChromiumLaunchArgs(process.platform, bridgeMeta.spki),
      });
    })();
    try {
      await browserLaunchPromise;
    } finally {
      browserLaunchPromise = null;
    }
  }

  const commitFrame = (st: SlotState, bytes: Buffer): Buffer => {
    if (!st.context) return bytes;
    const hash = Bun.hash(bytes);
    const statusChanged = st.status !== "ready" || Boolean(st.error);
    st.status = "ready";
    st.error = undefined;
    if (hash !== st.frameHash) {
      st.frameHash = hash;
      st.frameBase64 = bytes.toString("base64");
      pushSlot(st, true);
    } else if (statusChanged) {
      pushSlot(st, false);
    }
    return bytes;
  };
  async function captureSlotFrame(st: SlotState, preferInProcess = true): Promise<Buffer | null> {
    if (!bridgeMeta) return null;
    const shotPage = async () => {
      if (!st.page) return null;
      try {
        const b = await st.page.screenshot({ type: "png" });
        return b.byteLength > 1000 ? commitFrame(st, b) : null;
      } catch {
        return null;
      }
    };
    if (preferInProcess) {
      const b = await shotPage();
      if (b) return b;
    }
    if (st.simId) {
      const out = `/tmp/disposabl-canvas-${canvasPort}-${st.slot.id}.png`;
      if ((await runSim(st.simId, ["screenshot", out], 12000)).ok && existsSync(out)) {
        const b = Buffer.from(await Bun.file(out).arrayBuffer());
        if (b.byteLength > 1000) return commitFrame(st, b);
      }
    }
    return preferInProcess ? null : shotPage();
  }
  async function waitForSimId(page: PwPage, timeoutMs = 15000): Promise<string | null> {
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
      try {
        const m = (await page.title()).match(
          /\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i,
        );
        if (m) return m[1]!;
      } catch {}
      await Bun.sleep(200);
    }
    return null;
  }
  async function navigateSlot(st: SlotState, target: string | null, label?: string | null) {
    await ensureSharedBrowser();
    if (!sharedBrowser || !bridgeMeta) return;
    st.status = "booting";
    st.error = undefined;
    st.appTarget = target;
    st.appLabel = target ? label || (/^\d+$/.test(target) ? `:${target}` : target) : null;
    pushSlot(st, false);
    try {
      if (st.context) {
        await withContextGate(async () => {
          const ctx = st.context;
          st.context = st.page = undefined;
          st.simId = null;
          await ctx?.close().catch(() => {});
        });
      }
      const acquireDeadline = Date.now() + 30_000;
      for (;;) {
        const acquired = await withContextGate(async () => {
          if (maxActive < SLOTS.length) {
            const liveCount = [...slotStates.values()].filter(
              (s) => Boolean(s.context) && s.slot.id !== st.slot.id,
            ).length;
            const victims = selectEvictionVictims(slotStates.values(), st.slot.id, maxActive);
            for (const v of victims) {
              const ctx = v.context;
              v.context = v.page = undefined;
              v.simId = null;
              if (v.status === "ready") {
                v.status = "standby";
                pushSlot(v, false);
              }
              await ctx?.close().catch(() => {});
            }
            if (liveCount - victims.length >= maxActive) return false;
          }
          st.context = await sharedBrowser!.newContext({
            viewport: { width: 460, height: 920 },
            ignoreHTTPSErrors: true,
            deviceScaleFactor: resolution === "low" ? 1 : 2,
          });
          st.page = await st.context.newPage();
          st.lastUsedAt = Date.now();
          return true;
        });
        if (acquired) break;
        if (Date.now() >= acquireDeadline)
          throw new Error(`Timed out waiting for a free simulator slot (maxActive=${maxActive}).`);
        await Bun.sleep(200);
      }
      await st.page!.bringToFront();
      await st.page!.goto(buildTargetUrl(bridgeMeta, st.slot, st.posture, target), {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
      st.simId = await waitForSimId(st.page!, 18000);
      if (st.simId && target) {
        await Bun.sleep(600);
        for (let a = 0; a < 2; a++) {
          if ((await runSim(st.simId, ["wait", "ready", "--max-ms", "20000"], 25000)).ok) break;
          const nextId = await waitForSimId(st.page!, 3000);
          if (nextId && nextId !== st.simId) st.simId = nextId;
          await Bun.sleep(800);
        }
      } else await Bun.sleep(1800);
      const frame = await captureSlotFrame(st);
      if (!frame) throw new Error("Failed to capture simulator screen");
      if (st.simId) {
        const err = await runSim(st.simId, ["get", "errors", "5"], 8000);
        st.lastErrors = (err.stdout || err.stderr).trim() || "no errors captured";
      }
      st.lastUsedAt = Date.now();
    } catch (err) {
      if (st.context) {
        await withContextGate(async () => {
          const ctx = st.context;
          st.context = st.page = undefined;
          st.simId = null;
          await ctx?.close().catch(() => {});
        });
      }
      st.status = "error";
      st.error = err instanceof Error ? err.message.slice(0, 140) : String(err);
      pushSlot(st, false);
    }
  }
  const ensureSlotActive = async (st: SlotState) =>
    st.context && st.simId && st.status === "ready"
      ? ((st.lastUsedAt = Date.now()), true)
      : (await navigateSlot(st, st.appTarget, st.appLabel), Boolean(st.simId));
  async function applyPosture(s: SlotState, posture: Posture) {
    s.posture = posture;
    s.ptW = posture === "closed" ? 466 : 951;
    s.ptH = posture === "closed" ? 678 : 669;
    if ((await ensureSlotActive(s)) && s.simId && bridgeMeta) {
      const res = await runSim(s.simId, ["device", "posture", posture]);
      await Bun.sleep(260);
      await captureSlotFrame(s);
      return { ok: res.ok, output: res.stdout || res.stderr };
    }
    return { ok: false, output: `slot '${s.slot.id}' failed to activate` };
  }
  async function handleShutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (sharedBrowser) {
      await sharedBrowser.close().catch(() => {});
      sharedBrowser = null;
    }
    for (const p of [...tunnels.keys()]) stopTunnel(p, { closeReason: "Disposabl Canvas stopped" });
    process.exit(0);
  }
  process.on("SIGINT", handleShutdown);
  process.on("SIGTERM", handleShutdown);
  setInterval(() => {
    if (clients.size && focusedSlotId) {
      const st = slotStates.get(focusedSlotId);
      if (st?.status === "ready") void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s, true));
    }
  }, 600);
  setInterval(() => {
    if (clients.size)
      for (const st of slotStates.values())
        if (st.slot.id !== focusedSlotId && st.status === "ready")
          void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s, true));
  }, 4000);

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Disposabl · 10-Device Canvas</title><style>:root{--bg:#141418;--dot:rgba(255,255,255,.085);--panel:rgba(24,24,30,.94);--pb:rgba(255,255,255,.11);--sb:rgba(255,255,255,.025);--sbr:rgba(255,255,255,.09);--tx:#f4f4f7;--mu:#9898a8;--ac:#0d99ff;--as:rgba(13,153,255,.18);--ios:#38bdf8;--and:#4ade80;--duo:#c084fc;--bz:#0a0a0d;--br:rgba(255,255,255,.16);--sh:0 26px 64px rgba(0,0,0,.55)}body.light{--bg:#eaebef;--dot:rgba(0,0,0,.11);--panel:rgba(255,255,255,.94);--pb:rgba(0,0,0,.1);--sb:rgba(255,255,255,.45);--sbr:rgba(0,0,0,.09);--tx:#16161a;--mu:#606070;--bz:#18181f;--br:rgba(0,0,0,.2);--sh:0 20px 50px rgba(15,23,42,.18)}*{box-sizing:border-box;user-select:none}button,input{font-family:inherit}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--bg);color:var(--tx);font-family:-apple-system,BlinkMacSystemFont,"Inter","SF Pro Text",sans-serif;-webkit-font-smoothing:antialiased}#viewport{position:fixed;inset:0;overflow:hidden;cursor:grab;background:var(--bg) radial-gradient(circle,var(--dot) 1.25px,transparent 1.25px);background-size:24px 24px}#viewport.panning{cursor:grabbing}#world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}.section-box{position:absolute;border-radius:28px;background:var(--sb);border:1.5px solid var(--sbr);pointer-events:none}.section-label{position:absolute;top:-40px;left:4px;display:inline-flex;align-items:center;gap:8px;font-weight:700;font-size:13px;line-height:1;color:var(--tx);background:var(--panel);border:1px solid var(--pb);padding:6px 14px;border-radius:999px;backdrop-filter:blur(14px)}.section-dot{width:8px;height:8px;border-radius:999px}.device-frame{position:absolute;display:flex;flex-direction:column}.device-frame.selected .bezel{outline:2.5px solid var(--ac);outline-offset:6px}.device-frame.interactive .bezel{outline:3px solid #22c55e;outline-offset:6px}.frame-header{height:38px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 4px;cursor:move}.frame-title-wrap,.frame-actions{display:flex;align-items:center;gap:6px;min-width:0}.frame-actions{gap:4px;flex-shrink:0}.live-dot{width:7px;height:7px;border-radius:999px;background:#64748b;flex-shrink:0}.live-dot.booting{background:#f59e0b;animation:pulse 1s ease-in-out infinite}.live-dot.ready{background:#22c55e;box-shadow:0 0 8px rgba(34,197,94,.7)}.live-dot.standby{background:#38bdf8;box-shadow:0 0 6px rgba(56,189,248,.55)}.live-dot.error{background:#ef4444}@keyframes pulse{0%,100%{opacity:.35}50%{opacity:1}}@keyframes spin{to{transform:rotate(360deg)}}@keyframes ripple{to{transform:translate(-50%,-50%) scale(1.7);opacity:0}}.platform-pill{font-weight:700;font-size:10px;line-height:1.2;text-transform:uppercase;letter-spacing:.05em;padding:2px 6px;border-radius:6px;flex-shrink:0}.platform-pill.ios{background:rgba(56,189,248,.16);color:var(--ios)}.platform-pill.android{background:rgba(74,222,128,.16);color:var(--and)}.platform-pill.duo{background:rgba(192,132,252,.18);color:var(--duo)}.app-pill{font-weight:600;font-size:10px;line-height:1.2;padding:2px 6px;border-radius:6px;background:rgba(128,128,150,.16);color:var(--mu);white-space:nowrap}.app-pill.loaded{background:var(--as);color:var(--ac)}.frame-title{font-weight:600;font-size:13px;line-height:1.2;white-space:nowrap}.frame-spec{font-size:11px;color:var(--mu);white-space:nowrap}.mini-btn{appearance:none;border:1px solid var(--pb);background:var(--panel);color:var(--tx);font-weight:600;font-size:11px;line-height:1.2;padding:3px 7px;border-radius:7px;cursor:pointer}.mini-btn:hover,.mini-btn.active{border-color:var(--ac);color:var(--ac)}.mini-btn.active{background:var(--as)}.bezel{position:relative;padding:10px;border-radius:34px;background:var(--bz);border:1.5px solid var(--br);box-shadow:var(--sh);transition:width .2s,height .2s}.bezel.tablet{border-radius:26px;padding:12px}.bezel.foldable{border-radius:24px}.screen-wrap{position:relative;width:100%;height:100%;border-radius:24px;overflow:hidden;background:#121218}.bezel.tablet .screen-wrap{border-radius:16px}.bezel.foldable .screen-wrap{border-radius:14px}.screen-wrap img.screen{display:block;width:100%;height:100%;object-fit:cover;pointer-events:none}.device-frame.interactive .screen-wrap{cursor:pointer}.stage-overlay{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:var(--mu);font-size:12px;background:rgba(16,16,22,.82);padding:16px;text-align:center}.stage-overlay.hidden{display:none}.spinner{width:22px;height:22px;border-radius:999px;border:2px solid var(--pb);border-top-color:var(--ac);animation:spin .75s linear infinite}.enter-hint{position:absolute;bottom:14px;left:50%;transform:translateX(-50%) translateY(4px);opacity:0;transition:opacity .15s,transform .15s;background:rgba(16,16,22,.92);color:#fff;font-weight:600;font-size:11px;line-height:1.2;padding:5px 11px;border-radius:999px;border:1px solid rgba(255,255,255,.16);pointer-events:none;white-space:nowrap;z-index:6}.screen-wrap:hover .enter-hint{opacity:1;transform:translateX(-50%)}.device-frame.interactive .enter-hint{display:none}.tap-ripple{position:absolute;width:28px;height:28px;border-radius:999px;border:2px solid #22c55e;background:rgba(34,197,94,.25);transform:translate(-50%,-50%) scale(.5);pointer-events:none;z-index:10;animation:ripple .4s ease-out forwards}#topbar{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:100;display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:14px;background:var(--panel);border:1px solid var(--pb);backdrop-filter:blur(18px);box-shadow:0 12px 32px rgba(0,0,0,.34);max-width:calc(100vw - 24px);flex-wrap:wrap}.brand{display:flex;align-items:center;gap:7px;padding:0 6px 0 4px;font-weight:700;font-size:13px;line-height:1;white-space:nowrap}.brand-dot{width:9px;height:9px;border-radius:999px;background:#22c55e;box-shadow:0 0 10px rgba(34,197,94,.7)}.sep{width:1px;height:20px;background:var(--pb)}.seg{display:inline-flex;background:rgba(128,128,150,.12);padding:2px;border-radius:9px;gap:2px}.seg button,.tool-btn{appearance:none;border:0;background:transparent;color:var(--mu);font-weight:600;font-size:12px;line-height:1;padding:5px 9px;border-radius:7px;cursor:pointer;white-space:nowrap}.seg button:hover,.tool-btn:hover{color:var(--tx)}.seg button.active{background:var(--ac);color:#fff}.tool-btn{border:1px solid var(--pb);color:var(--tx)}.app-input{width:112px;padding:5px 8px;border-radius:7px;font-size:12px;border:1px solid var(--pb);background:rgba(128,128,150,.12);color:var(--tx);user-select:text}#hud{position:fixed;bottom:14px;left:14px;right:14px;z-index:100;display:flex;align-items:center;justify-content:space-between;pointer-events:none}.hud-pill{pointer-events:auto;display:inline-flex;align-items:center;gap:8px;padding:7px 12px;border-radius:12px;background:var(--panel);border:1px solid var(--pb);backdrop-filter:blur(18px);font-size:12px;color:var(--mu);box-shadow:0 8px 24px rgba(0,0,0,.25)}.hud-pill strong{color:var(--tx)}.zoom-val{min-width:44px;text-align:center;font-weight:700;color:var(--tx);font-variant-numeric:tabular-nums}#interact-banner{display:none;position:fixed;bottom:62px;left:50%;transform:translateX(-50%);z-index:110;background:rgba(22,163,74,.94);color:#fff;font-weight:600;font-size:12px;line-height:1;padding:7px 14px;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,.35);align-items:center;gap:10px}#interact-banner.show{display:inline-flex}#interact-banner button{border:0;background:rgba(255,255,255,.22);color:#fff;font-weight:700;font-size:11px;line-height:1;padding:3px 9px;border-radius:999px;cursor:pointer}</style></head><body><div id="topbar"><div class="brand"><span class="brand-dot"></span><span>Disposabl Canvas</span></div><div class="sep"></div><div class="seg" id="filter-seg"><button data-filter="all" class="active">All (10)</button><button data-filter="ios">iOS (4)</button><button data-filter="android">Android (4)</button><button data-filter="duo">iPhone Duo (2)</button></div><div class="sep"></div><input id="app-target-input" class="app-input" placeholder="Port (e.g. 3100)" value="${appTarget ?? ""}"/><button id="load-app-btn" class="tool-btn">Load App</button><button id="clear-app-btn" class="tool-btn">Blank</button><div class="sep"></div><button id="refresh-all-btn" class="tool-btn">↻ Refresh</button><button id="fit-btn" class="tool-btn">Fit All</button><button id="bg-btn" class="tool-btn">Dark</button></div><div id="interact-banner"><span id="interact-label">Interacting with device</span><button id="exit-interact-btn">Done (Esc)</button></div><div id="viewport"><div id="world"></div></div><div id="hud"><div class="hud-pill"><strong id="boot-status">Booting 10 simulators...</strong><span>·</span><span>Disposabl Canvas · 10 Live Simulators</span><span>·</span><span>Double-click any device to tap/swipe/type · Esc exit</span></div><div class="hud-pill"><button class="mini-btn" id="zoom-out">−</button><span class="zoom-val" id="zoom-val">40%</span><button class="mini-btn" id="zoom-in">+</button><button class="mini-btn" id="zoom-100">100%</button><button class="mini-btn" id="reset-layout">Reset</button></div></div><script>
const SLOTS=${JSON.stringify(SLOTS)},$=id=>document.getElementById(id),vp=$('viewport'),world=$('world'),zVal=$('zoom-val'),bStat=$('boot-status'),iBan=$('interact-banner'),iLbl=$('interact-label'),appIn=$('app-target-input');
const st={filter:'all',tx:40,ty:90,scale:.4,sel:null,act:null,pos:{},slots:{}},frames=new Map(),secs=[];let ws,pan=false,px=0,py=0,ox=0,oy=0;
const lDims=s=>{const p=st.slots[s.id]?.posture??s.posture;return s.foldable?(p==='closed'?{ptW:466,ptH:678}:{ptW:951,ptH:669}):{ptW:s.ptW,ptH:s.ptH}},vDims=s=>{const{ptW,ptH}=lDims(s),h=s.device.startsWith('ipad')?690:s.foldable?520:660;return{w:Math.round(ptW*(h/ptH))+20,h:h+20}},visSlots=()=>st.filter==='all'?SLOTS:SLOTS.filter(d=>d.platform===st.filter),send=o=>{if(ws?.readyState===1)ws.send(JSON.stringify(o))};
const connect=()=>{ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.type==='snapshot')m.items.forEach(applySlot);else if(m.type==='slot')applySlot(m);updBoot()};ws.onclose=()=>setTimeout(connect,1200)};
function applySlot(msg){const prev=st.slots[msg.id]||{},pc=msg.posture&&prev.posture&&msg.posture!==prev.posture,c=st.slots[msg.id]={...prev,...msg,frame:msg.frame!==undefined?msg.frame:prev.frame},e=frames.get(msg.id);if(!e)return;const mkOvBtn=(txt)=>{const bt=document.createElement('button');bt.className='mini-btn';bt.textContent=txt;for(const evName of['mousedown','mouseup','dblclick'])bt.addEventListener(evName,ev=>ev.stopPropagation());bt.onclick=ev=>{ev.stopPropagation();send({type:'refresh',id:e.slot.id})};return bt};e.dot.className='live-dot '+c.status;e.appPill.textContent=c.appLabel||'Blank';e.appPill.className='app-pill'+(c.appLabel?' loaded':'');if(c.status==='error'){e.ov.classList.remove('hidden');e.ov.replaceChildren();const hd=document.createElement('span');hd.style.color='#f87171';hd.style.fontWeight='600';hd.textContent='Error';const tx=document.createElement('span');tx.textContent=c.error||'';e.ov.append(hd,tx,mkOvBtn('Retry'))}else if(c.frame){e.img.src='data:image/png;base64,'+c.frame;e.ov.classList.add('hidden')}else if(c.status==='booting'){e.ov.classList.remove('hidden');e.ov.replaceChildren();const sp=document.createElement('div');sp.className='spinner';const lb=document.createElement('span');lb.textContent='Starting '+e.slot.name+'...';e.ov.append(sp,lb)}else if(c.status==='standby'){e.ov.classList.remove('hidden');e.ov.replaceChildren();const lb=document.createElement('span');lb.textContent='Standby · '+e.slot.name;e.ov.append(lb,mkOvBtn('Load screen'))}if(c.posture&&e.slot.foldable){e.hdr.querySelectorAll('[data-posture]').forEach(b=>b.classList.toggle('active',b.dataset.posture===c.posture));e.spec.textContent=(c.posture==='closed'?'466×678':'951×669')+' · '+c.posture;if(pc){const d=vDims(e.slot);e.bz.style.width=d.w+'px';e.bz.style.height=d.h+'px'}}}
const updBoot=()=>{const v=visSlots(),r=v.filter(s=>{const x=st.slots[s.id];return x?.status==='ready'||(x?.status==='standby'&&Boolean(x.frame))}).length,l=v.filter(s=>st.slots[s.id]?.status==='ready').length;bStat.textContent=r>=v.length?(l<r?r+'/'+v.length+' Ready ('+l+' Live)':r+'/'+v.length+' Live'):'Booting '+r+'/'+v.length+'...'},applyXf=()=>{world.style.transform='translate('+st.tx+'px,'+st.ty+'px) scale('+st.scale+')';const s=Math.max(12,24*st.scale);vp.style.backgroundSize=s+'px '+s+'px';vp.style.backgroundPosition=(st.tx%s)+'px '+(st.ty%s)+'px';zVal.textContent=Math.round(st.scale*100)+'%'},zoomAt=(f,cx,cy)=>{const p=st.scale,n=Math.max(.12,Math.min(2.4,p*f)),r=n/p;st.tx=cx-(cx-st.tx)*r;st.ty=cy-(cy-st.ty)*r;st.scale=n;applyXf()};
function fitAll(){let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;for(const s of visSlots()){const p=st.pos[s.id];if(!p)continue;const d=vDims(s);x0=Math.min(x0,p.x-56);y0=Math.min(y0,p.y-84);x1=Math.max(x1,p.x+d.w+56);y1=Math.max(y1,p.y+d.h+72)}if(!isFinite(x0))return;const vw=innerWidth,vh=innerHeight-130,sc=Math.max(.14,Math.min(1,Math.min(vw/(x1-x0),vh/(y1-y0))*.94));st.scale=sc;st.tx=(vw-(x1-x0)*sc)/2-x0*sc;st.ty=76+(vh-(y1-y0)*sc)/2-y0*sc;applyXf()}
function setAct(id){if(st.act&&frames.has(st.act))frames.get(st.act).el.classList.remove('interactive');st.act=id;send({type:'focus',id:id??null});if(id&&frames.has(id)){const e=frames.get(id);e.el.classList.add('interactive','selected');st.sel=id;iLbl.textContent='Live control: '+e.slot.name+' (tap, drag to scroll, type)';iBan.classList.add('show')}else iBan.classList.remove('show')}
const mapPt=(e,cx,cy)=>{const r=e.sw.getBoundingClientRect(),{ptW,ptH}=lDims(e.slot),rx=Math.max(0,Math.min(1,(cx-r.left)/r.width)),ry=Math.max(0,Math.min(1,(cy-r.top)/r.height));return{x:Math.round(rx*ptW),y:Math.round(ry*ptH),rx,ry}},ripple=(w,rx,ry)=>{const r=document.createElement('div');r.className='tap-ripple';r.style.left=rx*100+'%';r.style.top=ry*100+'%';w.appendChild(r);setTimeout(()=>r.remove(),420)};
function buildWorld(reset=false){const slots=visSlots(),layout={},boxes=[];let cy=40;secs.splice(0).forEach(s=>s.remove());for(const g of [['ios','iOS Simulators','var(--ios)'],['android','Android Emulators','var(--and)'],['duo','Foldable iPhone Duos','var(--duo)']].map(([k,t,c])=>({list:slots.filter(d=>d.platform===k),t,c}))){if(!g.list.length)continue;let x=56,y=cy+56,rh=0,mx=0;for(const s of g.list){const d=vDims(s);layout[s.id]={x,y};mx=Math.max(mx,x+d.w);x+=d.w+48;rh=Math.max(rh,d.h+42)}const ey=y+rh+56;boxes.push({t:g.t+' ('+g.list.length+')',c:g.c,x:0,y:cy,w:Math.max(mx+56,880),h:ey-cy});cy=ey+96}for(const b of boxes){const el=document.createElement('div');el.className='section-box';Object.assign(el.style,{left:b.x+'px',top:b.y+'px',width:b.w+'px',height:b.h+'px'});el.innerHTML='<div class="section-label"><span class="section-dot" style="background:'+b.c+'"></span>'+b.t+'</div>';world.appendChild(el);secs.push(el)}const vis=new Set(slots.map(s=>s.id));for(const[id,e]of frames)e.el.style.display=vis.has(id)?'flex':'none';for(const slot of slots){if(reset||!st.pos[slot.id])st.pos[slot.id]={...layout[slot.id]};const pos=st.pos[slot.id],dims=vDims(slot);let e=frames.get(slot.id);if(!e){const el=document.createElement('div');el.className='device-frame';const hdr=document.createElement('div');hdr.className='frame-header';hdr.innerHTML='<div class="frame-title-wrap"><span class="live-dot"></span><span class="platform-pill '+slot.platform+'">'+slot.platform+'</span><span class="frame-title">'+slot.name+'</span><span class="app-pill">Blank</span><span class="frame-spec">'+slot.spec+'</span></div><div class="frame-actions"></div>';const dot=hdr.querySelector('.live-dot'),appPill=hdr.querySelector('.app-pill'),spec=hdr.querySelector('.frame-spec'),acts=hdr.querySelector('.frame-actions'),mk=(t,fn,x='')=>{const b=document.createElement('button');b.className='mini-btn'+x;b.textContent=t;b.onclick=ev=>{ev.stopPropagation();fn()};acts.appendChild(b);return b};if(slot.foldable)for(const p of['closed','book','open','laptop','tent'])mk(p,()=>send({type:'posture',id:slot.id,posture:p}),slot.posture===p?' active':'').dataset.posture=p;mk('↻',()=>send({type:'refresh',id:slot.id}));mk('Interact',()=>setAct(st.act===slot.id?null:slot.id));const bz=document.createElement('div');bz.className='bezel'+(slot.device.startsWith('ipad')?' tablet':slot.foldable?' foldable':'');const sw=document.createElement('div');sw.className='screen-wrap';const img=document.createElement('img');img.className='screen';img.draggable=false;const ov=document.createElement('div');ov.className='stage-overlay';ov.innerHTML='<div class="spinner"></div><span>Starting '+slot.name+'...</span>';const hint=document.createElement('div');hint.className='enter-hint';hint.textContent='Double-click to drive '+slot.name;let dp=null;sw.onmousedown=ev=>{if(st.act===slot.id){ev.stopPropagation();dp=mapPt(e,ev.clientX,ev.clientY)}};sw.onmouseup=ev=>{if(st.act!==slot.id||!dp)return;ev.stopPropagation();const u=mapPt(e,ev.clientX,ev.clientY);ripple(sw,u.rx,u.ry);Math.hypot(u.x-dp.x,u.y-dp.y)<12?send({type:'tap',id:slot.id,x:u.x,y:u.y}):send({type:'swipe',id:slot.id,x1:dp.x,y1:dp.y,x2:u.x,y2:u.y});dp=null};sw.addEventListener('wheel',ev=>{if(st.act!==slot.id||ev.ctrlKey||ev.metaKey)return;ev.preventDefault();ev.stopPropagation();const pt=mapPt(e,ev.clientX,ev.clientY),dy=Math.max(-280,Math.min(280,-ev.deltaY*1.4));if(Math.abs(dy)>10)send({type:'swipe',id:slot.id,x1:pt.x,y1:pt.y,x2:pt.x,y2:Math.round(pt.y+dy)})},{passive:false});sw.onclick=ev=>{ev.stopPropagation();if(st.act===slot.id)return;frames.forEach(f=>f.el.classList.remove('selected'));el.classList.add('selected');st.sel=slot.id;if(st.act)setAct(null)};sw.ondblclick=ev=>{ev.stopPropagation();setAct(slot.id);if(st.scale<.72){const p=st.pos[slot.id],d=vDims(slot);st.scale=.88;st.tx=innerWidth/2-(p.x+d.w/2)*st.scale;st.ty=innerHeight/2-(p.y+d.h/2)*st.scale;applyXf()}};hdr.onmousedown=ev=>{if(ev.target.closest('button'))return;ev.stopPropagation();const sx=ev.clientX,sy=ev.clientY,bx=st.pos[slot.id].x,by=st.pos[slot.id].y,mv=m=>{st.pos[slot.id].x=bx+(m.clientX-sx)/st.scale;st.pos[slot.id].y=by+(m.clientY-sy)/st.scale;el.style.left=st.pos[slot.id].x+'px';el.style.top=st.pos[slot.id].y+'px'},up=()=>{removeEventListener('mousemove',mv);removeEventListener('mouseup',up)};addEventListener('mousemove',mv);addEventListener('mouseup',up)};sw.append(img,ov,hint);bz.appendChild(sw);el.append(hdr,bz);world.appendChild(el);e={slot,el,hdr,dot,appPill,spec,bz,sw,img,ov};frames.set(slot.id,e)}e.el.style.left=pos.x+'px';e.el.style.top=pos.y+'px';e.bz.style.width=dims.w+'px';e.bz.style.height=dims.h+'px'}updBoot()}
vp.onmousedown=e=>{if(st.act&&e.target.closest('.device-frame.interactive'))return;if(st.act)setAct(null);pan=true;px=e.clientX;py=e.clientY;ox=st.tx;oy=st.ty;vp.classList.add('panning')};addEventListener('mousemove',e=>{if(pan){st.tx=ox+e.clientX-px;st.ty=oy+e.clientY-py;applyXf()}});addEventListener('mouseup',()=>{pan=false;vp.classList.remove('panning')});
vp.addEventListener('wheel',e=>{if(st.act&&!e.ctrlKey&&!e.metaKey)return;e.preventDefault();if(e.ctrlKey||e.metaKey)zoomAt(Math.exp(-e.deltaY*.008),e.clientX,e.clientY);else{st.tx-=e.deltaX;st.ty-=e.deltaY;applyXf()}},{passive:false});
addEventListener('keydown',e=>{if(document.activeElement===appIn)return;if(e.key==='Escape')return setAct(null);if(st.act&&!e.metaKey&&!e.ctrlKey){e.preventDefault();if(e.key==='Backspace')send({type:'key',id:st.act,key:'delete'});else if(e.key==='Enter')send({type:'key',id:st.act,key:'return'});else if(e.key.length===1)send({type:'type',id:st.act,text:e.key})}});
const postApi=(u,b)=>fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
$('filter-seg').onclick=e=>{const b=e.target.closest('button[data-filter]');if(!b)return;document.querySelectorAll('#filter-seg button').forEach(x=>x.classList.remove('active'));b.classList.add('active');st.filter=b.dataset.filter;buildWorld(true);fitAll()};
$('load-app-btn').onclick=()=>{const t=appIn.value.trim();if(t)postApi('/api/load',{target:t,slots:st.sel?[st.sel]:st.filter})};$('clear-app-btn').onclick=()=>postApi('/api/clear',{slots:st.sel?[st.sel]:st.filter});$('refresh-all-btn').onclick=()=>send({type:'refreshAll'});$('fit-btn').onclick=fitAll;$('reset-layout').onclick=()=>{buildWorld(true);fitAll()};$('bg-btn').onclick=e=>{e.target.textContent=document.body.classList.toggle('light')?'Light':'Dark'};$('zoom-in').onclick=()=>zoomAt(1.25,innerWidth/2,innerHeight/2);$('zoom-out').onclick=()=>zoomAt(.8,innerWidth/2,innerHeight/2);$('zoom-100').onclick=()=>{st.scale=1;applyXf()};$('exit-interact-btn').onclick=()=>setAct(null);
buildWorld(true);fitAll();connect();</script></body></html>`;

  const jsonBody = <T>(req: Request) => req.json().catch(() => ({})) as Promise<T>;
  const errRes = (error: string, status = 400) => Response.json({ error }, { status });
  const server = Bun.serve<WsData>({
    port: canvasPort,
    hostname: canvasHost,
    idleTimeout: 120,
    async fetch(req, srv) {
      const url = new URL(req.url),
        p = url.pathname,
        post = req.method === "POST";
      if (p === "/ws")
        return srv.upgrade(req, { data: { kind: "ui" } })
          ? undefined
          : new Response("Upgrade failed", { status: 400 });
      if (p === "/tunnel") {
        const port = Number(url.searchParams.get("port") ?? 3100);
        if (
          !Number.isInteger(port) ||
          port < 3000 ||
          port > 9999 ||
          port === canvasPort ||
          port === bridgePort
        )
          return errRes(`Invalid tunnel port ${port}`);
        return srv.upgrade(req, {
          data: {
            kind: "tunnel",
            port,
            tunnelId: url.searchParams.get("id")?.trim() || crypto.randomUUID(),
          },
        })
          ? undefined
          : new Response("Tunnel upgrade failed", { status: 400 });
      }
      if (p === "/health")
        return Response.json({
          ok: true,
          apiSim: true,
          canvasPort,
          bridgePort: bridgeMeta?.bridgePort ?? bridgePort,
          total: SLOTS.length,
          maxActive,
          clients: clients.size,
          tunnels: [...tunnels.keys()],
          items: [...slotStates.values()].map((s) => serializeSlot(s, false)),
        });
      if ((p === "/api/load" || p === "/api/clear") && post) {
        const isLoad = p === "/api/load",
          body = await jsonBody<{ target?: string; slots?: string | string[]; appName?: string }>(
            req,
          ),
          target = isLoad ? body.target?.trim() : null;
        if (isLoad && !target) return errRes("target port or URL is required");
        const chosen = resolveSlots(body.slots);
        if (!chosen.length) return errRes(`slot '${String(body.slots)}' not found`, 404);
        for (const st of chosen) {
          st.touched = true;
          st.loadGen++;
        }
        await runPool(chosen, (st) =>
          enqueueSlot(st.slot.id, (s) =>
            navigateSlot(s, target ?? null, isLoad ? body.appName : null),
          ),
        );
        const items = chosen.map((s) => serializeSlot(s, false));
        return Response.json(
          isLoad ? { ok: true, target, loaded: items } : { ok: true, cleared: items },
        );
      }
      if (p === "/api/capture" && post) {
        const body = await jsonBody<{
            dir?: string;
            outDir?: string;
            slots?: string | string[];
            fresh?: boolean;
            includeData?: boolean;
          }>(req),
          chosen = resolveSlots(body.slots);
        if (!chosen.length) return errRes(`slot '${String(body.slots)}' not found`, 404);
        const dir = body.dir || body.outDir || "/tmp/disposabl-canvas-shots",
          files: Array<{
            id: string;
            name: string;
            path: string;
            bytes: number;
            dataBase64?: string;
          }> = [];
        if (!body.includeData) mkdirSync(dir, { recursive: true });
        await runPool(chosen, (st) =>
          enqueueSlot(st.slot.id, async (s) => {
            const bytes =
              s.context && s.simId
                ? await captureSlotFrame(s)
                : body.fresh || !s.frameBase64
                  ? (await ensureSlotActive(s))
                    ? await captureSlotFrame(s)
                    : null
                  : Buffer.from(s.frameBase64, "base64");
            if (!bytes) return;
            const out = path.join(dir, `${s.slot.id}.png`);
            if (!body.includeData) writeFileSync(out, bytes);
            files.push({
              id: s.slot.id,
              name: s.slot.name,
              path: out,
              bytes: bytes.byteLength,
              ...(body.includeData ? { dataBase64: bytes.toString("base64") } : {}),
            });
          }),
        );
        return Response.json({ ok: true, dir, files });
      }
      if (p === "/api/record" && post) {
        const body = await jsonBody<{
            id?: string;
            output?: string;
            duration?: number;
            includeData?: boolean;
          }>(req),
          slotId = body.id || "ios-17-pro",
          st = slotStates.get(slotId);
        if (!st) return errRes(`slot '${slotId}' not found`, 404);
        const out = body.includeData
            ? `/tmp/disposabl-canvas-rec-${crypto.randomUUID()}.mp4`
            : path.resolve(body.output || "/tmp/disposabl-canvas.mp4"),
          duration = Math.max(2, Math.min(30, Number(body.duration ?? 5) || 5));
        mkdirSync(path.dirname(out), { recursive: true });
        let res: { ok: boolean; bytes: number; dataBase64?: string; error?: string } = {
          ok: false,
          bytes: 0,
        };
        try {
          await enqueueSlot(st.slot.id, async (s) => {
            if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) {
              res = { ok: false, bytes: 0, error: `slot '${slotId}' failed to activate` };
              return;
            }
            const rec = await runSim(
              s.simId,
              ["record", "--format", "mp4", "--duration", String(duration), "--output", out],
              (duration + 25) * 1000,
            );
            if (rec.ok && existsSync(out)) {
              const b = Buffer.from(await Bun.file(out).arrayBuffer());
              res =
                b.byteLength > 0
                  ? {
                      ok: true,
                      bytes: b.byteLength,
                      ...(body.includeData ? { dataBase64: b.toString("base64") } : {}),
                    }
                  : { ok: false, bytes: 0, error: "recorded file is empty" };
            } else
              res = {
                ok: false,
                bytes: 0,
                error: (rec.stderr || rec.stdout || "simulator record failed").trim(),
              };
          });
        } finally {
          if (body.includeData) rmSync(out, { force: true });
        }
        return res.ok
          ? Response.json({
              ok: true,
              id: st.slot.id,
              path: body.includeData ? null : out,
              bytes: res.bytes,
              ...(res.dataBase64 ? { dataBase64: res.dataBase64 } : {}),
            })
          : errRes(res.error || "record failed", 500);
      }
      if (p === "/api/sim" && post) {
        const body = await jsonBody<{ id?: string; slots?: string | string[]; args?: unknown }>(
            req,
          ),
          checked = validateSimArgs(body.args);
        if (!checked.ok) return errRes(checked.error);
        const simArgs = checked.args,
          targets =
            body.slots !== undefined
              ? resolveSlots(body.slots)
              : slotStates.has(body.id || "ios-17-pro")
                ? [slotStates.get(body.id || "ios-17-pro")!]
                : [];
        if (!targets.length)
          return errRes(`slot '${String(body.slots ?? body.id)}' not found`, 404);
        const byId = new Map<
          string,
          { id: string; simId: string | null; ok: boolean; output: string }
        >();
        if (simArgs[0] === "get" && simArgs[1] === "errors") {
          await Promise.all(
            targets.map((st) =>
              enqueueSlot(st.slot.id, async (s) => {
                if (s.simId && bridgeMeta) {
                  const r = await runSim(s.simId, simArgs),
                    out = (r.stdout || r.stderr).trim() || "no errors captured";
                  s.lastErrors = out;
                  byId.set(s.slot.id, { id: s.slot.id, simId: s.simId, ok: r.ok, output: out });
                } else
                  byId.set(s.slot.id, {
                    id: s.slot.id,
                    simId: null,
                    ok: true,
                    output: s.lastErrors || "(standby — no errors captured)",
                  });
              }),
            ),
          );
        } else {
          await runPool(targets, (st) =>
            enqueueSlot(st.slot.id, async (s) => {
              if (
                simArgs[0] === "device" &&
                simArgs[1] === "posture" &&
                POSTURES.has(simArgs[2] as Posture) &&
                s.slot.foldable
              ) {
                const result = await applyPosture(s, simArgs[2] as Posture);
                byId.set(s.slot.id, { id: s.slot.id, simId: s.simId, ...result });
                return;
              }
              if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) {
                byId.set(s.slot.id, {
                  id: s.slot.id,
                  simId: null,
                  ok: false,
                  output: `slot '${s.slot.id}' failed to activate`,
                });
                return;
              }
              const r = await runSim(s.simId, simArgs);
              if (MUTATING_VERBS.has(simArgs[0]!)) {
                await Bun.sleep(150);
                await captureSlotFrame(s);
              }
              byId.set(s.slot.id, {
                id: s.slot.id,
                simId: s.simId,
                ok: r.ok,
                output: r.stdout || r.stderr,
              });
            }),
          );
        }
        const results = targets.map((t) => byId.get(t.slot.id)!);
        return Response.json({
          ok: results.every((r) => r.ok),
          results,
          ...(results.length === 1 ? results[0] : {}),
        });
      }
      if (p === "/api/tunnel/stop" && post) {
        const body = await jsonBody<{
            port?: number | string;
            clearSlots?: boolean;
            tunnelId?: string;
          }>(req),
          port = Number(body.port);
        if (!Number.isInteger(port) || port < 3000 || port > 9999)
          return errRes(`Invalid tunnel port ${body.port}`);
        const expectedTunnelId =
          typeof body.tunnelId === "string" && body.tunnelId ? body.tunnelId : undefined;
        const current = tunnels.get(port),
          ownedByOther = Boolean(
            expectedTunnelId && current && current.tunnelId !== expectedTunnelId,
          );
        const disconnected = ownedByOther
            ? false
            : stopTunnel(port, {
                expectedTunnelId,
                closeReason: `Stopped tunnel for port ${port}`,
              }),
          clearedSlots: string[] = [];
        if (body.clearSlots !== false && !ownedByOther) {
          const matching = [...slotStates.values()].filter(
            (st) =>
              st.appTarget === String(port) ||
              (() => {
                try {
                  const u = new URL(st.appTarget || "");
                  return (
                    (u.hostname === "127.0.0.1" || u.hostname === "localhost") &&
                    Number(u.port) === port
                  );
                } catch {
                  return false;
                }
              })(),
          );
          const genById = new Map(
            matching.map((st) => {
              st.touched = true;
              clearedSlots.push(st.slot.id);
              return [st.slot.id, ++st.loadGen] as const;
            }),
          );
          if (matching.length)
            void runPool(matching, (st) =>
              enqueueSlot(st.slot.id, async (s) => {
                if (s.loadGen === genById.get(s.slot.id)) await navigateSlot(s, null, null);
              }),
            );
        }
        return Response.json({
          ok: true,
          port,
          disconnected,
          clearedSlots,
          tunnels: [...tunnels.keys()],
        });
      }
      if (p === "/api/stop" && post) {
        setTimeout(() => void handleShutdown(), 50);
        return Response.json({ ok: true });
      }
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
        if (ws.data?.kind === "tunnel") {
          try {
            startTunnel(ws.data.port, ws.data.tunnelId, ws);
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: "error",
                message: err instanceof Error ? err.message : String(err),
              }),
            );
            ws.close(1011, "tunnel bind failed");
          }
          return;
        }
        clients.add(ws);
        ws.send(
          JSON.stringify({
            type: "snapshot",
            items: [...slotStates.values()].map((st) => serializeSlot(st, true)),
          }),
        );
      },
      close(ws) {
        if (ws.data?.kind === "tunnel") stopTunnel(ws.data.port, { expectedWs: ws });
        else clients.delete(ws);
      },
      async message(ws, raw) {
        try {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
          if (ws.data?.kind === "tunnel") {
            if (msg.type === "ping") return void ws.send(JSON.stringify({ type: "pong" }));
            if (msg.type === "res" && typeof msg.id === "string") {
              const entry = tunnels.get(ws.data.port),
                pending = entry?.pending.get(msg.id);
              if (pending) {
                entry!.pending.delete(msg.id);
                clearTimeout(pending.timer);
                const h = new Headers();
                for (const [k, v] of Object.entries((msg.headers ?? {}) as Record<string, string>))
                  if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === "string") h.set(k, v);
                pending.resolve(
                  new Response(
                    typeof msg.bodyBase64 === "string" && msg.bodyBase64
                      ? Buffer.from(msg.bodyBase64, "base64")
                      : null,
                    { status: Number(msg.status ?? 200), headers: h },
                  ),
                );
              }
            }
            return;
          }
          if (msg.type === "refreshAll") {
            if (!bridgeMeta) return;
            void runPool([...slotStates.values()], (st) =>
              enqueueSlot(st.slot.id, async (s) => {
                if (await ensureSlotActive(s)) await captureSlotFrame(s);
              }),
            );
            return;
          }
          if (msg.type === "focus") {
            focusedSlotId = msg.id ? String(msg.id) : null;
            if (focusedSlotId && slotStates.has(focusedSlotId))
              void enqueueSlot(focusedSlotId, (s) => captureSlotFrame(s));
            return;
          }
          const st = slotStates.get(String(msg.id ?? ""));
          if (!st || !bridgeMeta) return;
          await enqueueSlot(st.slot.id, async (s) => {
            if (msg.type === "refresh") {
              if (await ensureSlotActive(s)) await captureSlotFrame(s);
              return;
            }
            if (msg.type === "posture" && POSTURES.has(String(msg.posture) as Posture)) {
              await applyPosture(s, String(msg.posture) as Posture);
              return;
            }
            if (!(await ensureSlotActive(s)) || !s.simId) return;
            const action = (
              {
                tap: [["do", "tap", String(msg.x), String(msg.y)], 120],
                swipe: [
                  ["do", "swipe", String(msg.x1), String(msg.y1), String(msg.x2), String(msg.y2)],
                  150,
                ],
                type: [["do", "type", String(msg.text)], 100],
                key: [["do", "key", String(msg.key)], 100],
              } as Record<string, [string[], number]>
            )[String(msg.type)];
            if (action) {
              await runSim(s.simId, action[0]);
              await Bun.sleep(action[1]);
              await captureSlotFrame(s);
            }
          });
        } catch {}
      },
    },
  });

  const canvasUrl = `http://localhost:${server.port}`;
  console.log(`Disposabl Canvas running at ${canvasUrl} (4 iOS + 4 Android + 2 Foldable Duos)`);
  if (shouldOpen && process.platform === "darwin")
    Bun.spawn(["open", canvasUrl], { stdout: "ignore", stderr: "ignore" });
  void (async () => {
    const appUp = appTarget
      ? await fetch(/^\d+$/.test(appTarget) ? `http://127.0.0.1:${appTarget}/` : appTarget, {
          signal: AbortSignal.timeout(1500),
        }).then(
          (r) => r.status < 500,
          () => false,
        )
      : false;
    const initial = appUp ? appTarget : null;
    await ensureSharedBrowser();
    const toBoot = [...slotStates.values()];
    await runPool(toBoot, (st) =>
      enqueueSlot(st.slot.id, async (s) => {
        if (!s.touched) await navigateSlot(s, initial, appName);
      }),
    );
    console.log(
      `  Booted ${toBoot.length}/${SLOTS.length} simulators (maxActive=${maxActive}, ${initial ? `loaded ${initial}` : "blank OS Home Screen"}).`,
    );
  })();
}

if (import.meta.main) {
  const rawArgv = process.argv.slice(2),
    first = rawArgv[0];
  const CLI_SUBS = new Set([
    "status",
    "load",
    "clear",
    "capture",
    "record",
    "stop",
    "help",
    "-h",
    "--help",
  ]);
  const isCli = Boolean(
    first &&
    first !== "serve" &&
    (CLI_SUBS.has(first) ||
      SLOT_IDS.has(first) ||
      SIM_VERBS.has(first) ||
      /^--slots?(=|$)/.test(first) ||
      (SERVER_FLAGS.has(first) &&
        rawArgv.some((t) => CLI_SUBS.has(t) || SLOT_IDS.has(t) || SIM_VERBS.has(t)))),
  );
  if (isCli) await runLocalCli(rawArgv);
  else startCanvasServer(rawArgv);
}
