#!/usr/bin/env bun
/** Disposabl Proof v2 — Before/After Verification Proofs, Design Hill-Climb Sheets, and Hybrid Layer-2 CI Manifest Gates. */
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import {
  compileProofContract,
  evaluateProofConfidence,
  extractEmbeddedProofManifest,
  scanDiffForTampering,
  serializeEmbeddedProofManifest,
  type ClaimVerdict,
  type NetworkErrorV2,
  type ProofArtifactV2,
  type ProofManifestV2,
  type ProofProducer,
  type RedOnBaseResult,
  type StepTraceV2,
} from "@disposabl/kit/scripts/proof-contract";

const MARKER = "<!-- disposabl-verify-proof -->",
  CANVAS_URL = "http://127.0.0.1:7670",
  DEFAULT_SLOTS = "ios-17-pro,and-pixel-10,ios-duo-book",
  MAX_GITHUB_VIDEO_BYTES = 9.5 * 1024 * 1024;

type CanvasProducer = "agent-canvas" | "agent-web" | "dev-local" | "ci-smoke";
type CheckMetrics = ProofManifestV2["checks"];
export interface DesignIssue {
  severity: "P0" | "P1";
  kind:
    | "horizontal-overflow"
    | "clipped-text"
    | "small-touch-target"
    | "broken-image"
    | "blank-screen"
    | "console-error";
  tile: string;
  route: string;
  viewport: string;
  theme: "dark" | "light";
  selector?: string;
  detail: string;
}
export interface TileAudit {
  tile: string;
  route: string;
  viewport: string;
  theme: "dark" | "light";
  file: string;
  horizontalOverflowPx: number;
  clippedCount: number;
  smallTouchCount: number;
  brokenImages: number;
  blankScreen: boolean;
  consoleErrors: string[];
  issues: DesignIssue[];
}
export interface DesignAuditSummary {
  score: number;
  pass: boolean;
  tilesAudited: number;
  p0Count: number;
  p1Count: number;
  horizontalOverflows: number;
  clippedTextCount: number;
  smallTouchTargets: number;
  brokenImages: number;
  blankScreens: number;
  consoleErrors: number;
  issues: DesignIssue[];
}
export type ScriptStep =
  | { action: "goto"; url: string }
  | { action: "click"; selector?: string; text?: string; x?: number; y?: number }
  | { action: "type"; selector?: string; text: string; clear?: boolean }
  | { action: "scroll"; y?: number }
  | { action: "theme"; value: "dark" | "light" }
  | { action: "wait"; ms?: number }
  | { action: "snap"; label?: string }
  | { action: "reload" }
  | { action: "assertVisible"; selector?: string; text?: string }
  | { action: "assertText"; selector?: string; contains?: string; equals?: string }
  | { action: "assertAbsent"; selector?: string; text?: string }
  | { action: "assertUrl"; includes?: string; equals?: string }
  | { action: "assertNetwork"; urlIncludes: string; method?: string; status?: number };
export interface ViewportConfig {
  label: string;
  width: number;
  height: number;
  scale: number;
  mobile: boolean;
}
type ProofImage = {
  file: string;
  device: string;
  label: string;
  stage: "before" | "after";
  viewport?: { width: number; height: number; dpr: number };
  url?: string;
};
type ProofVideo = {
  file: string;
  label: string;
  bytes: number;
  durationSec: number | null;
  url?: string;
};
type StageResult = {
  ref: string;
  commitSha: string;
  fullSha: string;
  checks: CheckMetrics;
  images: ProofImage[];
  videoFile: string | null;
  designAudit: DesignAuditSummary | null;
  stepTrace: StepTraceV2[];
  networkErrors: NetworkErrorV2[];
  serverErrors: string[];
};

const getFlag = (argv: string[], name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[i + 1] : undefined;
};
const sha256Text = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const runCmd = (cmd: string[], cwd: string, timeoutMs = 180_000) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
  return {
    ok: r.exitCode === 0,
    code: r.exitCode,
    stdout: r.stdout.toString(),
    stderr: r.stderr.toString(),
  };
};
async function runCmdAsync(
  cmd: string[],
  cwd: string,
  timeoutMs = 180_000,
  env?: Record<string, string | undefined>,
) {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", ...(env ? { env } : {}) }),
    timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { ok: code === 0, code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}
function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const t = raw.trim();
  if (!t) return null;
  try {
    return JSON.parse(t) as Record<string, unknown>;
  } catch {
    const s = t.indexOf("{"),
      e = t.lastIndexOf("}");
    if (s >= 0 && e > s)
      try {
        return JSON.parse(t.slice(s, e + 1)) as Record<string, unknown>;
      } catch {}
    return null;
  }
}

export const shouldIgnoreConsoleError = (txt: string): boolean => /favicon\.ico/i.test(txt);
export const sha256File = (filePath: string): string =>
  new Bun.CryptoHasher("sha256").update(readFileSync(filePath)).digest("hex");
export const inferMimeType = (filePath: string): string =>
  ({
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
  })[extname(filePath).toLowerCase()] ?? "image/png";

export function parseViewport(raw?: string): ViewportConfig {
  if (raw === "desktop")
    return { label: "desktop", width: 1280, height: 800, scale: 1, mobile: false };
  if (raw === "tablet")
    return { label: "tablet", width: 768, height: 1024, scale: 2, mobile: true };
  const m = raw?.match(/^(\d{3,4})x(\d{3,4})$/i);
  if (m) {
    const w = Math.max(320, Math.min(1920, +m[1]!)),
      h = Math.max(480, Math.min(1400, +m[2]!)),
      mobile = w <= 600;
    return { label: `${w}x${h}`, width: w, height: h, scale: mobile ? 2 : 1, mobile };
  }
  return { label: "mobile", width: 390, height: 844, scale: 2, mobile: true };
}

export function parseStepsInput(raw: string | undefined, cwd: string): ScriptStep[] | null {
  if (!raw?.trim()) return null;
  let text = raw.trim();
  if (!text.startsWith("[")) {
    const f = resolve(cwd, text);
    if (!existsSync(f)) return null;
    text = readFileSync(f, "utf8");
  }
  try {
    const p = JSON.parse(text) as unknown;
    return Array.isArray(p)
      ? p.filter((s): s is ScriptStep =>
          Boolean(
            s && typeof s === "object" && typeof (s as { action?: unknown }).action === "string",
          ),
        )
      : null;
  } catch {
    return null;
  }
}

export function parseSceneScores(log: string): Array<readonly [number, number]> {
  const scores: Array<readonly [number, number]> = [];
  let sec = 0;
  for (const line of log.split("\n")) {
    const t = /pts_time:([\d.]+)/.exec(line);
    if (t) sec = Number(t[1]);
    const s = /lavfi\.scene_score=([\d.]+)/.exec(line);
    if (s) scores.push([sec, Number(s[1])]);
  }
  return scores;
}

export function keptDeadAirSegments(
  scores: ReadonlyArray<readonly [number, number]>,
  opts: { threshold?: number; leadSec?: number; holdSec?: number } = {},
): Array<readonly [number, number]> {
  const { threshold = 0.0003, leadSec = 0.35, holdSec = 0.45 } = opts,
    kept: Array<[number, number]> = [];
  for (const [sec, score] of scores) {
    if (score < threshold) continue;
    const start = Math.max(0, Number((sec - leadSec).toFixed(3))),
      end = Number((sec + holdSec).toFixed(3)),
      last = kept.at(-1);
    if (last && start <= last[1] + 0.08) last[1] = Math.max(last[1], end);
    else kept.push([start, end]);
  }
  return kept;
}

export function summarizeDesignAudit(tiles: TileAudit[]): DesignAuditSummary {
  const issues = tiles.flatMap((t) => t.issues),
    p0 = issues.filter((i) => i.severity === "P0").length,
    p1 = issues.filter((i) => i.severity === "P1").length;
  return {
    score: Math.max(0, Math.min(100, 100 - (p0 * 22 + p1 * 6))),
    pass: p0 === 0,
    tilesAudited: tiles.length,
    p0Count: p0,
    p1Count: p1,
    horizontalOverflows: tiles.filter((t) => t.horizontalOverflowPx > 2).length,
    clippedTextCount: tiles.reduce((s, t) => s + t.clippedCount, 0),
    smallTouchTargets: tiles.reduce((s, t) => s + t.smallTouchCount, 0),
    brokenImages: tiles.reduce((s, t) => s + t.brokenImages, 0),
    blankScreens: tiles.filter((t) => t.blankScreen).length,
    consoleErrors: tiles.reduce((s, t) => s + t.consoleErrors.length, 0),
    issues: issues.slice(0, 60),
  };
}

const findFreePort = () =>
  new Promise<number>((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rej);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      srv.close(() => res(typeof a === "object" && a ? a.port : 0));
    });
  });

function findChromeBinary(): string | null {
  for (const p of [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ])
    if (p && existsSync(p)) return p;
  for (const bin of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    const f = Bun.which(bin);
    if (f) return f;
  }
  for (const base of [
    join(homedir(), "Library", "Caches", "ms-playwright"),
    join(homedir(), ".cache", "ms-playwright"),
  ]) {
    if (!existsSync(base)) continue;
    for (const dir of readdirSync(base)
      .filter((d) => d.startsWith("chromium"))
      .sort()
      .reverse())
      for (const rel of [
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-linux/chrome",
        "chrome-linux64/chrome",
      ])
        if (existsSync(join(base, dir, rel))) return join(base, dir, rel);
  }
  return null;
}

const parseLabelsEnv = (): string[] => {
  try {
    const p = JSON.parse(process.env.PR_LABELS || "[]");
    return Array.isArray(p) ? p.map(String) : [];
  } catch {
    return [];
  }
};
const loadChecksFromFile = (
  filePath: string | undefined,
  cwd: string,
): Partial<CheckMetrics> | null => {
  if (!filePath) return null;
  const r = resolve(cwd, filePath);
  if (!existsSync(r)) return null;
  try {
    return JSON.parse(readFileSync(r, "utf8")) as Partial<CheckMetrics>;
  } catch {
    return null;
  }
};

function analyzeGitDiff(
  repoRoot: string,
  baseRef: string,
  prTitle?: string,
  prBody?: string,
  labels?: string[],
  headRef = "HEAD",
) {
  const gitDiff = (flag: string, timeoutMs: number) => {
    const r = runCmd(
      ["git", "diff", flag, ...(flag === "--name-only" ? ["--no-renames"] : []), baseRef, headRef],
      repoRoot,
      timeoutMs,
    );
    if (!r.ok)
      throw new Error(
        `git diff ${flag} ${baseRef} ${headRef} failed (exit ${r.code}): ${r.stderr.trim() || "unknown error"}`,
      );
    return r.stdout;
  };
  const changedFiles = gitDiff("--name-only", 15_000)
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
    diffOut = gitDiff("--unified=0", 20_000),
    statOut = gitDiff("--shortstat", 10_000);
  const linesChanged =
    Number(/(\d+)\s+insertion/.exec(statOut)?.[1] ?? 0) +
    Number(/(\d+)\s+deletion/.exec(statOut)?.[1] ?? 0);
  return {
    changedFiles,
    contract: compileProofContract({ changedFiles, prTitle, prBody, labels, linesChanged }),
    tamperingFindings: scanDiffForTampering(diffOut, changedFiles),
  };
}

