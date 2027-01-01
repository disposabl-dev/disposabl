#!/usr/bin/env bun
/** Disposabl Mobile Simulator Service — headless iOS, Android, and Foldable Duo simulator daemon for Disposabl Canvas. */

import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

export type ChromiumBinary = {
  executable: string;
  isHeadlessShell: boolean;
};

function compareVersionDesc(a: string, b: string): number {
  const pa = (a.match(/\d+/g) ?? []).map(Number);
  const pb = (b.match(/\d+/g) ?? []).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return db - da;
  }
  return b.localeCompare(a);
}

export function discoverChromiumBinary(opts?: {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  arch?: string;
  homeDir?: string;
  exists?: (p: string) => boolean;
  readDir?: (p: string) => string[];
}): ChromiumBinary | null {
  const env = opts?.env ?? process.env;
  const platform = opts?.platform ?? process.platform;
  const arch = opts?.arch ?? process.arch;
  const home = opts?.homeDir ?? os.homedir();
  const exists = opts?.exists ?? existsSync;
  const readDir =
    opts?.readDir ??
    ((dir: string) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    });

  const explicit = env.DISPOSABL_CHROME_BIN?.trim();
  if (explicit && exists(explicit)) {
    return {
      executable: explicit,
      isHeadlessShell: /headless[-_]?shell/i.test(path.basename(explicit)),
    };
  }

  const cacheRoots: string[] = [];
  const pushRoot = (dir?: string) => {
    const trimmed = dir?.trim();
    if (!trimmed || trimmed === "0") return;
    if (!cacheRoots.includes(trimmed)) cacheRoots.push(trimmed);
  };
  pushRoot(env.E2E_BROWSERS_PATH);
  pushRoot(env.PLAYWRIGHT_BROWSERS_PATH);
  if (platform === "darwin") {
    pushRoot(path.join(home, "Library/Caches/e2e/browsers"));
    pushRoot(path.join(home, ".cache/e2e/browsers"));
    pushRoot(path.join(home, "Library/Caches/ms-playwright"));
    pushRoot(path.join(home, ".cache/ms-playwright"));
  } else {
    pushRoot(path.join(home, ".cache/e2e/browsers"));
    pushRoot(path.join(home, "Library/Caches/e2e/browsers"));
    pushRoot(path.join(home, ".cache/ms-playwright"));
    pushRoot(path.join(home, "Library/Caches/ms-playwright"));
  }

  const headlessRelPaths =
    platform === "darwin"
      ? arch === "arm64"
        ? [
            "chrome-headless-shell-mac-arm64/chrome-headless-shell",
            "chrome-headless-shell-mac-x64/chrome-headless-shell",
            "chrome-mac/headless_shell",
          ]
        : [
            "chrome-headless-shell-mac-x64/chrome-headless-shell",
            "chrome-headless-shell-mac-arm64/chrome-headless-shell",
            "chrome-mac/headless_shell",
          ]
      : arch === "arm64"
        ? [
            "chrome-headless-shell-linux-arm64/chrome-headless-shell",
            "chrome-headless-shell-linux64/chrome-headless-shell",
            "chrome-linux/headless_shell",
            "chrome-linux64/headless_shell",
          ]
        : [
            "chrome-headless-shell-linux64/chrome-headless-shell",
            "chrome-headless-shell-linux-arm64/chrome-headless-shell",
            "chrome-linux/headless_shell",
            "chrome-linux64/headless_shell",
          ];

  for (const root of cacheRoots) {
    if (!exists(root)) continue;
    const dirs = readDir(root)
      .filter((d) => /^chromium[-_]headless[-_]shell[-_]/i.test(d))
      .sort(compareVersionDesc);
    for (const dir of dirs) {
      for (const rel of headlessRelPaths) {
        const candidate = path.join(root, dir, rel);
        if (exists(candidate)) {
          return { executable: candidate, isHeadlessShell: true };
        }
      }
    }
  }

  const systemCandidates =
    platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/snap/bin/chromium",
        ];

  for (const candidate of systemCandidates) {
    if (exists(candidate)) {
      return { executable: candidate, isHeadlessShell: false };
    }
  }

  const pathDirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const pathNames = [
    "chrome-headless-shell",
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ];
  for (const name of pathNames) {
    for (const dir of pathDirs) {
      const candidate = path.join(dir, name);
      if (exists(candidate)) {
        return {
          executable: candidate,
          isHeadlessShell: /headless[-_]?shell/i.test(name),
        };
      }
    }
  }

  const fullRelPaths =
    platform === "darwin"
      ? arch === "arm64"
        ? [
            "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
            "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
            "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
          ]
        : [
            "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
            "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
            "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
          ]
      : ["chrome-linux64/chrome", "chrome-linux/chrome"];

  for (const root of cacheRoots) {
    if (!exists(root)) continue;
    const dirs = readDir(root)
      .filter((d) => /^chromium[-_]\d/i.test(d))
      .sort(compareVersionDesc);
    for (const dir of dirs) {
      for (const rel of fullRelPaths) {
        const candidate = path.join(root, dir, rel);
        if (exists(candidate)) {
          return { executable: candidate, isHeadlessShell: false };
        }
      }
    }
  }

  return null;
}

export function buildChromiumLaunchArgs(
  platform: string,
  spki?: string,
  opts?: { isHeadlessShell?: boolean; userDataDir?: string },
): string[] {
  return [
    opts?.isHeadlessShell === false ? "--headless=new" : "--headless",
    "--remote-debugging-port=0",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--auto-accept-this-tab-capture",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-extensions",
    "--disable-sync",
    "--no-first-run",
    "--no-default-browser-check",
    "--password-store=basic",
    "--use-mock-keychain",
    "--metrics-recording-only",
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
          "--use-gl=angle",
          "--use-angle=metal",
          "--enable-gpu",
          "--enable-gpu-rasterization",
          "--ignore-gpu-blocklist",
          "--enable-unsafe-webgpu",
          "--enable-features=CDPScreenshotNewSurface",
        ]),
    ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []),
    ...(opts?.userDataDir ? [`--user-data-dir=${opts.userDataDir}`] : []),
  ];
}

export interface CdpTransport {
  send(data: string): void;
  close(): void;
  onMessage(handler: (data: string) => void): void;
  onClose(handler: (reason?: string) => void): void;
}

export type CdpSession = {
  sessionId: string;
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  on: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
  off: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
  removeListener: (event: string, listener: (payload: Record<string, unknown>) => void) => void;
  detach: () => Promise<void>;
};

