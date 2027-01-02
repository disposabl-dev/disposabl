#!/usr/bin/env bun
/** Disposabl Mobile Simulator Service — headless iOS, Android, and Foldable Duo simulator daemon for Disposabl Canvas. */

import { findChromiumBinary, launchCdpBrowser } from "@disposabl/kit/canvas/cdp";
import { navigateViaCanvasBridge } from "@disposabl/kit/canvas/navigation";

type CdpBrowser = Awaited<ReturnType<typeof launchCdpBrowser>>;
type CdpContext = Awaited<ReturnType<CdpBrowser["newContext"]>>;
type CdpPage = Awaited<ReturnType<CdpContext["newPage"]>>;
type CdpSession = Awaited<ReturnType<CdpContext["newCDPSession"]>>;

import { spawn as spawnChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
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

export type LaneId = "ios-lane" | "android-lane";
export const MAX_LIVE_SIMS = 2;

export function laneIdForSlot(slot: Pick<DeviceSlot, "platform">): LaneId {
  return slot.platform === "android" ? "android-lane" : "ios-lane";
}

export function viewportForSlot(
  slot: Partial<Pick<DeviceSlot, "foldable" | "ptW" | "ptH">>,
  posture?: Posture,
): { width: number; height: number } {
  if (slot.foldable) {
    if (!posture || posture === "closed") return { width: 466, height: 678 };
    if (posture === "laptop") return { width: 669, height: 951 };
    return { width: 951, height: 669 };
  }
  return { width: slot.ptW ?? 402, height: slot.ptH ?? 874 };
}

export function resolveLocalDevPort(target: string | null): number | null {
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

export function resolveNativeHostLocalDevPort(target: string | null): number | null {
  if (!target) return null;
  if (/^\d+$/.test(target)) return resolveLocalDevPort(target);
  const port = resolveLocalDevPort(target);
  if (port === null) return null;
  try {
    const u = new URL(target);
    if ((u.pathname && u.pathname !== "/") || u.search || u.hash) return null;
    return port;
  } catch {
    return null;
  }
}

export type BridgeMeta = {
  bridgePort: number;
  activeRuntime: string;
  spki?: string;
  fetchProxyPort?: number;
};

export function buildTargetUrl(
  meta: BridgeMeta,
  slot: DeviceSlot,
  posture: Posture | undefined,
  target: string | null,
  resolution: "low" | "medium" | "high" = "medium",
): string {
  const baseOrigin = `http://${Buffer.from(meta.activeRuntime).toString("hex")}.runtime.localhost:${meta.bridgePort}`;
  const bundlePlatform = slot.platform === "android" ? "android" : "ios";
  const qs = new URLSearchParams({
    device: slot.device,
    renderResolution: resolution,
    orientation: posture && posture !== "closed" && posture !== "laptop" ? "landscape" : "portrait",
    landscapeSide: "left",
    frameless: "1",
    showFrame: "0",
    showMenuBar: "0",
    showRail: "0",
    transparentStage: "1",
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

export type CanvasDomNode = {
  tag: string;
  selector: string;
  label: string | null;
  source: string | null;
  rect: { x: number; y: number; w: number; h: number };
};

export type PeachStateResult = {
  png: Buffer;
  tree: unknown[];
  route: unknown;
  recentErrors: unknown[];
  keyboard: unknown;
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function isPngBuffer(buf: Buffer | null | undefined, minBytes = 1000): buf is Buffer {
  return Boolean(
    buf &&
      buf.byteLength >= minBytes &&
      buf.subarray(0, 8).equals(PNG_MAGIC),
  );
}

export function readPngDimensions(buf: Buffer | null | undefined): { width: number; height: number } | null {
  if (!isPngBuffer(buf, 24)) return null;
  if (buf.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!(width > 0 && height > 0)) return null;
  return { width, height };
}

export function isFrameAspectRatioMatch(
  png: Buffer,
  slot: Pick<DeviceSlot, "ptW" | "ptH">,
  tolerancePt = 6,
): boolean {
  const dims = readPngDimensions(png);
  if (!dims) return true;
  if (!(slot.ptW > 0 && slot.ptH > 0)) return true;
  const expectedHeight = (dims.height * slot.ptW) / dims.width;
  return Math.abs(expectedHeight - slot.ptH) <= tolerancePt;
}

function scanBalancedJsonAt(raw: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
}

function extractJsonCandidate(
  rawStdout: string,
  isPreferred: (obj: Record<string, unknown>) => boolean,
  isFallback?: (obj: Record<string, unknown>) => boolean,
): Record<string, unknown> | null {
  if (typeof rawStdout !== "string") return null;
  const trimmed = rawStdout.trim();
  if (!trimmed) return null;

  // Fast path: clean JSON output avoids character-by-character scanning over multi-MB base64 payloads.
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const direct = JSON.parse(trimmed) as unknown;
      if (direct && typeof direct === "object" && !Array.isArray(direct)) {
        return direct as Record<string, unknown>;
      }
    } catch {
      // Fall through to noisy-log extraction.
    }
  }

  let fallback: Record<string, unknown> | null = null;
  const tryStart = (start: number): Record<string, unknown> | null => {
    const slice = rawStdout.slice(start).trim();
    if (slice.startsWith("{") && slice.endsWith("}")) {
      try {
        const direct = JSON.parse(slice) as unknown;
        if (direct && typeof direct === "object" && !Array.isArray(direct)) {
          const obj = direct as Record<string, unknown>;
          if (isPreferred(obj)) return obj;
          if (!fallback && (!isFallback || isFallback(obj))) fallback = obj;
          return null;
        }
      } catch {
        // Trailing CLI lines present; fall through to balanced scan from `start`.
      }
    }
    const snippet = scanBalancedJsonAt(rawStdout, start);
    if (!snippet) return null;
    try {
      const parsed = JSON.parse(snippet) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (isPreferred(obj)) return obj;
        if (!fallback && (!isFallback || isFallback(obj))) fallback = obj;
      }
    } catch {}
    return null;
  };

  // Pass 1: try line-start `{` positions first so an unbalanced `{` in leading CLI log noise
  // cannot corrupt valid JSON on a subsequent line.
  const triedStarts = new Set<number>();
  for (let i = 0; i < rawStdout.length; i++) {
    if (rawStdout[i] === "{" && (i === 0 || rawStdout[i - 1] === "\n" || rawStdout[i - 1] === "\r")) {
      triedStarts.add(i);
      const hit = tryStart(i);
      if (hit) return hit;
    }
  }

  // Pass 2: handle inline `{` (e.g. `prefix: {...}`) if no line-start object matched.
  let idx = rawStdout.indexOf("{");
  while (idx >= 0) {
    if (!triedStarts.has(idx)) {
      const hit = tryStart(idx);
      if (hit) return hit;
    }
    idx = rawStdout.indexOf("{", idx + 1);
  }
  return fallback;
}

export function parsePeachStateJson(rawStdout: string): PeachStateResult | null {
  const chosen = extractJsonCandidate(
    rawStdout,
    (obj) =>
      typeof obj.screenshot === "string" ||
      typeof obj.screenshotBase64 === "string" ||
      typeof obj.pngBase64 === "string",
    (obj) => "tree" in obj || "capturedAt" in obj || "recentErrors" in obj,
  );
  if (!chosen) return null;
  const rawShot =
    typeof chosen.screenshot === "string"
      ? chosen.screenshot
      : typeof chosen.screenshotBase64 === "string"
        ? chosen.screenshotBase64
        : typeof chosen.pngBase64 === "string"
          ? chosen.pngBase64
          : "";
  if (!rawShot) return null;
  const b64 = rawShot.replace(/^data:image\/png;base64,/i, "").trim();
  if (!b64) return null;
  const png = Buffer.from(b64, "base64");
  if (!isPngBuffer(png, 1000)) return null;
  const tree = Array.isArray(chosen.tree)
    ? chosen.tree
    : chosen.tree && typeof chosen.tree === "object"
      ? [chosen.tree]
      : [];
  const recentErrors = Array.isArray(chosen.recentErrors) ? chosen.recentErrors : [];
  return {
    png,
    tree,
    route: chosen.route ?? null,
    recentErrors,
    keyboard: chosen.keyboard && typeof chosen.keyboard === "object" ? chosen.keyboard : null,
  };
}

export function formatPeachStateErrors(recentErrors: unknown[]): string {
  if (!Array.isArray(recentErrors) || recentErrors.length === 0) return "no errors captured";
  const blocks: string[] = [];
  for (const item of recentErrors) {
    if (typeof item === "string") {
      const s = item.trim();
      if (s) blocks.push(s);
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const msg =
        typeof obj.message === "string"
          ? obj.message.trim()
          : typeof obj.error === "string"
            ? obj.error.trim()
            : typeof obj.text === "string"
              ? obj.text.trim()
              : JSON.stringify(obj);
      const stack = typeof obj.stack === "string" ? obj.stack.trim() : "";
      const combined = stack && !msg.includes(stack) ? `${msg}\n${stack}` : msg;
      if (combined) blocks.push(combined);
    }
  }
  if (blocks.length === 0) return "no errors captured";
  return filterBenignRuntimeErrors(`${blocks.length} error(s):\n\n${blocks.join("\n\n")}`);
}

const GENERIC_CONTAINER_TAGS = new Set(["view", "scroll", "scrollview", "container", "group"]);

export function peachTreeToCanvasNodes(
  tree: unknown,
  opts?: { width?: number; height?: number; maxNodes?: number },
): CanvasDomNode[] {
  const roots = Array.isArray(tree) ? tree : tree && typeof tree === "object" ? [tree] : [];
  if (roots.length === 0) return [];
  const vpW = typeof opts?.width === "number" && opts.width > 0 ? opts.width : 0;
  const vpH = typeof opts?.height === "number" && opts.height > 0 ? opts.height : 0;
  const maxNodes = Math.max(1, Math.min(400, Math.trunc(opts?.maxNodes ?? 400)));
  const out: CanvasDomNode[] = [];
  const seen = new Set<string>();
  const stack: Array<{ node: unknown; depth: number }> = [];
  for (let i = roots.length - 1; i >= 0; i--) {
    stack.push({ node: roots[i], depth: 0 });
  }
  const cleanStr = (v: unknown) =>
    typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";

  while (stack.length > 0 && out.length < maxNodes) {
    const item = stack.pop()!;
    if (item.depth > 64 || !item.node || typeof item.node !== "object") continue;
    const node = item.node as Record<string, unknown>;
    if (node.visible === false || node.hidden === true || node.opacity === 0) continue;
    const testID = cleanStr(node.testID ?? node.testId);
    if (testID.startsWith("sootsim-system-")) continue;

    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], depth: item.depth + 1 });
      }
    }

    const rawGeom = (node.geometry ?? node.bounds ?? node.frame ?? node.rect) as
      | Record<string, unknown>
      | undefined;
    if (!rawGeom || typeof rawGeom !== "object") continue;
    const rawX = Number(rawGeom.x);
    const rawY = Number(rawGeom.y);
    const rawW = Number(rawGeom.width ?? rawGeom.w);
    const rawH = Number(rawGeom.height ?? rawGeom.h);
    if (
      !Number.isFinite(rawX) ||
      !Number.isFinite(rawY) ||
      !Number.isFinite(rawW) ||
      !Number.isFinite(rawH) ||
      rawW <= 0 ||
      rawH <= 0
    ) {
      continue;
    }

    let x0 = rawX;
    let y0 = rawY;
    let x1 = rawX + rawW;
    let y1 = rawY + rawH;
    if (vpW > 0) {
      if (x1 <= 0 || x0 >= vpW) continue;
      x0 = Math.max(0, Math.min(vpW, x0));
      x1 = Math.max(0, Math.min(vpW, x1));
    }
    if (vpH > 0) {
      if (y1 <= 0 || y0 >= vpH) continue;
      y0 = Math.max(0, Math.min(vpH, y0));
      y1 = Math.max(0, Math.min(vpH, y1));
    }
    const x = Math.round(x0);
    const y = Math.round(y0);
    const w = Math.round(x1 - x0);
    const h = Math.round(y1 - y0);
    if (w < 6 || h < 6) continue;

    const role = cleanStr(node.role).toLowerCase();
    const rawType = cleanStr(node.type).toLowerCase();
    const tag = role || rawType || "view";
    const labelText = (
      cleanStr(node.label) ||
      cleanStr(node.accessibilityLabel) ||
      cleanStr(node.text) ||
      cleanStr(node.placeholder) ||
      cleanStr(node.value) ||
      testID
    ).slice(0, 80);
    const isInteractive = Boolean(node.pressable || node.interactive || node.clickable);
    if (
      GENERIC_CONTAINER_TAGS.has(tag) &&
      !testID &&
      !labelText &&
      !role &&
      !isInteractive
    ) {
      continue;
    }
    const key = `${x}:${y}:${w}:${h}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const selector = testID
      ? `[data-testid="${testID}"]`
      : role
        ? `${tag}[role="${role}"]`
        : typeof node.nodeId === "number"
          ? `${tag}[data-node-id="${node.nodeId}"]`
          : tag;
    out.push({
      tag,
      selector,
      label: labelText || null,
      source: null,
      rect: { x, y, w, h },
    });
  }
  return out;
}

export function formatCaptureFileEntry(opts: {
  slot: DeviceSlot;
  posture?: Posture | null;
  outPath: string;
  bytes: Buffer;
  includeData?: boolean;
  nodes?: CanvasDomNode[];
  errors?: string;
}) {
  const vp = viewportForSlot(opts.slot, opts.posture ?? opts.slot.posture);
  return {
    id: opts.slot.id,
    name: opts.slot.name,
    path: opts.outPath,
    bytes: opts.bytes.byteLength,
    ptW: vp.width,
    ptH: vp.height,
    ...(opts.includeData ? { dataBase64: opts.bytes.toString("base64") } : {}),
    ...(opts.nodes ? { nodes: opts.nodes } : {}),
    ...(opts.errors !== undefined ? { errors: opts.errors } : {}),
  };
}

export type CapturedSlotBundle = {
  png: Buffer;
  nodes: CanvasDomNode[];
  errors?: string;
  route?: unknown;
  source: "peach-state" | "peach-screenshot" | "cdp";
};

export async function captureSlotWithPeachState(opts: {
  slot: Pick<DeviceSlot, "ptW" | "ptH">;
  simId: string | null;
  includeErrors?: boolean;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  runPeachState?: () => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  captureNoShellScreenshot?: () => Promise<Buffer | null>;
  captureCdpFallback?: () => Promise<Buffer | null>;
  getErrors?: () => Promise<string>;
}): Promise<CapturedSlotBundle | null> {
  const doSleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  const retryDelayMs = opts.retryDelayMs ?? 350;
  let bestTinyValid: CapturedSlotBundle | null = null;
  const rememberTinyValid = (candidate: CapturedSlotBundle) => {
    if (!bestTinyValid || candidate.png.byteLength > bestTinyValid.png.byteLength) {
      bestTinyValid = candidate;
    }
  };
  const isHealthyFrame = (png: Buffer) =>
    !isSuspiciouslyTinyFrame(png.byteLength, opts.slot) &&
    isFrameAspectRatioMatch(png, opts.slot);

  if (opts.simId && opts.runPeachState) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const stateRes = await opts.runPeachState();
        if (stateRes.ok) {
          const parsed = parsePeachStateJson(stateRes.stdout);
          if (parsed) {
            const aspectOk = isFrameAspectRatioMatch(parsed.png, opts.slot);
            const bundle: CapturedSlotBundle = {
              png: parsed.png,
              nodes: peachTreeToCanvasNodes(parsed.tree, {
                width: opts.slot.ptW,
                height: opts.slot.ptH,
              }),
              errors: formatPeachStateErrors(parsed.recentErrors),
              route: parsed.route,
              source: "peach-state",
            };
            if (aspectOk && !isSuspiciouslyTinyFrame(parsed.png.byteLength, opts.slot)) {
              return bundle;
            }
            if (aspectOk) rememberTinyValid(bundle);
            if (attempt === 0) {
              await doSleep(retryDelayMs);
              continue;
            }
          }
        }
      } catch {
        // Fall through to screenshot --no-shell fallback.
      }
      break;
    }
  }

  if (opts.simId && opts.captureNoShellScreenshot) {
    try {
      const shot = await opts.captureNoShellScreenshot();
      if (isPngBuffer(shot, 1000)) {
        const aspectOk = isFrameAspectRatioMatch(shot, opts.slot);
        if (aspectOk && !isSuspiciouslyTinyFrame(shot.byteLength, opts.slot)) {
          const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
          return {
            png: shot,
            nodes: [],
            ...(errors !== undefined ? { errors } : {}),
            source: "peach-screenshot",
          };
        }
        if (aspectOk) {
          const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
          rememberTinyValid({
            png: shot,
            nodes: [],
            ...(errors !== undefined ? { errors } : {}),
            source: "peach-screenshot",
          });
        }
      }
    } catch {
      // Fall through to CDP fallback.
    }
  }

  if (opts.captureCdpFallback) {
    try {
      const cdpShot = await opts.captureCdpFallback();
      if (cdpShot && cdpShot.byteLength >= 1000 && isHealthyFrame(cdpShot)) {
        const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
        return {
          png: cdpShot,
          nodes: [],
          ...(errors !== undefined ? { errors } : {}),
          source: "cdp",
        };
      }
      if (cdpShot && cdpShot.byteLength >= 1000 && isFrameAspectRatioMatch(cdpShot, opts.slot)) {
        const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
        rememberTinyValid({
          png: cdpShot,
          nodes: [],
          ...(errors !== undefined ? { errors } : {}),
          source: "cdp",
        });
      }
    } catch {
      // Fall through to best valid-aspect tiny frame if any.
    }
  }

  return bestTinyValid;
}

export type LaneActivationPlan = {
  mode: "noop" | "in-place" | "cold-boot";
  needsDeviceSet: boolean;
  needsPostureSet: boolean;
  needsSessionReset: boolean;
  needsRouteReset: boolean;
  wantDevice: string;
  wantPosture?: Posture;
  wantViewport: { width: number; height: number };
};

export function planLaneActivation(opts: {
  lane: {
    live: boolean;
    simId: string | null;
    activeSlotId: string | null;
    activeDevice: string | null;
    activePosture: Posture | null;
    appTarget: string | null;
  };
  slot: DeviceSlot;
  wantPosture?: Posture;
  target: string | null;
  forceReload?: boolean;
  explicitLoad?: boolean;
}): LaneActivationPlan {
  const { lane, slot, target, forceReload, explicitLoad } = opts;
  const wantPosture = slot.foldable ? (opts.wantPosture ?? slot.posture ?? "closed") : undefined;
  const wantViewport = viewportForSlot(slot, wantPosture);
  if (!lane.live || !lane.simId || forceReload || lane.appTarget !== target) {
    return {
      mode: "cold-boot",
      needsDeviceSet: false,
      needsPostureSet: Boolean(slot.foldable && wantPosture && wantPosture !== "closed"),
      needsSessionReset: false,
      needsRouteReset: false,
      wantDevice: slot.device,
      wantPosture,
      wantViewport,
    };
  }
  const needsDeviceSet = lane.activeDevice !== slot.device;
  const postureAfterDevice: Posture | null = needsDeviceSet
    ? slot.foldable
      ? "closed"
      : null
    : lane.activePosture;
  const needsPostureSet = Boolean(slot.foldable && wantPosture && postureAfterDevice !== wantPosture);
  // Explicit `POST /api/load` on the same active slot + same target must reload the `hot=false`
  // bundle (e.g. after source edits or `verify-proof.ts` "after" captures) instead of no-oping.
  if (explicitLoad && !needsDeviceSet && !needsPostureSet && lane.activeSlotId === slot.id) {
    return {
      mode: "cold-boot",
      needsDeviceSet: false,
      needsPostureSet: Boolean(slot.foldable && wantPosture && wantPosture !== "closed"),
      needsSessionReset: false,
      needsRouteReset: false,
      wantDevice: slot.device,
      wantPosture,
      wantViewport,
    };
  }
  const mode =
    !needsDeviceSet && !needsPostureSet && lane.activeSlotId === slot.id ? "noop" : "in-place";
  // Explicit cross-slot `POST /api/load` on a shared lane must clear any prior signed-in auth
  // session (including storage persisted across `device set`) and reset route back to `/`.
  const crossSlotExplicitLoad = Boolean(explicitLoad && target && mode === "in-place");
  return {
    mode,
    needsDeviceSet,
    needsPostureSet,
    needsSessionReset: crossSlotExplicitLoad,
    needsRouteReset: crossSlotExplicitLoad,
    wantDevice: slot.device,
    wantPosture,
    wantViewport,
  };
}

export async function resetSharedLaneOnExplicitLoad(opts: {
  priorSessionId: CanvasSessionId | null;
  deviceReloaded: boolean;
  needsSessionReset: boolean;
  needsRouteReset: boolean;
  clearSession: () => Promise<{ ok: boolean; supported: boolean; applied?: boolean }>;
  navigateHome: () => Promise<{ ok: boolean; skipped?: boolean }>;
}): Promise<
  | { ok: true; sessionCleared: boolean; routeReset: boolean; sessionId: CanvasSessionId | null }
  | { ok: false; fallbackToColdBoot: true; reason: string }
> {
  let sessionCleared = false;
  let sessionId: CanvasSessionId | null = opts.priorSessionId;
  if (opts.needsSessionReset && opts.priorSessionId !== "signed-out") {
    const res = await opts.clearSession().catch(() => ({ ok: false, supported: false }));
    if (!res.ok) {
      return { ok: false, fallbackToColdBoot: true, reason: "session-clear-failed" };
    }
    if (!res.supported && opts.priorSessionId === "signed-in") {
      return { ok: false, fallbackToColdBoot: true, reason: "session-clear-unsupported" };
    }
    if (res.supported) {
      sessionCleared = true;
      sessionId = "signed-out";
    }
  }

  let routeReset = false;
  if (opts.needsRouteReset && (!opts.deviceReloaded || sessionCleared)) {
    const nav = await opts.navigateHome().catch(() => ({ ok: false }));
    if (!nav.ok) {
      return { ok: false, fallbackToColdBoot: true, reason: "route-reset-failed" };
    }
    routeReset = true;
  }

  return { ok: true, sessionCleared, routeReset, sessionId };
}

export async function executeInPlaceLaneSwitch(opts: {
  plan: LaneActivationPlan;
  simId: string;
  slot: DeviceSlot;
  hasTarget: boolean;
  runSim: (
    simId: string,
    args: string[],
    timeoutMs?: number,
  ) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  setViewportSize?: (vp: { width: number; height: number }) => Promise<void>;
  refreshSimId?: () => Promise<string | null>;
  waitTenantMount?: (simId: string, timeoutMs: number) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<
  | {
      ok: true;
      simId: string;
      deviceReloaded: boolean;
      activeDevice: string;
      activePosture: Posture | null;
    }
  | { ok: false; reason: string }
> {
  const { plan, slot, runSim } = opts;
  const doSleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  let simId = opts.simId;
  let deviceReloaded = false;

  if (plan.needsDeviceSet) {
    const initialVp = plan.needsPostureSet ? viewportForSlot(slot, "closed") : plan.wantViewport;
    await opts.setViewportSize?.(initialVp).catch(() => {});
    const setRes = await runSim(simId, ["device", "set", plan.wantDevice], 15_000);
    if (!setRes.ok) return { ok: false, reason: "device-set-failed" };
    const waitArgs = opts.hasTarget
      ? ["wait", "ready", "--max-ms", "10000"]
      : ["do", "wait", "5"];
    let readyRes = await runSim(simId, waitArgs, 13_000);
    const nextId = opts.refreshSimId ? await opts.refreshSimId().catch(() => null) : null;
    if (nextId && nextId !== simId) {
      simId = nextId;
      if (!readyRes.ok) {
        readyRes = await runSim(simId, waitArgs, 13_000);
      }
    }
    if (!readyRes.ok) return { ok: false, reason: "wait-ready-failed" };
    if (opts.hasTarget && opts.waitTenantMount) {
      await opts.waitTenantMount(simId, 3_000).catch(() => false);
    }
    deviceReloaded = true;
  }

  if (plan.needsPostureSet && plan.wantPosture) {
    await opts.setViewportSize?.(plan.wantViewport).catch(() => {});
    const postureRes = await runSim(simId, ["device", "posture", plan.wantPosture], 8_000);
    if (!postureRes.ok) return { ok: false, reason: "posture-set-failed" };
    await doSleep(220);
  } else if (!plan.needsDeviceSet) {
    await opts.setViewportSize?.(plan.wantViewport).catch(() => {});
  }

  return {
    ok: true,
    simId,
    deviceReloaded,
    activeDevice: plan.wantDevice,
    activePosture: slot.foldable ? (plan.wantPosture ?? "closed") : null,
  };
}

export type LinuxNativeHostInfo = {
  available: boolean;
  binaryPath: string | null;
  version: string | null;
};

export function detectLinuxNativeHost(opts: {
  platform?: NodeJS.Platform;
  arch?: string;
  peachHome?: string;
  env?: NodeJS.ProcessEnv;
} = {}): LinuxNativeHostInfo {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  if (platform !== "linux" || (arch !== "x64" && arch !== "x86_64")) {
    return { available: false, binaryPath: null, version: null };
  }
  if (env.DISPOSABL_PEACH_NATIVE_HOST === "0" || env.DISPOSABL_PEACH_NATIVE_HOST === "false") {
    return { available: false, binaryPath: null, version: null };
  }
  const peachHome = opts.peachHome ?? env.PEACH_HOME ?? path.join(os.homedir(), ".peach");
  const isExecFile = (p: string): boolean => {
    try {
      const st = statSync(p);
      return st.isFile() && (st.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  };
  const pinned = env.PEACH_DESKTOP_VERSION?.trim();
  if (pinned) {
    for (const rootSub of ["desktop", "host"]) {
      const candidate = path.join(peachHome, rootSub, "versions", pinned, "bin", "peach-host");
      if (isExecFile(candidate)) {
        return { available: true, binaryPath: candidate, version: pinned };
      }
    }
  }
  for (const rootSub of ["desktop", "host"]) {
    const versionsDir = path.join(peachHome, rootSub, "versions");
    if (existsSync(versionsDir)) {
      try {
        const dirs = readdirSync(versionsDir)
          .filter((d) => !d.startsWith("."))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const ver of dirs) {
          const direct = path.join(versionsDir, ver, "bin", "peach-host");
          if (isExecFile(direct)) {
            return { available: true, binaryPath: direct, version: ver };
          }
          const verPath = path.join(versionsDir, ver);
          try {
            for (const child of readdirSync(verPath)) {
              const nested = path.join(verPath, child, "bin", "peach-host");
              if (isExecFile(nested)) {
                return { available: true, binaryPath: nested, version: ver };
              }
            }
          } catch {}
        }
      } catch {}
    }
    for (const rel of [
      path.join(peachHome, rootSub, "current", "bin", "peach-host"),
      path.join(peachHome, rootSub, "bin", "peach-host"),
    ]) {
      if (isExecFile(rel)) {
        return { available: true, binaryPath: rel, version: null };
      }
    }
  }
  return { available: false, binaryPath: null, version: null };
}

// One dev serves distinct bundles for `&platform=android`; `peach open <port>` only defaults to iOS,
// so Android stays strictly on direct CDP `buildTargetUrl` (`&platform=android`).
export function buildNativeHostOpenArgs(opts: {
  slot: DeviceSlot;
  posture?: Posture;
  localPort: number;
  bridgePort: number;
  cdpPort: number;
  resolution: "low" | "medium" | "high";
}): string[] | null {
  if (opts.slot.platform === "android") return null;
  const vp = viewportForSlot(opts.slot, opts.posture);
  const args = [
    "open",
    String(opts.localPort),
    "--new",
    "--ephemeral",
    "--driver",
    "playwright",
    "--headless",
    "--no-describe",
    "--no-hmr",
    "--no-stream",
    "--cdp-port",
    String(opts.cdpPort),
    "--port",
    String(opts.bridgePort),
    "--device",
    opts.slot.device,
    "--render-resolution",
    opts.resolution,
    "--viewport",
    `${vp.width}x${vp.height}`,
  ];
  if (opts.slot.foldable && opts.posture) {
    args.push("--posture", opts.posture);
    if (opts.posture !== "closed" && opts.posture !== "laptop") {
      args.push("--orientation", "landscape");
    }
  }
  return args;
}

export function shouldUseLinuxNativeHost(opts: {
  nativeHostInfo: LinuxNativeHostInfo;
  slot: Pick<DeviceSlot, "platform">;
  localPort: number | null;
  disabledReason?: string | null;
  env?: NodeJS.ProcessEnv;
}): boolean {
  if (!opts.nativeHostInfo.available) return false;
  if (opts.disabledReason) return false;
  if (opts.slot.platform === "android") return false;
  if (opts.localPort === null) return false;
  const env = opts.env ?? process.env;
  // `disposabl-canvas.service` runs as unauthenticated `$SB_USER` (no PEACH_API_KEY) and serves
  // frameless 1:1 `/api/stream`. Only attempt `peach open --headless` when explicitly opted in
  // via DISPOSABL_CANVAS_NATIVE_HOST=1 or when this process itself carries PEACH_API_KEY.
  return env.DISPOSABL_CANVAS_NATIVE_HOST === "1" || Boolean(env.PEACH_API_KEY?.trim());
}

type ManagedChildProcess = {
  pid?: number;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
  kill?: (sig?: NodeJS.Signals | number) => unknown;
};

function killManagedChild(proc: ManagedChildProcess | undefined, sig: NodeJS.Signals = "SIGTERM") {
  if (!proc || proc.exitCode !== null || proc.signalCode) return;
  if (process.platform !== "win32" && typeof proc.pid === "number" && proc.pid > 0) {
    try {
      process.kill(-proc.pid, sig);
    } catch {}
  }
  try {
    proc.kill?.(sig);
  } catch {}
}

export function attachChildExitCleanup(proc: ManagedChildProcess): () => void {
  let detached = false;
  const syncExitHandler = () => {
    killManagedChild(proc, "SIGKILL");
  };
  const detach = () => {
    if (detached) return;
    detached = true;
    process.off("exit", syncExitHandler);
  };
  process.once("exit", syncExitHandler);
  return detach;
}

function pickFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error("Failed to allocate free loopback port"));
      });
    });
  });
}

type LaneScreencastSession = {
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  on: (event: string, fn: (params: Record<string, unknown>) => void) => void;
  detach: () => Promise<void>;
};

type LanePageLike = {
  title: () => Promise<string>;
  evaluate: (expr: string) => Promise<unknown>;
  setViewportSize: (vp: { width: number; height: number }) => Promise<void>;
  screenshot: (opts: {
    type: "png" | "jpeg";
    quality?: number;
    clip?: DisplayClip;
  }) => Promise<Buffer>;
  bringToFront: () => Promise<void>;
  newScreencastSession: () => Promise<LaneScreencastSession>;
};

function wrapCdpPage(context: CdpContext, page: CdpPage): LanePageLike {
  return {
    title: () => page.title(),
    evaluate: (expr) => page.evaluate(expr),
    setViewportSize: (vp) => page.setViewportSize(vp),
    screenshot: (opts) => page.screenshot(opts),
    bringToFront: () => page.bringToFront(),
    newScreencastSession: async () => {
      const session: CdpSession = await context.newCDPSession(page);
      return {
        send: (method, params) => session.send(method, params),
        on: (event, fn) => session.on(event, fn),
        detach: () => session.detach(),
      };
    },
  };
}

type RemoteCdpHandle = {
  page: LanePageLike;
  isConnected: () => boolean;
  onDisconnected: (fn: () => void) => void;
  close: (opts?: { closeBrowser?: boolean }) => Promise<void>;
};

export async function closeRemoteCdpBrowser(
  cdpPort: number,
  timeoutMs = 1_000,
): Promise<boolean> {
  let browserWsUrl: string | null = null;
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
      signal: AbortSignal.timeout(Math.min(timeoutMs, 800)),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { webSocketDebuggerUrl?: string };
    if (
      typeof data?.webSocketDebuggerUrl === "string" &&
      data.webSocketDebuggerUrl.startsWith("ws")
    ) {
      browserWsUrl = data.webSocketDebuggerUrl;
    }
  } catch {
    return false;
  }
  if (!browserWsUrl) return false;

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let sent = false;
    const finish = (ok: boolean, sock?: WebSocket) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock?.close();
      } catch {}
      resolve(ok);
    };
    const sock = new WebSocket(browserWsUrl!);
    const timer = setTimeout(() => finish(false, sock), timeoutMs);
    sock.addEventListener(
      "open",
      () => {
        try {
          sock.send(JSON.stringify({ id: 1, method: "Browser.close", params: {} }));
          sent = true;
        } catch {
          finish(false, sock);
        }
      },
      { once: true },
    );
    sock.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { id?: number; error?: unknown };
        if (msg.id === 1) {
          finish(!msg.error, sock);
        }
      } catch {}
    });
    sock.addEventListener("close", () => finish(sent), { once: true });
    sock.addEventListener("error", () => finish(false, sock), { once: true });
  });
}

async function connectRemoteCdpPage(
  cdpPort: number,
  deviceScaleFactor: number,
  timeoutMs = 8_000,
  shouldAbort?: () => boolean,
): Promise<RemoteCdpHandle | null> {
  const deadline = Date.now() + timeoutMs;
  let targetWsUrl: string | null = null;
  while (Date.now() < deadline) {
    if (shouldAbort?.()) return null;
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
        signal: AbortSignal.timeout(1_500),
      });
      if (res.ok) {
        const list = (await res.json()) as Array<{
          type?: string;
          url?: string;
          webSocketDebuggerUrl?: string;
        }>;
        const hit =
          list.find((t) => t.type === "page" && t.webSocketDebuggerUrl && /runtime\.localhost/i.test(t.url ?? "")) ??
          list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (hit?.webSocketDebuggerUrl) {
          targetWsUrl = hit.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {}
    await Bun.sleep(150);
  }
  if (!targetWsUrl || shouldAbort?.()) return null;

  const ws = await new Promise<WebSocket | null>((resolve) => {
    let settled = false;
    const sock = new WebSocket(targetWsUrl!);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        sock.close();
      } catch {}
      resolve(null);
    }, Math.max(1000, deadline - Date.now()));
    sock.addEventListener(
      "open",
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(sock);
      },
      { once: true },
    );
    sock.addEventListener(
      "error",
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
      { once: true },
    );
  });
  if (!ws) return null;

  let nextId = 0;
  let connected = true;
  const pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  const eventListeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  const disconnectHandlers = new Set<() => void>();

  const onClose = () => {
    if (!connected) return;
    connected = false;
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Remote CDP WebSocket closed"));
      pending.delete(id);
    }
    for (const fn of [...disconnectHandlers]) {
      try {
        fn();
      } catch {}
    }
  };
  ws.addEventListener("close", onClose);
  ws.addEventListener("error", onClose);
  ws.addEventListener("message", (ev) => {
    let msg: Record<string, unknown>;
    try {
      const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(JSON.stringify(msg.error)));
      } else {
        entry.resolve((msg.result as Record<string, unknown>) ?? {});
      }
      return;
    }
    if (typeof msg.method === "string") {
      const set = eventListeners.get(msg.method);
      if (set) {
        const params = (msg.params as Record<string, unknown>) ?? {};
        for (const fn of [...set]) {
          try {
            fn(params);
          } catch {}
        }
      }
    }
  });

  const send = (
    method: string,
    params: Record<string, unknown> = {},
    callTimeoutMs = 15_000,
  ): Promise<Record<string, unknown>> => {
    if (!connected || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Remote CDP not connected (${method})`));
    }
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`Remote CDP ${method} timed out`));
      }, callTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  await send("Page.enable", {}, 5_000).catch(() => {});
  await send("Runtime.enable", {}, 5_000).catch(() => {});

  const page: LanePageLike = {
    async title() {
      const res = await send("Runtime.evaluate", {
        expression: "document.title",
        returnByValue: true,
      });
      const val = (res.result as { value?: unknown } | undefined)?.value;
      return typeof val === "string" ? val : "";
    },
    async evaluate(expr: string) {
      const res = await send("Runtime.evaluate", {
        expression: expr,
        returnByValue: true,
        awaitPromise: true,
      });
      if (res.exceptionDetails) {
        throw new Error("Remote CDP Runtime.evaluate threw");
      }
      return (res.result as { value?: unknown } | undefined)?.value;
    },
    async setViewportSize(vp: { width: number; height: number }) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor,
        mobile: false,
      });
    },
    async screenshot(opts) {
      const res = await send("Page.captureScreenshot", {
        format: opts.type,
        ...(opts.type === "jpeg" && opts.quality !== undefined ? { quality: opts.quality } : {}),
        ...(opts.clip ? { clip: { ...opts.clip, scale: 1 } } : {}),
      });
      const data = typeof res.data === "string" ? res.data : "";
      return Buffer.from(data, "base64");
    },
    async bringToFront() {
      await send("Page.bringToFront", {}, 3_000).catch(() => {});
    },
    async newScreencastSession() {
      const localHandlers: Array<{ event: string; fn: (params: Record<string, unknown>) => void }> = [];
      return {
        send: (method, params) => send(method, params ?? {}),
        on: (event, fn) => {
          let set = eventListeners.get(event);
          if (!set) {
            set = new Set();
            eventListeners.set(event, set);
          }
          set.add(fn);
          localHandlers.push({ event, fn });
        },
        detach: async () => {
          for (const { event, fn } of localHandlers) {
            eventListeners.get(event)?.delete(fn);
          }
          localHandlers.length = 0;
        },
      };
    },
  };

  return {
    page,
    isConnected: () => connected && ws.readyState === WebSocket.OPEN,
    onDisconnected: (fn) => {
      disconnectHandlers.add(fn);
    },
    close: async (closeOpts) => {
      disconnectHandlers.clear();
      try {
        if (connected && ws.readyState === WebSocket.OPEN) {
          await send("Page.stopScreencast", {}, 600).catch(() => {});
        }
        let browserClosed = false;
        if (closeOpts?.closeBrowser !== false) {
          browserClosed = await closeRemoteCdpBrowser(cdpPort, 1_000).catch(() => false);
        }
        if (connected && ws.readyState === WebSocket.OPEN) {
          if (closeOpts?.closeBrowser !== false && !browserClosed) {
            await send("Page.close", {}, 600).catch(() => {});
          }
          ws.close();
        }
      } catch {}
      onClose();
    },
  };
}

