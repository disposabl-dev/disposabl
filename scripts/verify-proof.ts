#!/usr/bin/env bun
/**
 * Generate a Before / After Verification Proof (with inline PR video) for any Disposabl app or PR.
 *
 * Usage:
 *   bun scripts/verify-proof.ts [options]
 *
 * Options:
 *   --base <ref>                  Git ref for Before comparison (e.g. main, origin/main)
 *   --slots <list>                Peach Canvas slots (default: ios-17-pro,and-pixel-10,ios-duo-book)
 *   --all                         Capture all 10 Peach Canvas slots
 *   --no-peach                    Skip Peach Canvas visual capture
 *   --no-verify                   Skip `one verify --fps`
 *   --no-video                    Skip video recording
 *   --video <path>                Use an existing video clip (transcoded to GitHub-ready H.264 MP4)
 *   --routes <list>               Comma-separated routes to record in headless browser walkthrough
 *   --viewport <preset|WxH>       mobile (default 390x844), desktop (1280x800), or WxH
 *   --preview-url <url>           Live web preview URL (linked in PR comment and used for After capture)
 *   --pr <number>                 Explicit GitHub PR number for --post-pr
 *   --summary <text>              Short human-readable summary of the change
 *   --out <dir>                   Output directory (default: .verify)
 *   --attach-preview <appId:slug> Upload video + PNGs + checks to Disposabl Preview Proofs via `disposabl` CLI
 *   --post-pr                     Create or replace the pinned PR comment via `gh` with native inline video
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'

const MARKER = '<!-- disposabl-verify-proof -->'
const DEFAULT_SLOTS = 'ios-17-pro,and-pixel-10,ios-duo-book'
const MAX_GITHUB_VIDEO_BYTES = 9.5 * 1024 * 1024

interface CheckMetrics {
  checkErrors: number
  verifyPassed: number
  verifyFailed: number
  overflows: number
  slowFramePct: number | null
  consoleErrors: number | null
  propertyTestsPassed: number | null
  propertyTestsFailed: number | null
}

interface ProofImage {
  file: string
  device: string
  label: string
  stage: 'before' | 'after'
  url?: string
  storageId?: string
}

interface ProofVideo {
  file: string
  label: string
  bytes: number
  durationSec: number | null
  url?: string
  gifUrl?: string
  storageId?: string
}

interface StageResult {
  ref: string
  commitSha: string
  checks: CheckMetrics
  images: ProofImage[]
  videoFile: string | null
}

interface ViewportConfig {
  label: string
  width: number
  height: number
  scale: number
  mobile: boolean
}

function getFlag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined
}

function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(name)
}

function parseViewport(raw?: string): ViewportConfig {
  if (!raw || raw === 'mobile') {
    return { label: 'mobile', width: 390, height: 844, scale: 2, mobile: true }
  }
  if (raw === 'desktop') {
    return { label: 'desktop', width: 1280, height: 800, scale: 1, mobile: false }
  }
  const m = raw.match(/^(\d{3,4})x(\d{3,4})$/i)
  if (m) {
    const width = Math.max(320, Math.min(1920, Number(m[1])))
    const height = Math.max(480, Math.min(1200, Number(m[2])))
    const mobile = width <= 600
    return { label: `${width}x${height}`, width, height, scale: mobile ? 2 : 1, mobile }
  }
  return { label: 'mobile', width: 390, height: 844, scale: 2, mobile: true }
}

function runCmd(
  cmd: string[],
  cwd: string,
  timeoutMs = 180_000,
): { ok: boolean; code: number; stdout: string; stderr: string } {
  const res = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs })
  return {
    ok: res.exitCode === 0,
    code: res.exitCode,
    stdout: new TextDecoder().decode(res.stdout),
    stderr: new TextDecoder().decode(res.stderr),
  }
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>
      } catch {
        return null
      }
    }
    return null
  }
}

function countDiagnostics(json: Record<string, unknown> | null, fallbackOk: boolean, output: string): number {
  if (json) {
    if (typeof json.errors === 'number') return json.errors
    if (Array.isArray(json.errors)) return json.errors.length
    if (Array.isArray(json.diagnostics)) {
      return json.diagnostics.filter(
        (d) => !d || typeof d !== 'object' || (d as { severity?: string }).severity !== 'warning',
      ).length
    }
  }
  if (fallbackOk) return 0
  const matches = output.match(/\berror\b/gi)
  return Math.max(1, matches?.length ?? 1)
}

function parseVerifyOutput(
  json: Record<string, unknown> | null,
  fallbackOk: boolean,
): Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> {
  if (!json) {
    return { verifyPassed: fallbackOk ? 1 : 0, verifyFailed: fallbackOk ? 0 : 1, overflows: 0, slowFramePct: null }
  }
  const audits = Array.isArray(json.audits) ? (json.audits as Array<Record<string, unknown>>) : []
  const tests = Array.isArray(json.tests) ? (json.tests as Array<Record<string, unknown>>) : []

  let verifyPassed = 0
  let verifyFailed = 0
  let overflows = 0
  const slowPcts: number[] = []

  for (const a of audits) {
    if (a.passed === true) verifyPassed++
    else if (a.passed === false) verifyFailed++
    if (Array.isArray(a.overflow)) overflows += a.overflow.length
    if (Array.isArray(a.dynamicTypeOverflow)) overflows += a.dynamicTypeOverflow.length
    const scroll = a.scroll as { performance?: { overRefreshPct?: number } } | undefined
    if (typeof scroll?.performance?.overRefreshPct === 'number') {
      slowPcts.push(scroll.performance.overRefreshPct)
    }
  }

  for (const t of tests) {
    if (t.passed === true || t.status === 'passed') verifyPassed++
    else if (t.passed === false || t.status === 'failed') verifyFailed++
  }

  if (audits.length === 0 && tests.length === 0) {
    verifyPassed = json.passed === true || fallbackOk ? 1 : 0
    verifyFailed = json.passed === true || fallbackOk ? 0 : 1
  }

  const slowFramePct =
    slowPcts.length > 0 ? Number((slowPcts.reduce((s, n) => s + n, 0) / slowPcts.length).toFixed(1)) : null

  return { verifyPassed, verifyFailed, overflows, slowFramePct }
}

function findTestFiles(root: string): string[] {
  const glob = new Bun.Glob('**/*.test.{ts,tsx,js,mjs}')
  const found: string[] = []
  for (const p of glob.scanSync({ cwd: root })) {
    if (p.includes('node_modules/') || p.includes('/dist/') || p.includes('.one/') || p.endsWith('.one.test.ts')) {
      continue
    }
    found.push(p)
  }
  return found
}

// ---------------------------------------------------------------------------
// Chrome / FFmpeg discovery & video helpers
// ---------------------------------------------------------------------------