export type CdpPage = {
  targetId: string;
  sessionId: string;
  goto: (u: string, o?: { waitUntil?: "domcontentloaded" | "load"; timeout?: number }) => Promise<void>;
  title: () => Promise<string>;
  bringToFront: () => Promise<void>;
  setViewportSize: (s: { width: number; height: number }) => Promise<void>;
  screenshot: (o?: { type?: "png" | "jpeg"; quality?: number }) => Promise<Buffer>;
  close: () => Promise<void>;
};

export type CdpContext = {
  browserContextId: string;
  newPage: () => Promise<CdpPage>;
  newCDPSession: (page: CdpPage) => Promise<CdpSession>;
  close: () => Promise<void>;
};

export type CdpBrowser = {
  isConnected: () => boolean;
  onDisconnect: (listener: (reason?: string) => void) => () => void;
  newContext: (o: {
    viewport: { width: number; height: number };
    ignoreHTTPSErrors?: boolean;
    deviceScaleFactor?: number;
  }) => Promise<CdpContext>;
  close: () => Promise<void>;
};

export class CdpConnection {
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<
    number,
    {
      resolve: (res: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      sessionId?: string;
    }
  >();
  private readonly eventListeners = new Map<
    string,
    Set<(params: Record<string, unknown>) => void>
  >();
  private readonly closeListeners = new Set<(reason?: string) => void>();

  constructor(private readonly transport: CdpTransport) {
    transport.onMessage((raw) => this.handleMessage(raw));
    transport.onClose((reason) => this.handleClose(reason));
  }

  isClosed(): boolean {
    return this.closed;
  }

  onClose(listener: (reason?: string) => void): () => void {
    if (this.closed) {
      queueMicrotask(() => listener("CDP connection already closed"));
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`CDP connection closed before sending ${method}`));
    }
    const id = this.nextId++;
    const msg: Record<string, unknown> = { id, method };
    if (params !== undefined) msg.params = params;
    if (sessionId !== undefined) msg.sessionId = sessionId;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: resolve as (res: Record<string, unknown>) => void,
        reject,
        timer,
        sessionId,
      });
      try {
        this.transport.send(JSON.stringify(msg));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  on(
    method: string,
    listener: (params: Record<string, unknown>) => void,
    sessionId?: string,
  ): void {
    const key = `${sessionId ?? ""}\0${method}`;
    let set = this.eventListeners.get(key);
    if (!set) {
      set = new Set();
      this.eventListeners.set(key, set);
    }
    set.add(listener);
  }

  off(
    method: string,
    listener: (params: Record<string, unknown>) => void,
    sessionId?: string,
  ): void {
    const key = `${sessionId ?? ""}\0${method}`;
    const set = this.eventListeners.get(key);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) this.eventListeners.delete(key);
  }

  clearSession(sessionId: string): void {
    const prefix = `${sessionId}\0`;
    for (const key of [...this.eventListeners.keys()]) {
      if (key.startsWith(prefix)) this.eventListeners.delete(key);
    }
    for (const [id, entry] of [...this.pending.entries()]) {
      if (entry.sessionId === sessionId) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.reject(new Error(`CDP session ${sessionId} detached`));
      }
    }
  }

  close(reason = "CDP connection closed"): void {
    if (this.closed) return;
    this.handleClose(reason);
    try {
      this.transport.close();
    } catch {}
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { message?: string; code?: number };
        entry.reject(new Error(errObj.message || JSON.stringify(errObj)));
      } else {
        entry.resolve((msg.result as Record<string, unknown> | undefined) ?? {});
      }
      return;
    }
    if (typeof msg.method === "string") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      const params =
        msg.params && typeof msg.params === "object"
          ? (msg.params as Record<string, unknown>)
          : {};
      if (
        msg.method === "Target.detachedFromTarget" &&
        typeof params.sessionId === "string"
      ) {
        this.clearSession(params.sessionId);
      }
      const key = `${sessionId}\0${msg.method}`;
      const listeners = this.eventListeners.get(key);
      if (listeners) {
        for (const fn of [...listeners]) {
          try {
            fn(params);
          } catch {}
        }
      }
    }
  }

  private handleClose(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    const err = new Error(reason || "CDP connection closed");
    for (const [id, entry] of [...this.pending.entries()]) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(err);
    }
    this.eventListeners.clear();
    const listeners = [...this.closeListeners];
    this.closeListeners.clear();
    for (const fn of listeners) {
      try {
        fn(reason);
      } catch {}
    }
  }
}