export type DisplayClip = { x: number; y: number; width: number; height: number };

const DISPLAY_HOST_CLIP_EXPR = `(() => {
  const host = document.querySelector('#peach-display-host [data-sootsim-canvas-host="true"], [data-sootsim-canvas-host="true"]');
  if (!host) return null;
  const { x, y, width, height, right, bottom } = host.getBoundingClientRect();
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    right > innerWidth + 1 ||
    bottom > innerHeight + 1
  ) {
    return { x: 0, y: 0, width: 0, height: 0, canvasReady: false };
  }
  const clampedW = Math.min(width, innerWidth - x);
  const clampedH = Math.min(height, innerHeight - y);
  if (clampedW <= 0 || clampedH <= 0) {
    return { x: 0, y: 0, width: 0, height: 0, canvasReady: false };
  }
  const hostCanvases = host.matches('canvas')
    ? [host]
    : Array.from(host.querySelectorAll('canvas'));
  const candidateCanvases =
    hostCanvases.length > 0
      ? hostCanvases
      : Array.from(document.querySelectorAll('#peach-display-host canvas'));
  let canvasReady = true;
  if (candidateCanvases.length > 0) {
    canvasReady = candidateCanvases.some((canvas) => {
      const cr = canvas.getBoundingClientRect();
      return (
        Number.isFinite(cr.width) &&
        Number.isFinite(cr.height) &&
        canvas.width > 0 &&
        canvas.height > 0 &&
        cr.width >= clampedW * 0.85 &&
        cr.height >= clampedH * 0.85
      );
    });
  }
  return { x: x + scrollX, y: y + scrollY, width: clampedW, height: clampedH, canvasReady };
})()`;