class CdpSession {
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private listeners = new Map<string, Array<(p: Record<string, unknown>) => void>>();
  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
          method?: string;
          params?: Record<string, unknown>;
        };
        if (typeof m.id === "number") {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          if (p)
            m.error ? p.reject(new Error(m.error.message || "CDP error")) : p.resolve(m.result);
        } else if (m.method)
          for (const fn of this.listeners.get(m.method) ?? []) fn(m.params ?? {});
      } catch {}
    });
  }
  static async connect(wsUrl: string) {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("CDP WebSocket connect timed out")), 10_000);
      ws.addEventListener("open", () => {
        clearTimeout(t);
        res();
      });
      ws.addEventListener("error", () => {
        clearTimeout(t);
        rej(new Error("CDP WebSocket connection failed"));
      });
    });
    return new CdpSession(ws);
  }
  on(method: string, fn: (p: Record<string, unknown>) => void) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn]);
  }
  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((res, rej) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          res(v as T);
        },
        reject: (e) => {
          clearTimeout(t);
          rej(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval<T = unknown>(expression: string): Promise<T | null> {
    return (
      (
        await this.send<{ result?: { value?: T } }>("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        })
      )?.result?.value ?? null
    );
  }
  async savePng(outPath: string, captureBeyondViewport = false) {
    writeFileSync(
      outPath,
      Buffer.from(
        (
          await this.send<{ data: string }>("Page.captureScreenshot", {
            format: "png",
            ...(captureBeyondViewport ? { captureBeyondViewport: true } : {}),
          })
        ).data,
        "base64",
      ),
    );
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function withChromeCdp<T>(
  chromeBin: string,
  vp: ViewportConfig,
  fn: (cdp: CdpSession) => Promise<T>,
): Promise<T> {
  const port = await findFreePort(),
    profileDir = join(
      tmpdir(),
      `disposabl-cdp-${Date.now()}-${Math.floor(Math.random() * 10_000)}`,
    );
  mkdirSync(profileDir, { recursive: true });
  const chrome = Bun.spawn(
    [
      chromeBin,
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check",
      `--window-size=${vp.width},${vp.height}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  try {
    let wsUrl: string | null = null;
    for (let i = 0; i < 40 && !wsUrl; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(500),
        });
        if (r.ok)
          wsUrl =
            ((await r.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>).find(
              (t) => t.type === "page" && t.webSocketDebuggerUrl,
            )?.webSocketDebuggerUrl ?? null;
      } catch {}
      if (!wsUrl) await Bun.sleep(150);
    }
    if (!wsUrl) throw new Error("Timed out waiting for headless Chrome DevTools endpoint");
    const cdp = await CdpSession.connect(wsUrl);
    try {
      await Promise.all([
        cdp.send("Page.enable"),
        cdp.send("Runtime.enable"),
        cdp.send("Network.enable"),
      ]);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.scale,
        mobile: vp.mobile,
      });
      return await fn(cdp);
    } finally {
      cdp.close();
    }
  } finally {
    try {
      chrome.kill();
    } catch {}
    await Bun.sleep(100);
    rmSync(profileDir, { recursive: true, force: true });
  }
}

async function startLocalOneDev(
  appDir: string,
): Promise<{ url: string; getServerErrors: () => string[]; stop: () => void } | null> {
  const port = await findFreePort(),
    devProc = Bun.spawn(["bunx", "one", "dev", "--port", String(port)], {
      cwd: appDir,
      stdout: "ignore",
      stderr: "pipe",
    }),
    serverErrors: string[] = [];
  const rec = (raw: string) => {
    const l = raw.trim();
    if (l && /\b(?:error|exception|unhandled|fatal|crash)\b/i.test(l) && serverErrors.length < 40)
      serverErrors.push(l.slice(0, 240));
  };
  void (async () => {
    try {
      const reader = devProc.stderr.getReader(),
        dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (buf + dec.decode(value, { stream: true })).split("\n");
        buf = lines.pop() ?? "";
        lines.forEach(rec);
      }
      rec(buf + dec.decode());
    } catch {}
  })();
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${url}/`, { signal: AbortSignal.timeout(500) });
      if (r.ok || r.status < 500)
        return {
          url,
          getServerErrors: () => [...serverErrors],
          stop: () => {
            try {
              devProc.kill();
            } catch {}
          },
        };
    } catch {}
    await Bun.sleep(400);
  }
  try {
    devProc.kill();
  } catch {}
  return null;
}

async function waitForAppReady(cdp: CdpSession, maxMs = 8_000) {
  for (const start = Date.now(); Date.now() - start < maxMs;) {
    if (
      await cdp
        .eval<boolean>(
          `document.readyState === 'complete' && ((document.body?.innerText || '').trim().length > 0 || !!document.querySelector('canvas,svg,img,main,button,input'))`,
        )
        .catch(() => false)
    ) {
      await cdp.eval(`document.fonts?.ready?.then(() => true)`).catch(() => null);
      await Bun.sleep(160);
      return;
    }
    await Bun.sleep(150);
  }
}

async function runDomDesignAudit(
  cdp: CdpSession,
  meta: {
    tile: string;
    route: string;
    viewport: ViewportConfig;
    theme: "dark" | "light";
    file: string;
    consoleErrors: string[];
  },
): Promise<TileAudit> {
  const raw = await cdp
    .eval<{
      horizontalOverflowPx: number;
      clipped: Array<{ selector: string; text: string; dx: number; dy: number }>;
      smallTargets: Array<{ selector: string; text: string; w: number; h: number }>;
      brokenImages: Array<{ selector: string; src: string }>;
      blankScreen: boolean;
    }>(
      `(() => {
    const sel=el=>el?.id?'#'+el.id:el.tagName.toLowerCase()+(el.getAttribute?.('aria-label')?'[aria-label="'+el.getAttribute('aria-label').slice(0,32).replace(/"/g,'')+'"]':'');
    const horizontalOverflowPx=Math.max(0,Math.round((document.documentElement?.scrollWidth||0)-window.innerWidth)),clipped=[],smallTargets=[],brokenImages=[];
    const vis=el=>{const r=el.getBoundingClientRect();if(r.width<=0||r.height<=0||r.bottom<0||r.top>window.innerHeight)return null;const cs=getComputedStyle(el);return cs.visibility==='hidden'||cs.display==='none'||Number(cs.opacity)===0?null:{r,cs}};
    for(const el of document.querySelectorAll('h1,h2,h3,h4,p,span,button,a,label,[role="tab"]')){const v=vis(el);if(!v)continue;const txt=(el.textContent||'').trim().replace(/\\s+/g,' ');if(txt.length>=2&&(v.cs.overflowX==='hidden'||v.cs.overflowY==='hidden'||v.cs.textOverflow==='ellipsis')){const dx=Math.round(el.scrollWidth-el.clientWidth),dy=Math.round(el.scrollHeight-el.clientHeight);if(((dx>6&&v.cs.textOverflow!=='ellipsis')||dy>6)&&clipped.length<8)clipped.push({selector:sel(el),text:txt.slice(0,40),dx,dy})}}
    if(window.innerWidth<=600)for(const el of document.querySelectorAll('button,a,[role="button"],[role="tab"],input,select')){const v=vis(el);if(v&&(v.r.width<32||v.r.height<32)&&smallTargets.length<6)smallTargets.push({selector:sel(el),text:(el.getAttribute('aria-label')||el.textContent||'').trim().slice(0,32),w:Math.round(v.r.width),h:Math.round(v.r.height)})}
    for(const img of document.querySelectorAll('img')){const r=img.getBoundingClientRect();if((r.width>0||r.height>0)&&img.complete&&img.naturalWidth===0&&brokenImages.length<6)brokenImages.push({selector:sel(img),src:(img.getAttribute('src')||'').slice(0,60)})}
    return{horizontalOverflowPx,clipped,smallTargets,brokenImages,blankScreen:(document.body?.innerText||'').trim().length===0&&!document.querySelector('canvas,svg,img,video')}
  })()`,
    )
    .catch(() => null);
  const issues: DesignIssue[] = [],
    base = { tile: meta.tile, route: meta.route, viewport: meta.viewport.label, theme: meta.theme };
  if (raw?.blankScreen)
    issues.push({
      ...base,
      severity: "P0",
      kind: "blank-screen",
      detail: "Rendered viewport appears blank.",
    });
  if ((raw?.horizontalOverflowPx ?? 0) > 2)
    issues.push({
      ...base,
      severity: "P0",
      kind: "horizontal-overflow",
      detail: `Horizontal overflow ${raw!.horizontalOverflowPx}px at ${meta.viewport.width}px.`,
    });
  for (const img of raw?.brokenImages ?? [])
    issues.push({
      ...base,
      severity: "P0",
      kind: "broken-image",
      selector: img.selector,
      detail: `Broken image (${img.src || "empty src"}).`,
    });
  for (const err of meta.consoleErrors)
    issues.push({ ...base, severity: "P0", kind: "console-error", detail: err.slice(0, 180) });
  for (const c of raw?.clipped ?? [])
    issues.push({
      ...base,
      severity: "P1",
      kind: "clipped-text",
      selector: c.selector,
      detail: `Clipped text "${c.text}" (dx=${c.dx}px, dy=${c.dy}px).`,
    });
  for (const s of raw?.smallTargets ?? [])
    issues.push({
      ...base,
      severity: "P1",
      kind: "small-touch-target",
      selector: s.selector,
      detail: `Touch target "${s.text || s.selector}" is ${s.w}x${s.h}px (<32px).`,
    });
  return {
    ...meta,
    viewport: meta.viewport.label,
    horizontalOverflowPx: raw?.horizontalOverflowPx ?? 0,
    clippedCount: raw?.clipped.length ?? 0,
    smallTouchCount: raw?.smallTargets.length ?? 0,
    brokenImages: raw?.brokenImages.length ?? 0,
    blankScreen: raw?.blankScreen ?? false,
    consoleErrors: [...meta.consoleErrors],
    issues,
  };
}

function attachConsoleErrorListener(cdp: CdpSession, onError: (msg: string) => void) {
  cdp.on("Runtime.exceptionThrown", (p) =>
    onError(
      String((p.exceptionDetails as { text?: string } | undefined)?.text ?? "Uncaught exception"),
    ),
  );
  cdp.on("Runtime.consoleAPICalled", (p) => {
    if (p.type !== "error") return;
    const txt = (Array.isArray(p.args) ? p.args : [])
      .map((a: unknown) =>
        String(
          (a as { value?: unknown; description?: unknown })?.value ??
            (a as { description?: unknown })?.description ??
            "",
        ),
      )
      .join(" ");
    if (!shouldIgnoreConsoleError(txt)) onError(txt);
  });
}

async function resolveClickTarget(
  cdp: CdpSession,
  step: { selector?: string; text?: string; x?: number; y?: number },
): Promise<{ x: number; y: number } | null> {
  if (typeof step.x === "number" && typeof step.y === "number") return { x: step.x, y: step.y };
  if (step.selector)
    return cdp.eval(
      `(() => { const el=document.querySelector(${JSON.stringify(step.selector)}); if(!el)return null; el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect(); return r.width>0&&r.height>0?{x:r.left+r.width/2,y:r.top+r.height/2}:null; })()`,
    );
  if (step.text)
    return cdp.eval(
      `(() => { const n=${JSON.stringify(step.text.trim().toLowerCase())},els=[...document.querySelectorAll('button,a,[role="button"],[role="tab"],label')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}),lbl=e=>[(e.getAttribute('aria-label')||'').trim().toLowerCase(),(e.textContent||'').trim().replace(/\\s+/g,' ').toLowerCase()],p=els.find(e=>lbl(e).some(v=>v===n))||els.find(e=>lbl(e).some(v=>v.includes(n))); if(!p)return null; p.scrollIntoView({block:'center'}); const r=p.getBoundingClientRect(); return{x:r.left+r.width/2,y:r.top+r.height/2}; })()`,
    );
  return null;
}

const capturePageStateFingerprint = async (cdp: CdpSession) =>
  (await cdp
    .eval<string>(
      `(() => { const aria=[...document.querySelectorAll('[aria-expanded],[aria-selected],[aria-checked],[aria-pressed],[aria-current],[role="dialog"],[open]')].slice(0,40).map(e=>[e.tagName,e.getAttribute('aria-expanded'),e.getAttribute('aria-selected'),e.getAttribute('aria-checked'),e.getAttribute('aria-pressed'),e.getAttribute('aria-current'),e.hasAttribute('open')]),inputs=[...document.querySelectorAll('input,select,textarea')].slice(0,30).map(e=>e.type==='checkbox'||e.type==='radio'?Boolean(e.checked):String(e.value??'').slice(0,40)),text=document.body?.innerText||''; return JSON.stringify({href:location.href,len:text.length,head:text.slice(0,400),nodes:document.querySelectorAll('*').length,active:document.activeElement?.tagName??'',aria,inputs}); })()`,
    )
    .catch(() => null)) ?? "";

async function captureWebStage(opts: {
  repoRoot: string;
  outDir: string;
  stage: "before" | "after";
  viewport: ViewportConfig;
  routes: string[] | null;
  steps: ScriptStep[] | null;
  baseUrl: string;
  recordVideo?: boolean;
  captureScreenshots?: boolean;
}) {
  const {
      repoRoot,
      outDir,
      stage,
      viewport,
      routes,
      steps,
      recordVideo = false,
      captureScreenshots = true,
    } = opts,
    chromeBin = findChromeBinary();
  const empty = {
    videoFile: null as string | null,
    images: [] as ProofImage[],
    consoleErrors: null as number | null,
    designAudit: null as DesignAuditSummary | null,
    stepTrace: [] as StepTraceV2[],
    networkErrors: [] as NetworkErrorV2[],
    assertionsPassed: 0,
    assertionsFailed: 0,
  };
  if (!chromeBin) return empty;

  const ffmpeg = recordVideo ? Bun.which("ffmpeg") : null,
    shouldRecord = Boolean(recordVideo && ffmpeg),
    baseUrl = opts.baseUrl.replace(/\/+$/, ""),
    shotDir = join(outDir, stage);
  const framesDir = shouldRecord
    ? join(
        tmpdir(),
        `disposabl-frames-${stage}-${Date.now()}-${Math.floor(Math.random() * 10_000)}`,
      )
    : null;
  if (captureScreenshots) mkdirSync(shotDir, { recursive: true });
  if (framesDir) mkdirSync(framesDir, { recursive: true });
  const images: ProofImage[] = [],
    frames: Array<{ file: string; tsMs: number }> = [],
    tileAudits: TileAudit[] = [],
    stepTrace: StepTraceV2[] = [];
  const networkLog: Array<{ url: string; status: number; method: string; tsOffsetMs: number }> = [],
    networkErrors: NetworkErrorV2[] = [],
    reqMethods = new Map<string, string>();
  let consoleErrorCount = 0,
    stepErrors: string[] = [],
    assertionsPassed = 0,
    assertionsFailed = 0,
    seq = 0;
  const startMs = performance.now(),
    vpMeta = { width: viewport.width, height: viewport.height, dpr: viewport.scale },
    videoOut = join(outDir, `${stage}-raw.mp4`);

  try {
    await withChromeCdp(chromeBin, viewport, async (cdp) => {
      cdp.on("Network.requestWillBeSent", (p) => {
        if (typeof p.requestId === "string")
          reqMethods.set(
            p.requestId,
            String((p.request as { method?: string } | undefined)?.method ?? "GET"),
          );
      });
      cdp.on("Network.responseReceived", (p) => {
        const resp = p.response as { url?: string; status?: number } | undefined,
          url = String(resp?.url ?? ""),
          status = Number(resp?.status ?? 0);
        const method = reqMethods.get(String(p.requestId ?? "")) ?? "GET",
          tsOffsetMs = Math.round(performance.now() - startMs);
        networkLog.push({ url, status, method, tsOffsetMs });
        if (status >= 400 && !shouldIgnoreConsoleError(url))
          networkErrors.push({ url: url.slice(0, 220), status, method, tsOffsetMs });
      });
      attachConsoleErrorListener(cdp, (msg) => {
        consoleErrorCount++;
        stepErrors.push(msg);
      });

      let currentRoute = routes?.[0] ?? "/",
        currentTheme: "dark" | "light" = "dark";
      const pushFrame = (b64: string, tsSec?: number) => {
        if (!framesDir) return;
        const file = join(framesDir, `frame-${String(seq++).padStart(5, "0")}.jpg`);
        writeFileSync(file, Buffer.from(b64, "base64"));
        frames.push({ file, tsMs: tsSec ? tsSec * 1000 : performance.now() });
      };
      if (shouldRecord)
        cdp.on("Page.screencastFrame", (p) => {
          if (typeof p.sessionId === "number")
            void cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => null);
          if (typeof p.data === "string")
            pushFrame(p.data, (p.metadata as { timestamp?: number } | undefined)?.timestamp);
        });
      const setTheme = async (value: "dark" | "light") => {
        currentTheme = value;
        await cdp.send("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value }],
        });
      };
      const clickAt = async (pt: { x: number; y: number }) => {
        for (const type of ["mousePressed", "mouseReleased"])
          await cdp.send("Input.dispatchMouseEvent", {
            type,
            x: Math.round(pt.x),
            y: Math.round(pt.y),
            button: "left",
            clickCount: 1,
          });
      };
      const captureShot = async (slug: string) => {
        if (shouldRecord) {
          const jpg = await cdp
            .send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 92 })
            .catch(() => null);
          if (jpg?.data) pushFrame(jpg.data);
        }
        const pngPath = join(shotDir, `${slug}.png`);
        if (captureScreenshots) {
          await cdp.savePng(pngPath);
          images.push({
            file: pngPath,
            device: slug,
            label: `${stage.toUpperCase()} · ${slug}`,
            stage,
            viewport: vpMeta,
          });
        }
        tileAudits.push(
          await runDomDesignAudit(cdp, {
            tile: slug,
            route: currentRoute,
            viewport,
            theme: currentTheme,
            file: pngPath,
            consoleErrors: stepErrors,
          }),
        );
        stepErrors = [];
      };
      const scrollPage = async (targetY: number, smooth = false) =>
        (await cdp
          .eval<{ scrolled: boolean; effectDetected: boolean }>(
            `(() => { const y=${Math.max(0, Math.round(targetY))},behavior=${smooth ? "'smooth'" : "'instant'"},doc=document.scrollingElement||document.documentElement; let t=doc&&doc.scrollHeight>doc.clientHeight+4?doc:null; if(!t){let best=null,span=0;for(const el of document.querySelectorAll('*')){const cs=getComputedStyle(el);if(cs.display==='none'||cs.visibility==='hidden'||!['auto','scroll','overlay'].includes(cs.overflowY))continue;const s=el.scrollHeight-el.clientHeight;if(s>4&&s>span&&el.clientHeight>80&&el.clientWidth>80){best=el;span=s}}t=best} if(!t)return{scrolled:false,effectDetected:false}; const b=t.scrollTop,next=Math.min(y,Math.max(0,t.scrollHeight-t.clientHeight)); (t===doc?window:t).scrollTo({top:next,behavior}); return{scrolled:true,effectDetected:behavior==='smooth'?next!==b:Math.abs(t.scrollTop-b)>0}; })()`,
          )
          .catch(() => null)) ?? { scrolled: false, effectDetected: false };

      await setTheme("dark");
      await cdp.send("Page.navigate", { url: `${baseUrl}${currentRoute}` });
      await waitForAppReady(cdp);
      if (shouldRecord)
        await cdp.send("Page.startScreencast", { format: "jpeg", quality: 90, everyNthFrame: 1 });
      await captureShot(`${viewport.label}-dark`);

      if (steps?.length) {
        let snapIdx = 1;
        for (const [idx, step] of steps.entries()) {
          const tsOffsetMs = Math.round(performance.now() - startMs);
          const recordAssert = (ok: boolean, target: string | undefined, detail: string) => {
            if (stage === "after") ok ? assertionsPassed++ : assertionsFailed++;
            stepTrace.push({
              index: idx,
              action: step.action,
              target,
              ok: stage !== "after" || ok,
              detail,
              tsOffsetMs,
            });
          };
          const runWithEffect = async (fn: () => Promise<void>, waitMs: number) => {
            const beforeFp = await capturePageStateFingerprint(cdp),
              netBefore = networkLog.length;
            await fn();
            await Bun.sleep(waitMs);
            const afterFp = await capturePageStateFingerprint(cdp);
            return (beforeFp !== "" && afterFp !== beforeFp) || networkLog.length > netBefore;
          };
          if (step.action === "goto" || step.action === "reload") {
            if (step.action === "goto") {
              currentRoute = step.url.startsWith("/") ? step.url : `/${step.url}`;
              await cdp.send("Page.navigate", { url: `${baseUrl}${currentRoute}` });
            } else await cdp.send("Page.reload", { ignoreCache: true });
            await waitForAppReady(cdp, 6_000);
            stepTrace.push({
              index: idx,
              action: step.action,
              ...(step.action === "goto" ? { target: currentRoute } : {}),
              ok: true,
              tsOffsetMs,
            });
          } else if (step.action === "click") {
            const target = step.selector ?? step.text ?? `${step.x},${step.y}`,
              pt = await resolveClickTarget(cdp, step);
            if (pt) {
              const eff = await runWithEffect(() => clickAt(pt), shouldRecord ? 450 : 300);
              stepTrace.push({
                index: idx,
                action: "click",
                target,
                ok: true,
                effectDetected: eff,
                ...(eff ? {} : { detail: `No DOM/URL/network change after clicking ${target}` }),
                tsOffsetMs,
              });
            } else
              stepTrace.push({
                index: idx,
                action: "click",
                target,
                ok: stage !== "after",
                effectDetected: false,
                detail: `Not found: ${target}`,
                tsOffsetMs,
              });
          } else if (step.action === "type") {
            const pt = step.selector
              ? await resolveClickTarget(cdp, { selector: step.selector })
              : { x: 0, y: 0 };
            if (pt) {
              const eff = await runWithEffect(
                async () => {
                  if (step.selector) await clickAt(pt);
                  if (step.clear)
                    await cdp.eval(
                      `(() => { const a=document.activeElement; if(a&&'value' in a){a.value='';a.dispatchEvent(new Event('input',{bubbles:true}))} })()`,
                    );
                  await cdp.send("Input.insertText", { text: step.text });
                },
                shouldRecord ? 300 : 150,
              );
              stepTrace.push({
                index: idx,
                action: "type",
                target: step.selector,
                ok: true,
                effectDetected: eff,
                tsOffsetMs,
              });
            } else
              stepTrace.push({
                index: idx,
                action: "type",
                target: step.selector,
                ok: stage !== "after",
                effectDetected: false,
                detail: `Not found: ${step.selector}`,
                tsOffsetMs,
              });
          } else if (step.action === "scroll") {
            const r = await scrollPage(typeof step.y === "number" ? step.y : 480);
            if (shouldRecord) await Bun.sleep(300);
            stepTrace.push({
              index: idx,
              action: "scroll",
              ok: stage !== "after" || r.scrolled,
              effectDetected: r.effectDetected,
              ...(r.scrolled ? {} : { detail: "No scrollable container found" }),
              tsOffsetMs,
            });
          } else if (step.action === "theme") {
            await setTheme(step.value);
            await Bun.sleep(shouldRecord ? 400 : 150);
            stepTrace.push({
              index: idx,
              action: "theme",
              target: step.value,
              ok: true,
              tsOffsetMs,
            });
          } else if (step.action === "wait") {
            await Bun.sleep(Math.min(5_000, Math.max(50, step.ms ?? 250)));
            stepTrace.push({ index: idx, action: "wait", ok: true, tsOffsetMs });
          } else if (step.action === "snap") {
            const slug = `${viewport.label}-${(step.label || `step-${snapIdx++}`).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
            await captureShot(slug);
            stepTrace.push({ index: idx, action: "snap", target: slug, ok: true, tsOffsetMs });
          } else if (step.action === "assertVisible" || step.action === "assertAbsent") {
            const present = Boolean(
              await cdp.eval<boolean>(
                step.selector
                  ? `(() => { const el=document.querySelector(${JSON.stringify(step.selector)}); if(!el)return false; const r=el.getBoundingClientRect(),cs=getComputedStyle(el); return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none'&&Number(cs.opacity)!==0; })()`
                  : `(document.body?.innerText||'').toLowerCase().includes(${JSON.stringify((step.text ?? "").toLowerCase())})`,
              ),
            );
            recordAssert(
              step.action === "assertVisible" ? present : !present,
              step.selector ?? step.text,
              present ? "Visible" : "Absent",
            );
          } else if (step.action === "assertText") {
            const actual =
              (await cdp.eval<string>(
                step.selector
                  ? `(document.querySelector(${JSON.stringify(step.selector)})?.textContent||'').trim()`
                  : `(document.body?.innerText||'').trim()`,
              )) ?? "";
            recordAssert(
              (step.equals === undefined || actual === step.equals) &&
                (step.contains === undefined || actual.includes(step.contains)),
              step.selector ?? "body",
              actual.slice(0, 80),
            );
          } else if (step.action === "assertUrl") {
            const href = (await cdp.eval<string>("location.href")) ?? "";
            recordAssert(
              (step.equals === undefined || href === step.equals) &&
                (step.includes === undefined || href.includes(step.includes)),
              step.equals ?? step.includes,
              href,
            );
          } else if (step.action === "assertNetwork") {
            const ok = networkLog.some(
              (n) =>
                n.url.includes(step.urlIncludes) &&
                (!step.method || n.method.toUpperCase() === step.method.toUpperCase()) &&
                (step.status === undefined
                  ? n.status >= 200 && n.status < 400
                  : n.status === step.status),
            );
            recordAssert(ok, step.urlIncludes, ok ? "Matched" : `Missing ${step.urlIncludes}`);
          }
        }
        await captureShot(`${viewport.label}-final-${currentTheme}`);
      } else {
        if (shouldRecord) {
          await Bun.sleep(500);
          await scrollPage(480, true);
          await Bun.sleep(400);
        }
        for (const r of (routes ?? []).slice(1, 4)) {
          currentRoute = r.startsWith("/") ? r : `/${r}`;
          await cdp.send("Page.navigate", { url: `${baseUrl}${currentRoute}` });
          await waitForAppReady(cdp, 6_000);
          await captureShot(
            `${viewport.label}-${r.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "view"}`,
          );
          if (shouldRecord) await Bun.sleep(450);
        }
        await setTheme("light");
        await Bun.sleep(shouldRecord ? 450 : 150);
        await captureShot(`${viewport.label}-light`);
        if (shouldRecord) await Bun.sleep(500);
      }
      if (shouldRecord) await cdp.send("Page.stopScreencast").catch(() => null);
    });

    let videoFile: string | null = null;
    if (shouldRecord && ffmpeg && framesDir && frames.length >= 2) {
      const concat = [
        "ffconcat version 1.0",
        ...frames.flatMap((f, i) => [
          `file '${f.file.replace(/'/g, "'\\''")}'`,
          `duration ${(i < frames.length - 1 ? Math.max(0.016, Math.min(2.0, (frames[i + 1]!.tsMs - f.tsMs) / 1000)) : 0.45).toFixed(4)}`,
        ]),
        `file '${frames.at(-1)!.file.replace(/'/g, "'\\''")}'`,
      ];
      const concatFile = join(framesDir, "concat.txt");
      writeFileSync(concatFile, `${concat.join("\n")}\n`);
      if (
        runCmd(
          [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            concatFile,
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
            "-fps_mode",
            "cfr",
            "-r",
            "30",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-color_range",
            "tv",
            "-movflags",
            "+faststart",
            "-an",
            videoOut,
          ],
          repoRoot,
          120_000,
        ).ok &&
        existsSync(videoOut) &&
        statSync(videoOut).size > 0
      )
        videoFile = videoOut;
    }
    return {
      videoFile,
      images,
      consoleErrors: consoleErrorCount,
      designAudit: tileAudits.length ? summarizeDesignAudit(tileAudits) : null,
      stepTrace,
      networkErrors,
      assertionsPassed,
      assertionsFailed,
    };
  } catch (err) {
    console.warn(
      `[verify-proof] Web capture skipped (${stage}):`,
      err instanceof Error ? err.message : err,
    );
    return { ...empty, images, stepTrace, networkErrors, assertionsPassed, assertionsFailed };
  } finally {
    if (framesDir) rmSync(framesDir, { recursive: true, force: true });
  }
}