export function createCdpBrowser(
  connection: CdpConnection,
  opts?: { onClose?: () => Promise<void> | void },
): CdpBrowser {
  let closePromise: Promise<void> | null = null;
  const contexts = new Set<CdpContext>();

  const browser: CdpBrowser = {
    isConnected: () => !connection.isClosed(),
    onDisconnect: (listener) => connection.onClose(listener),
    async newContext(ctxOpts) {
      const { browserContextId } = await connection.send<{ browserContextId: string }>(
        "Target.createBrowserContext",
        { disposeOnDetach: true },
      );
      if (!browserContextId) {
        throw new Error("Target.createBrowserContext did not return browserContextId");
      }
      const deviceScaleFactor = ctxOpts.deviceScaleFactor ?? 1;
      const pages = new Set<CdpPage>();
      let ctxClosePromise: Promise<void> | null = null;

      const context: CdpContext = {
        browserContextId,
        async newPage() {
          const { targetId } = await connection.send<{ targetId: string }>("Target.createTarget", {
            url: "about:blank",
            browserContextId,
          });
          let sessionId: string | null = null;
          try {
            const attached = await connection.send<{ sessionId: string }>(
              "Target.attachToTarget",
              { targetId, flatten: true },
            );
            sessionId = attached.sessionId;
            await connection.send("Page.enable", undefined, sessionId);
            if (ctxOpts.ignoreHTTPSErrors) {
              await connection
                .send("Security.setIgnoreCertificateErrors", { ignore: true }, sessionId)
                .catch(() => {});
            }
            await connection.send(
              "Emulation.setDeviceMetricsOverride",
              {
                width: ctxOpts.viewport.width,
                height: ctxOpts.viewport.height,
                deviceScaleFactor,
                mobile: false,
              },
              sessionId,
            );
          } catch (err) {
            if (sessionId) connection.clearSession(sessionId);
            await connection.send("Target.closeTarget", { targetId }).catch(() => {});
            throw err;
          }

          const sid = sessionId;
          let pageClosePromise: Promise<void> | null = null;

          const page: CdpPage = {
            targetId,
            sessionId: sid,
            async goto(url, navOpts) {
              const eventName =
                navOpts?.waitUntil === "load"
                  ? "Page.loadEventFired"
                  : "Page.domContentEventFired";
              const timeoutMs = navOpts?.timeout ?? 30_000;
              let settled = false;
              let resolveEvent!: () => void;
              let rejectEvent!: (err: Error) => void;
              const eventPromise = new Promise<void>((resolve, reject) => {
                resolveEvent = resolve;
                rejectEvent = reject;
              });
              eventPromise.catch(() => {});
              const onLifecycle = () => {
                if (!settled) {
                  settled = true;
                  resolveEvent();
                }
              };
              const unsubClose = connection.onClose((reason) => {
                if (!settled) {
                  settled = true;
                  rejectEvent(new Error(reason || "CDP connection closed during navigation"));
                }
              });
              const timer = setTimeout(() => {
                if (!settled) {
                  settled = true;
                  rejectEvent(new Error(`Navigation to ${url} timed out after ${timeoutMs}ms`));
                }
              }, timeoutMs);
              timer.unref?.();
              connection.on(eventName, onLifecycle, sid);
              try {
                const navRes = await connection.send<{ errorText?: string; loaderId?: string }>(
                  "Page.navigate",
                  { url },
                  sid,
                  timeoutMs,
                );
                if (navRes.errorText) {
                  throw new Error(`Navigation failed: ${navRes.errorText}`);
                }
                if (!navRes.loaderId) {
                  settled = true;
                  return;
                }
                await eventPromise;
              } finally {
                clearTimeout(timer);
                connection.off(eventName, onLifecycle, sid);
                unsubClose();
              }
            },
            async title() {
              const res = await connection.send<{ result?: { value?: unknown } }>(
                "Runtime.evaluate",
                { expression: "document.title", returnByValue: true },
                sid,
                5_000,
              );
              return typeof res.result?.value === "string" ? res.result.value : "";
            },
            async bringToFront() {
              await connection.send("Page.bringToFront", undefined, sid);
            },
            async setViewportSize(size) {
              await connection.send(
                "Emulation.setDeviceMetricsOverride",
                {
                  width: size.width,
                  height: size.height,
                  deviceScaleFactor,
                  mobile: false,
                },
                sid,
              );
            },
            async screenshot(shotOpts) {
              const format = shotOpts?.type ?? "png";
              const res = await connection.send<{ data?: string }>(
                "Page.captureScreenshot",
                {
                  format,
                  ...(format === "jpeg" && shotOpts?.quality !== undefined
                    ? { quality: shotOpts.quality }
                    : {}),
                },
                sid,
                15_000,
              );
              return Buffer.from(typeof res.data === "string" ? res.data : "", "base64");
            },
            close() {
              if (!pageClosePromise) {
                pageClosePromise = (async () => {
                  pages.delete(page);
                  connection.clearSession(sid);
                  if (!connection.isClosed()) {
                    await connection
                      .send("Target.closeTarget", { targetId }, undefined, 5_000)
                      .catch(() => {});
                  }
                })();
              }
              return pageClosePromise;
            },
          };
          pages.add(page);
          return page;
        },
        async newCDPSession(page) {
          const attached = await connection.send<{ sessionId: string }>(
            "Target.attachToTarget",
            { targetId: page.targetId, flatten: true },
          );
          const cdpSid = attached.sessionId;
          try {
            await connection.send("Page.enable", undefined, cdpSid);
          } catch (err) {
            connection.clearSession(cdpSid);
            await connection
              .send("Target.detachFromTarget", { sessionId: cdpSid }, undefined, 3_000)
              .catch(() => {});
            throw err;
          }
          let detachPromise: Promise<void> | null = null;
          const off = (event: string, listener: (payload: Record<string, unknown>) => void) => {
            connection.off(event, listener, cdpSid);
          };
          return {
            sessionId: cdpSid,
            send: (method, params) => connection.send(method, params, cdpSid),
            on: (event, listener) => connection.on(event, listener, cdpSid),
            off,
            removeListener: off,
            detach() {
              if (!detachPromise) {
                detachPromise = (async () => {
                  connection.clearSession(cdpSid);
                  if (!connection.isClosed()) {
                    await connection
                      .send("Target.detachFromTarget", { sessionId: cdpSid }, undefined, 3_000)
                      .catch(() => {});
                  }
                })();
              }
              return detachPromise;
            },
          };
        },
        close() {
          if (!ctxClosePromise) {
            ctxClosePromise = (async () => {
              contexts.delete(context);
              await Promise.all([...pages].map((p) => p.close().catch(() => {})));
              if (!connection.isClosed()) {
                await connection
                  .send("Target.disposeBrowserContext", { browserContextId }, undefined, 5_000)
                  .catch(() => {});
              }
            })();
          }
          return ctxClosePromise;
        },
      };
      contexts.add(context);
      return context;
    },
    close() {
      if (!closePromise) {
        closePromise = (async () => {
          await Promise.all([...contexts].map((c) => c.close().catch(() => {})));
          if (!connection.isClosed()) {
            await connection.send("Browser.close", undefined, undefined, 2_000).catch(() => {});
          }
          connection.close("browser closed");
          await opts?.onClose?.();
        })();
      }
      return closePromise;
    },
  };
  connection.onClose(() => {
    void browser.close().catch(() => {});
  });
  return browser;
}

function createWebSocketCdpTransport(wsUrl: string, timeoutMs = 10_000): Promise<CdpTransport> {
  return new Promise<CdpTransport>((resolve, reject) => {
    let opened = false;
    let closed = false;
    let msgHandler: ((data: string) => void) | null = null;
    let closeHandler: ((reason?: string) => void) | null = null;
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      if (!opened) {
        closed = true;
        try {
          ws.close();
        } catch {}
        reject(new Error(`Timed out connecting to CDP WebSocket ${wsUrl}`));
      }
    }, timeoutMs);
    timer.unref?.();

    const notifyClose = (reason?: string) => {
      if (closed) return;
      closed = true;
      closeHandler?.(reason);
    };

    ws.addEventListener("open", () => {
      opened = true;
      clearTimeout(timer);
      resolve({
        send(data: string) {
          ws.send(data);
        },
        close() {
          if (!closed) {
            closed = true;
            try {
              ws.close();
            } catch {}
          }
        },
        onMessage(handler) {
          msgHandler = handler;
        },
        onClose(handler) {
          closeHandler = handler;
          if (closed) queueMicrotask(() => handler("CDP WebSocket closed"));
        },
      });
    });

    ws.addEventListener("message", (ev) => {
      const data = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
      msgHandler?.(data);
    });

    ws.addEventListener("error", () => {
      if (!opened) {
        clearTimeout(timer);
        closed = true;
        reject(new Error(`Failed to connect to CDP WebSocket ${wsUrl}`));
      } else {
        notifyClose("CDP WebSocket error");
      }
    });

    ws.addEventListener("close", (ev) => {
      if (!opened) {
        clearTimeout(timer);
        closed = true;
        reject(new Error(`CDP WebSocket closed before open (${ev.code})`));
      } else {
        notifyClose(ev.reason || `CDP WebSocket closed (${ev.code})`);
      }
    });
  });
}