const WAIT_TWO_RAF_EXPR = `new Promise((resolve) => {
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    resolve(true);
  };
  const timer = setTimeout(finish, 250);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(timer);
        finish();
      });
    });
  } else {
    clearTimeout(timer);
    finish();
  }
})`;

export type DisplayHostProbe =
  | { status: "ready"; clip: DisplayClip }
  | { status: "unready" }
  | { status: "absent" };

export async function probeDisplayHost(
  page: { evaluate: (expr: string) => Promise<unknown> },
  slot: Pick<DeviceSlot, "ptW" | "ptH">,
): Promise<DisplayHostProbe> {
  if (!(slot.ptW > 0 && slot.ptH > 0)) return { status: "absent" };
  let rect: unknown;
  try {
    rect = await page.evaluate(DISPLAY_HOST_CLIP_EXPR);
  } catch {
    return { status: "absent" };
  }
  if (!rect || typeof rect !== "object") return { status: "absent" };
  const { x, y, width, height, canvasReady } = rect as Partial<DisplayClip> & {
    canvasReady?: unknown;
  };
  if (canvasReady === false) return { status: "unready" };
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  ) {
    return { status: "unready" };
  }
  if (Math.abs((height * slot.ptW) / width - slot.ptH) > 4) return { status: "unready" };
  return { status: "ready", clip: { x, y, width, height } };
}