async function buildContactSheet(
  tiles: Array<{ file: string; label: string; ok: boolean; issueSummary?: string }>,
  outPath: string,
): Promise<boolean> {
  const valid = tiles.filter((t) => existsSync(t.file)),
    chromeBin = findChromeBinary();
  if (!valid.length || !chromeBin) return false;
  const cols = valid.length <= 2 ? valid.length : valid.length <= 4 ? 2 : 3,
    rows = Math.ceil(valid.length / cols),
    cellW = 460,
    cellH = 540,
    gap = 16,
    pad = 20;
  const sheetW = cols * cellW + (cols - 1) * gap + pad * 2,
    sheetH = rows * (cellH + 44) + (rows - 1) * gap + pad * 2;
  const esc = (s: string) =>
    s.replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
    );
  const cards = valid
    .map(
      (t) =>
        `<div class="c"><div class="h"><span>${esc(t.label)}</span><span style="color:${t.ok ? "#34d399" : "#fbbf24"}">${esc(t.issueSummary ?? (t.ok ? "OK" : "WARN"))}</span></div><div class="f"><img src="data:${inferMimeType(t.file)};base64,${readFileSync(t.file).toString("base64")}"/></div></div>`,
    )
    .join("");
  const htmlFile = join(tmpdir(), `disposabl-sheet-${Date.now()}.html`);
  writeFileSync(
    htmlFile,
    `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0;padding:0}body{background:#0b0e14;color:#e6edf3;font:600 12px system-ui,sans-serif;padding:${pad}px;width:${sheetW}px;height:${sheetH}px;overflow:hidden}.g{display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:${gap}px}.c{background:#121721;border:1px solid #262f3f;border-radius:12px;overflow:hidden}.h{height:44px;padding:0 12px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #262f3f;background:#161b26}.f{width:${cellW}px;height:${cellH}px;background:#080a0f;display:flex;align-items:center;justify-content:center;padding:8px}.f img{max-width:100%;max-height:100%;object-fit:contain;border-radius:6px}</style></head><body><div class="g">${cards}</div></body></html>`,
  );
  try {
    await withChromeCdp(
      chromeBin,
      {
        label: "sheet",
        width: Math.min(1920, sheetW),
        height: Math.min(2400, sheetH),
        scale: 1,
        mobile: false,
      },
      async (cdp) => {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: sheetW,
          height: sheetH,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.send("Page.navigate", { url: `file://${htmlFile}` });
        await Bun.sleep(250);
        await cdp.savePng(outPath, true);
      },
    );
    return existsSync(outPath) && statSync(outPath).size > 0;
  } finally {
    rmSync(htmlFile, { force: true });
  }
}