function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return;
    }
  }
  try {
    child.kill(signal);
  } catch {}
}

export async function launchCdpBrowser(opts?: {
  spki?: string;
  executable?: string;
  isHeadlessShell?: boolean;
  launchTimeoutMs?: number;
}): Promise<CdpBrowser & { userDataDir: string; pid: number | undefined }> {
  const binary = opts?.executable
    ? {
        executable: opts.executable,
        isHeadlessShell:
          opts.isHeadlessShell ?? /headless[-_]?shell/i.test(path.basename(opts.executable)),
      }
    : discoverChromiumBinary();
  if (!binary) {
    throw new Error(
      "No Chromium binary found. Install chrome-headless-shell (e2e/playwright cache) or set DISPOSABL_CHROME_BIN.",
    );
  }

  const userDataDir = mkdtempSync(path.join(os.tmpdir(), "disposabl-canvas-chrome-"));
  const launchArgs = buildChromiumLaunchArgs(process.platform, opts?.spki, {
    isHeadlessShell: binary.isHeadlessShell,
    userDataDir,
  });
  const child = spawn(binary.executable, launchArgs, {
    detached: process.platform !== "win32",
    stdio: ["ignore", "ignore", "pipe"],
  });

  let exited = false;
  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const cleanupProfile = () => {
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  };

  const syncExitHandler = () => {
    if (!exited) killProcessGroup(child, "SIGKILL");
    cleanupProfile();
  };
  process.once("exit", syncExitHandler);

  const detachExitHook = () => {
    process.off("exit", syncExitHandler);
  };

  const teardownChild = async () => {
    if (!exited) {
      await Promise.race([exitPromise, Bun.sleep(1_500)]);
    }
    if (!exited) {
      killProcessGroup(child, "SIGTERM");
      await Promise.race([exitPromise, Bun.sleep(1_500)]);
    }
    if (!exited) {
      killProcessGroup(child, "SIGKILL");
      await Promise.race([exitPromise, Bun.sleep(1_000)]);
    }
    detachExitHook();
    cleanupProfile();
  };

  let connection: CdpConnection | null = null;
  child.once("error", () => {
    if (!child.pid) {
      exited = true;
      resolveExit();
    }
  });
  child.once("exit", () => {
    exited = true;
    resolveExit();
    connection?.close("Chromium process exited");
    detachExitHook();
    cleanupProfile();
  });

  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let settled = false;
      let buf = "";
      let tail = "";
      const timeoutMs = opts?.launchTimeoutMs ?? 20_000;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(
            new Error(
              `Timed out waiting for Chromium DevTools endpoint after ${timeoutMs}ms\n${tail.trim()}`,
            ),
          );
        }
      }, timeoutMs);
      timer.unref?.();

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      child.once("error", (err) => {
        fail(new Error(`Failed to spawn Chromium (${binary.executable}): ${err.message}`));
      });
      child.once("exit", (code, sig) => {
        fail(
          new Error(
            `Chromium exited before DevTools listening (${sig ?? String(code)})\n${tail.trim()}`,
          ),
        );
      });

      child.stderr?.on("data", (chunk: Buffer | string) => {
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        if (settled) return;
        buf += text;
        tail = (tail + text).slice(-4096);
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(line);
          if (m?.[1]) {
            settled = true;
            clearTimeout(timer);
            resolve(m[1]);
            return;
          }
        }
      });
    });
    // Keep draining stderr so Chromium never blocks on a full stderr pipe buffer.
    child.stderr?.resume();

    const transport = await createWebSocketCdpTransport(wsUrl, 10_000);
    connection = new CdpConnection(transport);
    if (exited) {
      connection.close("Chromium process exited");
      throw new Error("Chromium exited immediately after DevTools WebSocket connected");
    }
    await connection
      .send("Security.setIgnoreCertificateErrors", { ignore: true }, undefined, 3_000)
      .catch(() => {});

    const browser = createCdpBrowser(connection, {
      onClose: teardownChild,
    });
    return Object.assign(browser, { userDataDir, pid: child.pid });
  } catch (err) {
    connection?.close("launch failed");
    await teardownChild();
    throw err;
  }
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
export const SESSION_INVALIDATING_VERBS = new Set(["reset", "defaults", "storage"]);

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
    currentSessionId?: "signed-in" | "signed-out" | null;
    currentSessionTag?: string | null;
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
  if (verb && SESSION_INVALIDATING_VERBS.has(verb)) {
    if ("currentSessionId" in state) state.currentSessionId = null;
    if ("currentSessionTag" in state) state.currentSessionTag = null;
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

export function pushMjpegChunk(
  clients: Set<ReadableStreamDefaultController<Uint8Array>>,
  jpeg: Buffer,
): { sent: number; dropped: number; removed: number } {
  if (clients.size === 0) return { sent: 0, dropped: 0, removed: 0 };
  const chunk = formatMjpegChunk(jpeg);
  let sent = 0;
  let dropped = 0;
  let removed = 0;
  for (const ctrl of [...clients]) {
    // Backpressure guard: drop frames for slow/stalled viewers instead of growing queue memory
    if (ctrl.desiredSize !== null && ctrl.desiredSize <= 0) {
      dropped += 1;
      continue;
    }
    try {
      ctrl.enqueue(chunk);
      sent += 1;
    } catch {
      clients.delete(ctrl);
      removed += 1;
    }
  }
  return { sent, dropped, removed };
}

export type CanvasSessionId = "signed-in" | "signed-out";

export type CanvasAuthPayload = {
  sessionId?: CanvasSessionId;
  sessionTag: string;
  accessToken?: string;
  refreshToken?: string;
};

export class CanvasHandoffStore {
  private readonly entries = new Map<
    string,
    { payload: CanvasAuthPayload; expiresAt: number; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly defaultTtlMs: number;
  private readonly maxEntries: number;

  constructor(defaultTtlMs = 10_000, maxEntries = 64) {
    this.defaultTtlMs = defaultTtlMs;
    this.maxEntries = maxEntries;
  }

  create(payload: CanvasAuthPayload, ttlMs = this.defaultTtlMs): string {
    this.sweep();
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.delete(oldestKey);
    }
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
    const expiresAt = Date.now() + ttlMs;
    const timer = setTimeout(() => {
      this.entries.delete(nonce);
    }, ttlMs);
    timer.unref?.();
    this.entries.set(nonce, { payload, expiresAt, timer });
    return nonce;
  }

  consume(nonce: string): CanvasAuthPayload | null {
    if (!/^[0-9a-f]{32,128}$/i.test(nonce)) return null;
    const entry = this.entries.get(nonce);
    if (!entry) return null;
    this.entries.delete(nonce);
    clearTimeout(entry.timer);
    if (Date.now() > entry.expiresAt) return null;
    return entry.payload;
  }

  delete(nonce: string): boolean {
    const entry = this.entries.get(nonce);
    if (!entry) return false;
    this.entries.delete(nonce);
    clearTimeout(entry.timer);
    return true;
  }

  size(): number {
    this.sweep();
    return this.entries.size;
  }

  clear(): void {
    for (const entry of this.entries.values()) clearTimeout(entry.timer);
    this.entries.clear();
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (now > entry.expiresAt) {
        clearTimeout(entry.timer);
        this.entries.delete(key);
      }
    }
  }
}

