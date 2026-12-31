#!/usr/bin/env bun
/** Disposabl Mobile Simulator Service — headless iOS, Android, and Foldable Duo simulator daemon for Disposabl Canvas. */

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
    ["and-pixel-10", "Pixel 10", "android", "pixel-10", "360×808", 360, 808],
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

export function viewportForSlot(
  slot: Pick<DeviceSlot, "foldable">,
  posture?: Posture,
): { width: number; height: number } {
  if (slot.foldable && posture && posture !== "closed") {
    return { width: 1120, height: 900 };
  }
  return { width: 520, height: 960 };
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

export function parseThemeArg(args: readonly string[]): "light" | "dark" | null {
  if (args[0] !== "settings") return null;
  let found: "light" | "dark" | null = null;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--theme") {
      const next = args[i + 1];
      found = next === "light" || next === "dark" ? next : null;
      i += 1;
    } else if (a.startsWith("--theme=")) {
      const val = a.slice("--theme=".length);
      found = val === "light" || val === "dark" ? val : null;
    }
  }
  return found;
}

export function isSoleThemeSetting(args: readonly string[]): boolean {
  if (args[0] !== "settings") return false;
  if (args.length === 3 && args[1] === "--theme") return true;
  if (args.length === 2 && args[1]!.startsWith("--theme=")) return true;
  return false;
}

export function hasThemeFlag(args: readonly string[]): boolean {
  if (args[0] !== "settings") return false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--theme" || a.startsWith("--theme=")) return true;
  }
  return false;
}

export const ROUTE_INVALIDATING_VERBS = new Set([
  "do",
  "reset",
  "defaults",
  "shell",
  "storage",
  "mode",
]);
export const THEME_INVALIDATING_VERBS = new Set(["reset", "defaults"]);

export function shouldSkipThemeSetting(
  args: readonly string[],
  currentTheme: "light" | "dark" | null,
  force = false,
): boolean {
  if (force || !isSoleThemeSetting(args)) return false;
  const requested = parseThemeArg(args);
  return Boolean(requested && currentTheme === requested);
}

export function applySimCacheUpdates(
  state: {
    currentRoute: string | null;
    currentTheme: "light" | "dark" | null;
    currentPosture: string | null;
  },
  args: readonly string[],
): void {
  const verb = args[0];
  if (verb && ROUTE_INVALIDATING_VERBS.has(verb)) {
    state.currentRoute = null;
  }
  if (verb && THEME_INVALIDATING_VERBS.has(verb)) {
    state.currentTheme = null;
  } else if (hasThemeFlag(args)) {
    state.currentTheme = parseThemeArg(args);
  }
  if (verb === "device" && args[1] === "posture" && args[2]) {
    state.currentPosture = args[2];
  }
}