function findChromeBinary(): string | null {
  const envCandidates = [process.env.CHROME_PATH, process.env.CHROMIUM_PATH, process.env.CHROME_BIN].filter(
    Boolean,
  ) as string[]
  for (const p of envCandidates) {
    if (existsSync(p)) return p
  }

  const macCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ]
  for (const p of macCandidates) {
    if (existsSync(p)) return p
  }

  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const found = Bun.which(bin)
    if (found) return found
  }

  const home = homedir()
  const playwrightBases = [
    join(home, 'Library', 'Caches', 'ms-playwright'),
    join(home, '.cache', 'ms-playwright'),
  ]
  for (const base of playwrightBases) {
    if (!existsSync(base)) continue
    const dirs = readdirSync(base)
      .filter((d) => d.startsWith('chromium'))
      .sort()
      .reverse()
    for (const dir of dirs) {
      const candidates = [
        join(base, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        join(base, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        join(base, dir, 'chrome-linux', 'chrome'),
        join(base, dir, 'chrome-linux64', 'chrome'),
      ]
      for (const c of candidates) {
        if (existsSync(c)) return c
      }
    }
  }

  return null
}

function probeVideoDuration(videoPath: string, cwd: string): number | null {
  if (!Bun.which('ffprobe') || !existsSync(videoPath)) return null
  const res = runCmd(
    ['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
    cwd,
    15_000,
  )
  const n = Number(res.stdout.trim())
  return res.ok && Number.isFinite(n) && n > 0 ? Number(n.toFixed(1)) : null
}

function normalizeForGitHub(inputPath: string, outputPath: string, cwd: string): boolean {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg || !existsSync(inputPath)) return false

  const attempts: Array<{ crf: number; maxHeight: number }> = [
    { crf: 23, maxHeight: 1080 },
    { crf: 28, maxHeight: 840 },
    { crf: 32, maxHeight: 680 },
  ]

  for (const { crf, maxHeight } of attempts) {
    const vf = `scale=-2:'min(${maxHeight},ih)',scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`
    const res = runCmd(
      [
        ffmpeg,
        '-y',
        '-i',
        inputPath,
        '-vf',
        vf,
        '-r',
        '30',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        String(crf),
        '-pix_fmt',
        'yuv420p',
        '-color_range',
        'tv',
        '-movflags',
        '+faststart',
        '-an',
        outputPath,
      ],
      cwd,
      120_000,
    )
    if (!res.ok || !existsSync(outputPath)) return false
    const size = statSync(outputPath).size
    if (size > 0 && size <= MAX_GITHUB_VIDEO_BYTES) return true
  }
  return existsSync(outputPath) && statSync(outputPath).size > 0
}

// ---------------------------------------------------------------------------
// Minimal CDP Client over Bun WebSocket (zero external npm dependencies)
// ---------------------------------------------------------------------------

class CdpSession {
  private ws: WebSocket
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners = new Map<string, Array<(params: Record<string, unknown>) => void>>()

  private constructor(ws: WebSocket) {
    this.ws = ws
    this.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number
          result?: unknown
          error?: { message?: string }
          method?: string
          params?: Record<string, unknown>
        }
        if (typeof msg.id === 'number') {
          const p = this.pending.get(msg.id)
          if (p) {
            this.pending.delete(msg.id)
            if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'))
            else p.resolve(msg.result)
          }
        } else if (msg.method) {
          const list = this.listeners.get(msg.method)
          if (list) {
            for (const fn of list) fn(msg.params ?? {})
          }
        }
      } catch {
        // ignore malformed CDP payload
      }
    })
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error('CDP WebSocket connect timed out')), 10_000)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolveReady()
      })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        rejectReady(new Error('CDP WebSocket connection failed'))
      })
    })
    return new CdpSession(ws)
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): void {
    const list = this.listeners.get(method) ?? []
    list.push(handler)
    this.listeners.set(method, list)
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolveMsg, rejectMsg) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectMsg(new Error(`CDP timeout: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolveMsg(v as T)
        },
        reject: (e) => {
          clearTimeout(timer)
          rejectMsg(e)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval<T = unknown>(expression: string): Promise<T | null> {
    const res = await this.send<{ result?: { value?: T } }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    return res?.result?.value ?? null
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

async function withChromeCdp<T>(
  chromeBin: string,
  viewport: ViewportConfig,
  fn: (cdp: CdpSession) => Promise<T>,
): Promise<T> {
  const port = 9300 + Math.floor(Math.random() * 500)
  const profileDir = join(tmpdir(), `disposabl-cdp-${Date.now()}-${Math.floor(Math.random() * 10_000)}`)
  mkdirSync(profileDir, { recursive: true })

  const chrome = Bun.spawn(
    [
      chromeBin,
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--hide-scrollbars',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${viewport.width},${viewport.height}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  )

  try {
    let wsUrl: string | null = null
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(500) })
        if (res.ok) {
          const targets = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>
          const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl
            break
          }
        }
      } catch {
        // wait for Chrome CDP
      }
      await Bun.sleep(200)
    }
    if (!wsUrl) throw new Error('Timed out waiting for headless Chrome DevTools endpoint')

    const cdp = await CdpSession.connect(wsUrl)
    try {
      await cdp.send('Page.enable')
      await cdp.send('Runtime.enable')
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.scale,
        mobile: viewport.mobile,
      })
      return await fn(cdp)
    } finally {
      cdp.close()
    }
  } finally {
    try {
      chrome.kill()
    } catch {
      // ignore
    }
    await Bun.sleep(150)
    rmSync(profileDir, { recursive: true, force: true })
  }
}

async function renderBannerPng(
  chromeBin: string,
  outPath: string,
  width: number,
  left: { badge: string; label: string; tone: 'muted' | 'accent' },
  right?: { badge: string; label: string; tone: 'muted' | 'accent' },
): Promise<boolean> {
  const height = 48
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const pillStyle = (tone: 'muted' | 'accent') =>
    tone === 'accent'
      ? 'background:#10b981;color:#041c13;'
      : 'background:#30363d;color:#e6edf3;'
  const cell = (item: { badge: string; label: string; tone: 'muted' | 'accent' }) =>
    `<div class="cell"><span class="badge" style="${pillStyle(item.tone)}">${esc(item.badge)}</span><span class="label">${esc(item.label)}</span></div>`

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: ${width}px; height: ${height}px; overflow: hidden;
      background: #0d1117; color: #e6edf3;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex; align-items: stretch; border-bottom: 1px solid #30363d;
    }
    .cell {
      flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px;
      padding: 0 14px; min-width: 0;
    }
    .divider { width: 2px; background: #30363d; }
    .badge {
      font-size: 11px; font-weight: 700; letter-spacing: 0.06em;
      padding: 3px 8px; border-radius: 999px; flex-shrink: 0;
    }
    .label {
      font-size: 13px; font-weight: 600; color: #c9d1d9;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
  </style></head><body>${cell(left)}${right ? `<div class="divider"></div>${cell(right)}` : ''}</body></html>`

  try {
    await withChromeCdp(
      chromeBin,
      { label: 'banner', width, height, scale: 1, mobile: false },
      async (cdp) => {
        await cdp.send('Page.navigate', { url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}` })
        await Bun.sleep(250)
        const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })
        writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
      },
    )
    return existsSync(outPath)
  } catch {
    return false
  }
}

async function waitForAppReady(cdp: CdpSession, maxMs = 10_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < maxMs) {
    const ready = await cdp
      .eval<boolean>(
        `(() => {
          if (document.readyState !== 'complete') return false;
          const text = (document.body?.innerText || '').trim();
          const hasVisual = !!document.querySelector('canvas, svg, img, main, button, input');
          return text.length > 0 || hasVisual;
        })()`,
      )
      .catch(() => false)
    if (ready) {
      await cdp.eval(`document.fonts?.ready?.then(() => true)`).catch(() => null)
      await Bun.sleep(350)
      return
    }
    await Bun.sleep(200)
  }
}

async function smoothScrollStep(cdp: CdpSession): Promise<void> {
  await cdp
    .eval(
      `(async () => {
        const findScroller = () => {
          const all = [document.scrollingElement, ...document.querySelectorAll('*')].filter(Boolean);
          let best = null;
          let bestDelta = 0;
          for (const el of all) {
            const delta = el.scrollHeight - el.clientHeight;
            if (delta > 120 && delta > bestDelta) {
              const st = getComputedStyle(el);
              if (el === document.scrollingElement || /(auto|scroll)/.test(st.overflowY)) {
                best = el;
                bestDelta = delta;
              }
            }
          }
          return best;
        };
        const el = findScroller();
        if (!el) return;
        const max = Math.min(el.scrollHeight - el.clientHeight, 640);
        const steps = 18;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
          el.scrollTop = Math.round(max * ease);
          await new Promise((r) => setTimeout(r, 32));
        }
        await new Promise((r) => setTimeout(r, 280));
        for (let i = steps - 1; i >= 0; i--) {
          const t = i / steps;
          const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
          el.scrollTop = Math.round(max * ease);
          await new Promise((r) => setTimeout(r, 26));
        }
      })()`,
    )
    .catch(() => null)
}

async function discoverSafeNavClicks(cdp: CdpSession): Promise<Array<{ label: string; x: number; y: number }>> {
  const items = await cdp
    .eval<Array<{ label: string; x: number; y: number }>>(
      `(() => {
        const forbidden = /delete|remove|sign out|log out|logout|submit|send|create|reset|clear|install|buy|pay|feedback/i;
        const nodes = [...document.querySelectorAll('[role="tab"], nav a, nav button')];
        const picked = [];
        const seen = new Set();
        for (const el of nodes) {
          if (el.tagName === 'NAV') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 24 || rect.height < 24 || rect.top < 0 || rect.bottom > window.innerHeight + 4) continue;
          if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current') === 'page') continue;
          const label = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 32);
          if (!label || forbidden.test(label) || seen.has(label.toLowerCase())) continue;
          seen.add(label.toLowerCase());
          picked.push({ label, x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) });
          if (picked.length >= 2) break;
        }
        return picked;
      })()`,
    )
    .catch(() => null)
  return Array.isArray(items) ? items : []
}

async function startLocalOneDev(appDir: string): Promise<{ url: string; stop: () => void } | null> {
  const port = 3400 + Math.floor(Math.random() * 450)
  const devProc = Bun.spawn(['bunx', 'one', 'dev', '--port', String(port)], {
    cwd: appDir,
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${url}/`, { signal: AbortSignal.timeout(500) })
      if (res.ok || res.status < 500) {
        return {
          url,
          stop: () => {
            try {
              devProc.kill()
            } catch {
              // ignore
            }
          },
        }
      }
    } catch {
      // keep waiting
    }
    await Bun.sleep(500)
  }
  try {
    devProc.kill()
  } catch {
    // ignore
  }
  return null
}