async function runDesignSheetProbe(opts: {
  outDir: string;
  stage: "before" | "after";
  baseUrl: string;
  routes: string[];
  viewports: ViewportConfig[];
  themes: Array<"dark" | "light">;
}) {
  const { outDir, stage, baseUrl, routes, viewports, themes } = opts,
    chromeBin = findChromeBinary();
  if (!chromeBin)
    throw new Error("Chrome/Chromium binary not found; cannot capture contact sheet.");
  const shotDir = join(outDir, "sheet", stage),
    tiles: TileAudit[] = [],
    cleanUrl = baseUrl.replace(/\/+$/, "");
  mkdirSync(shotDir, { recursive: true });
  for (const vp of viewports) {
    await withChromeCdp(chromeBin, vp, async (cdp) => {
      let errs: string[] = [];
      attachConsoleErrorListener(cdp, (msg) => errs.push(msg));
      for (const route of routes) {
        const normRoute = route.startsWith("/") ? route : `/${route}`;
        for (const theme of themes) {
          errs = [];
          await cdp.send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-color-scheme", value: theme }],
          });
          await cdp.send("Page.navigate", { url: `${cleanUrl}${normRoute}` });
          await waitForAppReady(cdp, 8_000);
          const tileName = `${vp.label}-${normRoute.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "home"}-${theme}`,
            pngPath = join(shotDir, `${tileName}.png`);
          await cdp.savePng(pngPath);
          tiles.push(
            await runDomDesignAudit(cdp, {
              tile: tileName,
              route: normRoute,
              viewport: vp,
              theme,
              file: pngPath,
              consoleErrors: errs,
            }),
          );
        }
      }
    });
  }
  const audit = summarizeDesignAudit(tiles),
    sheetPath = join(outDir, stage === "after" ? "sheet.png" : "sheet-before.png");
  const built = await buildContactSheet(
    tiles.map((t) => ({
      file: t.file,
      label: `${t.viewport} · ${t.route} · ${t.theme}`,
      ok: t.issues.length === 0,
      issueSummary: t.issues.length
        ? `${t.issues.length} issue${t.issues.length === 1 ? "" : "s"}`
        : "OK",
    })),
    sheetPath,
  );
  return { tiles, audit, sheetPath: built ? sheetPath : null };
}

function prepareProofVideo(opts: {
  repoRoot: string;
  outDir: string;
  srcPath: string | null;
  label: string;
  maxSeconds?: number;
  maxBytes?: number;
}): ProofVideo | null {
  const { repoRoot, outDir, srcPath, label, maxSeconds, maxBytes } = opts;
  if (!srcPath || !existsSync(srcPath) || statSync(srcPath).size === 0) return null;
  const finalPath = join(outDir, "proof.mp4"),
    byteLimit = maxBytes ?? MAX_GITHUB_VIDEO_BYTES,
    ffmpeg = Bun.which("ffmpeg");
  if (
    statSync(srcPath).size <= byteLimit &&
    !maxSeconds &&
    extname(srcPath).toLowerCase() === ".mp4"
  ) {
    if (srcPath !== finalPath) copyFileSync(srcPath, finalPath);
  } else if (ffmpeg) {
    let ok = false;
    for (const { crf, maxH } of [
      { crf: 24, maxH: 1080 },
      { crf: 29, maxH: 840 },
      { crf: 33, maxH: 680 },
    ]) {
      const args = [
        ffmpeg,
        "-y",
        "-i",
        srcPath,
        ...(maxSeconds ? ["-t", String(maxSeconds)] : []),
        "-vf",
        `scale=-2:'min(${maxH},ih)',scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`,
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        String(crf),
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        finalPath,
      ];
      if (
        runCmd(args, repoRoot, 120_000).ok &&
        existsSync(finalPath) &&
        statSync(finalPath).size > 0 &&
        statSync(finalPath).size <= byteLimit
      ) {
        ok = true;
        break;
      }
    }
    if (!ok) return null;
  } else return null;
  const durRes = Bun.which("ffprobe")
    ? runCmd(
        [
          "ffprobe",
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "default=noprint_wrappers=1:nokey=1",
          finalPath,
        ],
        repoRoot,
        15_000,
      )
    : null;
  const dur = durRes?.ok ? Number(durRes.stdout.trim()) : NaN;
  return {
    file: finalPath,
    label,
    bytes: statSync(finalPath).size,
    durationSec: Number.isFinite(dur) && dur > 0 ? Number(dur.toFixed(1)) : null,
  };
}