export function formatMjpegChunk(jpeg: Buffer): Uint8Array {
  const header = Buffer.from(
    `--canvasframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.byteLength}\r\n\r\n`,
  );
  const footer = Buffer.from("\r\n");
  return Buffer.concat([header, jpeg, footer]);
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
  if (args[0] === "canvas-route") {
    const route = args[1] ?? "";
    if (args.length !== 2 || route.length > 2048 || !/^\/(?!\/)/.test(route) ||
        /[\\\x00-\x1f\x7f#]/.test(route))
      return { ok: false, error: "Expected one app-relative Canvas route." };
    return { ok: true, args };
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

const HELP = `Disposabl Mobile Simulator Service — headless iOS, Android, and Foldable Duo simulator API for Disposabl Canvas
Usage:
  disposabl-canvas [serve] [--port 7670] [--app-port <port>] [--resolution low|medium|high] [--max-active <n>]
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
  const maxActive = Math.max(
    1,
    Math.min(
      SLOTS.length,
      Number(getFlag(args, "--max-active") ?? (os.totalmem() >= 14 * 1024 ** 3 ? SLOTS.length : 4)),
    ),
  );

  type PwCdpSession = {
    send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
    on: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
    off?: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
    removeListener?: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
    detach: () => Promise<void>;
  };
  type PwPage = {
    goto: (u: string, o?: Record<string, unknown>) => Promise<unknown>;
    title: () => Promise<string>;
    bringToFront: () => Promise<void>;
    setViewportSize?: (s: { width: number; height: number }) => Promise<void>;
    screenshot: (o?: Record<string, unknown>) => Promise<Buffer>;
    close: () => Promise<void>;
  };
  type PwContext = {
    newPage: () => Promise<PwPage>;
    newCDPSession?: (page: PwPage) => Promise<PwCdpSession>;
    close: () => Promise<void>;
  };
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
    currentRoute: string | null;
    currentTheme: "light" | "dark" | null;
    currentPosture: string | null;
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
    streamClients: Set<ReadableStreamDefaultController<Uint8Array>>;
    cdpSession?: PwCdpSession;
    cdpStartPromise?: Promise<void>;
    cdpFrameHandler?: (payload: Record<string, unknown>) => void;
    cdpGen: number;
    lastJpeg?: Buffer;
    lastJpegAt: number;
    busy: Promise<void>;
  };
  type WsData = { kind: "tunnel"; port: number; tunnelId: string };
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
        currentRoute: null,
        currentTheme: null,
        currentPosture: slot.posture ?? null,
        posture: slot.posture,
        ptW: slot.ptW,
        ptH: slot.ptH,
        lastErrors: "no errors captured",
        lastUsedAt: 0,
        touched: false,
        loadGen: 0,
        streamClients: new Set(),
        cdpGen: 0,
        lastJpegAt: 0,
        busy: Promise.resolve(),
      },
    ]),
  );
  const tunnels = new Map<number, TunnelEntry>();
  let sharedBrowser: PwBrowser | null = null,
    browserLaunchPromise: Promise<void> | null = null,
    shuttingDown = false,
    activeRequests = 0,
    lastActivityAt = 0,
    contextGate: Promise<void> = Promise.resolve();
  let server: ReturnType<typeof Bun.serve<WsData>> | null = null;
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
    currentRoute: st.currentRoute,
    currentTheme: st.currentTheme,
    currentPosture: st.currentPosture,
    posture: st.posture ?? null,
    ptW: st.ptW,
    ptH: st.ptH,
    error: st.error ?? null,
    ...(includeFrame ? { frame: st.frameBase64 ?? null } : {}),
  });
  const stopScreencast = async (st: SlotState) => {
    st.cdpGen += 1;
    const cdp = st.cdpSession;
    const handler = st.cdpFrameHandler;
    st.cdpSession = undefined;
    st.cdpFrameHandler = undefined;
    st.cdpStartPromise = undefined;
    if (!cdp) return;
    if (handler) {
      try {
        if (cdp.off) cdp.off("Page.screencastFrame", handler);
        else if (cdp.removeListener) cdp.removeListener("Page.screencastFrame", handler);
      } catch {}
    }
    await cdp.send("Page.stopScreencast").catch(() => {});
    await cdp.detach().catch(() => {});
  };
  const closeSlotStreams = async (st: SlotState) => {
    const clients = [...st.streamClients];
    st.streamClients.clear();
    for (const ctrl of clients) {
      try {
        ctrl.close();
      } catch {}
    }
    await stopScreencast(st);
  };
  const broadcastJpeg = (st: SlotState, jpeg: Buffer) => {
    st.lastJpeg = jpeg;
    st.lastJpegAt = Date.now();
    if (st.streamClients.size === 0) return;
    const chunk = formatMjpegChunk(jpeg);
    for (const ctrl of [...st.streamClients]) {
      // Backpressure guard: drop frames for slow/stalled viewers instead of growing queue memory
      if (ctrl.desiredSize !== null && ctrl.desiredSize <= 0) continue;
      try {
        ctrl.enqueue(chunk);
      } catch {
        st.streamClients.delete(ctrl);
      }
    }
    if (st.streamClients.size === 0) void stopScreencast(st);
  };
  const ensureScreencast = async (st: SlotState) => {
    if (st.cdpSession) return;
    if (st.cdpStartPromise) return st.cdpStartPromise;
    if (!st.context?.newCDPSession || !st.page || st.streamClients.size === 0) return;
    const myGen = ++st.cdpGen;
    let cdp: PwCdpSession | undefined;
    let handler: ((payload: Record<string, unknown>) => void) | undefined;
    const myPromise = (async () => {
      try {
        const ctx = st.context;
        const page = st.page;
        if (
          st.cdpGen !== myGen ||
          !ctx?.newCDPSession ||
          !page ||
          st.streamClients.size === 0 ||
          shuttingDown
        ) {
          return;
        }
        const session = await ctx.newCDPSession(page);
        if (
          st.cdpGen !== myGen ||
          st.streamClients.size === 0 ||
          st.page !== page ||
          shuttingDown
        ) {
          await session.send("Page.stopScreencast").catch(() => {});
          await session.detach().catch(() => {});
          return;
        }
        cdp = session;
        handler = (payload: Record<string, unknown>) => {
          if (st.cdpGen !== myGen || st.cdpSession !== session) return;
          const sessionId = payload.sessionId;
          const data = payload.data;
          if (typeof sessionId === "number") {
            void session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
          }
          if (typeof data === "string" && data.length > 0) {
            broadcastJpeg(st, Buffer.from(data, "base64"));
          }
        };
        st.cdpSession = session;
        st.cdpFrameHandler = handler;
        session.on("Page.screencastFrame", handler);
        await session.send("Page.startScreencast", {
          format: "jpeg",
          quality: 80,
          everyNthFrame: 1,
        });
        if (
          st.cdpGen !== myGen ||
          st.streamClients.size === 0 ||
          st.page !== page ||
          shuttingDown
        ) {
          if (st.cdpGen === myGen) {
            await stopScreencast(st);
          } else {
            try {
              if (session.off) session.off("Page.screencastFrame", handler);
              else if (session.removeListener)
                session.removeListener("Page.screencastFrame", handler);
            } catch {}
            await session.send("Page.stopScreencast").catch(() => {});
            await session.detach().catch(() => {});
          }
        }
      } catch {
        if (st.cdpGen === myGen) {
          await stopScreencast(st);
        } else if (cdp) {
          if (handler) {
            try {
              if (cdp.off) cdp.off("Page.screencastFrame", handler);
              else if (cdp.removeListener) cdp.removeListener("Page.screencastFrame", handler);
            } catch {}
          }
          await cdp.send("Page.stopScreencast").catch(() => {});
          await cdp.detach().catch(() => {});
        }
      } finally {
        if (st.cdpGen === myGen) {
          st.cdpStartPromise = undefined;
        }
      }
    })();
    st.cdpStartPromise = myPromise;
    return myPromise;
  };
  const pushSlot = (_st: SlotState, _includeFrame = false) => {};
  const runSim = (simId: string, simArgs: string[], timeoutMs = 25000) =>
    runRuntime(["--sim", simId, "--port", String(bridgeMeta!.bridgePort), ...simArgs], timeoutMs);

  // One's development module ids include the compiler install path. Resolve
  // the router from this device's bundle, never from a client-supplied module.
  const routerModuleCache = new Map<string, string>();
  async function resolveRouterModuleId(port: number, platform: "android" | "ios", fresh = false) {
    const cacheKey = `${port}:${platform}`;
    if (!fresh) {
      const cached = routerModuleCache.get(cacheKey);
      if (cached) return cached;
    }
    const res = await fetch(
      `http://127.0.0.1:${port}/native.bundle?host=peach&hot=false&platform=${platform}`,
      { redirect: "error", signal: AbortSignal.timeout(12_000) },
    );
    if (!res.ok) throw new Error(`Native bundle failed (HTTP ${res.status}).`);
    const moduleId = (await res.text()).match(
      /\{id:"([^"\r\n]+\/router\/routeContext\.tsx?)",format:/,
    )?.[1];
    if (!moduleId) throw new Error("This bundle does not expose a One native router.");
    routerModuleCache.set(cacheKey, moduleId);
    return moduleId;
  }

  function resolveLocalDevPort(target: string | null): number | null {
    if (!target) return null;
    if (/^\d+$/.test(target)) {
      const p = Number(target);
      return Number.isInteger(p) && p >= 3000 && p <= 9999 ? p : null;
    }
    try {
      const u = new URL(target);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      if (
        u.hostname !== "127.0.0.1" &&
        u.hostname !== "localhost" &&
        u.hostname !== "[::1]" &&
        u.hostname !== "::1"
      )
        return null;
      const p = Number(u.port);
      return Number.isInteger(p) && p >= 3000 && p <= 9999 ? p : null;
    } catch {
      return null;
    }
  }

  async function navigateRoute(
    st: SlotState,
    route: string,
    opts?: { noCapture?: boolean; force?: boolean },
  ): Promise<{ skipped?: boolean }> {
    const cleanRoute = route;
    const port = resolveLocalDevPort(st.appTarget);
    if (!st.simId || port === null)
      throw new Error("Native routes require a local One dev server.");
    const platform = st.slot.platform === "android" ? "android" : "ios";
    const read = async (expr: string) => {
      const result = await runSim(st.simId!, ["debug", "js", expr, "--tenant"], 6000);
      if (!result.ok) throw new Error("Native router unavailable.");
      const value = JSON.parse(result.stdout);
      if (!value.ok) throw new Error("Native route could not be opened.");
      return value.value;
    };
    const matchesRoute = (cur: unknown) =>
      cur === cleanRoute || (cleanRoute === "/" && (cur === "/" || cur === "/index"));
    let moduleId = await resolveRouterModuleId(port, platform, false);
    const makeRouter = (id: string) => `globalThis.__oneNative.require(${JSON.stringify(id)})`;
    // Keep debug out of the public command allowlist. Both dynamic values
    // are quoted data, and the only supported operation is in-app navigation.
    let router = makeRouter(moduleId);
    let currentHref: unknown;
    try {
      currentHref = await read(`${router}.routerStore.routeInfo.unstable_globalHref`);
    } catch {
      moduleId = await resolveRouterModuleId(port, platform, true);
      router = makeRouter(moduleId);
      currentHref = await read(`${router}.routerStore.routeInfo.unstable_globalHref`);
    }
    const href = `${router}.routerStore.routeInfo.unstable_globalHref`;
    if (!matchesRoute(currentHref)) {
      await read(`(${router}.router.replace(${JSON.stringify(cleanRoute)}),true)`);
      for (let attempt = 0; attempt < 24; attempt++) {
        await Bun.sleep(100);
        if (matchesRoute(await read(href))) {
          st.currentRoute = cleanRoute;
          if (!opts?.noCapture) {
            await Bun.sleep(120);
            await captureSlotFrame(st);
          }
          return {};
        }
      }
      throw new Error(`Native app did not open ${cleanRoute}.`);
    }
    st.currentRoute = cleanRoute;
    return { skipped: true };
  }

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
    const bundlePlatform = slot.platform === "android" ? "android" : "ios";
    const qs = new URLSearchParams({
      device: slot.device,
      renderResolution: resolution,
      orientation: posture && posture !== "closed" ? "landscape" : "portrait",
      landscapeSide: "left",
    });
    if (posture) {
      qs.set("posture", posture);
      qs.set("rest", posture);
    }
    if (meta.fetchProxyPort) qs.set("fetchProxyOrigin", `https://127.0.0.1:${meta.fetchProxyPort}`);
    if (!target) return `${baseOrigin}/?${qs}`;
    if (/^\d+$/.test(target)) {
      qs.set(
        "bundle",
        `http://127.0.0.1:${target}/native.bundle?host=peach&hot=false&platform=${bundlePlatform}`,
      );
      return `${baseOrigin}/rn/${target}?${qs}`;
    }
    const u = new URL(target);
    qs.set(
      "bundle",
      u.pathname && u.pathname !== "/"
        ? target
        : `${target.replace(/\/+$/, "")}/native.bundle?host=peach&hot=false&platform=${bundlePlatform}`,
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
      rmSync(out, { force: true });
      if ((await runSim(st.simId, ["screenshot", "--output", out], 12000)).ok && existsSync(out)) {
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
    st.currentRoute = null;
    st.currentTheme = null;
    st.currentPosture = null;
    pushSlot(st, false);
    try {
      if (st.context) {
        await closeSlotStreams(st);
        await withContextGate(async () => {
          const ctx = st.context;
          st.context = st.page = undefined;
          st.simId = null;
          st.lastJpeg = undefined;
          st.lastJpegAt = 0;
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
              await closeSlotStreams(v);
              const ctx = v.context;
              v.context = v.page = undefined;
              v.simId = null;
              v.currentRoute = null;
              v.currentTheme = null;
              v.currentPosture = null;
              v.lastJpeg = undefined;
              v.lastJpegAt = 0;
              if (v.status === "ready") {
                v.status = "standby";
                pushSlot(v, false);
              }
              await ctx?.close().catch(() => {});
            }
            if (liveCount - victims.length >= maxActive) return false;
          }
          st.context = await sharedBrowser!.newContext({
            viewport: viewportForSlot(st.slot, st.posture),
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
          if ((await runSim(st.simId, ["wait", "ready", "--max-ms", "6000"], 9000)).ok) break;
          const nextId = await waitForSimId(st.page!, 3000);
          if (nextId && nextId !== st.simId) st.simId = nextId;
          await Bun.sleep(800);
        }
        if (st.slot.foldable && st.posture && st.posture !== "closed") {
          const pr = await runSim(st.simId, ["device", "posture", st.posture], 8000);
          if (pr.ok) st.currentPosture = st.posture;
          await Bun.sleep(260);
        } else if (st.slot.foldable && st.posture) {
          st.currentPosture = st.posture;
        }
      } else await Bun.sleep(1800);
      const frame = await captureSlotFrame(st);
      if (!frame) throw new Error("Failed to capture simulator screen");
      if (st.simId) {
        const err = await runSim(st.simId, ["get", "errors", "5"], 8000);
        st.lastErrors = (err.stdout || err.stderr).trim() || "no errors captured";
      }
      if (st.streamClients.size > 0) void ensureScreencast(st);
      st.lastUsedAt = Date.now();
    } catch (err) {
      await closeSlotStreams(st);
      if (st.context) {
        await withContextGate(async () => {
          const ctx = st.context;
          st.context = st.page = undefined;
          st.simId = null;
          st.lastJpeg = undefined;
          st.lastJpegAt = 0;
          await ctx?.close().catch(() => {});
        });
      }
      st.currentRoute = null;
      st.currentTheme = null;
      st.currentPosture = null;
      st.status = "error";
      st.error = err instanceof Error ? err.message.slice(0, 140) : String(err);
      pushSlot(st, false);
    }
  }
  const ensureSlotActive = async (st: SlotState) =>
    st.context && st.simId && st.status === "ready"
      ? ((st.lastUsedAt = Date.now()), true)
      : (await navigateSlot(st, st.appTarget, st.appLabel), Boolean(st.simId));
  async function applyPosture(
    s: SlotState,
    posture: Posture,
    opts?: { noCapture?: boolean; force?: boolean },
  ): Promise<{ ok: boolean; output: string; skipped?: boolean }> {
    if (
      !opts?.force &&
      s.currentPosture === posture &&
      s.context &&
      s.simId &&
      s.status === "ready"
    ) {
      s.lastUsedAt = Date.now();
      return { ok: true, output: "posture unchanged", skipped: true };
    }
    s.posture = posture;
    s.ptW = posture === "closed" ? 466 : 951;
    s.ptH = posture === "closed" ? 678 : 669;
    if ((await ensureSlotActive(s)) && s.simId && bridgeMeta) {
      if (!opts?.force && s.currentPosture === posture) {
        return { ok: true, output: "posture unchanged", skipped: true };
      }
      await s.page?.setViewportSize?.(viewportForSlot(s.slot, posture)).catch(() => {});
      const res = await runSim(s.simId, ["device", "posture", posture]);
      if (res.ok) s.currentPosture = posture;
      if (!opts?.noCapture) {
        await Bun.sleep(260);
        await captureSlotFrame(s);
      }
      return { ok: res.ok, output: res.stdout || res.stderr };
    }
    return { ok: false, output: `slot '${s.slot.id}' failed to activate` };
  }
  async function executeSimStep(
    s: SlotState,
    simArgs: string[],
    opts?: { skipCapture?: boolean; force?: boolean },
  ): Promise<{ id: string; simId: string | null; ok: boolean; output: string; skipped?: boolean }> {
    if (simArgs[0] === "get" && simArgs[1] === "errors") {
      if (s.simId && bridgeMeta) {
        const r = await runSim(s.simId, simArgs),
          out = (r.stdout || r.stderr).trim() || "no errors captured";
        s.lastErrors = out;
        return { id: s.slot.id, simId: s.simId, ok: r.ok, output: out };
      }
      return {
        id: s.slot.id,
        simId: null,
        ok: true,
        output: s.lastErrors || "(standby — no errors captured)",
      };
    }
    if (
      simArgs[0] === "device" &&
      simArgs[1] === "posture" &&
      POSTURES.has(simArgs[2] as Posture) &&
      s.slot.foldable
    ) {
      const result = await applyPosture(s, simArgs[2] as Posture, {
        noCapture: opts?.skipCapture,
        force: opts?.force,
      });
      return { id: s.slot.id, simId: s.simId, ...result };
    }
    if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) {
      return {
        id: s.slot.id,
        simId: null,
        ok: false,
        output: `slot '${s.slot.id}' failed to activate`,
      };
    }
    if (simArgs[0] === "canvas-route") {
      try {
        const nav = await navigateRoute(s, simArgs[1]!, {
          noCapture: opts?.skipCapture,
          force: opts?.force,
        });
        return {
          id: s.slot.id,
          simId: s.simId,
          ok: true,
          output: nav.skipped ? "route unchanged" : simArgs[1]!,
          ...(nav.skipped ? { skipped: true } : {}),
        };
      } catch (err) {
        return {
          id: s.slot.id,
          simId: s.simId,
          ok: false,
          output: err instanceof Error ? err.message : "Navigation failed",
        };
      }
    }
    if (shouldSkipThemeSetting(simArgs, s.currentTheme, Boolean(opts?.force))) {
      return {
        id: s.slot.id,
        simId: s.simId,
        ok: true,
        output: "theme unchanged",
        skipped: true,
      };
    }
    if (
      simArgs[0] === "device" &&
      simArgs[1] === "posture" &&
      simArgs[2] &&
      !opts?.force &&
      s.currentPosture === simArgs[2]
    ) {
      return {
        id: s.slot.id,
        simId: s.simId,
        ok: true,
        output: "posture unchanged",
        skipped: true,
      };
    }
    const r = await runSim(s.simId, simArgs);
    if (r.ok) {
      applySimCacheUpdates(s, simArgs);
    }
    if (MUTATING_VERBS.has(simArgs[0]!) && !opts?.skipCapture) {
      await Bun.sleep(150);
      await captureSlotFrame(s);
    }
    return {
      id: s.slot.id,
      simId: s.simId,
      ok: r.ok,
      output: r.stdout || r.stderr,
    };
  }
  async function handleShutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const st of slotStates.values()) {
      await closeSlotStreams(st);
    }
    try {
      server?.stop(true);
    } catch {}
    if (sharedBrowser) {
      await sharedBrowser.close().catch(() => {});
      sharedBrowser = null;
    }
    for (const p of [...tunnels.keys()]) stopTunnel(p, { closeReason: "Disposabl Canvas stopped" });
    process.exit(0);
  }
  process.on("SIGINT", handleShutdown);
  process.on("SIGTERM", handleShutdown);

  const jsonBody = <T>(req: Request) => req.json().catch(() => ({})) as Promise<T>;
  const errRes = (error: string, status = 400) => Response.json({ error }, { status });
  server = Bun.serve<WsData>({
    port: canvasPort,
    hostname: canvasHost,
    idleTimeout: 120,
    async fetch(req, srv) {
      const url = new URL(req.url),
        p = url.pathname,
        post = req.method === "POST";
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
      if (p === "/health") {
        const clients = [...slotStates.values()].reduce((n, s) => n + s.streamClients.size, 0);
        return Response.json({
          ok: true,
          apiSim: true,
          canvasRoute: true,
          capabilities: {
            canvasRoute: true,
            batch: true,
            stream: true,
            skipCapture: true,
          },
          canvasPort,
          bridgePort: bridgeMeta?.bridgePort ?? bridgePort,
          activeRuntime: bridgeMeta?.activeRuntime ?? null,
          busy: activeRequests > 0,
          idleSeconds: lastActivityAt ? Math.floor((Date.now() - lastActivityAt) / 1000) : null,
          total: SLOTS.length,
          maxActive,
          clients,
          tunnels: [...tunnels.keys()],
          items: [...slotStates.values()].map((s) => serializeSlot(s, false)),
        });
      }
      if (p === "/api/stream" && req.method === "GET") {
        const slotId = url.searchParams.get("slot") || "ios-17-pro";
        const st = slotStates.get(slotId);
        if (!st) return errRes(`slot '${slotId}' not found`, 404);
        let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          req.signal.removeEventListener("abort", cleanup);
          const ctrl = controllerRef;
          controllerRef = null;
          if (ctrl) {
            st.streamClients.delete(ctrl);
            try {
              ctrl.close();
            } catch {}
          }
          if (st.streamClients.size === 0) void stopScreencast(st);
        };
        req.signal.addEventListener("abort", cleanup, { once: true });
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controllerRef = controller;
            if (req.signal.aborted) {
              cleanup();
              return;
            }
            st.streamClients.add(controller);
            try {
              let activated = Boolean(st.context && st.page && st.simId && st.status === "ready");
              if (!activated) {
                activated = await enqueueSlot(st.slot.id, (s) => ensureSlotActive(s));
              }
              if (
                cleaned ||
                !controllerRef ||
                !st.streamClients.has(controller) ||
                req.signal.aborted ||
                !activated ||
                !st.page ||
                st.status !== "ready"
              ) {
                cleanup();
                return;
              }
              let firstJpeg: Buffer | null =
                st.lastJpeg && Date.now() - st.lastJpegAt < 2000 ? st.lastJpeg : null;
              if (!firstJpeg && st.page) {
                try {
                  const shot = await st.page.screenshot({ type: "jpeg", quality: 80 });
                  if (shot.byteLength > 0) {
                    firstJpeg = shot;
                    st.lastJpeg = shot;
                    st.lastJpegAt = Date.now();
                  }
                } catch {
                  firstJpeg = null;
                }
              }
              if (
                cleaned ||
                !controllerRef ||
                !st.streamClients.has(controller) ||
                req.signal.aborted ||
                !st.page ||
                st.status !== "ready"
              ) {
                cleanup();
                return;
              }
              if (firstJpeg) {
                try {
                  controller.enqueue(formatMjpegChunk(firstJpeg));
                } catch {
                  cleanup();
                  return;
                }
              }
              if (
                !cleaned &&
                controllerRef &&
                st.streamClients.has(controller) &&
                !req.signal.aborted &&
                st.page &&
                st.status === "ready"
              ) {
                void ensureScreencast(st);
              }
            } catch {
              cleanup();
            }
          },
          cancel() {
            cleanup();
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "multipart/x-mixed-replace; boundary=canvasframe",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
            Connection: "keep-alive",
          },
        });
      }
      const isTrackedOp =
        post &&
        (p === "/api/load" ||
          p === "/api/clear" ||
          p === "/api/capture" ||
          p === "/api/record" ||
          p === "/api/sim" ||
          p === "/api/sim/batch");
      if (isTrackedOp) {
        activeRequests += 1;
        lastActivityAt = Date.now();
      }
      try {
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
      if (p === "/api/sim/batch" && post) {
        const body = await jsonBody<{
          slot?: string;
          id?: string;
          steps?: unknown;
          skipCapture?: boolean;
          capture?: boolean;
          includeData?: boolean;
          includeErrors?: boolean;
          force?: boolean;
        }>(req);
        const slotId = body.slot || body.id || "ios-17-pro";
        const target = slotStates.get(slotId);
        if (!target) return errRes(`slot '${slotId}' not found`, 404);
        if (!Array.isArray(body.steps)) {
          return errRes("steps[] array is required.");
        }
        const validatedSteps: string[][] = [];
        for (const rawStep of body.steps) {
          const checked = validateSimArgs(rawStep);
          if (!checked.ok) return errRes(checked.error);
          validatedSteps.push(checked.args);
        }
        const results: Array<{
          id: string;
          simId: string | null;
          ok: boolean;
          output: string;
          skipped?: boolean;
        }> = [];
        let frameBase64: string | undefined;
        let errors: string | undefined;
        await enqueueSlot(target.slot.id, async (s) => {
          for (const simArgs of validatedSteps) {
            results.push(
              await executeSimStep(s, simArgs, {
                skipCapture: true,
                force: Boolean(body.force),
              }),
            );
          }
          if (body.includeErrors) {
            const errStep = await executeSimStep(s, ["get", "errors", "5"], { skipCapture: true });
            errors = errStep.output;
          }
          if (body.capture) {
            const bytes = await captureSlotFrame(s, true);
            if (bytes) frameBase64 = bytes.toString("base64");
          }
        });
        return Response.json({
          ok: results.every((r) => r.ok),
          results,
          ...(frameBase64 ? { frameBase64 } : {}),
          ...(errors !== undefined ? { errors } : {}),
        });
      }
      if (p === "/api/sim" && post) {
        const body = await jsonBody<{
            id?: string;
            slots?: string | string[];
            args?: unknown;
            skipCapture?: boolean;
            force?: boolean;
          }>(req),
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
          { id: string; simId: string | null; ok: boolean; output: string; skipped?: boolean }
        >();
        if (simArgs[0] === "get" && simArgs[1] === "errors") {
          await Promise.all(
            targets.map((st) =>
              enqueueSlot(st.slot.id, async (s) => {
                byId.set(s.slot.id, await executeSimStep(s, simArgs, { skipCapture: true }));
              }),
            ),
          );
        } else {
          await runPool(targets, (st) =>
            enqueueSlot(st.slot.id, async (s) => {
              byId.set(
                s.slot.id,
                await executeSimStep(s, simArgs, {
                  skipCapture: Boolean(body.skipCapture),
                  force: Boolean(body.force),
                }),
              );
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
      return Response.json(
        {
          ok: true,
          service: "disposabl-mobile-simulators",
          apiSim: true,
          canvasRoute: true,
          slots: SLOTS.map((s) => s.id),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
      } finally {
        if (isTrackedOp) {
          activeRequests = Math.max(0, activeRequests - 1);
          lastActivityAt = Date.now();
        }
      }
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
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
      },
      close(ws) {
        stopTunnel(ws.data.port, { expectedWs: ws });
      },
      async message(ws, raw) {
        try {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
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
        } catch {}
      },
    },
  });

  console.log(
    `Disposabl mobile simulator daemon running on http://127.0.0.1:${server.port} (${SLOTS.length} on-demand slots)`,
  );
  if (appTarget) {
    void (async () => {
      const appUp = await fetch(
        /^\d+$/.test(appTarget) ? `http://127.0.0.1:${appTarget}/` : appTarget,
        { signal: AbortSignal.timeout(1500) },
      ).then(
        (r) => r.status < 500,
        () => false,
      );
      if (!appUp) return;
      await ensureSharedBrowser();
      await runPool([...slotStates.values()], (st) =>
        enqueueSlot(st.slot.id, async (s) => {
          if (!s.touched) await navigateSlot(s, appTarget, appName);
        }),
      );
    })();
  }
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
    "canvas-route",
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