async function recordWebWalkthrough(opts: {
  repoRoot: string
  outDir: string
  stage: 'before' | 'after'
  viewport: ViewportConfig
  routes: string[] | null
  targetUrl?: string
  captureScreenshots: boolean
}): Promise<{ videoFile: string | null; images: ProofImage[]; consoleErrors: number | null }> {
  const { repoRoot, outDir, stage, viewport, routes, targetUrl, captureScreenshots } = opts
  const chromeBin = findChromeBinary()
  const ffmpeg = Bun.which('ffmpeg')
  if (!chromeBin || !ffmpeg) {
    return { videoFile: null, images: [], consoleErrors: null }
  }

  let baseUrl = targetUrl?.replace(/\/+$/, '') ?? null
  let stopDev: (() => void) | null = null
  if (!baseUrl) {
    const appDir = join(repoRoot, 'apps/app')
    if (!existsSync(appDir)) return { videoFile: null, images: [], consoleErrors: null }
    const dev = await startLocalOneDev(appDir)
    if (!dev) return { videoFile: null, images: [], consoleErrors: null }
    baseUrl = dev.url
    stopDev = dev.stop
  }

  const framesDir = join(tmpdir(), `disposabl-frames-${stage}-${Date.now()}`)
  const shotDir = join(outDir, stage)
  mkdirSync(framesDir, { recursive: true })
  if (captureScreenshots) mkdirSync(shotDir, { recursive: true })

  const images: ProofImage[] = []
  let consoleErrorCount = 0
  const frames: Array<{ file: string; tsMs: number }> = []
  const videoOut = join(outDir, `${stage}-raw.mp4`)

  try {
    await withChromeCdp(chromeBin, viewport, async (cdp) => {
      cdp.on('Runtime.exceptionThrown', () => {
        consoleErrorCount++
      })
      cdp.on('Runtime.consoleAPICalled', (p) => {
        if (p.type !== 'error') return
        const args = Array.isArray(p.args) ? (p.args as Array<{ value?: unknown; description?: string }>) : []
        const text = args.map((a) => String(a.value ?? a.description ?? '')).join(' ')
        if (/favicon\.ico|404 \(Not Found\)/i.test(text)) return
        consoleErrorCount++
      })

      let frameSeq = 0
      const pushFrame = (base64: string, tsSec?: number) => {
        const file = join(framesDir, `frame-${String(frameSeq++).padStart(5, '0')}.jpg`)
        writeFileSync(file, Buffer.from(base64, 'base64'))
        frames.push({ file, tsMs: tsSec ? tsSec * 1000 : performance.now() })
      }

      const captureKeyFrame = async (slug?: string) => {
        try {
          const jpg = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 92 })
          pushFrame(jpg.data)
          if (captureScreenshots && slug) {
            const png = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })
            const pngPath = join(shotDir, `${slug}.png`)
            writeFileSync(pngPath, Buffer.from(png.data, 'base64'))
            images.push({
              file: pngPath,
              device: slug,
              label: `${stage.toUpperCase()} · ${slug}`,
              stage,
            })
          }
        } catch {
          // ignore screenshot error
        }
      }

      cdp.on('Page.screencastFrame', (params) => {
        const sessionId = params.sessionId as number | undefined
        const data = params.data as string | undefined
        const meta = params.metadata as { timestamp?: number } | undefined
        if (typeof sessionId === 'number') {
          void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => null)
        }
        if (data) pushFrame(data, meta?.timestamp)
      })

      const setTheme = async (theme: 'dark' | 'light') => {
        await cdp.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: theme }],
        })
      }

      // Load initial route before starting screencast so we skip cold blank-page flicker
      const initialRoute = routes && routes.length > 0 ? routes[0] : '/'
      await setTheme('dark')
      await cdp.send('Page.navigate', { url: `${baseUrl}${initialRoute}` })
      await waitForAppReady(cdp)

      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 })
      await captureKeyFrame(`${viewport.label}-dark`)
      await Bun.sleep(950)
      await smoothScrollStep(cdp)
      await Bun.sleep(350)

      if (routes && routes.length > 1) {
        for (const r of routes.slice(1, 4)) {
          const slug = `${viewport.label}-${r.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'view'}`
          await cdp.send('Page.navigate', { url: `${baseUrl}${r.startsWith('/') ? r : `/${r}`}` })
          await waitForAppReady(cdp, 6_000)
          await captureKeyFrame(slug)
          await Bun.sleep(900)
          await smoothScrollStep(cdp)
          await Bun.sleep(300)
        }
      } else {
        // Auto-discover safe tab transitions on the live UI
        const navClicks = await discoverSafeNavClicks(cdp)
        for (const tab of navClicks) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tab.x, y: tab.y, button: 'left', clickCount: 1 })
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tab.x, y: tab.y, button: 'left', clickCount: 1 })
          await Bun.sleep(750)
          const slug = `${viewport.label}-${tab.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tab'}`
          await captureKeyFrame(slug)
          await smoothScrollStep(cdp)
          await Bun.sleep(350)
        }
      }

      // Show light mode parity cleanly at the end of the walkthrough
      await setTheme('light')
      await Bun.sleep(500)
      await captureKeyFrame(`${viewport.label}-light`)
      await Bun.sleep(900)

      await cdp.send('Page.stopScreencast').catch(() => null)
    })

    if (frames.length < 2) {
      return { videoFile: null, images, consoleErrors: consoleErrorCount }
    }

    const concatLines = ['ffconcat version 1.0']
    for (let i = 0; i < frames.length; i++) {
      const durSec =
        i < frames.length - 1
          ? Math.max(0.016, Math.min(2.0, (frames[i + 1].tsMs - frames[i].tsMs) / 1000))
          : 0.45
      concatLines.push(`file '${frames[i].file.replace(/'/g, "'\\''")}'`)
      concatLines.push(`duration ${durSec.toFixed(4)}`)
    }
    concatLines.push(`file '${frames[frames.length - 1].file.replace(/'/g, "'\\''")}'`)
    const concatFile = join(framesDir, 'concat.txt')
    writeFileSync(concatFile, `${concatLines.join('\n')}\n`)

    const enc = runCmd(
      [
        ffmpeg,
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatFile,
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
        '-fps_mode',
        'cfr',
        '-r',
        '30',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '23',
        '-pix_fmt',
        'yuv420p',
        '-color_range',
        'tv',
        '-movflags',
        '+faststart',
        '-an',
        videoOut,
      ],
      repoRoot,
      120_000,
    )

    return {
      videoFile: enc.ok && existsSync(videoOut) && statSync(videoOut).size > 0 ? videoOut : null,
      images,
      consoleErrors: consoleErrorCount,
    }
  } catch (err) {
    console.warn(`[verify-proof] Web video recording skipped (${stage}):`, err instanceof Error ? err.message : err)
    return { videoFile: null, images, consoleErrors: null }
  } finally {
    stopDev?.()
    rmSync(framesDir, { recursive: true, force: true })
  }
}