export async function captureDisplayClip(
  page: { evaluate: (expr: string) => Promise<unknown> },
  slot: Pick<DeviceSlot, "ptW" | "ptH">,
): Promise<DisplayClip | null> {
  const probed = await probeDisplayHost(page, slot);
  return probed.status === "ready" ? probed.clip : null;
}

export async function waitForDisplayReady(
  page: { evaluate: (expr: string) => Promise<unknown> },
  slot: Pick<DeviceSlot, "ptW" | "ptH">,
  timeoutMs = 4000,
  opts?: { pollIntervalMs?: number },
): Promise<DisplayClip | null> {
  if (!(slot.ptW > 0 && slot.ptH > 0)) return null;
  const pollIntervalMs = opts?.pollIntervalMs ?? 120;
  const minWidth = slot.ptW * 0.5;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    const clip = await captureDisplayClip(page, slot);
    if (clip && clip.width >= minWidth) {
      try {
        await page.evaluate(WAIT_TWO_RAF_EXPR);
      } catch {
        // Re-verify bounds below; closed pages return null from captureDisplayClip.
      }
      const settled = await captureDisplayClip(page, slot);
      if (settled && settled.width >= minWidth) {
        return settled;
      }
    }
    if (Date.now() >= deadline) return null;
    await Bun.sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
  }
}

export const SUSPICIOUS_TINY_FRAME_BYTES = 5000;
export const LARGE_VIEWPORT_AREA_PX = 200_000;

export function isSuspiciouslyTinyFrame(
  byteLength: number,
  slot: Pick<DeviceSlot, "ptW" | "ptH">,
): boolean {
  return byteLength < SUSPICIOUS_TINY_FRAME_BYTES && slot.ptW * slot.ptH >= LARGE_VIEWPORT_AREA_PX;
}

export async function captureValidatedFrame(opts: {
  slot: Pick<DeviceSlot, "ptW" | "ptH">;
  page?: {
    evaluate: (expr: string) => Promise<unknown>;
    screenshot: (options: { type: "png"; clip?: DisplayClip }) => Promise<Buffer>;
  };
  captureSimScreenshot?: () => Promise<Buffer | null>;
  retryDelayMs?: number;
  displayReadyTimeoutMs?: number;
}): Promise<Buffer | null> {
  const { slot, page } = opts;
  const shotRaw = async (clip: DisplayClip | null): Promise<Buffer | null> => {
    if (!page) return null;
    try {
      const b = await page.screenshot(clip ? { type: "png", clip } : { type: "png" });
      return b.byteLength > 1000 ? b : null;
    } catch {
      return null;
    }
  };

  let bestTiny: Buffer | null = null;
  const rememberTiny = (candidate: Buffer | null) => {
    if (candidate && (!bestTiny || candidate.byteLength > bestTiny.byteLength)) {
      bestTiny = candidate;
    }
  };

  const initialProbe: DisplayHostProbe = page
    ? await probeDisplayHost(page, slot)
    : { status: "absent" };
  let clip: DisplayClip | null = initialProbe.status === "ready" ? initialProbe.clip : null;
  let displayExplicitlyUnready = false;
  if (initialProbe.status === "unready" && page) {
    clip = await waitForDisplayReady(page, slot, opts.displayReadyTimeoutMs ?? 2000);
    if (!clip) {
      displayExplicitlyUnready = true;
    }
  }

  if (clip) {
    const clipped = await shotRaw(clip);
    if (clipped) {
      if (!isSuspiciouslyTinyFrame(clipped.byteLength, slot)) {
        return clipped;
      }
      rememberTiny(clipped);
      await Bun.sleep(opts.retryDelayMs ?? 350);
      const retryClip =
        (await waitForDisplayReady(page!, slot, opts.displayReadyTimeoutMs ?? 2000)) ??
        (await captureDisplayClip(page!, slot)) ??
        clip;
      const retried = await shotRaw(retryClip);
      if (retried) {
        if (!isSuspiciouslyTinyFrame(retried.byteLength, slot)) {
          return retried;
        }
        rememberTiny(retried);
      }
    }
  }

  if (opts.captureSimScreenshot) {
    try {
      const simShot = await opts.captureSimScreenshot();
      if (simShot && simShot.byteLength > 1000) {
        if (displayExplicitlyUnready) {
          if (!isSuspiciouslyTinyFrame(simShot.byteLength, slot)) {
            return simShot;
          }
        } else if (!bestTiny || simShot.byteLength >= bestTiny.byteLength) {
          return simShot;
        }
      }
    } catch {
      // Fall through to best available frame.
    }
  }

  if (displayExplicitlyUnready) {
    return null;
  }

  if (bestTiny) return bestTiny;

  if (!clip) {
    const unclipped = await shotRaw(null);
    if (unclipped) return unclipped;
  }
  return null;
}

export const TENANT_MOUNT_PROBE_EXPR =
  "Boolean(globalThis.__disposablCanvasBridge) || Boolean(globalThis.__oneNative)";

export async function waitForTenantAppMount(
  evalTenantJs: TenantJsEvalFn,
  timeoutMs = 4000,
  opts?: { pollIntervalMs?: number },
): Promise<boolean> {
  const pollIntervalMs = opts?.pollIntervalMs ?? 250;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    const remainingMs = Math.max(250, deadline - Date.now());
    const res = await evalTenantJs(TENANT_MOUNT_PROBE_EXPR, Math.min(2500, remainingMs)).catch(
      () => ({
        ok: false,
        value: false,
      }),
    );
    if (res.ok && Boolean(res.value)) return true;
    if (Date.now() >= deadline) return false;
    await Bun.sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
  }
}

const BENIGN_RESIZE_OBSERVER_ERROR_RE =
  /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\.?/i;
const PEACH_ERROR_HEADER_RE = /^(\d+)\s+error\(s\):\s*(?:\r?\n([\s\S]*))?$/i;

function splitRuntimeErrorBlocks(
  body: string,
  declaredCount?: number,
): { blocks: string[]; hadBlankSeparators: boolean } {
  const trimmed = body.trim();
  if (!trimmed) return { blocks: [], hadBlankSeparators: false };
  const byBlank = trimmed
    .split(/\r?\n[ \t]*\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (byBlank.length > 1 || declaredCount === 1) {
    return { blocks: byBlank, hadBlankSeparators: byBlank.length > 1 };
  }
  const blocks: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (blocks.length > 0 && (/^[ \t]+/.test(line) || /^at\s+/.test(line))) {
      blocks[blocks.length - 1] += `\n${line}`;
    } else {
      blocks.push(line);
    }
  }
  return { blocks, hadBlankSeparators: false };
}

export function filterBenignRuntimeErrors(raw: string): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "no errors captured";
  if (!BENIGN_RESIZE_OBSERVER_ERROR_RE.test(trimmed)) return trimmed;

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const isBenignEntry = (entry: unknown) => {
        if (typeof entry === "string") return BENIGN_RESIZE_OBSERVER_ERROR_RE.test(entry);
        if (entry && typeof entry === "object") {
          const obj = entry as Record<string, unknown>;
          const msg =
            typeof obj.message === "string"
              ? obj.message
              : typeof obj.error === "string"
                ? obj.error
                : typeof obj.text === "string"
                  ? obj.text
                  : JSON.stringify(obj);
          return BENIGN_RESIZE_OBSERVER_ERROR_RE.test(msg);
        }
        return false;
      };
      if (Array.isArray(parsed)) {
        const kept = parsed.filter((entry) => !isBenignEntry(entry));
        return kept.length === 0 ? "no errors captured" : JSON.stringify(kept);
      }
      if (
        parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { errors?: unknown }).errors)
      ) {
        const obj = parsed as { errors: unknown[]; [key: string]: unknown };
        const kept = obj.errors.filter((entry) => !isBenignEntry(entry));
        return kept.length === 0 ? "no errors captured" : JSON.stringify({ ...obj, errors: kept });
      }
    } catch {
      // Fall through to text block filtering.
    }
  }

  const headerMatch = PEACH_ERROR_HEADER_RE.exec(trimmed);
  const declaredCount = headerMatch ? Number(headerMatch[1]) : undefined;
  const body = headerMatch ? (headerMatch[2] ?? "") : trimmed;
  const { blocks, hadBlankSeparators } = splitRuntimeErrorBlocks(body, declaredCount);
  const remaining = blocks.filter((block) => !BENIGN_RESIZE_OBSERVER_ERROR_RE.test(block));
  if (remaining.length === 0) return "no errors captured";
  if (headerMatch) {
    return `${remaining.length} error(s):\n\n${remaining.join("\n\n")}`;
  }
  return remaining.join(hadBlankSeparators ? "\n\n" : "\n");
}