async function canvasApi<T = Record<string, unknown>>(
  path: string,
  body?: unknown,
  timeoutMs = 60_000,
): Promise<T | null> {
  try {
    const res = await fetch(`${CANVAS_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      ...(body !== undefined
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? ((await res.json().catch(() => ({}))) as T) : null;
  } catch {
    return null;
  }
}

async function captureDisposablCanvas(
  repoRoot: string,
  outDir: string,
  stage: "before" | "after",
  slots: string,
  devUrl: string,
  recordVideo: boolean,
) {
  if (!(await canvasApi("/health", undefined, 1500)))
    return {
      consoleErrors: null as number | null,
      images: [] as ProofImage[],
      videoFile: null as string | null,
    };
  await canvasApi("/api/load", { target: new URL(devUrl).port, slots });
  await Bun.sleep(2000);
  const errRes = await canvasApi<{ results?: Array<{ output?: string }> }>(
    "/api/sim",
    { slots, args: ["get", "errors", "5"] },
    20_000,
  );
  const consoleErrors = errRes?.results
    ? errRes.results.reduce(
        (n, r) =>
          n +
          (r.output || "")
            .split("\n")
            .map((l) => l.trim())
            .filter(
              (l) =>
                l &&
                !/0 errors|no errors|clean/i.test(l) &&
                /error|exception|uncaught|failed/i.test(l),
            ).length,
        0,
      )
    : null;
  const shotDir = join(outDir, stage);
  mkdirSync(shotDir, { recursive: true });
  await canvasApi("/api/capture", { slots, dir: shotDir });
  let videoFile: string | null = null;
  if (recordVideo) {
    const firstSlot = slots === "all" ? "ios-17-pro" : slots.split(",")[0]?.trim() || "ios-17-pro",
      raw = join(outDir, `${stage}-canvas.mp4`);
    const bin = existsSync(join(repoRoot, "scripts/disposabl-canvas.ts"))
      ? [process.execPath, join(repoRoot, "scripts/disposabl-canvas.ts")]
      : ["disposabl-canvas"];
    if (
      runCmd([...bin, "record", firstSlot, "--output", raw, "--duration", "5"], repoRoot, 60_000)
        .ok &&
      existsSync(raw) &&
      statSync(raw).size > 0
    )
      videoFile = raw;
  }
  const images: ProofImage[] = existsSync(shotDir)
    ? readdirSync(shotDir)
        .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
        .sort()
        .map((f) => {
          const d = f.replace(/\.(png|jpe?g|webp)$/i, "");
          return {
            file: join(shotDir, f),
            device: d,
            label: `${stage.toUpperCase()} · ${d}`,
            stage,
          };
        })
    : [];
  return { consoleErrors, images, videoFile };
}

const beforeCacheEntryDir = (
  cacheDir: string,
  baseSha: string,
  vp: ViewportConfig,
  routes: string[] | null,
  steps: ScriptStep[] | null,
  beforeUrl: string,
) =>
  join(
    cacheDir,
    `${baseSha.slice(0, 12)}-${sha256Text(`${vp.label}|${(routes ?? ["/"]).join(",")}|${JSON.stringify(steps ?? [])}|${beforeUrl}`).slice(0, 12)}`,
  );

function loadCachedBeforeStage(
  entryDir: string,
  outDir: string,
  ref: string,
  fullSha: string,
): StageResult | null {
  const metaFile = join(entryDir, "meta.json");
  if (!existsSync(metaFile)) return null;
  try {
    const cached = JSON.parse(readFileSync(metaFile, "utf8")) as StageResult,
      shotDir = join(outDir, "before"),
      images: ProofImage[] = [];
    mkdirSync(shotDir, { recursive: true });
    for (const img of cached.images) {
      const src = join(entryDir, basename(img.file));
      if (!existsSync(src)) return null;
      const dst = join(shotDir, basename(img.file));
      copyFileSync(src, dst);
      images.push({ ...img, file: dst });
    }
    return { ...cached, ref, fullSha, commitSha: fullSha.slice(0, 7), images, videoFile: null };
  } catch {
    return null;
  }
}
const saveCachedBeforeStage = (entryDir: string, stage: StageResult) => {
  try {
    mkdirSync(entryDir, { recursive: true });
    for (const img of stage.images)
      if (existsSync(img.file)) copyFileSync(img.file, join(entryDir, basename(img.file)));
    writeFileSync(join(entryDir, "meta.json"), JSON.stringify(stage, null, 2));
  } catch {}
};

async function withBaseWorktree<T>(
  repoRoot: string,
  baseRef: string,
  fn: (wtDir: string) => Promise<T>,
): Promise<T | null> {
  if (!runCmd(["git", "rev-parse", "--verify", baseRef], repoRoot, 10_000).ok) return null;
  const wtDir = join(tmpdir(), `disposabl-verify-before-${Date.now()}`);
  if (!runCmd(["git", "worktree", "add", "--detach", wtDir, baseRef], repoRoot, 30_000).ok)
    return null;
  try {
    for (const rel of [
      "node_modules",
      "apps/app/node_modules",
      "packages/backend/node_modules",
      "packages/cli/node_modules",
    ]) {
      const src = join(repoRoot, rel),
        dst = join(wtDir, rel);
      if (existsSync(src) && !existsSync(dst)) {
        mkdirSync(resolve(dst, ".."), { recursive: true });
        symlinkSync(src, dst, "dir");
      }
    }
    return await fn(wtDir);
  } finally {
    runCmd(["git", "worktree", "remove", "--force", wtDir], repoRoot, 20_000);
    rmSync(wtDir, { recursive: true, force: true });
  }
}

async function runRedOnBaseCheck(
  repoRoot: string,
  baseRef: string,
  changedFiles: string[],
): Promise<RedOnBaseResult> {
  const changedTests = changedFiles.filter(
    (f) =>
      /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(f) &&
      !f.endsWith(".one.test.ts") &&
      existsSync(join(repoRoot, f)),
  );
  if (!changedTests.length)
    return {
      checked: false,
      passed: true,
      testedFiles: [],
      detail: "No unit test files modified for red-on-base check.",
    };
  const result = await withBaseWorktree(repoRoot, baseRef, async (wtDir) => {
    for (const rel of changedTests) {
      const dst = join(wtDir, rel);
      mkdirSync(resolve(dst, ".."), { recursive: true });
      writeFileSync(dst, readFileSync(join(repoRoot, rel)));
    }
    const env = {
      ...process.env,
      CONVEX_SITE_URL: process.env.CONVEX_SITE_URL || "https://example.convex.site",
    };
    const be = changedTests
        .filter((p) => p.startsWith("packages/backend/"))
        .map((p) => p.slice("packages/backend/".length)),
      other = changedTests.filter((p) => !p.startsWith("packages/backend/"));
    return Boolean(
      (be.length &&
        !(await runCmdAsync(["bun", "test", ...be], join(wtDir, "packages/backend"), 90_000, env))
          .ok) ||
      (other.length && !(await runCmdAsync(["bun", "test", ...other], wtDir, 90_000, env)).ok),
    );
  });
  if (result === null)
    return {
      checked: false,
      passed: true,
      testedFiles: changedTests,
      detail: `Base ref ${baseRef} unavailable for red-on-base worktree.`,
    };
  return {
    checked: true,
    passed: result,
    testedFiles: changedTests,
    detail: result
      ? `Regression test(s) failed on ${baseRef} and passed on HEAD (${changedTests.join(", ")}).`
      : `Regression test(s) already passed on ${baseRef} (${changedTests.join(", ")}).`,
  };
}

function parseVerifyOutput(vj: Record<string, unknown> | null, ok: boolean) {
  if (!vj)
    return {
      verifyPassed: ok ? 1 : 0,
      verifyFailed: ok ? 0 : 1,
      overflows: 0,
      slowFramePct: null as number | null,
    };
  const audits = Array.isArray(vj.audits) ? (vj.audits as Array<Record<string, unknown>>) : [],
    tests = Array.isArray(vj.tests) ? (vj.tests as Array<Record<string, unknown>>) : [];
  let verifyPassed = 0,
    verifyFailed = 0,
    overflows = 0;
  const slowPcts: number[] = [];
  for (const a of audits) {
    if (a.passed === true) verifyPassed++;
    else if (a.passed === false) verifyFailed++;
    if (Array.isArray(a.overflow)) overflows += a.overflow.length;
    if (Array.isArray(a.dynamicTypeOverflow)) overflows += a.dynamicTypeOverflow.length;
    const pct = (a.scroll as { performance?: { overRefreshPct?: number } } | undefined)?.performance
      ?.overRefreshPct;
    if (typeof pct === "number") slowPcts.push(pct);
  }
  for (const t of tests) {
    if (t.passed === true || t.status === "passed") verifyPassed++;
    else if (t.passed === false || t.status === "failed") verifyFailed++;
  }
  if (!audits.length && !tests.length) {
    verifyPassed = vj.passed === true || ok ? 1 : 0;
    verifyFailed = verifyPassed ? 0 : 1;
  }
  if (!ok && verifyFailed === 0) verifyFailed = 1;
  return {
    verifyPassed,
    verifyFailed,
    overflows,
    slowFramePct: slowPcts.length
      ? Number((slowPcts.reduce((s, n) => s + n, 0) / slowPcts.length).toFixed(1))
      : null,
  };
}

async function runStage(opts: {
  repoRoot: string;
  outDir: string;
  stage: "before" | "after";
  ref: string;
  explicitSha?: string;
  slots: string;
  viewport: ViewportConfig;
  routes: string[] | null;
  steps: ScriptStep[] | null;
  previewUrl?: string;
  beforeUrl?: string;
  skipChecks: boolean;
  precomputedChecks?: Partial<CheckMetrics> | null;
  skipVerify: boolean;
  skipCanvas: boolean;
  skipVideo: boolean;
  recordWebVideo: boolean;
}): Promise<StageResult> {
  const {
    repoRoot,
    outDir,
    stage,
    ref,
    explicitSha,
    slots,
    viewport,
    routes,
    steps,
    previewUrl,
    beforeUrl,
    skipChecks,
    precomputedChecks,
    skipVerify,
    skipCanvas,
    skipVideo,
    recordWebVideo,
  } = opts;
  const appDir = join(repoRoot, "apps/app"),
    shaRes = explicitSha
      ? { ok: true, stdout: explicitSha }
      : runCmd(["git", "rev-parse", stage === "before" ? ref : "HEAD"], repoRoot, 10_000);
  const fullSha =
    (shaRes.ok
      ? shaRes.stdout
      : runCmd(["git", "rev-parse", "HEAD"], repoRoot, 10_000).stdout
    ).trim() || ref;

  let checkErrors = 0,
    verifyPassed = 0,
    verifyFailed = 0,
    overflows = 0,
    slowFramePct: number | null = null,
    propertyTestsPassed: number | null = null,
    propertyTestsFailed: number | null = null;
  if (stage === "after" && precomputedChecks)
    ({
      checkErrors = 0,
      verifyPassed = 0,
      verifyFailed = 0,
      overflows = 0,
      slowFramePct = null,
      propertyTestsPassed = null,
      propertyTestsFailed = null,
    } = precomputedChecks);
  else if (!skipChecks) {
    const testEnv = {
        ...process.env,
        CONVEX_SITE_URL: process.env.CONVEX_SITE_URL || "https://example.convex.site",
      },
      testCmds: Array<Promise<{ ok: boolean; code: number; stdout: string; stderr: string }>> = [];
    if (existsSync(join(repoRoot, "tests")))
      testCmds.push(runCmdAsync(["bun", "test", "./tests"], repoRoot, 120_000, testEnv));
    if (existsSync(join(repoRoot, "packages/backend/package.json")))
      testCmds.push(
        runCmdAsync(
          ["bun", "run", "--cwd", "packages/backend", "test"],
          repoRoot,
          120_000,
          testEnv,
        ),
      );
    const [checkRes, verifyRes, testRuns] = await Promise.all([
      runCmdAsync(["bunx", "one", "check", "--format", "json"], appDir, 120_000),
      skipVerify
        ? Promise.resolve(null)
        : runCmdAsync(["bunx", "one", "verify", "--fps", "--json"], appDir, 180_000),
      Promise.all(testCmds),
    ]);
    const cj = parseJsonSafe(checkRes.stdout);
    checkErrors =
      typeof cj?.errors === "number"
        ? cj.errors
        : Array.isArray(cj?.errors)
          ? cj.errors.length
          : checkRes.ok
            ? 0
            : 1;
    if (verifyRes)
      ({ verifyPassed, verifyFailed, overflows, slowFramePct } = parseVerifyOutput(
        parseJsonSafe(verifyRes.stdout),
        verifyRes.ok,
      ));
    if (testRuns.length) {
      let passed = 0,
        failed = 0;
      for (const r of testRuns) {
        const txt = `${r.stdout}\n${r.stderr}`,
          pm = [...txt.matchAll(/^\s*(\d+)\s+pass\b/gim)],
          fm = [...txt.matchAll(/^\s*(\d+)\s+fail\b/gim)];
        const rp = pm.length ? pm.reduce((s, m) => s + Number(m[1]), 0) : r.ok ? 1 : 0,
          rf = fm.length ? fm.reduce((s, m) => s + Number(m[1]), 0) : r.ok ? 0 : 1;
        passed += rp;
        failed += !r.ok && rf === 0 ? 1 : rf;
      }
      propertyTestsPassed = passed;
      propertyTestsFailed = failed;
    }
  }

  let images: ProofImage[] = [],
    videoFile: string | null = null,
    consoleErrors: number | null = null,
    designAudit: DesignAuditSummary | null = null,
    stepTrace: StepTraceV2[] = [],
    networkErrors: NetworkErrorV2[] = [],
    serverErrors: string[] = [],
    assertionsPassed = 0,
    assertionsFailed = 0;
  const remoteTargetUrl = stage === "after" ? previewUrl : beforeUrl,
    dev =
      (!skipCanvas || !remoteTargetUrl) && existsSync(appDir)
        ? await startLocalOneDev(appDir)
        : null;
  try {
    if (!skipCanvas && dev)
      ({ images, videoFile, consoleErrors } = await captureDisposablCanvas(
        repoRoot,
        outDir,
        stage,
        slots,
        dev.url,
        !skipVideo,
      ));
    const targetUrl = remoteTargetUrl ?? dev?.url,
      needWebVideo = recordWebVideo && !videoFile;
    if (targetUrl && (!images.length || needWebVideo)) {
      console.log(
        `[verify-proof] ${needWebVideo ? "Recording" : "Capturing"} ${stage} web proof (${viewport.label})...`,
      );
      const web = await captureWebStage({
        repoRoot,
        outDir,
        stage,
        viewport,
        routes,
        steps,
        baseUrl: targetUrl,
        recordVideo: needWebVideo,
        captureScreenshots: images.length === 0,
      });
      if (!images.length) images = web.images;
      if (!videoFile && web.videoFile) videoFile = web.videoFile;
      consoleErrors = consoleErrors ?? web.consoleErrors;
      designAudit = web.designAudit;
      stepTrace = web.stepTrace;
      networkErrors = web.networkErrors;
      assertionsPassed = web.assertionsPassed;
      assertionsFailed = web.assertionsFailed;
    }
    if (dev) serverErrors = dev.getServerErrors();
  } finally {
    dev?.stop();
  }

  return {
    ref,
    commitSha: fullSha.slice(0, 7),
    fullSha,
    images,
    videoFile,
    designAudit,
    stepTrace,
    networkErrors,
    serverErrors,
    checks: {
      checkErrors,
      verifyPassed,
      verifyFailed,
      overflows,
      slowFramePct,
      consoleErrors,
      propertyTestsPassed,
      propertyTestsFailed,
      designScore: designAudit?.score ?? null,
      p0Count: designAudit?.p0Count ?? null,
      p1Count: designAudit?.p1Count ?? null,
      assertionsPassed,
      assertionsFailed,
    },
  };
}

function buildClaimVerdicts(opts: {
  contract: ReturnType<typeof compileProofContract>;
  producer: CanvasProducer;
  checks: CheckMetrics;
  hasVisual: boolean;
  hasCanvasCaptures: boolean;
  imageCount: number;
  networkErrorCount: number;
  stepsOk: boolean;
  nonVisualSkip?: boolean;
  redOnBase?: RedOnBaseResult;
}) {
  const {
    contract,
    producer,
    checks,
    hasVisual,
    hasCanvasCaptures,
    imageCount,
    networkErrorCount,
    stepsOk,
    nonVisualSkip = false,
    redOnBase,
  } = opts;
  return contract.claims.map((claim): { id: string; verdict: ClaimVerdict; evidence: string } => {
    if (claim.id === "deterministic-checks")
      return {
        id: claim.id,
        verdict:
          checks.checkErrors === 0 &&
          checks.verifyFailed === 0 &&
          (checks.propertyTestsFailed ?? 0) === 0
            ? "held"
            : "broken",
        evidence: `check=${checks.checkErrors}err, tests=${checks.propertyTestsPassed ?? 0}pass/${checks.propertyTestsFailed ?? 0}fail`,
      };
    if (claim.id === "web-visual-proof")
      return nonVisualSkip
        ? { id: claim.id, verdict: "held", evidence: "No visual UI modified" }
        : !hasVisual
          ? {
              id: claim.id,
              verdict: "unverified",
              evidence: "No web video or screenshot proof captured",
            }
          : {
              id: claim.id,
              verdict:
                (checks.p0Count ?? 0) === 0 &&
                checks.overflows === 0 &&
                checks.assertionsFailed === 0 &&
                (checks.consoleErrors ?? 0) === 0 &&
                networkErrorCount === 0 &&
                stepsOk
                  ? "held"
                  : "broken",
              evidence: `design=${checks.designScore ?? "n/a"}/100, netErr=${networkErrorCount}`,
            };
    if (claim.id === "native-platform-proof")
      return nonVisualSkip
        ? { id: claim.id, verdict: "held", evidence: "No visual UI modified" }
        : hasCanvasCaptures || producer === "agent-canvas"
          ? {
              id: claim.id,
              verdict: (checks.consoleErrors ?? 0) === 0 ? "held" : "broken",
              evidence: `Disposabl Canvas/native captures verified (${imageCount} shots)`,
            }
          : {
              id: claim.id,
              verdict: "unverified",
              evidence:
                "Web-only capture (`ci-smoke`); native Disposabl Canvas/simulator capture required for auto-merge",
            };
    if (claim.id === "bugfix-red-on-base")
      return !redOnBase?.checked
        ? {
            id: claim.id,
            verdict: "unverified",
            evidence: redOnBase?.detail ?? "Red-on-base check not executed",
          }
        : {
            id: claim.id,
            verdict: redOnBase.passed ? "held" : "broken",
            evidence: redOnBase.detail,
          };
    if (claim.id === "protected-surface-signoff")
      return {
        id: claim.id,
        verdict: "needs_human",
        evidence: `Protected paths: ${contract.protectedPaths.join(", ")}`,
      };
    return { id: claim.id, verdict: "unverified", evidence: `Unhandled claim (${claim.id})` };
  });
}

const relMediaPath = (outDir: string, file: string) => {
  const r = relative(outDir, file).replace(/\\/g, "/");
  return r.startsWith(".") ? r : `./${r}`;
};
const tierBadge = (tier: ProofManifestV2["confidence"]["tier"], score: number) =>
  tier === "auto_merge"
    ? `🟢 **Auto-Merge Eligible** (\`${score}/100\`)`
    : tier === "auto_fix"
      ? `🔴 **Auto-Fix Required** (\`${score}/100\`)`
      : `🟡 **Human Review Required** (\`${score}/100\`)`;
const ghSupportsAttach = (cwd: string) => {
  const h = runCmd(["gh", "pr", "comment", "--help"], cwd, 10_000);
  return h.ok && h.stdout.includes("--attach");
};
const resolvePrNumber = (cwd: string, explicit?: string) => {
  if (explicit && /^\d+$/.test(explicit)) return +explicit;
  const num = parseJsonSafe(
    runCmd(["gh", "pr", "view", "--json", "number,url"], cwd, 15_000).stdout,
  )?.number;
  return typeof num === "number" ? num : null;
};
const writeStepSummary = (title: string, lines: string[]) => {
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### ${title}\n\n${lines.join("\n")}\n`);
};
const writeGithubOutput = (pairs: Record<string, string>) => {
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${Object.entries(pairs)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n")}\n`,
    );
};
const confidenceLines = (c: ProofManifestV2["confidence"]) => [
  ...c.vetoes.map((v) => `- **Veto:** ${v}`),
  ...c.reasons.map((r) => `- **Finding:** ${r}`),
];

function buildMarkdown(opts: {
  outDir: string;
  after: StageResult;
  before: StageResult | null;
  video: ProofVideo | null;
  manifest: ProofManifestV2;
  summary?: string;
  previewUrl?: string;
  useLocalAttachPaths: boolean;
}): string {
  const { outDir, after, before, video, manifest, summary, previewUrl, useLocalAttachPaths } = opts,
    c = after.checks;
  const failed = manifest.confidence.verdict === "broken",
    warn =
      manifest.confidence.verdict === "unverified" || manifest.confidence.verdict === "needs_human";
  const lines = [
    MARKER,
    `### 🎬 Verification Proof — ${failed ? "❌ Checks Failed" : warn ? "⚠️ Needs Review / Partial" : "✅ Verified"}`,
    "",
  ];
  if (summary?.trim()) lines.push(`> ${summary.trim().replace(/\n/g, "\n> ")}`, "");
  lines.push(
    [
      before
        ? `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`) ← \`${before.ref}\` (\`${before.commitSha}\`)`
        : `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`)`,
      `**Producer:** \`${manifest.producer}\``,
      `**Confidence:** ${tierBadge(manifest.confidence.tier, manifest.confidence.score)}`,
      ...(previewUrl?.trim() ? [`**Preview:** [Open Web Preview](${previewUrl.trim()})`] : []),
      ...(video
        ? [
            `**Video:** ${video.label} (${[video.durationSec ? `${video.durationSec}s` : null, `${(video.bytes / 1048576).toFixed(1)} MB`].filter(Boolean).join(" · ")})`,
          ]
        : []),
    ].join(" · "),
    "",
  );
  if (video)
    lines.push(
      useLocalAttachPaths
        ? `![Verification Video](${relMediaPath(outDir, video.file)})`
        : video.url
          ? `[▶️ Watch Verification Video (${video.label})](${video.url})`
          : "",
      "",
    );
  lines.push(
    `**Checks:** ${[
      `${c.checkErrors === 0 ? "✅" : "❌"} \`one check\` ${c.checkErrors} errors`,
      `${c.overflows === 0 ? "✅" : "⚠️"} ${c.overflows} overflows`,
      ...(c.designScore !== null
        ? [`${c.designScore >= 90 ? "✅" : "⚠️"} design audit ${c.designScore}/100`]
        : []),
      ...(c.consoleErrors !== null
        ? [`${c.consoleErrors === 0 ? "✅" : "❌"} ${c.consoleErrors} console errors`]
        : []),
      ...(after.networkErrors.length > 0 ? [`❌ ${after.networkErrors.length} HTTP errors`] : []),
      ...(c.propertyTestsPassed !== null
        ? [
            `${(c.propertyTestsFailed ?? 0) === 0 ? "✅" : "❌"} ${c.propertyTestsPassed} unit tests`,
          ]
        : []),
    ].join(" · ")}`,
    "",
  );
  const devices = [
    ...new Set([
      ...(before?.images.map((i) => i.device) ?? []),
      ...after.images.map((i) => i.device),
    ]),
  ];
  if (devices.length) {
    const imgRef = (img: ProofImage | undefined, alt: string) =>
      !img
        ? "—"
        : useLocalAttachPaths
          ? `![${alt}](${relMediaPath(outDir, img.file)})`
          : img.url
            ? `![${alt}](${img.url})`
            : `\`${relMediaPath(outDir, img.file)}\``;
    const shotLines = before?.images.length
      ? [
          "| View | Before | After |",
          "| --- | --- | --- |",
          ...devices.map(
            (d) =>
              `| \`${d}\` | ${imgRef(
                before.images.find((i) => i.device === d),
                `Before ${d}`,
              )} | ${imgRef(
                after.images.find((i) => i.device === d),
                `After ${d}`,
              )} |`,
          ),
        ]
      : [
          "| View | Screenshot |",
          "| --- | --- |",
          ...after.images.map((a) => `| \`${a.device}\` | ${imgRef(a, a.device)} |`),
        ];
    lines.push("#### 📸 Visual Proof", "", ...shotLines, "");
  }
  lines.push(serializeEmbeddedProofManifest(manifest));
  return `${lines.join("\n").trimEnd()}\n`;
}