export function isLoopbackAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  const clean = address.trim().toLowerCase();
  return clean === "127.0.0.1" || clean === "::1" || clean === "::ffff:127.0.0.1";
}

function redactSecrets(message: string, secrets: Array<string | undefined>): string {
  let out = message;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out;
}

export function buildCanvasAuthStartExpr(handoffUrl: string, resultKey: string): string {
  const urlJson = JSON.stringify(handoffUrl);
  const keyJson = JSON.stringify(resultKey);
  return `(() => { const b = globalThis.__disposablCanvasBridge; if (!b || (typeof b.setSession !== "function" && typeof b.clearSession !== "function" && typeof b.applyHandoff !== "function")) return { supported: false }; const k = ${keyJson}; globalThis[k] = { done: false, ok: false, error: null }; Promise.resolve().then(() => fetch(${urlJson}, { cache: "no-store" })).then((r) => { if (!r.ok) throw new Error("handoff HTTP " + r.status); return r.json(); }).then((p) => { const wantSignedOut = Boolean(p && (p.sessionId === "signed-out" || p.sessionTag === "signed-out")); const hasTokens = Boolean(p && typeof p.accessToken === "string" && p.accessToken.length > 0 && typeof p.refreshToken === "string" && p.refreshToken.length > 0); let call; if (wantSignedOut) { if (typeof b.clearSession === "function") call = b.clearSession(); else if (typeof b.setSession === "function") call = b.setSession(null); else if (typeof b.applyHandoff === "function") call = b.applyHandoff(p); else throw new Error("Canvas bridge does not support signed-out handoff"); } else if (typeof b.setSession === "function") { if (!hasTokens) throw new Error("Signed-in session requires both accessToken and refreshToken"); call = b.setSession({ accessToken: p.accessToken, refreshToken: p.refreshToken }); } else if (typeof b.applyHandoff === "function") { call = b.applyHandoff(p); } else { throw new Error("Canvas bridge does not support signed-in handoff"); } return Promise.resolve(call).then((out) => ({ out, wantSignedOut })); }).then(({ out, wantSignedOut }) => { let ok = true; let error = null; if (out && typeof out === "object") { if (out.ok === false) { ok = false; error = typeof out.error === "string" ? out.error : "Auth handoff rejected"; } else if (typeof out.isAuthenticated === "boolean") { const expected = !wantSignedOut; if (out.isAuthenticated !== expected) { ok = false; error = expected ? "App bridge did not become authenticated" : "App bridge remained authenticated after sign-out"; } } } else if (out !== undefined) { ok = Boolean(out); } globalThis[k] = { done: true, ok, error }; }).catch((e) => { globalThis[k] = { done: true, ok: false, error: e instanceof Error ? e.message : String(e) }; }); return { supported: true, started: true }; })()`;
}

export function buildCanvasAuthPollExpr(resultKey: string): string {
  const keyJson = JSON.stringify(resultKey);
  return `(() => { const k = ${keyJson}; const r = globalThis[k]; if (!r || !r.done) return { done: false }; delete globalThis[k]; return r; })()`;
}

export type TenantJsEvalFn = (
  expr: string,
  timeoutMs?: number,
) => Promise<{ ok: boolean; value?: unknown; error?: string }>;

export type CanvasAuthResult = {
  ok: boolean;
  id: string;
  simId: string | null;
  sessionId: CanvasSessionId | null;
  sessionTag: string | null;
  supported: boolean;
  applied: boolean;
  skipped?: boolean;
  error?: string;
};