export function buildChromiumLaunchArgs(
  platform: string,
  spki?: string,
): string[] {
  return [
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

const HEADLESS_SHELL_NAME_RE = /^chrome-headless-shell(?:\.exe)?$/i;
const DAEMON_PATH_BROWSER_NAMES = [
  "chrome-headless-shell",
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "brave-browser",
  "microsoft-edge",
];

// Extend kit's shared discovery with Snap Chromium and PATH lookups preserved from the standalone daemon.
export function resolveDaemonChromiumBinary(opts: {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  systemCandidates?: string[] | null;
  snapPaths?: string[];
} = {}): { executablePath: string; isHeadlessShell: boolean; source: string } | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const shared = findChromiumBinary({
    headless: true,
    platform,
    arch: opts.arch ?? process.arch,
    env,
    homeDir: opts.homeDir ?? os.homedir(),
    systemCandidates: opts.systemCandidates ?? null,
  });
  if (shared) return shared;
  const isRegularFile = (p: string) => {
    try {
      return existsSync(p) && statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (platform === "linux") {
    for (const snapPath of opts.snapPaths ?? ["/snap/bin/chromium"]) {
      if (isRegularFile(snapPath)) {
        return { executablePath: snapPath, isHeadlessShell: false, source: "snap" };
      }
    }
  }
  const pathDirs = String(env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of DAEMON_PATH_BROWSER_NAMES) {
      const candidate = path.join(dir, name);
      if (isRegularFile(candidate)) {
        return {
          executablePath: candidate,
          isHeadlessShell: HEADLESS_SHELL_NAME_RE.test(name),
          source: "path",
        };
      }
    }
  }
  return null;
}

type ManagedCdpBrowser = {
  _child?: {
    pid?: number;
    exitCode?: number | null;
    kill?: (sig?: NodeJS.Signals | number) => boolean;
  } | null;
  _userDataDir?: string | null;
  close: () => Promise<void>;
};

// Synchronously kill Chromium and remove its temporary profile on abrupt daemon exit,
// and detach the listener once normal browser.close() completes.
export function attachBrowserExitCleanup(browser: ManagedCdpBrowser): () => void {
  const child = browser._child ?? null;
  const userDataDir = typeof browser._userDataDir === "string" ? browser._userDataDir : null;
  let detached = false;
  const syncExitHandler = () => {
    if (child && child.exitCode === null && typeof child.pid === "number" && child.pid > 0) {
      if (process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill?.("SIGKILL");
          } catch {}
        }
      } else {
        try {
          child.kill?.("SIGKILL");
        } catch {}
      }
    }
    if (userDataDir) {
      try {
        rmSync(userDataDir, { recursive: true, force: true });
      } catch {}
    }
  };
  const detach = () => {
    if (detached) return;
    detached = true;
    process.off("exit", syncExitHandler);
  };
  process.once("exit", syncExitHandler);
  const originalClose = browser.close.bind(browser);
  browser.close = async () => {
    try {
      await originalClose();
    } finally {
      detach();
    }
  };
  return detach;
}

// Allowlist verified short-lived `peach do --then` batchable actions (excludes unbatchable
// actions and long-running `sleep`/`settle` waits) and exclude chain-scoped flags.
const MAX_COALESCED_DO_GROUP = 4;
const DEFAULT_SIM_STEP_TIMEOUT_MS = 25_000;
const BATCHABLE_DO_ACTIONS = new Set([
  "tap",
  "double-tap",
  "tap-text",
  "tap-id",
  "type",
  "type-into",
  "key",
  "key-sequence",
  "dismiss",
  "scroll",
  "drag",
  "swipe",
  "long-press",
  "action",
  "increment",
  "decrement",
  "touch",
  "pinch",
]);

export function simBatchGroupTimeoutMs(count: number): number {
  const steps = Math.max(1, Math.min(MAX_COALESCED_DO_GROUP, Math.trunc(Number(count) || 1)));
  return steps * DEFAULT_SIM_STEP_TIMEOUT_MS;
}

const isChainScopedDoFlag = (arg: string) =>
  /^--(?:then|json|no-wait|strict|help)$|^-h$|^--(?:timeout|frames|duration|output|testid|text)(?:=|$)/.test(
    arg,
  );

function canCoalesceDoStep(args: string[]): boolean {
  return (
    args[0] === "do" &&
    args.length > 1 &&
    BATCHABLE_DO_ACTIONS.has(args[1]!) &&
    !args.some(isChainScopedDoFlag)
  );
}

// Validate every command before grouping. Preserve separate results and never
// replay a failed chain, since earlier actions may already have taken effect.
export function groupSimCommands(steps: string[][]) {
  const groups: { args: string[]; count: number; coalesceable: boolean }[] = [];
  for (const args of steps) {
    const coalesceable = canCoalesceDoStep(args);
    const previous = groups.at(-1);
    if (coalesceable && previous?.coalesceable && previous.count < MAX_COALESCED_DO_GROUP) {
      previous.args.push("--then", ...args.slice(1));
      previous.count++;
    } else {
      groups.push({ args: [...args], count: 1, coalesceable });
    }
  }
  return groups.map(({ args, count }) => ({
    args: count > 1 && !args.includes("--json") ? [...args, "--json"] : args,
    count,
  }));
}

export type ParsedDoChainResult = {
  ok: boolean;
  stepOutputs?: string[];
  failedIndex?: number;
  errorOutput?: string;
};

export function parsePeachDoChainResult(
  rawStdout: string,
  expectedCount: number,
  exitOk: boolean,
): ParsedDoChainResult {
  const obj = extractJsonCandidate(
    rawStdout,
    (o) =>
      "ok" in o ||
      "success" in o ||
      "error" in o ||
      Array.isArray(o.steps) ||
      Array.isArray(o.results),
  );
  if (!obj) {
    return { ok: exitOk };
  }
  const topOk = obj.ok !== false && obj.success !== false && !obj.error;
  const rawSteps = Array.isArray(obj.steps)
    ? obj.steps
    : Array.isArray(obj.results)
      ? obj.results
      : null;

  if (!rawSteps) {
    if (!exitOk || !topOk) {
      const msg =
        typeof obj.error === "string"
          ? obj.error
          : typeof obj.message === "string"
            ? obj.message
            : rawStdout.trim();
      return { ok: false, errorOutput: msg };
    }
    return { ok: true };
  }

  const formatStep = (entry: unknown): string => {
    if (typeof entry === "string") return entry;
    if (entry && typeof entry === "object") {
      const rec = entry as Record<string, unknown>;
      if (typeof rec.error === "string" && rec.error.trim()) return rec.error.trim();
      if (typeof rec.output === "string" && rec.output.trim()) return rec.output.trim();
      if (typeof rec.message === "string" && rec.message.trim()) return rec.message.trim();
      return JSON.stringify(rec);
    }
    return String(entry ?? "");
  };

  let failedIndex = -1;
  const stepOutputs: string[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const entry = rawSteps[i];
    stepOutputs.push(formatStep(entry));
    if (
      failedIndex < 0 &&
      entry &&
      typeof entry === "object" &&
      ((entry as Record<string, unknown>).ok === false ||
        (entry as Record<string, unknown>).success === false ||
        Boolean((entry as Record<string, unknown>).error))
    ) {
      failedIndex = i;
    }
  }

  const truncated = rawSteps.length < expectedCount;
  if (!exitOk || !topOk || failedIndex >= 0 || truncated) {
    const effectiveFail =
      failedIndex >= 0
        ? failedIndex
        : Math.min(rawSteps.length, Math.max(0, expectedCount - 1));
    const errorOutput =
      (failedIndex >= 0 ? stepOutputs[failedIndex] : undefined) ||
      (typeof obj.error === "string" ? obj.error : undefined) ||
      (typeof obj.message === "string" ? obj.message : undefined) ||
      rawStdout.trim();
    return {
      ok: false,
      stepOutputs,
      failedIndex: effectiveFail,
      errorOutput,
    };
  }

  return { ok: true, stepOutputs };
}

export type SimBatchStepResult = {
  id: string;
  simId: string | null;
  ok: boolean;
  output: string;
  skipped?: boolean;
  grouped?: boolean;
  stepCount?: number;
  startIndex?: number;
  failedIndex?: number;
  stepOutputs?: string[];
};