async function composeProofVideo(opts: {
  repoRoot: string
  outDir: string
  after: StageResult
  before: StageResult | null
  viewport: ViewportConfig
  customVideoPath?: string
}): Promise<ProofVideo | null> {
  const { repoRoot, outDir, after, before, viewport, customVideoPath } = opts
  const finalPath = join(outDir, 'proof.mp4')
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg) return null

  // 1. Explicit custom --video passed by user/agent
  if (customVideoPath) {
    const resolved = resolve(repoRoot, customVideoPath)
    if (!existsSync(resolved)) {
      console.warn(`[verify-proof] Custom --video not found: ${resolved}`)
      return null
    }
    if (!normalizeForGitHub(resolved, finalPath, repoRoot)) return null
    return {
      file: finalPath,
      label: basename(resolved),
      bytes: statSync(finalPath).size,
      durationSec: probeVideoDuration(finalPath, repoRoot),
    }
  }

  // 2. Side-by-side Before vs After comparison video
  if (before?.videoFile && after.videoFile && existsSync(before.videoFile) && existsSync(after.videoFile)) {
    const targetH = viewport.mobile ? 900 : 540
    const aspect = viewport.width / viewport.height
    const paneW = Math.round((targetH * aspect) / 2) * 2
    const dividerW = 2
    const totalW = paneW * 2 + dividerW

    const beforeDur = probeVideoDuration(before.videoFile, repoRoot) ?? 6
    const afterDur = probeVideoDuration(after.videoFile, repoRoot) ?? 6
    const maxDur = Math.max(beforeDur, afterDur)
    const padBefore = Math.max(0, Number((maxDur - beforeDur).toFixed(2)))
    const padAfter = Math.max(0, Number((maxDur - afterDur).toFixed(2)))

    const chromeBin = findChromeBinary()
    const bannerPath = join(outDir, 'banner.png')
    const hasBanner = chromeBin
      ? await renderBannerPng(
          chromeBin,
          bannerPath,
          totalW,
          { badge: 'BEFORE', label: `${before.ref} (${before.commitSha})`, tone: 'muted' },
          { badge: 'AFTER', label: `${after.ref} (${after.commitSha})`, tone: 'accent' },
        )
      : false

    const leftChain = `[0:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30${padBefore > 0.05 ? `,tpad=stop_mode=clone:stop_duration=${padBefore}` : ''}[left]`
    const rightChain = `[1:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30${padAfter > 0.05 ? `,tpad=stop_mode=clone:stop_duration=${padAfter}` : ''}[right]`
    const divChain = `color=c=#30363d:s=${dividerW}x${targetH}:r=30:d=${maxDur.toFixed(2)}[div]`

    const rawComposed = join(outDir, 'proof-composed.mp4')
    const args = hasBanner
      ? [
          ffmpeg,
          '-y',
          '-i',
          before.videoFile,
          '-i',
          after.videoFile,
          '-loop',
          '1',
          '-t',
          maxDur.toFixed(2),
          '-i',
          bannerPath,
          '-filter_complex',
          `${leftChain};${rightChain};${divChain};[left][div][right]hstack=inputs=3[side];[2:v]fps=30[hdr];[hdr][side]vstack=inputs=2,format=yuv420p[v]`,
          '-map',
          '[v]',
          '-t',
          maxDur.toFixed(2),
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          '-color_range',
          'tv',
          '-movflags',
          '+faststart',
          '-an',
          rawComposed,
        ]
      : [
          ffmpeg,
          '-y',
          '-i',
          before.videoFile,
          '-i',
          after.videoFile,
          '-filter_complex',
          `${leftChain};${rightChain};${divChain};[left][div][right]hstack=inputs=3,format=yuv420p[v]`,
          '-map',
          '[v]',
          '-t',
          maxDur.toFixed(2),
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          '-color_range',
          'tv',
          '-movflags',
          '+faststart',
          '-an',
          rawComposed,
        ]

    const res = runCmd(args, repoRoot, 120_000)
    rmSync(bannerPath, { force: true })
    if (res.ok && existsSync(rawComposed) && statSync(rawComposed).size > 0) {
      if (statSync(rawComposed).size <= MAX_GITHUB_VIDEO_BYTES) {
        writeFileSync(finalPath, readFileSync(rawComposed))
      } else {
        normalizeForGitHub(rawComposed, finalPath, repoRoot)
      }
      rmSync(rawComposed, { force: true })
      if (existsSync(finalPath) && statSync(finalPath).size > 0) {
        return {
          file: finalPath,
          label: `Before (${before.ref}) vs After (${after.ref})`,
          bytes: statSync(finalPath).size,
          durationSec: probeVideoDuration(finalPath, repoRoot),
        }
      }
    }
  }

  // 3. Single After video (with optional clean header banner)
  if (after.videoFile && existsSync(after.videoFile)) {
    const targetH = viewport.mobile ? 900 : 720
    const aspect = viewport.width / viewport.height
    const paneW = Math.round((targetH * aspect) / 2) * 2
    const dur = probeVideoDuration(after.videoFile, repoRoot) ?? 6
    const chromeBin = findChromeBinary()
    const bannerPath = join(outDir, 'banner.png')
    const hasBanner = chromeBin
      ? await renderBannerPng(chromeBin, bannerPath, paneW, {
          badge: 'AFTER',
          label: `${after.ref} (${after.commitSha})`,
          tone: 'accent',
        })
      : false

    if (hasBanner) {
      const rawComposed = join(outDir, 'proof-composed.mp4')
      const res = runCmd(
        [
          ffmpeg,
          '-y',
          '-i',
          after.videoFile,
          '-loop',
          '1',
          '-t',
          dur.toFixed(2),
          '-i',
          bannerPath,
          '-filter_complex',
          `[0:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30[main];[1:v]fps=30[hdr];[hdr][main]vstack=inputs=2,format=yuv420p[v]`,
          '-map',
          '[v]',
          '-t',
          dur.toFixed(2),
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          '-color_range',
          'tv',
          '-movflags',
          '+faststart',
          '-an',
          rawComposed,
        ],
        repoRoot,
        120_000,
      )
      rmSync(bannerPath, { force: true })
      if (res.ok && existsSync(rawComposed) && statSync(rawComposed).size > 0) {
        if (statSync(rawComposed).size <= MAX_GITHUB_VIDEO_BYTES) {
          writeFileSync(finalPath, readFileSync(rawComposed))
        } else {
          normalizeForGitHub(rawComposed, finalPath, repoRoot)
        }
        rmSync(rawComposed, { force: true })
        if (existsSync(finalPath) && statSync(finalPath).size > 0) {
          return {
            file: finalPath,
            label: `After (${after.ref})`,
            bytes: statSync(finalPath).size,
            durationSec: probeVideoDuration(finalPath, repoRoot),
          }
        }
      }
    }

    if (normalizeForGitHub(after.videoFile, finalPath, repoRoot)) {
      return {
        file: finalPath,
        label: `After (${after.ref})`,
        bytes: statSync(finalPath).size,
        durationSec: probeVideoDuration(finalPath, repoRoot),
      }
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// Peach Canvas visual + video capture
// ---------------------------------------------------------------------------

async function isPeachCanvasReady(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:7670/health', { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

async function capturePeachCanvas(
  repoRoot: string,
  outDir: string,
  stage: 'before' | 'after',
  slots: string,
  recordVideo: boolean,
): Promise<{ consoleErrors: number | null; images: ProofImage[]; videoFile: string | null }> {
  const appDir = join(repoRoot, 'apps/app')
  if (!existsSync(appDir) || !(await isPeachCanvasReady())) {
    return { consoleErrors: null, images: [], videoFile: null }
  }

  const peachBin = existsSync(join(repoRoot, 'scripts/peach-canvas.ts'))
    ? [process.execPath, join(repoRoot, 'scripts/peach-canvas.ts')]
    : ['peach-canvas']

  const dev = await startLocalOneDev(appDir)
  if (!dev) return { consoleErrors: null, images: [], videoFile: null }

  try {
    const port = new URL(dev.url).port
    runCmd([...peachBin, 'load', port, '--slots', slots], repoRoot, 60_000)
    await Bun.sleep(2500)

    const errRes = runCmd([...peachBin, 'errors', '--slots', slots], repoRoot, 20_000)
    const errLines = errRes.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/0 errors|no errors|clean/i.test(l) && /error|exception|uncaught|failed/i.test(l))
    const consoleErrors = errRes.ok ? errLines.length : null

    const shotDir = join(outDir, stage)
    mkdirSync(shotDir, { recursive: true })
    runCmd([...peachBin, 'capture', '--dir', shotDir, '--slots', slots], repoRoot, 60_000)

    let videoFile: string | null = null
    if (recordVideo) {
      const firstSlot = slots === 'all' ? 'ios-17-pro' : slots.split(',')[0]?.trim() || 'ios-17-pro'
      const rawPeachVideo = join(outDir, `${stage}-peach.mp4`)
      const recRes = runCmd(
        [...peachBin, 'record', firstSlot, '--output', rawPeachVideo, '--duration', '5'],
        repoRoot,
        60_000,
      )
      if (recRes.ok && existsSync(rawPeachVideo) && statSync(rawPeachVideo).size > 0) {
        videoFile = rawPeachVideo
      }
    }

    const images: ProofImage[] = existsSync(shotDir)
      ? readdirSync(shotDir)
          .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
          .sort()
          .map((f) => {
            const device = f.replace(/\.(png|jpe?g|webp)$/i, '')
            return { file: join(shotDir, f), device, label: `${stage.toUpperCase()} · ${device}`, stage }
          })
      : []

    return { consoleErrors, images, videoFile }
  } finally {
    dev.stop()
  }
}

// ---------------------------------------------------------------------------
// Stage runner (checks + tests + visual/video capture)
// ---------------------------------------------------------------------------

async function runStage(opts: {
  repoRoot: string
  outDir: string
  stage: 'before' | 'after'
  ref: string
  slots: string
  viewport: ViewportConfig
  routes: string[] | null
  previewUrl?: string
  skipVerify: boolean
  skipPeach: boolean
  skipVideo: boolean
}): Promise<StageResult> {
  const { repoRoot, outDir, stage, ref, slots, viewport, routes, previewUrl, skipVerify, skipPeach, skipVideo } = opts
  const appDir = join(repoRoot, 'apps/app')
  const shaRes = runCmd(['git', 'rev-parse', '--short', 'HEAD'], repoRoot, 10_000)
  const commitSha = shaRes.ok ? shaRes.stdout.trim() : ref

  const checkRes = runCmd(['bunx', 'one', 'check', '--format', 'json'], appDir, 120_000)
  const checkErrors = countDiagnostics(
    parseJsonSafe(checkRes.stdout),
    checkRes.ok,
    `${checkRes.stdout}\n${checkRes.stderr}`,
  )

  let verifyMetrics: Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> = {
    verifyPassed: 0,
    verifyFailed: 0,
    overflows: 0,
    slowFramePct: null,
  }
  if (!skipVerify) {
    let verifyRes = runCmd(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000)
    let verifyJson = parseJsonSafe(verifyRes.stdout)
    if (!verifyRes.ok && !verifyJson) {
      console.warn(`[verify-proof] one verify returned no JSON (${stage}), retrying once...`, verifyRes.stderr.trim().slice(0, 300))
      await Bun.sleep(1000)
      verifyRes = runCmd(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000)
      verifyJson = parseJsonSafe(verifyRes.stdout)
    }
    if (!verifyRes.ok && !verifyJson) {
      console.warn(`[verify-proof] one verify failed (${stage}):`, (verifyRes.stderr || verifyRes.stdout).trim().slice(0, 500))
    }
    verifyMetrics = parseVerifyOutput(verifyJson, verifyRes.ok)
  }

  let propertyTestsPassed: number | null = null
  let propertyTestsFailed: number | null = null
  const unitTests = findTestFiles(repoRoot)
  if (unitTests.length > 0) {
    const tRes = runCmd(['bun', 'test', ...unitTests], repoRoot, 120_000)
    const combined = `${tRes.stdout}\n${tRes.stderr}`
    const passMatch = combined.match(/(\d+)\s+pass/i)
    const failMatch = combined.match(/(\d+)\s+fail/i)
    propertyTestsPassed = passMatch ? Number(passMatch[1]) : tRes.ok ? unitTests.length : 0
    propertyTestsFailed = failMatch ? Number(failMatch[1]) : tRes.ok ? 0 : 1
  }

  const peach = skipPeach
    ? { consoleErrors: null, images: [] as ProofImage[], videoFile: null as string | null }
    : await capturePeachCanvas(repoRoot, outDir, stage, slots, !skipVideo)

  let images = peach.images
  let videoFile = peach.videoFile
  let consoleErrors = peach.consoleErrors

  // If Peach Canvas didn't record a video (not running or --no-peach), record via headless Chrome CDP
  if (!skipVideo && !videoFile) {
    console.log(`[verify-proof] Recording ${stage} walkthrough video (${viewport.label})...`)
    const web = await recordWebWalkthrough({
      repoRoot,
      outDir,
      stage,
      viewport,
      routes,
      targetUrl: stage === 'after' ? previewUrl : undefined,
      captureScreenshots: images.length === 0,
    })
    videoFile = web.videoFile
    if (images.length === 0 && web.images.length > 0) images = web.images
    if (consoleErrors === null && web.consoleErrors !== null) consoleErrors = web.consoleErrors
  }

  return {
    ref,
    commitSha,
    checks: {
      checkErrors,
      ...verifyMetrics,
      consoleErrors,
      propertyTestsPassed,
      propertyTestsFailed,
    },
    images,
    videoFile,
  }
}

// ---------------------------------------------------------------------------
// High-craft PR Comment Markdown builder
// ---------------------------------------------------------------------------

function fmtDelta(before: number | null, after: number | null, lowerIsBetter = true, suffix = ''): string {
  if (before === null || after === null) return '—'
  const diff = Number((after - before).toFixed(1))
  if (diff === 0) return '—'
  const sign = diff > 0 ? '+' : ''
  const improved = lowerIsBetter ? diff < 0 : diff > 0
  return `${improved ? '✅' : '⚠️'} ${sign}${diff}${suffix}`
}

function relMediaPath(outDir: string, file: string): string {
  const rel = relative(outDir, file).replace(/\\/g, '/')
  return rel.startsWith('.') ? rel : `./${rel}`
}

function buildMarkdown(opts: {
  outDir: string
  after: StageResult
  before: StageResult | null
  video: ProofVideo | null
  summary?: string
  previewUrl?: string
  useLocalAttachPaths: boolean
}): string {
  const { outDir, after, before, video, summary, previewUrl, useLocalAttachPaths } = opts

  const hasFailure =
    after.checks.checkErrors > 0 ||
    after.checks.verifyFailed > 0 ||
    (after.checks.propertyTestsFailed ?? 0) > 0
  const hasWarning = after.checks.overflows > 0 || (after.checks.consoleErrors ?? 0) > 0
  const statusBadge = hasFailure
    ? '❌ Checks Failed'
    : hasWarning
      ? '⚠️ Passed with Warnings'
      : '✅ All Checks Passing'

  const lines: string[] = [
    MARKER,
    `### 🎬 Verification Proof — ${statusBadge}`,
    '',
  ]

  if (summary?.trim()) {
    lines.push(`> ${summary.trim().replace(/\n/g, '\n> ')}`, '')
  }

  const metaParts: string[] = [
    before
      ? `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`) ← \`${before.ref}\` (\`${before.commitSha}\`)`
      : `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`)`,
  ]
  if (previewUrl?.trim()) {
    metaParts.push(`**Preview:** [Open Web Preview](${previewUrl.trim()})`)
  }
  if (video) {
    const dur = video.durationSec ? `${video.durationSec}s` : null
    const mb = `${(video.bytes / (1024 * 1024)).toFixed(1)} MB`
    metaParts.push(`**Video:** ${video.label} (${[dur, mb].filter(Boolean).join(' · ')})`)
  }
  lines.push(metaParts.join(' · '), '')

  // Video FIRST — front and center so reviewers see the inline player immediately!
  if (video) {
    if (useLocalAttachPaths) {
      // `gh pr comment --body-file --attach <video>` rewrites this local reference to an inline GitHub video player.
      lines.push(`![Verification Video](${relMediaPath(outDir, video.file)})`, '')
    } else if (video.gifUrl && video.url) {
      lines.push(
        `[![Verification Video (${video.label})](${video.gifUrl})](${video.url})`,
        '',
        `[▶️ Open Full HD MP4 (${[video.durationSec ? `${video.durationSec}s` : null, `${(video.bytes / (1024 * 1024)).toFixed(1)} MB`].filter(Boolean).join(' · ')})](${video.url})`,
        '',
      )
    } else if (video.url) {
      lines.push(`[▶️ Watch Verification Video (${video.label})](${video.url})`, '')
    } else {
      lines.push(`_Video recorded locally at \`${video.file}\` (attach via \`gh pr comment --attach\` to render inline on GitHub)._`, '')
    }
  }

  // Scannable 1-line check pills
  const pills: string[] = [
    `${after.checks.checkErrors === 0 ? '✅' : '❌'} \`one check\` ${after.checks.checkErrors} errors`,
    `${after.checks.verifyFailed === 0 ? '✅' : '❌'} \`one verify\` ${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail`,
    `${after.checks.overflows === 0 ? '✅' : '⚠️'} ${after.checks.overflows} overflows`,
  ]
  if (after.checks.slowFramePct !== null) {
    pills.push(`⚡ ${after.checks.slowFramePct}% slow frames`)
  }
  if (after.checks.consoleErrors !== null) {
    pills.push(`${after.checks.consoleErrors === 0 ? '✅' : '⚠️'} ${after.checks.consoleErrors} console errors`)
  }
  if (after.checks.propertyTestsPassed !== null) {
    const pf = after.checks.propertyTestsFailed ?? 0
    pills.push(`${pf === 0 ? '✅' : '❌'} ${after.checks.propertyTestsPassed} unit tests`)
  }
  lines.push(`**Checks:** ${pills.join(' · ')}`, '')

  // Detailed metrics table (collapsible when video is present so the comment stays super clean)
  const metricLines: string[] = []
  if (before) {
    metricLines.push(
      `| Check | Before (\`${before.ref}\`) | After (\`${after.ref}\`) | Delta |`,
      '| --- | --- | --- | --- |',
      `| \`one check\` errors | ${before.checks.checkErrors} | ${after.checks.checkErrors} | ${fmtDelta(before.checks.checkErrors, after.checks.checkErrors, true)} |`,
      `| \`one verify\` tests | ${before.checks.verifyPassed} pass / ${before.checks.verifyFailed} fail | ${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail | ${fmtDelta(before.checks.verifyFailed, after.checks.verifyFailed, true)} |`,
      `| Layout overflows | ${before.checks.overflows} | ${after.checks.overflows} | ${fmtDelta(before.checks.overflows, after.checks.overflows, true)} |`,
    )
    if (before.checks.slowFramePct !== null || after.checks.slowFramePct !== null) {
      metricLines.push(
        `| Slow frames (>16ms) | ${before.checks.slowFramePct ?? '—'}% | ${after.checks.slowFramePct ?? '—'}% | ${fmtDelta(before.checks.slowFramePct, after.checks.slowFramePct, true, '%')} |`,
      )
    }
    if (before.checks.consoleErrors !== null || after.checks.consoleErrors !== null) {
      metricLines.push(
        `| Console errors | ${before.checks.consoleErrors ?? '—'} | ${after.checks.consoleErrors ?? '—'} | ${fmtDelta(before.checks.consoleErrors, after.checks.consoleErrors, true)} |`,
      )
    }
    if (before.checks.propertyTestsPassed !== null || after.checks.propertyTestsPassed !== null) {
      metricLines.push(
        `| Unit / property tests | ${before.checks.propertyTestsPassed ?? 0} pass / ${before.checks.propertyTestsFailed ?? 0} fail | ${after.checks.propertyTestsPassed ?? 0} pass / ${after.checks.propertyTestsFailed ?? 0} fail | ${fmtDelta(before.checks.propertyTestsFailed, after.checks.propertyTestsFailed, true)} |`,
      )
    }
  } else {
    metricLines.push(
      '| Check | Result |',
      '| --- | --- |',
      `| \`one check\` errors | ${after.checks.checkErrors === 0 ? '✅ 0' : `❌ ${after.checks.checkErrors}`} |`,
      `| \`one verify\` tests | ${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail |`,
      `| Layout overflows | ${after.checks.overflows === 0 ? '✅ 0' : `⚠️ ${after.checks.overflows}`} |`,
    )
    if (after.checks.slowFramePct !== null) metricLines.push(`| Slow frames (>16ms) | ${after.checks.slowFramePct}% |`)
    if (after.checks.consoleErrors !== null) metricLines.push(`| Console errors | ${after.checks.consoleErrors} |`)
    if (after.checks.propertyTestsPassed !== null) {
      metricLines.push(
        `| Unit / property tests | ${after.checks.propertyTestsPassed} pass / ${after.checks.propertyTestsFailed ?? 0} fail |`,
      )
    }
  }

  if (video) {
    lines.push('<details>', '<summary>📊 Detailed Check Metrics</summary>', '', ...metricLines, '', '</details>', '')
  } else {
    lines.push(...metricLines, '')
  }

  // Screenshots gallery (collapsible when video is present)
  const devices = [...new Set([...(before?.images.map((i) => i.device) ?? []), ...after.images.map((i) => i.device)])]
  if (devices.length > 0) {
    const imgRef = (img: ProofImage | undefined, alt: string): string => {
      if (!img) return '—'
      if (useLocalAttachPaths) return `![${alt}](${relMediaPath(outDir, img.file)})`
      if (img.url) return `![${alt}](${img.url})`
      return `\`${relMediaPath(outDir, img.file)}\``
    }

    const shotLines: string[] = []
    if (before && before.images.length > 0) {
      shotLines.push('| View | Before | After |', '| --- | --- | --- |')
      for (const dev of devices) {
        const b = before.images.find((i) => i.device === dev)
        const a = after.images.find((i) => i.device === dev)
        shotLines.push(`| \`${dev}\` | ${imgRef(b, `Before ${dev}`)} | ${imgRef(a, `After ${dev}`)} |`)
      }
    } else {
      shotLines.push('| View | Screenshot |', '| --- | --- |')
      for (const a of after.images) {
        shotLines.push(`| \`${a.device}\` | ${imgRef(a, a.device)} |`)
      }
    }

    if (video) {
      lines.push(
        '<details>',
        `<summary>📸 ${before && before.images.length > 0 ? 'Before vs. After Screenshots' : 'Screenshots'} (${devices.length})</summary>`,
        '',
        ...shotLines,
        '',
        '</details>',
        '',
      )
    } else {
      lines.push('#### 📸 Visual Proof', '', ...shotLines, '')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

// ---------------------------------------------------------------------------
// Disposabl Preview Proofs upload (video + screenshots + metrics)
// ---------------------------------------------------------------------------

async function attachToPreview(
  target: string,
  after: StageResult,
  before: StageResult | null,
  video: ProofVideo | null,
  summary: string | undefined,
  repoRoot: string,
): Promise<void> {
  const [appId, previewSlug] = target.split(':')
  if (!appId || !previewSlug) throw new Error('--attach-preview expects <appId>:<previewSlug>')

  const uploaded: Array<{ storageId: string; label: string; device: string; stage: 'before' | 'after' }> = []

  const uploadFile = async (filePath: string, contentType: string): Promise<string | null> => {
    const upUrlRes = runCmd(['disposabl', 'previews', 'create-proof-upload-url', '--no-update'], repoRoot, 30_000)
    const upJson = parseJsonSafe(upUrlRes.stdout)
    const uploadUrl = typeof upJson?.uploadUrl === 'string' ? upJson.uploadUrl : undefined
    if (!uploadUrl) return null

    const bytes = readFileSync(filePath)
    const put = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': contentType }, body: bytes })
    const resJson = (await put.json().catch(() => null)) as { storageId?: string } | null
    return resJson?.storageId ?? null
  }

  if (video && existsSync(video.file)) {
    const storageId = await uploadFile(video.file, 'video/mp4')
    if (storageId) {
      video.storageId = storageId
      uploaded.push({ storageId, label: video.label, device: 'video', stage: 'after' })
    }
  }

  const allImages = [...(before?.images ?? []), ...after.images]
  for (const img of allImages) {
    const storageId = await uploadFile(img.file, 'image/png')
    if (storageId) {
      img.storageId = storageId
      uploaded.push({ storageId, label: img.label, device: img.device, stage: img.stage })
    }
  }

  const payload = {
    appId,
    previewSlug,
    proofs: uploaded,
    verification: {
      ...(summary && { summary }),
      ...(before && { baseRef: before.ref }),
      commitSha: after.commitSha,
      checks: {
        checkErrors: after.checks.checkErrors,
        verifyPassed: after.checks.verifyPassed,
        verifyFailed: after.checks.verifyFailed,
        overflows: after.checks.overflows,
        ...(after.checks.slowFramePct !== null && { slowFramePct: after.checks.slowFramePct }),
        ...(after.checks.consoleErrors !== null && { consoleErrors: after.checks.consoleErrors }),
        ...(after.checks.propertyTestsPassed !== null && { propertyTestsPassed: after.checks.propertyTestsPassed }),
      },
    },
  }

  const attachRes = runCmd(
    ['disposabl', 'previews', 'attach-proof', '--no-update', '--json', JSON.stringify(payload)],
    repoRoot,
    30_000,
  )
  const attachJson = parseJsonSafe(attachRes.stdout)
  const proofUrls = Array.isArray(attachJson?.proofUrls)
    ? (attachJson.proofUrls as Array<{ storageId?: string; url?: string }>)
    : []
  if (video?.storageId) {
    const match = proofUrls.find((u) => u.storageId === video.storageId)
    if (match?.url) video.url = match.url
  }
  for (const img of allImages) {
    const match = proofUrls.find((u) => u.storageId === img.storageId)
    if (match?.url) img.url = match.url
  }
}

// ---------------------------------------------------------------------------
// GitHub PR comment posting with native inline video (--attach)
// ---------------------------------------------------------------------------

function ghSupportsAttach(repoRoot: string): boolean {
  const help = runCmd(['gh', 'pr', 'comment', '--help'], repoRoot, 10_000)
  return help.ok && help.stdout.includes('--attach')
}

function resolvePrNumber(repoRoot: string, explicitPr?: string): number | null {
  if (explicitPr && /^\d+$/.test(explicitPr)) return Number(explicitPr)
  const view = runCmd(['gh', 'pr', 'view', '--json', 'number,url'], repoRoot, 15_000)
  const pr = parseJsonSafe(view.stdout)
  return typeof pr?.number === 'number' ? pr.number : null
}

function makeGifPreview(mp4Path: string, gifPath: string, cwd: string): boolean {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg || !existsSync(mp4Path)) return false
  const vf = 'fps=8,scale=560:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3'
  const res = runCmd([ffmpeg, '-y', '-i', mp4Path, '-vf', vf, '-loop', '0', gifPath], cwd, 120_000)
  return res.ok && existsSync(gifPath) && statSync(gifPath).size > 0
}

function uploadAssetsToPrRelease(opts: {
  repoRoot: string
  outDir: string
  prNumber: number
  commitSha: string
  video: ProofVideo | null
  images: ProofImage[]
}): boolean {
  const { repoRoot, outDir, prNumber, commitSha, video, images } = opts
  const tag = 'pr-proof-assets'
  const repoView = runCmd(['gh', 'repo', 'view', '--json', 'nameWithOwner'], repoRoot, 15_000)
  const repoJson = parseJsonSafe(repoView.stdout)
  const nameWithOwner = typeof repoJson?.nameWithOwner === 'string' ? repoJson.nameWithOwner : null
  if (!nameWithOwner) return false

  // Ensure the rolling pre-release exists for hosting PR proof media when GITHUB_TOKEN cannot call user-attachments
  const viewRel = runCmd(['gh', 'release', 'view', tag], repoRoot, 15_000)
  if (!viewRel.ok) {
    const mkRel = runCmd(
      [
        'gh',
        'release',
        'create',
        tag,
        '--prerelease',
        '--title',
        'PR Verification Proof Assets',
        '--notes',
        'Automated storage for PR verification videos and screenshots.',
      ],
      repoRoot,
      20_000,
    )
    if (!mkRel.ok) return false
  }

  const stageDir = join(tmpdir(), `disposabl-rel-assets-${Date.now()}`)
  mkdirSync(stageDir, { recursive: true })
  const prefix = `pr-${prNumber}-${commitSha}`
  const baseUrl = `https://github.com/${nameWithOwner}/releases/download/${tag}`
  const uploadPaths: string[] = []
  const assignments: Array<() => void> = []

  try {
    if (video && existsSync(video.file)) {
      const mp4Name = `${prefix}-proof.mp4`
      const mp4Copy = join(stageDir, mp4Name)
      writeFileSync(mp4Copy, readFileSync(video.file))
      uploadPaths.push(mp4Copy)
      assignments.push(() => {
        video.url = `${baseUrl}/${mp4Name}`
      })

      const gifName = `${prefix}-proof.gif`
      const gifPath = join(stageDir, gifName)
      if (makeGifPreview(video.file, gifPath, repoRoot)) {
        uploadPaths.push(gifPath)
        assignments.push(() => {
          video.gifUrl = `${baseUrl}/${gifName}`
        })
      }
    }

    for (const img of images) {
      if (!existsSync(img.file)) continue
      const safeDev = img.device.replace(/[^a-z0-9._-]+/gi, '-')
      const imgName = `${prefix}-${img.stage}-${safeDev}.png`
      const imgCopy = join(stageDir, imgName)
      writeFileSync(imgCopy, readFileSync(img.file))
      uploadPaths.push(imgCopy)
      assignments.push(() => {
        img.url = `${baseUrl}/${imgName}`
      })
    }

    if (uploadPaths.length === 0) return false
    const upRes = runCmd(['gh', 'release', 'upload', tag, '--clobber', ...uploadPaths], repoRoot, 120_000)
    if (!upRes.ok) {
      console.warn('[verify-proof] Failed to upload proof assets to GitHub release:', upRes.stderr.trim())
      return false
    }
    for (const apply of assignments) apply()
    return true
  } finally {
    rmSync(stageDir, { recursive: true, force: true })
    rmSync(join(outDir, 'proof.gif'), { force: true })
  }
}

function postOrUpdatePrComment(opts: {
  repoRoot: string
  outDir: string
  reportPath: string
  after: StageResult
  before: StageResult | null
  video: ProofVideo | null
  images: ProofImage[]
  summary?: string
  previewUrl?: string
  explicitPr?: string
}): void {
  const { repoRoot, outDir, reportPath, after, before, video, images, summary, previewUrl, explicitPr } = opts
  const num = resolvePrNumber(repoRoot, explicitPr)
  if (!num) {
    console.warn('[verify-proof] No open PR found for current branch; skipping --post-pr.')
    return
  }

  const commentsRes = runCmd(['gh', 'api', `repos/{owner}/{repo}/issues/${num}/comments`], repoRoot, 15_000)
  let existingIds: number[] = []
  try {
    const list = JSON.parse(commentsRes.stdout) as Array<{ id?: number; body?: string }>
    existingIds = list
      .filter((c) => typeof c.id === 'number' && typeof c.body === 'string' && c.body.includes(MARKER))
      .map((c) => c.id as number)
  } catch {
    // ignore
  }

  const canAttach = ghSupportsAttach(repoRoot)
  const attachFiles: string[] = []
  if (video && existsSync(video.file)) attachFiles.push(video.file)
  for (const img of images) {
    if (existsSync(img.file)) attachFiles.push(img.file)
  }

  if (canAttach && attachFiles.length > 0) {
    // Post fresh comment with native GitHub --attach uploads (renders MP4 as an inline HTML5 player!),
    // then remove older pinned proof comments so the PR always has one crisp, up-to-date comment.
    const args = ['gh', 'pr', 'comment', String(num), '--body-file', reportPath]
    for (const file of attachFiles) {
      args.push('--attach', file)
    }
    const postRes = runCmd(args, repoRoot, 120_000)
    if (postRes.ok) {
      console.log(
        `[verify-proof] Posted PR #${num} verification comment with ${attachFiles.length} inline attachment(s) (${video ? 'including video' : 'images only'}).`,
      )
      for (const oldId of existingIds) {
        runCmd(['gh', 'api', '-X', 'DELETE', `repos/{owner}/{repo}/issues/comments/${oldId}`], repoRoot, 15_000)
      }
      return
    }
    console.warn('[verify-proof] `gh pr comment --attach` unavailable with current token, uploading to release assets:', postRes.stderr.trim())
  } else if (!canAttach && video) {
    console.warn(
      '[verify-proof] Installed `gh` CLI does not support `--attach` (upgrade to gh >= 2.99.0 for native MP4 players).',
    )
  }

  // Fallback for CI GITHUB_TOKEN (which cannot upload to GitHub user-attachments):
  // upload MP4 + autoplaying animated GIF preview + PNG screenshots to the rolling `pr-proof-assets` release.
  if (attachFiles.length > 0 && (!video?.url || images.some((i) => !i.url))) {
    uploadAssetsToPrRelease({
      repoRoot,
      outDir,
      prNumber: num,
      commitSha: after.commitSha,
      video,
      images,
    })
  }

  const fallbackMarkdown = buildMarkdown({
    outDir,
    after,
    before,
    video,
    summary,
    previewUrl,
    useLocalAttachPaths: false,
  })

  const existingId = existingIds[existingIds.length - 1] ?? null
  if (existingId) {
    const res = runCmd(
      ['gh', 'api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existingId}`, '-f', `body=${fallbackMarkdown}`],
      repoRoot,
      20_000,
    )
    if (res.ok) {
      console.log(`[verify-proof] Updated PR #${num} verification comment.`)
      return
    }
    console.warn('[verify-proof] Could not patch existing PR comment (likely authored by another user); posting fresh comment.')
  }
  const res = runCmd(['gh', 'pr', 'comment', String(num), '--body', fallbackMarkdown], repoRoot, 20_000)
  if (!res.ok) console.warn('[verify-proof] Failed to post PR comment:', res.stderr)
  else console.log(`[verify-proof] Posted PR #${num} verification comment.`)
}

// ---------------------------------------------------------------------------
// Main entrypoint
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2)
  const repoRoot = resolve(process.cwd())
  const outDir = resolve(repoRoot, getFlag(argv, '--out') ?? '.verify')
  const baseRef = getFlag(argv, '--base')
  const slots = hasFlag(argv, '--all') ? 'all' : (getFlag(argv, '--slots') ?? DEFAULT_SLOTS)
  const viewport = parseViewport(getFlag(argv, '--viewport'))
  const routesRaw = getFlag(argv, '--routes')
  const routes = routesRaw
    ? routesRaw
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
    : null
  const customVideoPath = getFlag(argv, '--video')
  const previewUrl = getFlag(argv, '--preview-url')
  const explicitPr = getFlag(argv, '--pr')
  const skipPeach = hasFlag(argv, '--no-peach')
  const skipVerify = hasFlag(argv, '--no-verify')
  const skipVideo = hasFlag(argv, '--no-video')
  const summary = getFlag(argv, '--summary')
  const attachTarget = getFlag(argv, '--attach-preview')
  const postPr = hasFlag(argv, '--post-pr')

  mkdirSync(outDir, { recursive: true })
  rmSync(join(outDir, 'before'), { recursive: true, force: true })
  rmSync(join(outDir, 'after'), { recursive: true, force: true })
  const branchRes = runCmd(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], repoRoot, 10_000)
  const currentRef =
    branchRes.ok && branchRes.stdout.trim() !== 'HEAD'
      ? branchRes.stdout.trim()
      : (process.env.GITHUB_HEAD_REF || 'HEAD')

  console.log(`[verify-proof] Running After checks on ${currentRef}...`)
  const after = await runStage({
    repoRoot,
    outDir,
    stage: 'after',
    ref: currentRef,
    slots,
    viewport,
    routes,
    previewUrl,
    skipVerify,
    skipPeach,
    skipVideo: skipVideo || Boolean(customVideoPath),
  })

  let before: StageResult | null = null
  if (baseRef) {
    const hasBase = runCmd(['git', 'rev-parse', '--verify', baseRef], repoRoot, 10_000).ok
    if (hasBase) {
      const wtDir = join(tmpdir(), `disposabl-verify-before-${Date.now()}`)
      const addWt = runCmd(['git', 'worktree', 'add', '--detach', wtDir, baseRef], repoRoot, 30_000)
      if (addWt.ok) {
        try {
          for (const rel of [
            'node_modules',
            'apps/app/node_modules',
            'packages/disposabl-kit/node_modules',
            'packages/backend/node_modules',
            'packages/cli/node_modules',
          ]) {
            const src = join(repoRoot, rel)
            const dst = join(wtDir, rel)
            if (existsSync(src) && !existsSync(dst)) {
              mkdirSync(resolve(dst, '..'), { recursive: true })
              symlinkSync(src, dst, 'dir')
            }
          }
          console.log(`[verify-proof] Running Before checks on ${baseRef}...`)
          before = await runStage({
            repoRoot: wtDir,
            outDir,
            stage: 'before',
            ref: baseRef,
            slots,
            viewport,
            routes,
            skipVerify,
            skipPeach,
            skipVideo: skipVideo || Boolean(customVideoPath),
          })
        } finally {
          runCmd(['git', 'worktree', 'remove', '--force', wtDir], repoRoot, 20_000)
          rmSync(wtDir, { recursive: true, force: true })
        }
      }
    }
  }

  let video: ProofVideo | null = null
  if (!skipVideo || customVideoPath) {
    console.log('[verify-proof] Composing GitHub-ready H.264 proof video...')
    video = await composeProofVideo({
      repoRoot,
      outDir,
      after,
      before,
      viewport,
      customVideoPath,
    })
    if (video) {
      console.log(
        `[verify-proof] Video ready: ${video.file} (${(video.bytes / (1024 * 1024)).toFixed(2)} MB${video.durationSec ? `, ${video.durationSec}s` : ''})`,
      )
    } else {
      console.warn('[verify-proof] No video produced (ensure Chrome/Chromium and ffmpeg are available, or pass --video).')
    }
  }

  // Clean up intermediate raw videos after final composition
  for (const tmp of [join(outDir, 'before-raw.mp4'), join(outDir, 'after-raw.mp4'), join(outDir, 'before-peach.mp4'), join(outDir, 'after-peach.mp4')]) {
    rmSync(tmp, { force: true })
  }

  if (attachTarget) {
    console.log(`[verify-proof] Attaching proofs to preview ${attachTarget}...`)
    await attachToPreview(attachTarget, after, before, video, summary, repoRoot)
  }

  const useLocalAttach = ghSupportsAttach(repoRoot)
  const attachMarkdown = buildMarkdown({
    outDir,
    after,
    before,
    video,
    summary,
    previewUrl,
    useLocalAttachPaths: useLocalAttach,
  })

  const reportPath = join(outDir, 'report.md')
  writeFileSync(join(outDir, 'report.json'), JSON.stringify({ before, after, video, summary: summary ?? null, previewUrl: previewUrl ?? null }, null, 2))
  writeFileSync(reportPath, attachMarkdown)

  console.log(`\n${attachMarkdown}`)
  if (postPr) {
    postOrUpdatePrComment({
      repoRoot,
      outDir,
      reportPath,
      after,
      before,
      video,
      images: [...(before?.images ?? []), ...after.images],
      summary,
      previewUrl,
      explicitPr,
    })
  }

  if (after.checks.checkErrors > 0 || after.checks.verifyFailed > 0 || (after.checks.propertyTestsFailed ?? 0) > 0) {
    process.exitCode = 1
  }
}

await main()