export async function applyCanvasAuthHandoff(opts: {
  state: {
    slotId: string;
    simId: string;
    currentSessionId?: CanvasSessionId | null;
    currentSessionTag: string | null;
    currentRoute: string | null;
  };
  requestedSessionId?: CanvasSessionId;
  requestedSessionTag: string;
  accessToken?: string;
  refreshToken?: string;
  force?: boolean;
  handoffStore: CanvasHandoffStore;
  canvasPort: number;
  evalTenantJs: TenantJsEvalFn;
  pollIntervalMs?: number;
  maxPolls?: number;
}): Promise<CanvasAuthResult> {
  const { state, requestedSessionTag } = opts;
  const effectiveSessionId: CanvasSessionId =
    opts.requestedSessionId ?? (requestedSessionTag === "signed-out" ? "signed-out" : "signed-in");
  const currentSessionId: CanvasSessionId | null =
    state.currentSessionId !== undefined
      ? state.currentSessionId
      : state.currentSessionTag === null
        ? null
        : state.currentSessionTag === "signed-out"
          ? "signed-out"
          : "signed-in";
  if (
    !opts.force &&
    state.currentSessionTag === requestedSessionTag &&
    currentSessionId === effectiveSessionId
  ) {
    return {
      ok: true,
      id: state.slotId,
      simId: state.simId,
      sessionId: currentSessionId,
      sessionTag: state.currentSessionTag,
      supported: true,
      applied: false,
      skipped: true,
    };
  }

  const payload: CanvasAuthPayload =
    effectiveSessionId === "signed-out"
      ? { sessionId: "signed-out", sessionTag: "signed-out" }
      : {
          sessionId: "signed-in",
          sessionTag: requestedSessionTag,
          ...(opts.accessToken ? { accessToken: opts.accessToken } : {}),
          ...(opts.refreshToken ? { refreshToken: opts.refreshToken } : {}),
        };

  const nonce = opts.handoffStore.create(payload);
  const handoffUrl = `http://127.0.0.1:${opts.canvasPort}/__canvas_handoff/${nonce}`;
  const resultKey = `__disposablCanvasHandoff_${nonce.slice(0, 16)}`;
  const secrets = [opts.accessToken, opts.refreshToken];

  try {
    const start = await opts.evalTenantJs(buildCanvasAuthStartExpr(handoffUrl, resultKey), 8_000);
    if (!start.ok) {
      return {
        ok: false,
        id: state.slotId,
        simId: state.simId,
        sessionId: currentSessionId,
        sessionTag: state.currentSessionTag,
        supported: false,
        applied: false,
        error: redactSecrets(start.error || "Failed to evaluate auth handoff", secrets),
      };
    }
    const startVal = start.value as { supported?: boolean; started?: boolean } | null | undefined;
    if (!startVal || typeof startVal !== "object" || startVal.supported === false) {
      return {
        ok: true,
        id: state.slotId,
        simId: state.simId,
        sessionId: currentSessionId,
        sessionTag: state.currentSessionTag,
        supported: false,
        applied: false,
      };
    }

    const pollExpr = buildCanvasAuthPollExpr(resultKey);
    const cleanupResultKey = () =>
      opts
        .evalTenantJs(`(delete globalThis[${JSON.stringify(resultKey)}], true)`, 2_000)
        .catch(() => {});
    const maxPolls = opts.maxPolls ?? 60;
    const pollIntervalMs = opts.pollIntervalMs ?? 100;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const polled = await opts.evalTenantJs(pollExpr, 5_000);
      if (!polled.ok) {
        // Once startVal.supported was true, the bridge may have mutated/cleared the prior session.
        if ("currentSessionId" in state) state.currentSessionId = null;
        state.currentSessionTag = null;
        state.currentRoute = null;
        await cleanupResultKey();
        return {
          ok: false,
          id: state.slotId,
          simId: state.simId,
          sessionId: null,
          sessionTag: state.currentSessionTag,
          supported: true,
          applied: false,
          error: redactSecrets(polled.error || "Auth handoff poll failed", secrets),
        };
      }
      const res = polled.value as { done?: boolean; ok?: boolean; error?: string | null } | undefined;
      if (res && typeof res === "object" && res.done) {
        if (res.ok) {
          if ("currentSessionId" in state) state.currentSessionId = effectiveSessionId;
          state.currentSessionTag = requestedSessionTag;
          state.currentRoute = null;
          return {
            ok: true,
            id: state.slotId,
            simId: state.simId,
            sessionId: effectiveSessionId,
            sessionTag: state.currentSessionTag,
            supported: true,
            applied: true,
          };
        }
        if ("currentSessionId" in state) state.currentSessionId = null;
        state.currentSessionTag = null;
        state.currentRoute = null;
        return {
          ok: false,
          id: state.slotId,
          simId: state.simId,
          sessionId: null,
          sessionTag: state.currentSessionTag,
          supported: true,
          applied: false,
          error: redactSecrets(res.error || "Auth handoff rejected by app bridge", secrets),
        };
      }
      if (attempt + 1 < maxPolls) await Bun.sleep(pollIntervalMs);
    }

    if ("currentSessionId" in state) state.currentSessionId = null;
    state.currentSessionTag = null;
    state.currentRoute = null;
    await cleanupResultKey();
    return {
      ok: false,
      id: state.slotId,
      simId: state.simId,
      sessionId: null,
      sessionTag: state.currentSessionTag,
      supported: true,
      applied: false,
      error: "Auth handoff timed out",
    };
  } finally {
    opts.handoffStore.delete(nonce);
  }
}