export async function runGroupedSimBatch(
  steps: string[][],
  execStep: (args: string[], count: number) => Promise<SimBatchStepResult>,
  onFailedDoChain?: () => void,
): Promise<SimBatchStepResult[]> {
  const results: SimBatchStepResult[] = [];
  let completedSteps = 0;
  for (const { args, count } of groupSimCommands(steps)) {
    const result = await execStep(args, count);
    const { stepOutputs, failedIndex, ...publicResult } = result;
    if (result.ok) {
      if (count > 1 && Array.isArray(stepOutputs) && stepOutputs.length >= count) {
        for (let i = 0; i < count; i++) {
          results.push({ ...publicResult, output: stepOutputs[i]! });
        }
      } else {
        for (let i = 0; i < count; i++) results.push(publicResult);
      }
      completedSteps += count;
    } else {
      // Never claim individual outcomes for a failed coalesced chain or replay it.
      results.push(
        count > 1
          ? {
              ...publicResult,
              grouped: true,
              stepCount: count,
              startIndex: completedSteps,
              ...(failedIndex !== undefined ? { failedIndex: completedSteps + failedIndex } : {}),
            }
          : publicResult,
      );
      if (args[0] === "do") onFailedDoChain?.();
      break;
    }
  }
  return results;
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
  CI: "1",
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
  const rawMaxActiveFlag = getFlag(args, "--max-active");
  const maxLiveSims = Math.max(
    1,
    Math.min(
      MAX_LIVE_SIMS,
      Number(rawMaxActiveFlag ?? MAX_LIVE_SIMS) || MAX_LIVE_SIMS,
    ),
  );
  // Advertise maxActive: 1 by default so older `@disposabl/kit <= 1.42.3` clients (which lock per
  // slotId, not per physical lane) serialize safely instead of thrashing shared `ios-lane`.
  // Newer `@disposabl/kit` inspects `capabilities.sharedIosLane === true` + `maxLiveSims: 2`.
  const advertisedMaxActive =
    rawMaxActiveFlag !== undefined
      ? Math.max(1, Math.min(maxLiveSims, Number(rawMaxActiveFlag) || 1))
      : 1;
  const nativeHostInfo = detectLinuxNativeHost();
  let nativeHostDisabledReason: string | null = null;

  type NativeHostSession = {
    proc?: ManagedChildProcess;
    detachExit?: () => void;
    cdp: RemoteCdpHandle;
    cdpPort: number;
  };
  type PhysicalLane = {
    id: LaneId;
    context?: CdpContext;
    page?: LanePageLike;
    nativeHost?: NativeHostSession;
    simId: string | null;
    activeSlotId: string | null;
    activeDevice: string | null;
    activePosture: Posture | null;
    appTarget: string | null;
    appLabel: string | null;
    currentRoute: string | null;
    currentTheme: "light" | "dark" | null;
    currentSessionId: CanvasSessionId | null;
    currentSessionTag: string | null;
    lastUsedAt: number;
    cdpSession?: LaneScreencastSession;
    cdpStartPromise?: Promise<void>;
    cdpGen: number;
    busy: Promise<void>;
  };
  type SlotState = {
    slot: DeviceSlot;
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
    lastNodes?: CanvasDomNode[];
    lastUsedAt: number;
    touched: boolean;
    loadGen: number;
    frameBase64?: string;
    frameHash?: bigint;
    streamClients: Set<ReadableStreamDefaultController<Uint8Array>>;
    lastJpeg?: Buffer;
    lastJpegAt: number;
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
  const lanes = new Map<LaneId, PhysicalLane>(
    (["ios-lane", "android-lane"] as const).map((id) => [
      id,
      {
        id,
        simId: null,
        activeSlotId: null,
        activeDevice: null,
        activePosture: null,
        appTarget: null,
        appLabel: null,
        currentRoute: null,
        currentTheme: null,
        currentSessionId: null,
        currentSessionTag: null,
        lastUsedAt: 0,
        cdpGen: 0,
        busy: Promise.resolve(),
      },
    ]),
  );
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
        lastJpegAt: 0,
      },
    ]),
  );
  const laneForSlot = (st: Pick<SlotState, "slot">): PhysicalLane =>
    lanes.get(laneIdForSlot(st.slot))!;
  const isLaneLive = (lane: PhysicalLane): boolean =>
    Boolean(lane.simId && lane.page && (lane.context || lane.nativeHost?.cdp.isConnected()));
  const isSlotActiveOnLane = (st: SlotState): boolean => {
    const lane = laneForSlot(st);
    return (
      isLaneLive(lane) &&
      lane.activeSlotId === st.slot.id &&
      st.simId === lane.simId &&
      st.status === "ready"
    );
  };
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
  let bridgeMeta: BridgeMeta | null = null;

  // Serialize all operations for logical slots sharing a physical lane (ios-lane vs android-lane).
  // When --max-active 1 caps total live sims to 1, serialize across both lanes on one shared gate
  // so concurrent iOS and Android requests never race on capacity checks, teardown, or boot.
  let singleSimBusy: Promise<unknown> = Promise.resolve();
  const enqueueSlot = <T>(id: string, fn: (st: SlotState) => Promise<T>): Promise<T> => {
    const st = slotStates.get(id)!;
    if (maxLiveSims <= 1) {
      const next = singleSimBusy.then(
        () => fn(st),
        () => fn(st),
      );
      singleSimBusy = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }
    const lane = laneForSlot(st);
    const next = lane.busy.then(
      () => fn(st),
      () => fn(st),
    );
    lane.busy = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  // Group slots by physical lane so ios-lane and android-lane execute concurrently (max 2 live sims)
  // while slots sharing ios-lane run sequentially in request order without contention.
  const runPool = async (slots: SlotState[], worker: (st: SlotState) => Promise<void>) => {
    const byLane = new Map<LaneId, SlotState[]>();
    for (const st of slots) {
      const lid = laneIdForSlot(st.slot);
      const list = byLane.get(lid);
      if (list) list.push(st);
      else byLane.set(lid, [st]);
    }
    const groups = [...byLane.values()];
    if (maxLiveSims <= 1) {
      for (const group of groups) {
        for (const st of group) await worker(st);
      }
      return;
    }
    await Promise.all(
      groups.map(async (group) => {
        for (const st of group) await worker(st);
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
  const detachScreencast = async (session: LaneScreencastSession) => {
    await session.send("Page.stopScreencast").catch(() => {});
    await session.detach().catch(() => {});
  };
  const stopLaneScreencast = async (lane: PhysicalLane) => {
    lane.cdpGen += 1;
    const cdp = lane.cdpSession;
    lane.cdpSession = undefined;
    lane.cdpStartPromise = undefined;
    if (cdp) await detachScreencast(cdp);
  };
  const stopScreencast = async (st: SlotState) => {
    const lane = laneForSlot(st);
    if (lane.activeSlotId === st.slot.id) {
      await stopLaneScreencast(lane);
    }
  };
  const closeSlotStreams = async (st: SlotState) => {
    const clients = [...st.streamClients];
    st.streamClients.clear();
    for (const ctrl of clients) {
      try {
        ctrl.close();
      } catch {}
    }
    st.lastJpeg = undefined;
    st.lastJpegAt = 0;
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
    const lane = laneForSlot(st);
    if (lane.activeSlotId !== st.slot.id) return;
    if (lane.cdpSession) return;
    if (lane.cdpStartPromise) return lane.cdpStartPromise;
    if (!isLaneLive(lane) || !lane.page || st.streamClients.size === 0) return;
    const myGen = ++lane.cdpGen;
    let cdp: LaneScreencastSession | undefined;
    const myPromise = (async () => {
      try {
        const page = lane.page;
        if (
          lane.cdpGen !== myGen ||
          lane.activeSlotId !== st.slot.id ||
          !page ||
          st.streamClients.size === 0 ||
          shuttingDown
        ) {
          return;
        }
        const session = await page.newScreencastSession();
        if (
          lane.cdpGen !== myGen ||
          lane.activeSlotId !== st.slot.id ||
          st.streamClients.size === 0 ||
          lane.page !== page ||
          shuttingDown
        ) {
          await detachScreencast(session);
          return;
        }
        cdp = session;
        const handler = (payload: Record<string, unknown>) => {
          if (
            lane.cdpGen !== myGen ||
            lane.cdpSession !== session ||
            lane.activeSlotId !== st.slot.id
          ) {
            return;
          }
          const sessionId = payload.sessionId;
          const data = payload.data;
          if (typeof sessionId === "number") {
            void session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
          }
          if (typeof data === "string" && data.length > 0) {
            broadcastJpeg(st, Buffer.from(data, "base64"));
          }
        };
        lane.cdpSession = session;
        session.on("Page.screencastFrame", handler);
        await session.send("Page.startScreencast", {
          format: "jpeg",
          quality: 80,
          everyNthFrame: 1,
        });
        if (
          lane.cdpGen !== myGen ||
          lane.activeSlotId !== st.slot.id ||
          st.streamClients.size === 0 ||
          lane.page !== page ||
          shuttingDown
        ) {
          if (lane.cdpGen === myGen) {
            await stopLaneScreencast(lane);
          } else {
            await detachScreencast(session);
          }
        }
      } catch {
        if (lane.cdpGen === myGen) {
          await stopLaneScreencast(lane);
        } else if (cdp) {
          await detachScreencast(cdp);
        }
      } finally {
        if (lane.cdpGen === myGen) {
          lane.cdpStartPromise = undefined;
        }
      }
    })();
    lane.cdpStartPromise = myPromise;
    return myPromise;
  };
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

  async function navigateRoute(
    st: SlotState,
    route: string,
    opts?: { noCapture?: boolean; force?: boolean },
  ): Promise<{ skipped?: boolean }> {
    const cleanRoute = route;
    if (!st.simId) throw new Error("Native routes require a local One dev server.");
    const lane = laneForSlot(st);
    const bridgeResult = await navigateViaCanvasBridge({
      route: cleanRoute,
      force: opts?.force,
      evalTenantJs: (expr, timeoutMs) => evalTenantJs(st.simId!, expr, timeoutMs),
    });
    if (bridgeResult.supported) {
      st.currentRoute = cleanRoute;
      syncLaneFromSlot(lane, st);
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
          syncLaneFromSlot(lane, st);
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
    syncLaneFromSlot(lane, st);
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

  function resetSlotState(st: SlotState) {
    st.currentRoute = st.currentTheme = st.currentPosture = null;
    st.currentSessionId = st.currentSessionTag = null;
  }

  function resetLaneCachedAppState(lane: PhysicalLane) {
    lane.currentRoute = null;
    lane.currentTheme = null;
    lane.currentSessionId = null;
    lane.currentSessionTag = null;
  }

  function syncSlotFromLane(st: SlotState, lane: PhysicalLane) {
    st.simId = lane.simId;
    st.currentRoute = lane.currentRoute;
    st.currentTheme = lane.currentTheme;
    st.currentPosture = lane.activePosture;
    st.currentSessionId = lane.currentSessionId;
    st.currentSessionTag = lane.currentSessionTag;
  }

  function syncLaneFromSlot(lane: PhysicalLane, st: SlotState) {
    if (lane.activeSlotId !== st.slot.id) return;
    lane.currentRoute = st.currentRoute;
    lane.currentTheme = st.currentTheme;
    if (st.currentPosture && POSTURES.has(st.currentPosture as Posture)) {
      lane.activePosture = st.currentPosture as Posture;
    } else if (st.currentPosture === null) {
      lane.activePosture = null;
    }
    lane.currentSessionId = st.currentSessionId;
    lane.currentSessionTag = st.currentSessionTag;
  }

  async function parkActiveLaneSlot(lane: PhysicalLane, exceptSlotId?: string) {
    if (!lane.activeSlotId || lane.activeSlotId === exceptSlotId) return;
    const prev = slotStates.get(lane.activeSlotId);
    if (prev) {
      await closeSlotStreams(prev);
      prev.simId = null;
      if (prev.status === "ready") {
        prev.status = "standby";
      }
    }
    await stopLaneScreencast(lane);
    lane.activeSlotId = null;
  }

  async function teardownLane(lane: PhysicalLane) {
    await parkActiveLaneSlot(lane);
    await stopLaneScreencast(lane);
    const prevSimId = lane.simId;
    const nativeHost = lane.nativeHost;
    const ctx = lane.context;
    lane.nativeHost = undefined;
    lane.context = undefined;
    lane.page = undefined;
    lane.simId = null;
    lane.activeDevice = null;
    lane.activePosture = null;
    lane.appTarget = null;
    lane.appLabel = null;
    resetLaneCachedAppState(lane);
    if (nativeHost) {
      await nativeHost.cdp.close({ closeBrowser: true }).catch(() => {});
      if (prevSimId && bridgeMeta) {
        await runSim(prevSimId, ["close"], 4000).catch(() => {});
      }
      killManagedChild(nativeHost.proc, "SIGTERM");
      nativeHost.detachExit?.();
    }
    if (ctx) {
      await withContextGate(async () => {
        await ctx.close().catch(() => {});
      });
    }
  }

  async function ensureBridgeMeta() {
    if (bridgeMeta) return;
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
  }

  async function ensureSharedBrowser() {
    await ensureBridgeMeta();
    if (sharedBrowser?.isConnected() && bridgeMeta) return;
    if (browserLaunchPromise) return browserLaunchPromise;
    browserLaunchPromise = (async () => {
      await ensureBridgeMeta();
      const binary = resolveDaemonChromiumBinary();
      const browser = await launchCdpBrowser({
        ...(binary
          ? { executablePath: binary.executablePath, isHeadlessShell: binary.isHeadlessShell }
          : {}),
        extraArgs: buildChromiumLaunchArgs(process.platform, bridgeMeta!.spki),
      });
      attachBrowserExitCleanup(browser);
      if (shuttingDown) {
        await browser.close().catch(() => {});
        return;
      }
      browser.once("disconnected", () => {
        if (sharedBrowser !== browser) return;
        sharedBrowser = null;
        void browser.close().catch(() => {});
        for (const lane of lanes.values()) {
          if (!lane.context) continue;
          const active = lane.activeSlotId ? slotStates.get(lane.activeSlotId) : undefined;
          if (active) {
            void closeSlotStreams(active);
            active.simId = null;
            resetSlotState(active);
            if (active.status === "ready") {
              active.status = "standby";
            }
          }
          void stopLaneScreencast(lane);
          lane.context = undefined;
          lane.page = undefined;
          lane.simId = null;
          lane.activeSlotId = null;
          lane.activeDevice = null;
          lane.activePosture = null;
          lane.appTarget = null;
          lane.appLabel = null;
          resetLaneCachedAppState(lane);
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

  async function listConnectedSims(): Promise<
    Array<{ id: string; cdpPort?: number; device?: string }>
  > {
    if (!bridgeMeta) return [];
    const res = await runRuntime(["list", "--json", "--port", String(bridgeMeta.bridgePort)], 6000);
    if (!res.ok) return [];
    const out: Array<{ id: string; cdpPort?: number; device?: string }> = [];
    const parseEntries = (arr: unknown[]) => {
      for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const id =
          typeof obj.id === "string"
            ? obj.id
            : typeof obj.simId === "string"
              ? obj.simId
              : null;
        if (!id) continue;
        const meta = obj.meta && typeof obj.meta === "object" ? (obj.meta as Record<string, unknown>) : null;
        const rawPort = meta?.peachCdpPort ?? obj.peachCdpPort ?? obj.cdpPort;
        const cdpPort = typeof rawPort === "number" && rawPort > 0 ? rawPort : undefined;
        const device = typeof obj.device === "string" ? obj.device : undefined;
        out.push({ id, cdpPort, device });
      }
    };
    try {
      const parsed = JSON.parse(res.stdout) as unknown;
      if (Array.isArray(parsed)) parseEntries(parsed);
      else if (parsed && typeof parsed === "object") {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj.sims)) parseEntries(obj.sims);
        else if (Array.isArray(obj.items)) parseEntries(obj.items);
      }
    } catch {
      const trimmed = res.stdout.trim();
      const idx = trimmed.indexOf("[");
      const end = trimmed.lastIndexOf("]");
      if (idx >= 0 && end > idx) {
        try {
          const parsed = JSON.parse(trimmed.slice(idx, end + 1)) as unknown;
          if (Array.isArray(parsed)) parseEntries(parsed);
        } catch {}
      }
    }
    return out;
  }

  // Optional Linux x64 native headless host (`bin/peach-host`) boot path for iOS/Duo local ports.
  // Never used on Android (which needs explicit `&platform=android` bundle URLs), gated behind
  // explicit opt-in / local auth, and tripped off for daemon lifetime on first failure so
  // `launchCdpBrowser` Chromium takes over cleanly with zero repeated spawn latency.
  async function launchNativeHostLane(
    lane: PhysicalLane,
    st: SlotState,
    localPort: number,
    posture: Posture | undefined,
  ): Promise<boolean> {
    if (
      shuttingDown ||
      !bridgeMeta ||
      !shouldUseLinuxNativeHost({
        nativeHostInfo,
        slot: st.slot,
        localPort,
        disabledReason: nativeHostDisabledReason,
      })
    ) {
      return false;
    }
    let cdpPort: number;
    try {
      cdpPort = await pickFreeLoopbackPort();
    } catch {
      return false;
    }
    if (shuttingDown) return false;
    const openArgs = buildNativeHostOpenArgs({
      slot: st.slot,
      posture,
      localPort,
      bridgePort: bridgeMeta.bridgePort,
      cdpPort,
      resolution,
    });
    if (!openArgs) return false;

    const chromium = resolveDaemonChromiumBinary();
    const spawnEnv = {
      ...ENV_WITH_PATH,
      ...(chromium && !process.env.PEACH_CHROMIUM_EXECUTABLE
        ? { PEACH_CHROMIUM_EXECUTABLE: chromium.executablePath }
        : {}),
    };
    const proc = spawnChildProcess(RUNTIME_BIN, openArgs, {
      env: spawnEnv,
      stdio: "ignore",
      detached: process.platform !== "win32",
    });
    proc.unref();
    const detachExit = attachChildExitCleanup(proc);
    let exitedCode: number | null = null;
    proc.on("error", () => {
      exitedCode = -1;
      detachExit();
    });
    proc.once("exit", (code, sig) => {
      exitedCode = code ?? (sig ? -1 : 0);
      detachExit();
    });

    const cleanupFailedAttempt = async (
      reason: string,
      cdpHandle?: RemoteCdpHandle | null,
      ownedSimId?: string | null,
    ) => {
      if (!shuttingDown) nativeHostDisabledReason = reason;
      if (cdpHandle) {
        await cdpHandle.close({ closeBrowser: true }).catch(() => {});
      } else {
        await closeRemoteCdpBrowser(cdpPort, 600).catch(() => false);
      }
      if (ownedSimId) await runSim(ownedSimId, ["close"], 4000).catch(() => {});
      killManagedChild(proc, "SIGTERM");
      detachExit();
      return false;
    };

    if (shuttingDown) {
      return cleanupFailedAttempt("shutting-down");
    }

    // Connect strictly to our dedicated loopback `cdpPort` — never adopt arbitrary simIds from
    // `peach list` (which could belong to a concurrent Android lane!).
    const cdpHandle = await connectRemoteCdpPage(
      cdpPort,
      resolution === "low" ? 1 : 2,
      15_000,
      () => shuttingDown || (exitedCode !== null && exitedCode !== 0),
    );
    if (!cdpHandle || shuttingDown) {
      return cleanupFailedAttempt(
        shuttingDown ? "shutting-down" : "native-host-cdp-connect-failed",
        cdpHandle,
      );
    }

    const otherLaneSimIds = new Set(
      [...lanes.values()]
        .filter((l) => l.id !== lane.id && l.simId)
        .map((l) => l.simId!),
    );
    let foundSimId = await waitForSimId(cdpHandle.page, 6_000);
    if (!foundSimId && !shuttingDown) {
      const sims = await listConnectedSims();
      const matched = sims.find(
        (s) => s.cdpPort === cdpPort && !otherLaneSimIds.has(s.id),
      );
      if (matched) foundSimId = matched.id;
    }
    if (!foundSimId || otherLaneSimIds.has(foundSimId) || shuttingDown) {
      return cleanupFailedAttempt(
        shuttingDown ? "shutting-down" : "native-host-sim-id-missing",
        cdpHandle,
        foundSimId && !otherLaneSimIds.has(foundSimId) ? foundSimId : null,
      );
    }

    cdpHandle.onDisconnected(() => {
      if (lane.nativeHost?.cdp !== cdpHandle) return;
      const prevSimId = lane.simId;
      const prevProc = lane.nativeHost?.proc;
      const prevDetach = lane.nativeHost?.detachExit;
      const active = lane.activeSlotId ? slotStates.get(lane.activeSlotId) : undefined;
      if (active) {
        void closeSlotStreams(active);
        active.simId = null;
        resetSlotState(active);
        if (active.status === "ready") active.status = "standby";
      }
      void stopLaneScreencast(lane);
      lane.nativeHost = undefined;
      lane.page = undefined;
      lane.simId = null;
      lane.activeSlotId = null;
      lane.activeDevice = null;
      lane.activePosture = null;
      lane.appTarget = null;
      lane.appLabel = null;
      resetLaneCachedAppState(lane);
      if (prevSimId && bridgeMeta) {
        void runSim(prevSimId, ["close"], 4000).catch(() => {});
      }
      killManagedChild(prevProc, "SIGTERM");
      prevDetach?.();
    });

    lane.nativeHost = { proc, detachExit, cdp: cdpHandle, cdpPort };
    lane.page = cdpHandle.page;
    lane.simId = foundSimId;
    return true;
  }

  const commitFrame = (st: SlotState, bytes: Buffer): Buffer => {
    const lane = laneForSlot(st);
    if (!isLaneLive(lane) || lane.activeSlotId !== st.slot.id) return bytes;
    const hash = Bun.hash(bytes);
    st.status = "ready";
    st.error = undefined;
    if (hash !== st.frameHash) {
      st.frameHash = hash;
      st.frameBase64 = bytes.toString("base64");
    }
    return bytes;
  };
  async function captureSlotState(
    st: SlotState,
    opts?: { includeErrors?: boolean },
  ): Promise<CapturedSlotBundle | null> {
    if (!bridgeMeta) return null;
    const lane = laneForSlot(st);
    const activePage = lane.activeSlotId === st.slot.id ? lane.page : undefined;
    const captured = await captureSlotWithPeachState({
      slot: st,
      simId: st.simId,
      includeErrors: opts?.includeErrors,
      runPeachState: st.simId
        ? () => runSim(st.simId!, ["state", "--json"], 12_000)
        : undefined,
      captureNoShellScreenshot: st.simId
        ? async () => {
            const out = `/tmp/disposabl-canvas-${canvasPort}-${st.slot.id}-${crypto.randomUUID().slice(0, 8)}.png`;
            try {
              const res = await runSim(
                st.simId!,
                ["screenshot", "--no-shell", "--output", out],
                12_000,
              );
              if (res.ok && existsSync(out)) {
                return Buffer.from(await Bun.file(out).arrayBuffer());
              }
              return null;
            } finally {
              rmSync(out, { force: true });
            }
          }
        : undefined,
      captureCdpFallback: () =>
        captureValidatedFrame({
          slot: st,
          page: activePage,
          captureSimScreenshot: st.simId
            ? async () => {
                const out = `/tmp/disposabl-canvas-${canvasPort}-${st.slot.id}-${crypto.randomUUID().slice(0, 8)}.png`;
                try {
                  if (
                    (await runSim(st.simId!, ["screenshot", "--output", out], 12_000)).ok &&
                    existsSync(out)
                  ) {
                    return Buffer.from(await Bun.file(out).arrayBuffer());
                  }
                  return null;
                } finally {
                  rmSync(out, { force: true });
                }
              }
            : undefined,
        }),
      getErrors: st.simId
        ? async () => {
            const err = await runSim(st.simId!, ["get", "errors", "5"], 8_000);
            return filterBenignRuntimeErrors(err.stdout || err.stderr);
          }
        : undefined,
    });
    if (!captured) return null;
    commitFrame(st, captured.png);
    st.lastNodes = captured.nodes;
    if (captured.errors !== undefined) {
      st.lastErrors = captured.errors;
    }
    return captured;
  }
  async function captureSlotFrame(st: SlotState): Promise<Buffer | null> {
    const captured = await captureSlotState(st);
    return captured ? captured.png : null;
  }
  async function waitForSimId(
    page: Pick<LanePageLike, "title">,
    timeoutMs = 15000,
  ): Promise<string | null> {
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
  async function navigateSlot(
    st: SlotState,
    target: string | null,
    label?: string | null,
    opts?: { skipCapture?: boolean; forceReload?: boolean; explicitLoad?: boolean },
  ) {
    await ensureBridgeMeta();
    if (!bridgeMeta) return;
    const lane = laneForSlot(st);
    const wantPosture = st.slot.foldable ? (st.posture ?? st.slot.posture ?? "closed") : undefined;
    const plan = planLaneActivation({
      lane: {
        live: isLaneLive(lane),
        simId: lane.simId,
        activeSlotId: lane.activeSlotId,
        activeDevice: lane.activeDevice,
        activePosture: lane.activePosture,
        appTarget: lane.appTarget,
      },
      slot: st.slot,
      wantPosture,
      target,
      forceReload: opts?.forceReload,
      explicitLoad: opts?.explicitLoad,
    });

    st.error = undefined;
    st.appTarget = target;
    st.appLabel = target ? label || (/^\d+$/.test(target) ? `:${target}` : target) : null;
    st.posture = wantPosture;
    st.ptW = plan.wantViewport.width;
    st.ptH = plan.wantViewport.height;

    // Fast path: reuse the shared physical lane in-place via `device set` / `device posture`!
    if (plan.mode !== "cold-boot" && lane.simId) {
      st.status = "booting";
      const priorSessionId = lane.currentSessionId;
      try {
        if (lane.activeSlotId && lane.activeSlotId !== st.slot.id) {
          await parkActiveLaneSlot(lane, st.slot.id);
        }
        let deviceReloaded = false;
        if (plan.mode === "in-place") {
          const switched = await executeInPlaceLaneSwitch({
            plan,
            simId: lane.simId,
            slot: st.slot,
            hasTarget: Boolean(target),
            runSim,
            setViewportSize: lane.page ? (vp) => lane.page!.setViewportSize(vp) : undefined,
            refreshSimId: lane.page ? () => waitForSimId(lane.page!, 2_000) : undefined,
            waitTenantMount: (simId, timeoutMs) =>
              waitForTenantAppMount(
                (expr, evalMs) => evalTenantJs(simId, expr, evalMs),
                timeoutMs,
              ),
          });
          if (!switched.ok) {
            throw new Error(`in-place switch failed (${switched.reason})`);
          }
          deviceReloaded = switched.deviceReloaded;
          lane.simId = switched.simId;
          lane.activeDevice = switched.activeDevice;
          lane.activePosture = switched.activePosture;
          if (switched.deviceReloaded) {
            resetLaneCachedAppState(lane);
          }
        }
        lane.activeSlotId = st.slot.id;
        lane.appTarget = target;
        lane.appLabel = st.appLabel;
        lane.lastUsedAt = Date.now();
        syncSlotFromLane(st, lane);

        // Explicit cross-slot `POST /api/load`: prevent prior slot's signed-in session or route
        // from leaking onto the newly loaded slot (failing closed into a clean cold boot if reset fails).
        if (plan.needsSessionReset || plan.needsRouteReset) {
          const resetRes = await resetSharedLaneOnExplicitLoad({
            priorSessionId,
            deviceReloaded,
            needsSessionReset: plan.needsSessionReset,
            needsRouteReset: plan.needsRouteReset,
            clearSession: async () => {
              const stateRef = {
                slotId: st.slot.id,
                simId: lane.simId!,
                currentSessionId: lane.currentSessionId,
                currentSessionTag: lane.currentSessionTag,
                currentRoute: lane.currentRoute,
              };
              const out = await applyCanvasAuthHandoff({
                state: stateRef,
                requestedSessionId: "signed-out",
                requestedSessionTag: "signed-out",
                force: true,
                handoffStore,
                canvasPort: server?.port ?? canvasPort,
                evalTenantJs: (expr, timeoutMs) => evalTenantJs(lane.simId!, expr, timeoutMs),
              });
              if (out.ok && out.supported) {
                lane.currentSessionId = "signed-out";
                lane.currentSessionTag = "signed-out";
                lane.currentRoute = null;
                syncSlotFromLane(st, lane);
              }
              return out;
            },
            navigateHome: async () => {
              try {
                const nav = await navigateRoute(st, "/", { noCapture: true, force: true });
                return { ok: true, skipped: nav.skipped };
              } catch {
                return { ok: false };
              }
            },
          });
          if (!resetRes.ok) {
            throw new Error(`explicit-load state reset failed (${resetRes.reason})`);
          }
          if (resetRes.sessionCleared) {
            await Bun.sleep(200);
          }
        }

        if (plan.mode === "in-place" && lane.page) {
          await waitForDisplayReady(lane.page, st, 2500);
        }
        st.lastJpeg = undefined;
        st.lastJpegAt = 0;
        if (!opts?.skipCapture) {
          const captured = await captureSlotState(st, { includeErrors: true });
          if (!captured) throw new Error("Failed to capture simulator screen after switch");
        } else {
          st.status = "ready";
        }
        if (st.streamClients.size > 0) void ensureScreencast(st);
        st.lastUsedAt = Date.now();
        return;
      } catch {
        // Fall through cleanly to a fresh cold boot on this lane.
      }
    }

    // Cold boot path: tear down this lane (and evict other lane if maxLiveSims === 1), then boot 1 sim.
    st.status = "booting";
    resetSlotState(st);
    try {
      await teardownLane(lane);
      if (maxLiveSims < MAX_LIVE_SIMS) {
        for (const other of lanes.values()) {
          if (other.id !== lane.id && isLaneLive(other)) {
            await teardownLane(other);
          }
        }
      }

      const localPort = resolveNativeHostLocalDevPort(target);
      let bootedViaNativeHost = false;
      if (
        shouldUseLinuxNativeHost({
          nativeHostInfo,
          slot: st.slot,
          localPort,
          disabledReason: nativeHostDisabledReason,
        }) &&
        localPort !== null
      ) {
        bootedViaNativeHost = await launchNativeHostLane(lane, st, localPort, wantPosture);
      }

      if (!bootedViaNativeHost) {
        await ensureSharedBrowser();
        if (!sharedBrowser || !bridgeMeta) {
          throw new Error("Shared CDP browser unavailable");
        }
        let rawCtx: CdpContext | undefined;
        let rawPage: CdpPage | undefined;
        await withContextGate(async () => {
          rawCtx = await sharedBrowser!.newContext({
            viewport: plan.wantViewport,
            ignoreHTTPSErrors: true,
            deviceScaleFactor: resolution === "low" ? 1 : 2,
          });
          rawPage = await rawCtx.newPage();
          lane.context = rawCtx;
          lane.page = wrapCdpPage(rawCtx, rawPage);
          lane.lastUsedAt = Date.now();
        });
        await rawPage!.bringToFront();
        await rawPage!.goto(buildTargetUrl(bridgeMeta, st.slot, wantPosture, target, resolution), {
          waitUntil: "domcontentloaded",
          timeout: 30000,
        });
        lane.simId = await waitForSimId(lane.page!, 18000);
      }

      lane.activeSlotId = st.slot.id;
      lane.activeDevice = st.slot.device;
      lane.activePosture = st.slot.foldable ? "closed" : null;
      lane.appTarget = target;
      lane.appLabel = st.appLabel;
      resetLaneCachedAppState(lane);
      st.simId = lane.simId;

      if (lane.simId && target) {
        await Bun.sleep(bootedViaNativeHost ? 300 : 600);
        for (let a = 0; a < 2; a++) {
          const maxMs = a === 0 ? "8000" : "6000";
          const timeoutMs = a === 0 ? 11_000 : 9_000;
          if ((await runSim(lane.simId, ["wait", "ready", "--max-ms", maxMs], timeoutMs)).ok) break;
          if (lane.page) {
            const nextId = await waitForSimId(lane.page, 3000);
            if (nextId && nextId !== lane.simId) {
              lane.simId = nextId;
              st.simId = nextId;
            }
          }
          await Bun.sleep(800);
        }
        await waitForTenantAppMount(
          (expr, timeoutMs) => evalTenantJs(lane.simId!, expr, timeoutMs),
          4000,
        );
        if (st.slot.foldable && wantPosture && wantPosture !== "closed") {
          await lane.page?.setViewportSize(plan.wantViewport).catch(() => {});
          const pr = await runSim(lane.simId, ["device", "posture", wantPosture], 8000);
          if (pr.ok) lane.activePosture = wantPosture;
          await Bun.sleep(260);
        } else if (st.slot.foldable && wantPosture) {
          lane.activePosture = wantPosture;
        }
      } else {
        if (st.slot.foldable) {
          lane.activePosture = wantPosture ?? st.slot.posture ?? "closed";
        }
        await Bun.sleep(1800);
      }

      syncSlotFromLane(st, lane);
      if (lane.page) await waitForDisplayReady(lane.page, st, 3500);
      const captured = await captureSlotState(st, { includeErrors: true });
      if (!captured) throw new Error("Failed to capture simulator screen");
      if (captured.errors === undefined && st.simId) {
        const err = await runSim(st.simId, ["get", "errors", "5"], 8000);
        st.lastErrors = filterBenignRuntimeErrors(err.stdout || err.stderr);
      }
      if (st.streamClients.size > 0) void ensureScreencast(st);
      lane.lastUsedAt = Date.now();
      st.lastUsedAt = lane.lastUsedAt;
    } catch (err) {
      await closeSlotStreams(st);
      await teardownLane(lane);
      resetSlotState(st);
      st.simId = null;
      st.status = "error";
      st.error = err instanceof Error ? err.message.slice(0, 140) : String(err);
    }
  }
  const ensureSlotActive = async (st: SlotState, opts?: { skipCapture?: boolean }) => {
    if (isSlotActiveOnLane(st)) {
      const now = Date.now();
      laneForSlot(st).lastUsedAt = now;
      st.lastUsedAt = now;
      return true;
    }
    await navigateSlot(st, st.appTarget, st.appLabel, { skipCapture: opts?.skipCapture });
    return isSlotActiveOnLane(st);
  };
  async function applyPosture(
    s: SlotState,
    posture: Posture,
    opts?: { noCapture?: boolean; force?: boolean },
  ): Promise<{ ok: boolean; output: string; skipped?: boolean }> {
    const lane = laneForSlot(s);
    if (!opts?.force && s.currentPosture === posture && isSlotActiveOnLane(s)) {
      const now = Date.now();
      lane.lastUsedAt = now;
      s.lastUsedAt = now;
      return { ok: true, output: "posture unchanged", skipped: true };
    }
    const vp = viewportForSlot(s.slot, posture);
    s.posture = posture;
    s.ptW = vp.width;
    s.ptH = vp.height;
    if ((await ensureSlotActive(s, { skipCapture: opts?.noCapture })) && s.simId && bridgeMeta) {
      if (!opts?.force && s.currentPosture === posture) {
        return { ok: true, output: "posture unchanged", skipped: true };
      }
      await lane.page?.setViewportSize(vp).catch(() => {});
      const res = await runSim(s.simId, ["device", "posture", posture]);
      if (res.ok) {
        s.currentPosture = posture;
        lane.activePosture = posture;
        s.lastJpeg = undefined;
        s.lastJpegAt = 0;
      }
      if (!opts?.noCapture) {
        await Bun.sleep(260);
        if (lane.page) await waitForDisplayReady(lane.page, s, 2000);
        await captureSlotFrame(s);
      }
      return { ok: res.ok, output: res.stdout || res.stderr };
    }
    return { ok: false, output: `slot '${s.slot.id}' failed to activate` };
  }
  async function executeSimStep(
    s: SlotState,
    simArgs: string[],
    opts?: { skipCapture?: boolean; force?: boolean; timeoutMs?: number; groupedCount?: number },
  ): Promise<SimBatchStepResult> {
    const lane = laneForSlot(s);
    if (simArgs[0] === "get" && simArgs[1] === "errors") {
      if (isSlotActiveOnLane(s) && s.simId && bridgeMeta) {
        const r = await runSim(s.simId, simArgs),
          out = filterBenignRuntimeErrors(r.stdout || r.stderr);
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
    if (!(await ensureSlotActive(s, { skipCapture: opts?.skipCapture })) || !s.simId || !bridgeMeta) {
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
    const r = await runSim(s.simId, simArgs, opts?.timeoutMs);
    const groupedCount = opts?.groupedCount ?? 1;
    let effectiveOk = r.ok;
    let output = r.stdout || r.stderr;
    let stepOutputs: string[] | undefined;
    let failedIndex: number | undefined;
    if (simArgs[0] === "do" && groupedCount > 1) {
      const parsed = parsePeachDoChainResult(r.stdout, groupedCount, r.ok);
      effectiveOk = r.ok && parsed.ok;
      if (parsed.stepOutputs) stepOutputs = parsed.stepOutputs;
      if (!effectiveOk) {
        if (parsed.errorOutput) output = parsed.errorOutput;
        if (parsed.failedIndex !== undefined) failedIndex = parsed.failedIndex;
      }
    }
    if (effectiveOk) {
      applySimCacheUpdates(s, simArgs);
      syncLaneFromSlot(lane, s);
    }
    if (MUTATING_VERBS.has(simArgs[0]!) && !opts?.skipCapture) {
      await Bun.sleep(150);
      await captureSlotFrame(s);
    }
    return {
      id: s.slot.id,
      simId: s.simId,
      ok: effectiveOk,
      output,
      ...(stepOutputs ? { stepOutputs } : {}),
      ...(failedIndex !== undefined ? { failedIndex } : {}),
    };
  }
  async function handleShutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    handoffStore.clear();
    for (const st of slotStates.values()) {
      await closeSlotStreams(st);
    }
    for (const lane of lanes.values()) {
      await teardownLane(lane).catch(() => {});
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
        const liveSims = [...lanes.values()].filter((l) => isLaneLive(l)).length;
        return Response.json({
          ok: true,
          apiSim: true,
          batchStopsOnError: true,
          canvasRoute: true,
          capabilities: {
            canvasRoute: true,
            canvasAuth: true,
            frameless: true,
            batch: true,
            stream: true,
            skipCapture: true,
            peachState: true,
            sharedIosLane: true,
          },
          canvasPort,
          bridgePort: bridgeMeta?.bridgePort ?? bridgePort,
          activeRuntime: bridgeMeta?.activeRuntime ?? null,
          nativeHostAvailable: nativeHostInfo.available,
          busy: activeRequests > 0,
          idleSeconds: lastActivityAt ? Math.floor((Date.now() - lastActivityAt) / 1000) : null,
          total: SLOTS.length,
          maxActive: advertisedMaxActive,
          maxLiveSims,
          liveSims,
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
              const lane = laneForSlot(st);
              let activated = isSlotActiveOnLane(st);
              if (!activated) {
                activated = await enqueueSlot(st.slot.id, (s) => ensureSlotActive(s));
              }
              const activePage = lane.activeSlotId === st.slot.id ? lane.page : undefined;
              if (
                cleaned ||
                !controllerRef ||
                !st.streamClients.has(controller) ||
                req.signal.aborted ||
                !activated ||
                !activePage ||
                st.status !== "ready"
              ) {
                cleanup();
                return;
              }
              let firstJpeg: Buffer | null =
                st.lastJpeg && Date.now() - st.lastJpegAt < 2000 ? st.lastJpeg : null;
              if (!firstJpeg && activePage) {
                try {
                  const clip = await captureDisplayClip(activePage, st);
                  const shot = await activePage.screenshot({
                    type: "jpeg",
                    quality: 80,
                    ...(clip ? { clip } : {}),
                  });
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
                lane.activeSlotId !== st.slot.id ||
                !lane.page ||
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
                lane.activeSlotId === st.slot.id &&
                lane.page &&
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
        const reloadedLanes = new Set<LaneId>();
        const forceReloadSlotIds = new Set<string>();
        if (isLoad) {
          for (const st of chosen) {
            const laneId = laneIdForSlot(st.slot);
            if (!reloadedLanes.has(laneId)) {
              reloadedLanes.add(laneId);
              forceReloadSlotIds.add(st.slot.id);
            }
          }
        }
        await runPool(chosen, (st) =>
          enqueueSlot(st.slot.id, (s) =>
            navigateSlot(s, target ?? null, isLoad ? body.appName : null, {
              explicitLoad: isLoad,
              forceReload: forceReloadSlotIds.has(st.slot.id),
            }),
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
          files: Array<ReturnType<typeof formatCaptureFileEntry>> = [];
        if (!body.includeData) mkdirSync(dir, { recursive: true });
        await runPool(chosen, (st) =>
          enqueueSlot(st.slot.id, async (s) => {
            let bytes: Buffer | null = null;
            let nodes: CanvasDomNode[] | undefined;
            let errors: string | undefined;
            if (isSlotActiveOnLane(s)) {
              const cap = await captureSlotState(s, { includeErrors: true });
              bytes = cap?.png ?? null;
              nodes = cap?.nodes;
              errors = cap?.errors;
            } else if (body.fresh || !s.frameBase64) {
              if (await ensureSlotActive(s, { skipCapture: true })) {
                const cap = await captureSlotState(s, { includeErrors: true });
                bytes = cap?.png ?? null;
                nodes = cap?.nodes;
                errors = cap?.errors;
              }
            } else {
              bytes = Buffer.from(s.frameBase64, "base64");
              nodes = s.lastNodes;
              errors = s.lastErrors;
            }
            if (!bytes) return;
            const out = path.join(dir, `${s.slot.id}.png`);
            if (!body.includeData) writeFileSync(out, bytes);
            const activePosture =
              s.currentPosture && POSTURES.has(s.currentPosture as Posture)
                ? (s.currentPosture as Posture)
                : s.posture;
            files.push(
              formatCaptureFileEntry({
                slot: s.slot,
                posture: activePosture,
                outPath: out,
                bytes,
                includeData: Boolean(body.includeData),
                nodes,
                errors,
              }),
            );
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
          const lane = laneForSlot(s);
          if (
            !body.force &&
            s.currentSessionId === effectiveSessionId &&
            s.currentSessionTag === requestedSessionTag &&
            isSlotActiveOnLane(s)
          ) {
            const now = Date.now();
            lane.lastUsedAt = now;
            s.lastUsedAt = now;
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
          if (!(await ensureSlotActive(s, { skipCapture: true })) || !s.simId || !bridgeMeta) {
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
          syncLaneFromSlot(lane, s);
          if (out.ok && out.applied) {
            await Bun.sleep(350);
            if (lane.page) await waitForDisplayReady(lane.page, s, 1500);
          }
          const now = Date.now();
          lane.lastUsedAt = now;
          s.lastUsedAt = now;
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
        let results: SimBatchStepResult[] = [];
        let frameBase64: string | undefined;
        let nodes: CanvasDomNode[] | undefined;
        let errors: string | undefined;
        let slotState: ReturnType<typeof serializeSlot> | undefined;
        await enqueueSlot(target.slot.id, async (s) => {
          const lane = laneForSlot(s);
          results = await runGroupedSimBatch(
            validatedSteps,
            (args, count) =>
              executeSimStep(s, args, {
                skipCapture: true,
                force: Boolean(body.force),
                timeoutMs: simBatchGroupTimeoutMs(count),
                groupedCount: count,
              }),
            () => {
              // A failed chain can still have changed the foreground route.
              s.currentRoute = null;
              syncLaneFromSlot(lane, s);
            },
          );
          if (body.capture) {
            if (!isSlotActiveOnLane(s)) {
              await ensureSlotActive(s, { skipCapture: true });
            }
            const cap = await captureSlotState(s, { includeErrors: Boolean(body.includeErrors) });
            if (cap) {
              frameBase64 = cap.png.toString("base64");
              nodes = cap.nodes;
              if (cap.errors !== undefined) errors = cap.errors;
            }
          }
          if (body.includeErrors && errors === undefined) {
            const errStep = await executeSimStep(s, ["get", "errors", "5"], { skipCapture: true });
            errors = errStep.output;
          }
          slotState = serializeSlot(s, false);
        });
        return Response.json({
          ok: results.every((r) => r.ok),
          results,
          ...(frameBase64 ? { frameBase64, pngBase64: frameBase64 } : {}),
          ...(nodes !== undefined ? { nodes } : {}),
          ...(errors !== undefined ? { errors } : {}),
          ...(slotState ? { slotState } : {}),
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
          batchStopsOnError: true,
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
      await ensureBridgeMeta();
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