function postOrUpdatePrComment(opts: {
  repoRoot: string;
  outDir: string;
  reportPath: string;
  after: StageResult;
  before: StageResult | null;
  video: ProofVideo | null;
  images: ProofImage[];
  manifest: ProofManifestV2;
  summary?: string;
  previewUrl?: string;
  explicitPr?: string;
}) {
  const {
      repoRoot,
      outDir,
      reportPath,
      after,
      before,
      video,
      images,
      manifest,
      summary,
      previewUrl,
      explicitPr,
    } = opts,
    num = resolvePrNumber(repoRoot, explicitPr);
  if (!num)
    return console.warn("[verify-proof] No open PR found for current branch; skipping --post-pr.");
  let existingIds: number[] = [];
  try {
    existingIds = (
      JSON.parse(
        runCmd(["gh", "api", `repos/{owner}/{repo}/issues/${num}/comments`], repoRoot, 15_000)
          .stdout,
      ) as Array<{ id?: number; body?: string }>
    )
      .filter((c) => typeof c.id === "number" && c.body?.includes(MARKER))
      .map((c) => c.id!);
  } catch {}
  const attachFiles = [
    ...(video && existsSync(video.file) ? [video.file] : []),
    ...images.filter((i) => existsSync(i.file)).map((i) => i.file),
  ];
  if (
    ghSupportsAttach(repoRoot) &&
    attachFiles.length &&
    runCmd(
      [
        "gh",
        "pr",
        "comment",
        String(num),
        "--body-file",
        reportPath,
        ...attachFiles.flatMap((f) => ["--attach", f]),
      ],
      repoRoot,
      120_000,
    ).ok
  ) {
    console.log(
      `[verify-proof] Posted PR #${num} verification comment with ${attachFiles.length} inline attachment(s).`,
    );
    for (const oldId of existingIds)
      runCmd(
        ["gh", "api", "-X", "DELETE", `repos/{owner}/{repo}/issues/comments/${oldId}`],
        repoRoot,
        15_000,
      );
    return;
  }
  const repo = parseJsonSafe(
    runCmd(["gh", "repo", "view", "--json", "nameWithOwner"], repoRoot, 15_000).stdout,
  )?.nameWithOwner;
  if (attachFiles.length && typeof repo === "string") {
    const tag = "pr-proof-assets",
      stageDir = join(tmpdir(), `disposabl-rel-assets-${Date.now()}`),
      prefix = `pr-${num}-${after.commitSha}`,
      baseUrl = `https://github.com/${repo}/releases/download/${tag}`;
    mkdirSync(stageDir, { recursive: true });
    try {
      if (!runCmd(["gh", "release", "view", tag], repoRoot, 15_000).ok)
        runCmd(
          [
            "gh",
            "release",
            "create",
            tag,
            "--prerelease",
            "--title",
            "PR Verification Proof Assets",
            "--notes",
            "Automated PR proof assets.",
          ],
          repoRoot,
          20_000,
        );
      const paths: string[] = [],
        apply: Array<() => void> = [];
      const stageAsset = (file: string, name: string, onUrl: (u: string) => void) => {
        copyFileSync(file, join(stageDir, name));
        paths.push(join(stageDir, name));
        apply.push(() => onUrl(`${baseUrl}/${name}`));
      };
      if (video && existsSync(video.file))
        stageAsset(video.file, `${prefix}-proof.mp4`, (u) => {
          video.url = u;
        });
      for (const img of images)
        if (existsSync(img.file))
          stageAsset(
            img.file,
            `${prefix}-${img.stage}-${img.device.replace(/[^a-z0-9._-]+/gi, "-")}${extname(img.file) || ".png"}`,
            (u) => {
              img.url = u;
            },
          );
      if (
        paths.length &&
        runCmd(["gh", "release", "upload", tag, "--clobber", ...paths], repoRoot, 120_000).ok
      )
        apply.forEach((fn) => fn());
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
  }
  const fallbackMd = buildMarkdown({
      outDir,
      after,
      before,
      video,
      manifest,
      summary,
      previewUrl,
      useLocalAttachPaths: false,
    }),
    existingId = existingIds.at(-1);
  if (
    existingId &&
    runCmd(
      [
        "gh",
        "api",
        "-X",
        "PATCH",
        `repos/{owner}/{repo}/issues/comments/${existingId}`,
        "-f",
        `body=${fallbackMd}`,
      ],
      repoRoot,
      20_000,
    ).ok
  )
    return console.log(`[verify-proof] Updated PR #${num} verification comment.`);
  const r = runCmd(["gh", "pr", "comment", String(num), "--body", fallbackMd], repoRoot, 20_000);
  console[r.ok ? "log" : "warn"](
    `[verify-proof] ${r.ok ? `Posted PR #${num} verification comment.` : `Failed to post PR comment: ${r.stderr}`}`,
  );
}

async function runVerifyManifestMode(opts: {
  repoRoot: string;
  baseRef: string;
  headRef: string;
  headSha: string;
  explicitPr?: string;
  checksFrom?: string;
  runRedOnBase: boolean;
  allowFallback: boolean;
}) {
  const {
    repoRoot,
    baseRef,
    headRef,
    headSha,
    explicitPr,
    checksFrom,
    runRedOnBase,
    allowFallback,
  } = opts;
  const { changedFiles, contract, tamperingFindings } = analyzeGitDiff(
    repoRoot,
    baseRef,
    process.env.PR_TITLE,
    process.env.PR_BODY,
    parseLabelsEnv(),
    headRef,
  );
  const precomputed = loadChecksFromFile(checksFrom, repoRoot),
    redOnBase =
      runRedOnBase && contract.redOnBaseRequired
        ? await runRedOnBaseCheck(repoRoot, baseRef, changedFiles)
        : undefined;
  let embedded: ProofManifestV2 | null = null;
  const prNum = resolvePrNumber(repoRoot, explicitPr);
  if (prNum) {
    const r = runCmd(
      ["gh", "api", `repos/{owner}/{repo}/issues/${prNum}/comments`],
      repoRoot,
      15_000,
    );
    if (r.ok)
      try {
        for (const c of [...(JSON.parse(r.stdout) as Array<{ body?: string }>)].reverse()) {
          const m = c.body ? extractEmbeddedProofManifest(c.body) : null;
          if (m) {
            embedded = m;
            break;
          }
        }
      } catch {}
  }

  const finishGate = (
    status: string,
    needsVisual: boolean,
    conf: ProofManifestV2["confidence"],
    title: string,
    summaryLines: string[],
  ) => {
    writeGithubOutput({
      proof_status: status,
      needs_fallback: "false",
      needs_visual_proof: String(needsVisual),
      confidence_score: String(conf.score),
      merge_tier: conf.tier,
      verdict: conf.verdict,
    });
    writeStepSummary(title, [
      ...summaryLines,
      `- **Confidence:** ${tierBadge(conf.tier, conf.score)}`,
      ...confidenceLines(conf),
    ]);
    if (conf.verdict === "broken") process.exitCode = 1;
  };

  if (embedded && embedded.headSha === headSha) {
    const mergedChecks = {
      ...embedded.checks,
      ...(precomputed?.checkErrors !== undefined ? { checkErrors: precomputed.checkErrors } : {}),
      ...(precomputed?.propertyTestsPassed !== undefined
        ? { propertyTestsPassed: precomputed.propertyTestsPassed }
        : {}),
      ...(precomputed?.propertyTestsFailed !== undefined
        ? { propertyTestsFailed: precomputed.propertyTestsFailed }
        : {}),
    };
    const conf = evaluateProofConfidence({
      contract,
      producer: embedded.producer,
      checks: mergedChecks,
      claimVerdicts: embedded.claimVerdicts,
      tamperingFindings,
      stepTrace: embedded.stepTrace,
      networkErrors: embedded.networkErrors,
      serverErrors: embedded.serverErrors,
      redOnBase: redOnBase ?? embedded.redOnBase,
      headShaMatches: true,
    });
    console.log(
      `[pr-gate] Verified Layer-1 proof manifest (${embedded.producer}) for ${headSha.slice(0, 7)} — score ${conf.score}/100, tier=${conf.tier}`,
    );
    return finishGate(
      "verified",
      contract.needsVisualProof,
      conf,
      "Disposabl Proof Gate — Layer-1 Manifest Verified",
      [
        `- **Commit:** \`${headSha.slice(0, 7)}\` (SHA-matched)`,
        `- **Producer:** \`${embedded.producer}\``,
      ],
    );
  }
  if (!contract.needsVisualProof) {
    const checks: CheckMetrics = {
      checkErrors: precomputed?.checkErrors ?? 0,
      verifyPassed: precomputed?.verifyPassed ?? 0,
      verifyFailed: precomputed?.verifyFailed ?? 0,
      overflows: 0,
      slowFramePct: null,
      consoleErrors: 0,
      propertyTestsPassed: precomputed?.propertyTestsPassed ?? null,
      propertyTestsFailed: precomputed?.propertyTestsFailed ?? 0,
      designScore: null,
      p0Count: 0,
      p1Count: 0,
      assertionsPassed: 0,
      assertionsFailed: 0,
    };
    const claimVerdicts = buildClaimVerdicts({
      contract,
      producer: "ci-smoke",
      checks,
      hasVisual: false,
      hasCanvasCaptures: false,
      imageCount: 0,
      networkErrorCount: 0,
      stepsOk: true,
      nonVisualSkip: true,
      redOnBase,
    });
    const conf = evaluateProofConfidence({
      contract,
      producer: "ci-smoke",
      checks,
      claimVerdicts,
      tamperingFindings,
      stepTrace: [],
      networkErrors: [],
      serverErrors: [],
      redOnBase,
      headShaMatches: true,
    });
    console.log(
      `[pr-gate] Non-UI PR (${contract.classes.join(", ")}) — skipping visual proof. Score ${conf.score}/100, tier=${conf.tier}`,
    );
    return finishGate(
      "not_required",
      false,
      conf,
      "Disposabl Proof Gate — Non-UI Change (Visual Recording Skipped)",
      [
        `- **Commit:** \`${headSha.slice(0, 7)}\``,
        `- **Change Classes:** ${contract.classes.map((c) => `\`${c}\``).join(", ") || "`chore`"}`,
      ],
    );
  }
  console.log(
    `[pr-gate] Visual proof required for routes (${contract.requiredRoutes.join(", ")}) → running ci-smoke fallback.`,
  );
  writeGithubOutput({
    proof_status: "needs_fallback",
    needs_fallback: "true",
    needs_visual_proof: "true",
    required_routes: contract.requiredRoutes.join(","),
    routes_hash: sha256Text([...contract.requiredRoutes].sort().join(",")).slice(0, 10),
  });
  if (!allowFallback) process.exitCode = 2;
}

async function runSheetMode(opts: {
  repoRoot: string;
  outDir: string;
  baseRef?: string;
  previewUrl?: string;
  beforeUrl?: string;
  routes: string[];
  viewports: ViewportConfig[];
  themes: Array<"dark" | "light">;
}) {
  const { repoRoot, outDir, baseRef, previewUrl, beforeUrl, routes, viewports, themes } = opts;
  mkdirSync(outDir, { recursive: true });
  rmSync(join(outDir, "sheet"), { recursive: true, force: true });
  const dev = previewUrl ? null : await startLocalOneDev(join(repoRoot, "apps/app")),
    targetUrl = previewUrl ?? dev?.url;
  if (!targetUrl) throw new Error("Could not start local One dev server for --sheet probe.");
  let afterProbe: Awaited<ReturnType<typeof runDesignSheetProbe>>;
  try {
    console.log(
      `[verify-proof] Probing contact sheet (${routes.join(", ")} × ${viewports.map((v) => v.label).join(", ")} × ${themes.join(", ")})...`,
    );
    afterProbe = await runDesignSheetProbe({
      outDir,
      stage: "after",
      baseUrl: targetUrl,
      routes,
      viewports,
      themes,
    });
  } finally {
    dev?.stop();
  }
  const beforeProbe = beforeUrl
    ? await runDesignSheetProbe({
        outDir,
        stage: "before",
        baseUrl: beforeUrl,
        routes,
        viewports,
        themes,
      })
    : baseRef
      ? await withBaseWorktree(repoRoot, baseRef, async (wtDir) => {
          const bDev = await startLocalOneDev(join(wtDir, "apps/app"));
          if (!bDev) return null;
          try {
            return await runDesignSheetProbe({
              outDir,
              stage: "before",
              baseUrl: bDev.url,
              routes,
              viewports,
              themes,
            });
          } finally {
            bDev.stop();
          }
        })
      : null;
  let diffSheetPath: string | null = null;
  if (beforeProbe && afterProbe.tiles.length) {
    const paired = afterProbe.tiles.flatMap((a) => {
      const b = beforeProbe.tiles.find((x) => x.tile === a.tile);
      return [
        ...(b ? [{ file: b.file, label: `BEFORE · ${b.tile}`, ok: b.issues.length === 0 }] : []),
        {
          file: a.file,
          label: `AFTER · ${a.tile} ${a.issues.length ? `(${a.issues.length})` : "OK"}`,
          ok: a.issues.length === 0,
        },
      ];
    });
    const candidate = join(outDir, "sheet-diff.png");
    if (await buildContactSheet(paired, candidate)) diffSheetPath = candidate;
  }
  writeFileSync(
    join(outDir, "hillclimb.json"),
    JSON.stringify(
      {
        mode: "sheet",
        generatedAt: new Date().toISOString(),
        routes,
        viewports: viewports.map((v) => v.label),
        themes,
        sheetPath: afterProbe.sheetPath,
        beforeSheetPath: beforeProbe?.sheetPath ?? null,
        diffSheetPath,
        audit: afterProbe.audit,
        beforeAudit: beforeProbe?.audit ?? null,
        tiles: afterProbe.tiles,
      },
      null,
      2,
    ),
  );
  console.log(
    `\n[verify-proof] Design Hill-Climb Probe — Score ${afterProbe.audit.score}/100 (${afterProbe.audit.p0Count} P0, ${afterProbe.audit.p1Count} P1)`,
  );
  if (!afterProbe.audit.pass) process.exitCode = 1;
}

async function main() {
  const argv = process.argv.slice(2),
    repoRoot = resolve(process.cwd()),
    outDir = resolve(repoRoot, getFlag(argv, "--out") ?? ".verify");
  const mode = (getFlag(argv, "--mode") ?? "record") as "record" | "verify-manifest" | "ci-smoke",
    baseRef = getFlag(argv, "--base"),
    explicitPr = getFlag(argv, "--pr"),
    checksFrom = getFlag(argv, "--checks-from");
  if (mode === "verify-manifest") {
    const headRef = getFlag(argv, "--head") ?? "HEAD",
      headSha =
        getFlag(argv, "--head-sha") ??
        runCmd(["git", "rev-parse", headRef], repoRoot, 10_000).stdout.trim();
    return runVerifyManifestMode({
      repoRoot,
      baseRef: baseRef ?? "origin/main",
      headRef,
      headSha,
      explicitPr,
      checksFrom,
      runRedOnBase: argv.includes("--red-on-base"),
      allowFallback: argv.includes("--allow-fallback"),
    });
  }

  const slots = argv.includes("--all") ? "all" : (getFlag(argv, "--slots") ?? DEFAULT_SLOTS),
    viewportFlag = getFlag(argv, "--viewport"),
    viewport = parseViewport(viewportFlag);
  const routes =
      getFlag(argv, "--routes")
        ?.split(",")
        .map((r) => r.trim())
        .filter(Boolean) ?? null,
    steps = parseStepsInput(getFlag(argv, "--steps"), repoRoot),
    saveFlowPath = getFlag(argv, "--save-flow");
  const customVideoPath = getFlag(argv, "--video"),
    previewUrl = getFlag(argv, "--preview-url"),
    beforeUrl = getFlag(argv, "--before-url"),
    beforeCacheDir = getFlag(argv, "--before-cache-dir");
  const skipCanvas = argv.includes("--no-canvas") || mode === "ci-smoke",
    skipVerify = argv.includes("--no-verify") || mode === "ci-smoke",
    skipChecks = argv.includes("--skip-checks") || mode === "ci-smoke",
    skipVideo = argv.includes("--no-video");
  const posNum = (name: string) => {
    const n = Number(getFlag(argv, name));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const maxSeconds = posNum("--max-seconds"),
    maxBytes = posNum("--max-bytes"),
    summary = getFlag(argv, "--summary");
  const producer: CanvasProducer =
    (getFlag(argv, "--producer") as CanvasProducer | undefined) ??
    (mode === "ci-smoke"
      ? "ci-smoke"
      : !skipCanvas
        ? "agent-canvas"
        : previewUrl
          ? "agent-web"
          : "dev-local");

  if (argv.includes("--sheet")) {
    const viewports =
      getFlag(argv, "--viewports")
        ?.split(",")
        .map((v) => parseViewport(v.trim())) ??
      (viewportFlag ? [viewport] : [parseViewport("mobile"), parseViewport("desktop")]);
    const themes = (
      getFlag(argv, "--themes")
        ?.split(",")
        .map((t) => t.trim()) ?? ["dark", "light"]
    ).filter((t): t is "dark" | "light" => t === "dark" || t === "light");
    return runSheetMode({
      repoRoot,
      outDir,
      baseRef,
      previewUrl,
      beforeUrl,
      routes: routes ?? ["/"],
      viewports,
      themes: themes.length ? themes : ["dark", "light"],
    });
  }

  mkdirSync(outDir, { recursive: true });
  rmSync(join(outDir, "before"), { recursive: true, force: true });
  rmSync(join(outDir, "after"), { recursive: true, force: true });
  const branchRes = runCmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], repoRoot, 10_000),
    currentRef =
      branchRes.ok && branchRes.stdout.trim() !== "HEAD"
        ? branchRes.stdout.trim()
        : process.env.GITHUB_HEAD_REF || "HEAD";
  const explicitHeadSha = getFlag(argv, "--head-sha"),
    baseSha = baseRef
      ? runCmd(["git", "rev-parse", baseRef], repoRoot, 10_000).stdout.trim() || baseRef
      : "";
  const commonStage = {
    outDir,
    slots,
    viewport,
    routes,
    steps,
    skipChecks,
    precomputedChecks: loadChecksFromFile(checksFrom, repoRoot),
    skipVerify,
    skipCanvas,
    skipVideo: skipVideo || Boolean(customVideoPath),
  };
  const recordWebVideo = mode === "record" && !commonStage.skipVideo,
    cacheEntry =
      beforeCacheDir && beforeUrl && baseSha
        ? beforeCacheEntryDir(
            resolve(repoRoot, beforeCacheDir),
            baseSha,
            viewport,
            routes,
            steps,
            beforeUrl,
          )
        : null;

  const runBeforeStage = async (): Promise<StageResult | null> => {
    if (cacheEntry) {
      const hit = loadCachedBeforeStage(cacheEntry, outDir, baseRef ?? "main", baseSha);
      if (hit) {
        console.log(
          `[verify-proof] Reused cached before proof for ${baseSha.slice(0, 7)} (${hit.images.length} shots).`,
        );
        return hit;
      }
    }
    if (beforeUrl) {
      const res = await runStage({
        ...commonStage,
        repoRoot,
        stage: "before",
        ref: baseRef ?? "main",
        explicitSha: baseSha || undefined,
        beforeUrl,
        skipChecks: true,
        precomputedChecks: null,
        skipVideo: true,
        recordWebVideo: false,
      });
      if (cacheEntry && res.images.length) saveCachedBeforeStage(cacheEntry, res);
      return res;
    }
    return baseRef
      ? withBaseWorktree(repoRoot, baseRef, (wtDir) =>
          runStage({
            ...commonStage,
            repoRoot: wtDir,
            stage: "before",
            ref: baseRef,
            explicitSha: baseSha || undefined,
            skipChecks: true,
            precomputedChecks: null,
            skipVideo: true,
            recordWebVideo: false,
          }),
        )
      : null;
  };
  const runAfterStage = () =>
    runStage({
      ...commonStage,
      repoRoot,
      stage: "after",
      ref: currentRef,
      explicitSha: explicitHeadSha,
      previewUrl,
      recordWebVideo,
    });
  const [after, before] =
    skipCanvas && (beforeUrl || baseRef)
      ? await Promise.all([runAfterStage(), runBeforeStage()])
      : [await runAfterStage(), await runBeforeStage()];

  const videoSrc = customVideoPath ? resolve(repoRoot, customVideoPath) : after.videoFile;
  const video =
    !skipVideo || customVideoPath
      ? prepareProofVideo({
          repoRoot,
          outDir,
          srcPath: videoSrc,
          label: customVideoPath ? basename(customVideoPath) : `After (${after.ref})`,
          maxSeconds,
          maxBytes,
        })
      : null;
  for (const f of ["before-canvas.mp4", "after-canvas.mp4", "before-raw.mp4", "after-raw.mp4"])
    rmSync(join(outDir, f), { force: true });

  const { changedFiles, contract, tamperingFindings } = analyzeGitDiff(
    repoRoot,
    baseRef ?? "origin/main",
    process.env.PR_TITLE,
    process.env.PR_BODY,
    parseLabelsEnv(),
  );
  const redOnBase =
    argv.includes("--red-on-base") && baseRef
      ? await runRedOnBaseCheck(repoRoot, baseRef, changedFiles)
      : undefined;
  const artifacts: ProofArtifactV2[] = [
    ...(video && existsSync(video.file)
      ? [
          {
            kind: "video" as const,
            path: basename(video.file),
            sha256: sha256File(video.file),
            bytes: video.bytes,
            device: "video",
            stage: "after" as const,
            ...(video.url ? { url: video.url } : {}),
          },
        ]
      : []),
    ...[...(before?.images ?? []), ...after.images]
      .filter((img) => existsSync(img.file))
      .map((img) => ({
        kind: "screenshot" as const,
        path: `${img.stage}/${basename(img.file)}`,
        sha256: sha256File(img.file),
        bytes: statSync(img.file).size,
        device: img.device,
        stage: img.stage,
        ...(img.viewport ? { viewport: img.viewport } : {}),
        ...(img.url ? { url: img.url } : {}),
      })),
  ];
  const claimVerdicts = buildClaimVerdicts({
    contract,
    producer,
    checks: after.checks,
    hasVisual: Boolean(video || after.images.length),
    hasCanvasCaptures: after.images.some((i) => /^(?:ios|and)-/i.test(i.device)),
    imageCount: after.images.length,
    networkErrorCount: after.networkErrors.length,
    stepsOk: after.stepTrace.every((s) => s.ok),
    redOnBase,
  });
  const manifestProducer = producer as unknown as ProofProducer;
  const confidence = evaluateProofConfidence({
    contract,
    producer: manifestProducer,
    checks: after.checks,
    claimVerdicts,
    tamperingFindings,
    stepTrace: after.stepTrace,
    networkErrors: after.networkErrors,
    serverErrors: after.serverErrors,
    redOnBase,
    headShaMatches: true,
  });
  const manifest: ProofManifestV2 = {
    schemaVersion: "disposabl.proof.v2",
    generatedAt: new Date().toISOString(),
    headSha: after.fullSha,
    baseSha: baseSha || before?.fullSha || "",
    baseRef: baseRef ?? "origin/main",
    policyRef: baseSha || baseRef || "origin/main",
    producer: manifestProducer,
    summary,
    previewUrl,
    contract,
    checks: after.checks,
    claimVerdicts,
    stepTrace: after.stepTrace,
    networkErrors: after.networkErrors,
    serverErrors: after.serverErrors,
    tamperingFindings,
    ...(redOnBase ? { redOnBase } : {}),
    artifacts,
    confidence,
  };

  if (
    saveFlowPath &&
    steps?.length &&
    after.stepTrace.every((s) => s.ok) &&
    after.checks.assertionsFailed === 0
  ) {
    const dest = resolve(repoRoot, saveFlowPath);
    mkdirSync(resolve(dest, ".."), { recursive: true });
    writeFileSync(
      dest,
      `${JSON.stringify({ routes: routes ?? ["/"], viewport: viewport.label, steps }, null, 2)}\n`,
    );
  }
  const reportPath = join(outDir, "report.md"),
    md = buildMarkdown({
      outDir,
      after,
      before,
      video,
      manifest,
      summary,
      previewUrl,
      useLocalAttachPaths: ghSupportsAttach(repoRoot),
    });
  writeFileSync(join(outDir, "proof.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(
    join(outDir, "report.json"),
    JSON.stringify(
      { before, after, video, manifest, summary: summary ?? null, previewUrl: previewUrl ?? null },
      null,
      2,
    ),
  );
  writeFileSync(reportPath, md);
  console.log(`\n${md}`);
  writeStepSummary(`Disposabl Proof (${manifest.producer})`, [
    `- **Commit:** \`${after.commitSha}\``,
    `- **Confidence:** ${tierBadge(manifest.confidence.tier, manifest.confidence.score)}`,
    `- **Verdict:** \`${manifest.confidence.verdict}\``,
    ...confidenceLines(manifest.confidence),
  ]);
  if (argv.includes("--post-pr"))
    postOrUpdatePrComment({
      repoRoot,
      outDir,
      reportPath,
      after,
      before,
      video,
      images: [...(before?.images ?? []), ...after.images],
      manifest,
      summary,
      previewUrl,
      explicitPr,
    });

  const verifyRegressed = before
    ? after.checks.verifyFailed > before.checks.verifyFailed
    : after.checks.verifyFailed > 0;
  if (
    after.checks.checkErrors > 0 ||
    verifyRegressed ||
    (after.checks.propertyTestsFailed ?? 0) > 0 ||
    after.checks.assertionsFailed > 0 ||
    (after.checks.p0Count ?? 0) > 0 ||
    after.checks.overflows > 0 ||
    (after.checks.consoleErrors ?? 0) > 0 ||
    after.networkErrors.some((n) => n.status >= 500) ||
    after.stepTrace.some((s) => !s.ok) ||
    Boolean(redOnBase?.checked && !redOnBase.passed)
  )
    process.exitCode = 1;
}

if (import.meta.main) await main();