export async function navigateViaCanvasBridge(opts: {
  route: string;
  force?: boolean;
  evalTenantJs: TenantJsEvalFn;
  pollIntervalMs?: number;
  maxPolls?: number;
}): Promise<{ supported: false } | { supported: true; skipped: boolean }> {
  const routeJson = JSON.stringify(opts.route);
  const forceJson = JSON.stringify(Boolean(opts.force));
  const navKey = `__disposablCanvasNav_${Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex")}`;
  const navKeyJson = JSON.stringify(navKey);
  const expr = `(() => { const b = globalThis.__disposablCanvasBridge; if (!b || typeof b.navigate !== "function") return { supported: false }; const get = typeof b.currentRoute === "function" ? () => b.currentRoute() : typeof b.getRoute === "function" ? () => b.getRoute() : null; const cur = get ? get() : undefined; const target = ${routeJson}; const match = (v) => v === target || (target === "/" && (v === "/" || v === "/index")); if (!${forceJson} && cur !== undefined && match(cur)) return { supported: true, skipped: true, done: true, ok: true, hasGetter: true }; const toOk = (res) => res === undefined ? true : Boolean(res && typeof res === "object" ? res.ok !== false : res); try { const res = b.navigate(target); if (res && typeof res.then === "function") { const k = ${navKeyJson}; globalThis[k] = { done: false, ok: false }; Promise.resolve(res).then((v) => { globalThis[k] = { done: true, ok: toOk(v) }; }, () => { globalThis[k] = { done: true, ok: false }; }); return { supported: true, skipped: false, pending: true, hasGetter: Boolean(get) }; } return { supported: true, skipped: false, done: true, ok: toOk(res), hasGetter: Boolean(get) }; } catch { return { supported: true, skipped: false, done: true, ok: false, hasGetter: Boolean(get) }; } })()`;
  const invoked = await opts.evalTenantJs(expr, 6_000);
  if (!invoked.ok) return { supported: false };
  const val = invoked.value as
    | {
        supported?: boolean;
        skipped?: boolean;
        pending?: boolean;
        done?: boolean;
        ok?: boolean;
        hasGetter?: boolean;
      }
    | null
    | undefined;
  if (!val || typeof val !== "object" || val.supported !== true) {
    return { supported: false };
  }
  if (val.skipped) {
    return { supported: true, skipped: true };
  }
  const pollIntervalMs = opts.pollIntervalMs ?? 100;
  const maxPolls = opts.maxPolls ?? 24;

  if (val.pending) {
    const pollNavExpr = `(() => { const k = ${navKeyJson}; const r = globalThis[k]; if (!r || !r.done) return { done: false }; delete globalThis[k]; return r; })()`;
    const cleanupNavKey = () =>
      opts.evalTenantJs(`(delete globalThis[${navKeyJson}], true)`, 2_000).catch(() => {});
    let resolvedOk: boolean | null = null;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const polled = await opts.evalTenantJs(pollNavExpr, 4_000);
      if (!polled.ok) {
        await cleanupNavKey();
        return { supported: false };
      }
      const res = polled.value as { done?: boolean; ok?: boolean } | null | undefined;
      if (res && typeof res === "object" && res.done) {
        resolvedOk = Boolean(res.ok);
        break;
      }
      if (attempt + 1 < maxPolls) await Bun.sleep(pollIntervalMs);
    }
    if (resolvedOk === null) {
      await cleanupNavKey();
      return { supported: false };
    }
    if (!resolvedOk) return { supported: false };
  } else if (val.ok === false) {
    return { supported: false };
  }

  if (val.hasGetter) {
    const checkExpr = `(() => { const b = globalThis.__disposablCanvasBridge; const v = typeof b?.currentRoute === "function" ? b.currentRoute() : typeof b?.getRoute === "function" ? b.getRoute() : undefined; const target = ${routeJson}; return v === target || (target === "/" && (v === "/" || v === "/index")); })()`;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const checked = await opts.evalTenantJs(checkExpr, 4_000);
      if (checked.ok && checked.value === true) {
        return { supported: true, skipped: false };
      }
      if (attempt + 1 < maxPolls) await Bun.sleep(pollIntervalMs);
    }
    return { supported: false };
  }
  await Bun.sleep(pollIntervalMs);
  return { supported: true, skipped: false };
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

  type SlotState = {
    slot: DeviceSlot;
    context?: CdpContext;
    page?: CdpPage;
    simId: string | null;
    status: "idle" | "booting" | "ready" | "standby" | "error";
    appTarget: string | null;
    appLabel: string | null;
    currentRoute: string | null;
    currentTheme: "light" | "dark" | null;
    currentPosture: string | null;
    currentSessionId: CanvasSessionId | null;
    currentSessionTag: string | null;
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
    cdpSession?: CdpSession;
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
        currentSessionId: null,
        currentSessionTag: null,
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
  const handoffStore = new CanvasHandoffStore(10_000);
  let sharedBrowser: CdpBrowser | null = null,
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
    currentSessionId: st.currentSessionId,
    currentSessionTag: st.currentSessionTag,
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
    pushMjpegChunk(st.streamClients, jpeg);
    if (st.streamClients.size === 0) void stopScreencast(st);
  };
  const ensureScreencast = async (st: SlotState) => {
    if (st.cdpSession) return;
    if (st.cdpStartPromise) return st.cdpStartPromise;
    if (!st.context?.newCDPSession || !st.page || st.streamClients.size === 0) return;
    const myGen = ++st.cdpGen;
    let cdp: CdpSession | undefined;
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
  const evalTenantJs = async (
    simId: string,
    expr: string,
    timeoutMs = 8000,
  ): Promise<{ ok: boolean; value?: unknown; error?: string }> => {
    const result = await runSim(simId, ["debug", "js", expr, "--tenant"], timeoutMs);
    if (!result.ok) {
      return {
        ok: false,
        error: (result.stderr || result.stdout || "Simulator JS evaluation failed").trim(),
      };
    }
    try {
      const parsed = JSON.parse(result.stdout) as {
        ok?: boolean;
        value?: unknown;
        error?: string;
      };
      if (!parsed.ok) {
        return {
          ok: false,
          error: typeof parsed.error === "string" ? parsed.error : "JS evaluation failed",
        };
      }
      return { ok: true, value: parsed.value };
    } catch {
      return { ok: false, error: "Invalid JSON from simulator JS evaluation" };
    }
  };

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
    if (!st.simId) throw new Error("Native routes require a local One dev server.");
    const bridgeResult = await navigateViaCanvasBridge({
      route: cleanRoute,
      force: opts?.force,
      evalTenantJs: (expr, timeoutMs) => evalTenantJs(st.simId!, expr, timeoutMs),
    });
    if (bridgeResult.supported) {
      st.currentRoute = cleanRoute;
      if (!bridgeResult.skipped && !opts?.noCapture) {
        await Bun.sleep(120);
        await captureSlotFrame(st);
      }
      return bridgeResult.skipped ? { skipped: true } : {};
    }

    const port = resolveLocalDevPort(st.appTarget);
    if (port === null) throw new Error("Native routes require a local One dev server.");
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
    if (sharedBrowser?.isConnected() && bridgeMeta) return;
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
      const browser = await launchCdpBrowser({ spki: bridgeMeta.spki });
      if (shuttingDown) {
        await browser.close().catch(() => {});
        return;
      }
      browser.onDisconnect(() => {
        if (sharedBrowser !== browser) return;
        sharedBrowser = null;
        void browser.close().catch(() => {});
        for (const st of slotStates.values()) {
          void closeSlotStreams(st);
          if (st.context) {
            st.context = st.page = undefined;
            st.simId = null;
            st.currentRoute = null;
            st.currentTheme = null;
            st.currentPosture = null;
            st.currentSessionId = null;
            st.currentSessionTag = null;
            st.lastJpeg = undefined;
            st.lastJpegAt = 0;
            if (st.status === "ready") {
              st.status = "standby";
              pushSlot(st, false);
            }
          }
        }
      });
      sharedBrowser = browser;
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
  async function waitForSimId(page: CdpPage, timeoutMs = 15000): Promise<string | null> {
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
    st.currentSessionId = null;
    st.currentSessionTag = null;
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
              v.currentSessionId = null;
              v.currentSessionTag = null;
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
      st.currentSessionId = null;
      st.currentSessionTag = null;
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
    handoffStore.clear();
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
            canvasAuth: true,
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
      if (p.startsWith("/__canvas_handoff/") && req.method === "GET") {
        const remoteIp = srv.requestIP(req)?.address;
        if (
          !isLoopbackAddress(remoteIp) ||
          req.headers.has("x-forwarded-for") ||
          req.headers.has("forwarded")
        ) {
          return Response.json(
            { error: "Forbidden" },
            { status: 403, headers: { "Cache-Control": "no-store" } },
          );
        }
        const nonce = p.slice("/__canvas_handoff/".length);
        const payload = handoffStore.consume(nonce);
        if (!payload) {
          return Response.json(
            { error: "Handoff nonce not found or expired" },
            { status: 404, headers: { "Cache-Control": "no-store" } },
          );
        }
        return Response.json(payload, {
          status: 200,
          headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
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
          p === "/api/canvas-auth" ||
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
      if (p === "/api/canvas-auth" && post) {
        const body = await jsonBody<{
          slotId?: string;
          slot?: string;
          id?: string;
          sessionId?: unknown;
          sessionTag?: unknown;
          tokens?: unknown;
          accessToken?: unknown;
          refreshToken?: unknown;
          force?: boolean;
        }>(req);
        const slotId = body.slotId || body.slot || body.id || "ios-17-pro";
        const target = slotStates.get(slotId);
        if (!target) return errRes(`slot '${slotId}' not found`, 404);
        if (
          body.sessionId !== undefined &&
          body.sessionId !== null &&
          body.sessionId !== "signed-in" &&
          body.sessionId !== "signed-out"
        ) {
          return errRes('sessionId must be "signed-in" or "signed-out" when provided.');
        }
        const explicitSessionId: CanvasSessionId | undefined =
          body.sessionId === "signed-in" || body.sessionId === "signed-out"
            ? body.sessionId
            : undefined;
        let requestedSessionTag: string;
        if (body.sessionTag === undefined && explicitSessionId) {
          requestedSessionTag = explicitSessionId;
        } else if (
          typeof body.sessionTag !== "string" ||
          body.sessionTag.trim().length === 0 ||
          body.sessionTag.length > 256
        ) {
          return errRes("Non-empty sessionTag string is required.");
        } else {
          requestedSessionTag = body.sessionTag.trim();
        }
        const effectiveSessionId: CanvasSessionId =
          explicitSessionId ??
          (requestedSessionTag === "signed-out" ? "signed-out" : "signed-in");
        if (
          (effectiveSessionId === "signed-in" && requestedSessionTag === "signed-out") ||
          (effectiveSessionId === "signed-out" && requestedSessionTag !== "signed-out")
        ) {
          return errRes(
            `sessionId "${effectiveSessionId}" conflicts with sessionTag "${requestedSessionTag}".`,
          );
        }
        let tokensObj: { accessToken?: unknown; refreshToken?: unknown } | null = null;
        if (body.tokens !== undefined && body.tokens !== null) {
          if (typeof body.tokens !== "object" || Array.isArray(body.tokens)) {
            return errRes("tokens must be an object when provided.");
          }
          tokensObj = body.tokens as { accessToken?: unknown; refreshToken?: unknown };
          if (
            tokensObj.accessToken !== undefined &&
            tokensObj.accessToken !== null &&
            typeof tokensObj.accessToken !== "string"
          ) {
            return errRes("tokens.accessToken must be a string when provided.");
          }
          if (
            tokensObj.refreshToken !== undefined &&
            tokensObj.refreshToken !== null &&
            typeof tokensObj.refreshToken !== "string"
          ) {
            return errRes("tokens.refreshToken must be a string when provided.");
          }
        }
        if (
          body.accessToken !== undefined &&
          body.accessToken !== null &&
          typeof body.accessToken !== "string"
        ) {
          return errRes("accessToken must be a string when provided.");
        }
        if (
          body.refreshToken !== undefined &&
          body.refreshToken !== null &&
          typeof body.refreshToken !== "string"
        ) {
          return errRes("refreshToken must be a string when provided.");
        }
        const hasTokensField = body.tokens !== undefined;
        const rawAccessToken = hasTokensField ? tokensObj?.accessToken : body.accessToken;
        const rawRefreshToken = hasTokensField ? tokensObj?.refreshToken : body.refreshToken;
        const accessToken =
          effectiveSessionId === "signed-out"
            ? undefined
            : typeof rawAccessToken === "string" && rawAccessToken.length > 0
              ? rawAccessToken
              : undefined;
        const refreshToken =
          effectiveSessionId === "signed-out"
            ? undefined
            : typeof rawRefreshToken === "string" && rawRefreshToken.length > 0
              ? rawRefreshToken
              : undefined;
        if (effectiveSessionId === "signed-in" && (!accessToken || !refreshToken)) {
          return errRes("Both accessToken and refreshToken are required for signed-in session.");
        }
        const result = await enqueueSlot(target.slot.id, async (s): Promise<CanvasAuthResult> => {
          if (
            !body.force &&
            s.currentSessionId === effectiveSessionId &&
            s.currentSessionTag === requestedSessionTag &&
            s.context &&
            s.simId &&
            s.status === "ready"
          ) {
            s.lastUsedAt = Date.now();
            return {
              ok: true,
              id: s.slot.id,
              simId: s.simId,
              sessionId: s.currentSessionId,
              sessionTag: s.currentSessionTag,
              supported: true,
              applied: false,
              skipped: true,
            };
          }
          if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) {
            return {
              ok: false,
              id: s.slot.id,
              simId: null,
              sessionId: s.currentSessionId,
              sessionTag: s.currentSessionTag,
              supported: false,
              applied: false,
              error: `slot '${slotId}' failed to activate`,
            };
          }
          const stateRef = {
            slotId: s.slot.id,
            simId: s.simId,
            currentSessionId: s.currentSessionId,
            currentSessionTag: s.currentSessionTag,
            currentRoute: s.currentRoute,
          };
          const out = await applyCanvasAuthHandoff({
            state: stateRef,
            requestedSessionId: effectiveSessionId,
            requestedSessionTag,
            accessToken,
            refreshToken,
            force: Boolean(body.force),
            handoffStore,
            canvasPort: server?.port ?? canvasPort,
            evalTenantJs: (expr, timeoutMs) => evalTenantJs(s.simId!, expr, timeoutMs),
          });
          s.currentSessionId = stateRef.currentSessionId;
          s.currentSessionTag = stateRef.currentSessionTag;
          s.currentRoute = stateRef.currentRoute;
          s.lastUsedAt = Date.now();
          return out;
        });
        return Response.json(result, {
          status: result.ok ? 200 : 500,
          headers: { "Cache-Control": "no-store" },
        });
      }
      if (p === "/api/sim/batch" && post) {
        const body = await jsonBody<{
          slot?: string;
          id?: string;
          steps?: unknown;
          commands?: unknown;
          skipCapture?: boolean;
          capture?: boolean;
          includeData?: boolean;
          includeErrors?: boolean;
          force?: boolean;
        }>(req);
        const slotId = body.slot || body.id || "ios-17-pro";
        const target = slotStates.get(slotId);
        if (!target) return errRes(`slot '${slotId}' not found`, 404);
        const rawSteps = Array.isArray(body.steps) ? body.steps : body.commands;
        if (!Array.isArray(rawSteps)) {
          return errRes("steps[] or commands[] array is required.");
        }
        const validatedSteps: string[][] = [];
        for (const rawStep of rawSteps) {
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
