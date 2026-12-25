#!/usr/bin/env bun
/**
 * Disposabl Proof v2 — Generate or verify Before / After Verification Proofs, Design Hill-Climb Sheets,
 * and Hybrid Layer-2 CI Manifest Gates.
 *
 * Usage: bun scripts/verify-proof.ts
 *   [--mode record|verify-manifest|ci-smoke]
 *   [--sheet] [--base <ref>] [--head-sha <sha>] [--slots <list>|--all]
 *   [--no-peach] [--no-verify] [--no-video] [--no-trim] [--skip-checks] [--checks-from <file.json>]
 *   [--video <path>] [--routes <list>] [--viewport mobile|tablet|desktop|WxH]
 *   [--viewports mobile,desktop] [--themes dark,light] [--steps <file.json|json>] [--save-flow <file.json>]
 *   [--max-seconds <n>] [--max-bytes <n>] [--preview-url <url>] [--before-url <url>]
 *   [--producer agent-peach|agent-web|dev-local|ci-smoke] [--red-on-base] [--allow-fallback]
 *   [--pr <number>] [--summary <text>] [--out <dir>] [--attach-preview <appId:slug>] [--post-pr]
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, join, relative, resolve } from 'node:path'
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
} from '@disposabl/kit/scripts/proof-contract'

const MARKER = '<!-- disposabl-verify-proof -->'
const PEACH_URL = 'http://127.0.0.1:7670'
const DEFAULT_SLOTS = 'ios-17-pro,and-pixel-10,ios-duo-book'
const MAX_GITHUB_VIDEO_BYTES = 9.5 * 1024 * 1024
const ACTIVITY_SCORE = 0.0003
const LEAD_SECONDS = 0.35
const HOLD_SECONDS = 0.45
const H264_ARGS = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-movflags', '+faststart', '-an']

export interface DesignIssue {
  severity: 'P0' | 'P1'
  kind: 'horizontal-overflow' | 'clipped-text' | 'small-touch-target' | 'broken-image' | 'blank-screen' | 'console-error'
  tile: string
  route: string
  viewport: string
  theme: 'dark' | 'light'
  selector?: string
  detail: string
}

export interface TileAudit {
  tile: string
  route: string
  viewport: string
  theme: 'dark' | 'light'
  file: string
  horizontalOverflowPx: number
  clippedCount: number
  smallTouchCount: number
  brokenImages: number
  blankScreen: boolean
  consoleErrors: string[]
  issues: DesignIssue[]
}

export interface DesignAuditSummary {
  score: number
  pass: boolean
  tilesAudited: number
  p0Count: number
  p1Count: number
  horizontalOverflows: number
  clippedTextCount: number
  smallTouchTargets: number
  brokenImages: number
  blankScreens: number
  consoleErrors: number
  issues: DesignIssue[]
}

export type ScriptStep =
  | { action: 'goto'; url: string }
  | { action: 'click'; selector?: string; text?: string; x?: number; y?: number }
  | { action: 'type'; selector?: string; text: string; clear?: boolean }
  | { action: 'scroll'; y?: number }
  | { action: 'theme'; value: 'dark' | 'light' }
  | { action: 'wait'; ms?: number }
  | { action: 'snap'; label?: string }
  | { action: 'reload' }
  | { action: 'assertVisible'; selector?: string; text?: string }
  | { action: 'assertText'; selector?: string; contains?: string; equals?: string }
  | { action: 'assertAbsent'; selector?: string; text?: string }
  | { action: 'assertUrl'; includes?: string; equals?: string }
  | { action: 'assertNetwork'; urlIncludes: string; method?: string; status?: number }

interface CheckMetrics {
  checkErrors: number
  verifyPassed: number
  verifyFailed: number
  overflows: number
  slowFramePct: number | null
  consoleErrors: number | null
  propertyTestsPassed: number | null
  propertyTestsFailed: number | null
  designScore: number | null
  designIssues: number | null
  p0Count: number | null
  p1Count: number | null
  assertionsPassed: number
  assertionsFailed: number
}

interface ProofImage {
  file: string
  device: string
  label: string
  stage: 'before' | 'after'
  viewport?: { width: number; height: number; dpr: number }
  url?: string
  storageId?: string
}

interface ProofVideo {
  file: string
  label: string
  bytes: number
  durationSec: number | null
  trimmed?: boolean
  posterFile?: string | null
  videoSheetFile?: string | null
  url?: string
  gifUrl?: string
  storageId?: string
}

interface StageResult {
  ref: string
  commitSha: string
  fullSha: string
  checks: CheckMetrics
  images: ProofImage[]
  videoFile: string | null
  designAudit: DesignAuditSummary | null
  stepTrace: StepTraceV2[]
  networkErrors: NetworkErrorV2[]
  serverErrors: string[]
}

export interface ViewportConfig {
  label: string
  width: number
  height: number
  scale: number
  mobile: boolean
}

const getFlag = (argv: string[], name: string) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined
}

const runCmd = (cmd: string[], cwd: string, timeoutMs = 180_000) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs })
  return { ok: r.exitCode === 0, code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}

async function runCmdAsync(cmd: string[], cwd: string, timeoutMs = 180_000, env?: Record<string, string | undefined>) {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', ...(env ? { env } : {}) })
  const timer = setTimeout(() => proc.kill(), timeoutMs)
  try {
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { ok: code === 0, code, stdout, stderr }
  } finally {
    clearTimeout(timer)
  }
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const t = raw.trim()
  if (!t) return null
  try {
    return JSON.parse(t) as Record<string, unknown>
  } catch {
    const s = t.indexOf('{')
    const e = t.lastIndexOf('}')
    if (s >= 0 && e > s) {
      try {
        return JSON.parse(t.slice(s, e + 1)) as Record<string, unknown>
      } catch {
        return null
      }
    }
    return null
  }
}

/** Ignore only browser favicon 404 noise; real API and asset 404s MUST surface as errors. */
export function shouldIgnoreConsoleError(txt: string): boolean {
  return /favicon\.ico/i.test(txt)
}

export function inferMimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.mp4':
      return 'video/mp4'
    case '.webm':
      return 'video/webm'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    default:
      return 'image/png'
  }
}

export function sha256File(filePath: string): string {
  return new Bun.CryptoHasher('sha256').update(readFileSync(filePath)).digest('hex')
}

async function findFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}

export function parseViewport(raw?: string): ViewportConfig {
  if (raw === 'desktop') return { label: 'desktop', width: 1280, height: 800, scale: 1, mobile: false }
  if (raw === 'tablet') return { label: 'tablet', width: 768, height: 1024, scale: 2, mobile: true }
  const m = raw?.match(/^(\d{3,4})x(\d{3,4})$/i)
  if (m) {
    const width = Math.max(320, Math.min(1920, +m[1]))
    const height = Math.max(480, Math.min(1400, +m[2]))
    const mobile = width <= 600
    return { label: `${width}x${height}`, width, height, scale: mobile ? 2 : 1, mobile }
  }
  return { label: 'mobile', width: 390, height: 844, scale: 2, mobile: true }
}

export function parseStepsInput(raw: string | undefined, cwd: string): ScriptStep[] | null {
  if (!raw?.trim()) return null
  const trimmed = raw.trim()
  let text = trimmed
  if (!trimmed.startsWith('[')) {
    const filePath = resolve(cwd, trimmed)
    if (!existsSync(filePath)) return null
    text = readFileSync(filePath, 'utf8')
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (!Array.isArray(parsed)) return null
    return parsed.filter((s): s is ScriptStep => Boolean(s && typeof s === 'object' && typeof (s as { action?: unknown }).action === 'string'))
  } catch {
    return null
  }
}

/** Parse per-frame `[seconds, score]` pairs from ffmpeg `select='gte(scene,0)',metadata=print` output. */
export function parseSceneScores(log: string): Array<readonly [number, number]> {
  const scores: Array<readonly [number, number]> = []
  let seconds = 0
  for (const line of log.split('\n')) {
    const time = /pts_time:([\d.]+)/.exec(line)
    if (time) seconds = Number(time[1])
    const score = /lavfi\.scene_score=([\d.]+)/.exec(line)
    if (score) scores.push([seconds, Number(score[1])])
  }
  return scores
}

/** Keep visible motion + cursor lead + brief hold after each change; cut long static dead air. */
export function keptDeadAirSegments(
  scores: ReadonlyArray<readonly [number, number]>,
  opts: { threshold?: number; leadSec?: number; holdSec?: number } = {},
): Array<readonly [number, number]> {
  const threshold = opts.threshold ?? ACTIVITY_SCORE
  const leadSec = opts.leadSec ?? LEAD_SECONDS
  const holdSec = opts.holdSec ?? HOLD_SECONDS
  const kept: Array<[number, number]> = []
  for (const [seconds, score] of scores) {
    if (score < threshold) continue
    const start = Math.max(0, Number((seconds - leadSec).toFixed(3)))
    const end = Number((seconds + holdSec).toFixed(3))
    const last = kept.at(-1)
    if (last && start <= last[1] + 0.08) last[1] = Math.max(last[1], end)
    else kept.push([start, end])
  }
  return kept
}

export function summarizeDesignAudit(tiles: TileAudit[]): DesignAuditSummary {
  const issues = tiles.flatMap((t) => t.issues)
  const p0Count = issues.filter((i) => i.severity === 'P0').length
  const p1Count = issues.filter((i) => i.severity === 'P1').length
  const horizontalOverflows = tiles.filter((t) => t.horizontalOverflowPx > 2).length
  const clippedTextCount = tiles.reduce((s, t) => s + t.clippedCount, 0)
  const smallTouchTargets = tiles.reduce((s, t) => s + t.smallTouchCount, 0)
  const brokenImages = tiles.reduce((s, t) => s + t.brokenImages, 0)
  const blankScreens = tiles.filter((t) => t.blankScreen).length
  const consoleErrors = tiles.reduce((s, t) => s + t.consoleErrors.length, 0)
  const penalty = p0Count * 22 + p1Count * 6
  const score = Math.max(0, Math.min(100, 100 - penalty))
  return {
    score,
    pass: p0Count === 0,
    tilesAudited: tiles.length,
    p0Count,
    p1Count,
    horizontalOverflows,
    clippedTextCount,
    smallTouchTargets,
    brokenImages,
    blankScreens,
    consoleErrors,
    issues: issues.slice(0, 60),
  }
}

function countDiagnostics(json: Record<string, unknown> | null, ok: boolean, out: string): number {
  if (json) {
    if (typeof json.errors === 'number') return json.errors
    if (Array.isArray(json.errors)) return json.errors.length
    if (Array.isArray(json.diagnostics)) {
      return json.diagnostics.filter((d) => !d || typeof d !== 'object' || (d as { severity?: string }).severity !== 'warning').length
    }
  }
  return ok ? 0 : Math.max(1, out.match(/\berror\b/gi)?.length ?? 1)
}

function parseVerifyOutput(json: Record<string, unknown> | null, ok: boolean): Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> {
  if (!json) return { verifyPassed: ok ? 1 : 0, verifyFailed: ok ? 0 : 1, overflows: 0, slowFramePct: null }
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
    const pct = (a.scroll as { performance?: { overRefreshPct?: number } } | undefined)?.performance?.overRefreshPct
    if (typeof pct === 'number') slowPcts.push(pct)
  }
  for (const t of tests) {
    if (t.passed === true || t.status === 'passed') verifyPassed++
    else if (t.passed === false || t.status === 'failed') verifyFailed++
  }
  if (!audits.length && !tests.length) {
    verifyPassed = json.passed === true || ok ? 1 : 0
    verifyFailed = verifyPassed ? 0 : 1
  }
  return {
    verifyPassed,
    verifyFailed,
    overflows,
    slowFramePct: slowPcts.length ? Number((slowPcts.reduce((s, n) => s + n, 0) / slowPcts.length).toFixed(1)) : null,
  }
}

const findTestFiles = (root: string) =>
  [...new Bun.Glob('**/*.test.{ts,tsx,js,mjs}').scanSync({ cwd: root })].filter(
    (p) => !p.includes('node_modules/') && !p.includes('/dist/') && !p.includes('.one/') && !p.endsWith('.one.test.ts'),
  )

function findChromeBinary(): string | null {
  for (const p of [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ]) {
    if (p && existsSync(p)) return p
  }
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const f = Bun.which(bin)
    if (f) return f
  }
  for (const base of [join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]) {
    if (!existsSync(base)) continue
    for (const dir of readdirSync(base).filter((d) => d.startsWith('chromium')).sort().reverse()) {
      for (const rel of [
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
      ]) {
        const c = join(base, dir, rel)
        if (existsSync(c)) return c
      }
    }
  }
  return null
}

function probeVideoDuration(videoPath: string, cwd: string): number | null {
  if (!Bun.which('ffprobe') || !existsSync(videoPath)) return null
  const r = runCmd(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath], cwd, 15_000)
  const n = Number(r.stdout.trim())
  return r.ok && Number.isFinite(n) && n > 0 ? Number(n.toFixed(1)) : null
}

function normalizeForGitHub(inputPath: string, outputPath: string, cwd: string, maxBytes = MAX_GITHUB_VIDEO_BYTES): boolean {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg || !existsSync(inputPath)) return false
  for (const { crf, maxH } of [
    { crf: 23, maxH: 1080 },
    { crf: 28, maxH: 840 },
    { crf: 32, maxH: 680 },
  ]) {
    const r = runCmd(
      [
        ffmpeg,
        '-y',
        '-i',
        inputPath,
        '-vf',
        `scale=-2:'min(${maxH},ih)',scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`,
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
    if (!r.ok || !existsSync(outputPath)) return false
    const sz = statSync(outputPath).size
    if (sz > 0 && sz <= maxBytes) return true
  }
  return existsSync(outputPath) && statSync(outputPath).size > 0
}

/** Trim static dead air from a UI recording using per-frame ffmpeg scene scores. */
function trimDeadAir(inputPath: string, outputPath: string, cwd: string, maxSeconds?: number): boolean {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg || !existsSync(inputPath)) return false
  const totalDur = probeVideoDuration(inputPath, cwd)
  if (!totalDur || totalDur < 2.2) return false
  const probe = runCmd(
    [ffmpeg, '-hide_banner', '-i', inputPath, '-vf', `scale=640:-2,select='gte(scene,0)',metadata=print:file=-`, '-f', 'null', '-'],
    cwd,
    60_000,
  )
  if (!probe.ok) return false
  const segments = keptDeadAirSegments(parseSceneScores(`${probe.stdout}\n${probe.stderr}`))
  if (!segments.length) return false
  const clamped = segments
    .map(([s, e]) => [Math.max(0, s), Math.min(totalDur, e)] as const)
    .filter(([s, e]) => e - s >= 0.12)
  if (!clamped.length) return false
  const keptDur = clamped.reduce((acc, [s, e]) => acc + (e - s), 0)
  if (keptDur >= totalDur - 0.35 && (!maxSeconds || totalDur <= maxSeconds)) return false
  const parts = clamped.map(([s, e], i) => `[0:v]trim=start=${s.toFixed(3)}:end=${e.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`)
  const concat = `${clamped.map((_, i) => `[v${i}]`).join('')}concat=n=${clamped.length}:v=1:a=0,format=yuv420p[v]`
  const args = [
    ffmpeg,
    '-y',
    '-i',
    inputPath,
    '-filter_complex',
    `${parts.join(';')};${concat}`,
    '-map',
    '[v]',
    ...(maxSeconds ? ['-t', String(maxSeconds)] : []),
    ...H264_ARGS,
    outputPath,
  ]
  const res = runCmd(args, cwd, 120_000)
  return res.ok && existsSync(outputPath) && statSync(outputPath).size > 0
}

/** Extract a sharp mid-clip poster + a 6-frame contact sheet from the proof video. */
function extractVideoArtifacts(videoPath: string, outDir: string, cwd: string): { posterFile: string | null; videoSheetFile: string | null } {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg || !existsSync(videoPath)) return { posterFile: null, videoSheetFile: null }
  const dur = probeVideoDuration(videoPath, cwd) ?? 4
  const posterPath = join(outDir, 'poster.png')
  const sheetPath = join(outDir, 'video-sheet.png')
  const mid = Math.max(0.2, Math.min(dur - 0.2, dur * 0.45))
  const pRes = runCmd([ffmpeg, '-y', '-ss', mid.toFixed(2), '-i', videoPath, '-frames:v', '1', '-update', '1', posterPath], cwd, 30_000)
  const fpsVal = Math.max(0.2, 6 / Math.max(1, dur))
  const sRes = runCmd(
    [
      ffmpeg,
      '-y',
      '-i',
      videoPath,
      '-vf',
      `fps=${fpsVal.toFixed(3)},scale=480:-2,tile=3x2:padding=8:color=0x161b22`,
      '-frames:v',
      '1',
      '-update',
      '1',
      sheetPath,
    ],
    cwd,
    45_000,
  )
  return {
    posterFile: pRes.ok && existsSync(posterPath) && statSync(posterPath).size > 0 ? posterPath : null,
    videoSheetFile: sRes.ok && existsSync(sheetPath) && statSync(sheetPath).size > 0 ? sheetPath : null,
  }
}

class CdpSession {
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners = new Map<string, Array<(p: Record<string, unknown>) => void>>()
  private constructor(private ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as {
          id?: number
          result?: unknown
          error?: { message?: string }
          method?: string
          params?: Record<string, unknown>
        }
        if (typeof m.id === 'number') {
          const p = this.pending.get(m.id)
          this.pending.delete(m.id)
          if (p) m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result)
        } else if (m.method) {
          for (const fn of this.listeners.get(m.method) ?? []) fn(m.params ?? {})
        }
      } catch {
        // Ignore malformed CDP payloads
      }
    })
  }
  static async connect(wsUrl: string) {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP WebSocket connect timed out')), 10_000)
      ws.addEventListener('open', () => {
        clearTimeout(t)
        res()
      })
      ws.addEventListener('error', () => {
        clearTimeout(t)
        rej(new Error('CDP WebSocket connection failed'))
      })
    })
    return new CdpSession(ws)
  }
  on(method: string, fn: (p: Record<string, unknown>) => void) {
    const l = this.listeners.get(method) ?? []
    l.push(fn)
    this.listeners.set(method, l)
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((res, rej) => {
      const t = setTimeout(() => {
        this.pending.delete(id)
        rej(new Error(`CDP timeout: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(t)
          res(v as T)
        },
        reject: (e) => {
          clearTimeout(t)
          rej(e)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval<T = unknown>(expression: string): Promise<T | null> {
    return (await this.send<{ result?: { value?: T } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))?.result?.value ?? null
  }
  close() {
    try {
      this.ws.close()
    } catch {
      // Ignore close errors
    }
  }
}

async function withChromeCdp<T>(chromeBin: string, viewport: ViewportConfig, fn: (cdp: CdpSession) => Promise<T>): Promise<T> {
  const port = await findFreePort()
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
    for (let i = 0; i < 40 && !wsUrl; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(500) })
        if (res.ok) {
          wsUrl =
            ((await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>).find(
              (t) => t.type === 'page' && t.webSocketDebuggerUrl,
            )?.webSocketDebuggerUrl ?? null
        }
      } catch {
        // Wait for DevTools socket
      }
      if (!wsUrl) await Bun.sleep(200)
    }
    if (!wsUrl) throw new Error('Timed out waiting for headless Chrome DevTools endpoint')
    const cdp = await CdpSession.connect(wsUrl)
    try {
      await cdp.send('Page.enable')
      await cdp.send('Runtime.enable')
      await cdp.send('Network.enable')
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
      // Ignore already exited
    }
    await Bun.sleep(150)
    rmSync(profileDir, { recursive: true, force: true })
  }
}

async function startLocalOneDev(appDir: string): Promise<{ url: string; getServerErrors: () => string[]; stop: () => void } | null> {
  const port = await findFreePort()
  const devProc = Bun.spawn(['bunx', 'one', 'dev', '--port', String(port)], { cwd: appDir, stdout: 'ignore', stderr: 'pipe' })
  const serverErrors: string[] = []
  void (async () => {
    try {
      const reader = devProc.stderr.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const raw of lines) {
          const line = raw.trim()
          if (line && /\b(?:error|exception|unhandled|fatal|crash)\b/i.test(line) && serverErrors.length < 40) {
            serverErrors.push(line.slice(0, 240))
          }
        }
      }
    } catch {
      // Process ended
    }
  })()

  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${url}/`, { signal: AbortSignal.timeout(500) })
      if (r.ok || r.status < 500) {
        return {
          url,
          getServerErrors: () => [...serverErrors],
          stop: () => {
            try {
              devProc.kill()
            } catch {
              // Ignore
            }
          },
        }
      }
    } catch {
      // Wait for boot
    }
    await Bun.sleep(500)
  }
  try {
    devProc.kill()
  } catch {
    // Ignore
  }
  return null
}

async function waitForAppReady(cdp: CdpSession, maxMs = 10_000) {
  const start = Date.now()
  while (Date.now() - start < maxMs) {
    const ready = await cdp
      .eval<boolean>(
        `document.readyState === 'complete' && ((document.body?.innerText || '').trim().length > 0 || !!document.querySelector('canvas,svg,img,main,button,input'))`,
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

/** Inject a lightweight gliding agent cursor + expanding click ring so proof videos show exact interactions. */
async function ensureRecordingCursor(cdp: CdpSession) {
  await cdp
    .eval(`(() => {
    if (window.__dsCursor) return true;
    const style = document.createElement('style');
    style.id = '__ds-cursor-style';
    style.textContent = \`
      #__ds-cursor { position:fixed; left:0; top:0; width:22px; height:22px; pointer-events:none; z-index:2147483647;
        transform:translate(-40px,-40px); transition:transform 260ms cubic-bezier(.22,1,.36,1), opacity 220ms ease; opacity:0; }
      #__ds-cursor::before { content:''; position:absolute; inset:0; border-radius:999px;
        background:rgba(255,107,87,0.92); border:2px solid #ffffff; box-shadow:0 3px 10px rgba(0,0,0,0.35); }
      .__ds-ring { position:fixed; width:28px; height:28px; margin:-14px 0 0 -14px; border-radius:999px;
        border:2.5px solid #ff6b57; pointer-events:none; z-index:2147483646;
        animation:__ds-ring 420ms ease-out forwards; }
      @keyframes __ds-ring { from { transform:scale(0.6); opacity:0.95; } to { transform:scale(2.1); opacity:0; } }
    \`;
    document.head?.appendChild(style);
    const dot = document.createElement('div');
    dot.id = '__ds-cursor';
    document.body?.appendChild(dot);
    window.__dsCursor = {
      move(x, y) { dot.style.opacity = '1'; dot.style.transform = \`translate(\${Math.round(x - 11)}px,\${Math.round(y - 11)}px)\`; },
      click(x, y) {
        this.move(x, y);
        const r = document.createElement('div'); r.className = '__ds-ring';
        r.style.left = Math.round(x) + 'px'; r.style.top = Math.round(y) + 'px';
        document.body?.appendChild(r); setTimeout(() => r.remove(), 450);
      },
      hide() { dot.style.opacity = '0'; }
    };
    return true;
  })()`)
    .catch(() => null)
}

async function glideAndClick(cdp: CdpSession, x: number, y: number) {
  await ensureRecordingCursor(cdp)
  await cdp.eval(`window.__dsCursor?.move(${Math.round(x)}, ${Math.round(y)})`).catch(() => null)
  await Bun.sleep(280)
  await cdp.eval(`window.__dsCursor?.click(${Math.round(x)}, ${Math.round(y)})`).catch(() => null)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 })
  await Bun.sleep(220)
}

async function capturePageStateFingerprint(cdp: CdpSession): Promise<string> {
  const val = await cdp
    .eval<string>(`(() => JSON.stringify({ href: location.href, len: (document.body?.innerText || '').length, nodes: document.querySelectorAll('*').length, head: (document.body?.innerText || '').slice(0, 400) }))()`)
    .catch(() => null)
  return val ?? ''
}

/** Run live DOM design & layout audit inside the browser page for agent hill-climbing. */
async function runDomDesignAudit(
  cdp: CdpSession,
  meta: { tile: string; route: string; viewport: ViewportConfig; theme: 'dark' | 'light'; file: string; consoleErrors: string[] },
): Promise<TileAudit> {
  const raw = await cdp
    .eval<{
      horizontalOverflowPx: number
      clipped: Array<{ selector: string; text: string; dx: number; dy: number }>
      smallTargets: Array<{ selector: string; text: string; w: number; h: number }>
      brokenImages: Array<{ selector: string; src: string }>
      blankScreen: boolean
    }>(`(() => {
    const sel = (el) => {
      if (!el) return '';
      if (el.id) return '#' + el.id;
      const aria = el.getAttribute?.('aria-label');
      if (aria) return el.tagName.toLowerCase() + '[aria-label="' + aria.slice(0, 32).replace(/"/g, '') + '"]';
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
      return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
    };
    const doc = document.documentElement;
    const horizontalOverflowPx = Math.max(0, Math.round((doc?.scrollWidth || 0) - window.innerWidth));
    const clipped = [];
    const smallTargets = [];
    const brokenImages = [];
    const isMobile = window.innerWidth <= 600;
    for (const el of document.querySelectorAll('h1,h2,h3,h4,p,span,button,a,label,[role="tab"]')) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.bottom < 0 || r.top > window.innerHeight) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      const txt = (el.textContent || '').trim().replace(/\\s+/g, ' ');
      if (txt.length >= 2 && (cs.overflowX === 'hidden' || cs.overflowY === 'hidden' || cs.textOverflow === 'ellipsis')) {
        const dx = Math.round(el.scrollWidth - el.clientWidth);
        const dy = Math.round(el.scrollHeight - el.clientHeight);
        if ((dx > 6 && cs.textOverflow !== 'ellipsis') || dy > 6) {
          if (clipped.length < 8) clipped.push({ selector: sel(el), text: txt.slice(0, 40), dx, dy });
        }
      }
    }
    if (isMobile) {
      for (const el of document.querySelectorAll('button,a,[role="button"],[role="tab"],input,select')) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.bottom < 0 || r.top > window.innerHeight) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
        if (r.width < 32 || r.height < 32) {
          if (smallTargets.length < 6) smallTargets.push({ selector: sel(el), text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 32), w: Math.round(r.width), h: Math.round(r.height) });
        }
      }
    }
    for (const img of document.querySelectorAll('img')) {
      const r = img.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (img.complete && img.naturalWidth === 0) {
        if (brokenImages.length < 6) brokenImages.push({ selector: sel(img), src: (img.getAttribute('src') || '').slice(0, 60) });
      }
    }
    const textLen = (document.body?.innerText || '').trim().length;
    const hasVisual = !!document.querySelector('canvas,svg,img,video');
    return { horizontalOverflowPx, clipped, smallTargets, brokenImages, blankScreen: textLen === 0 && !hasVisual };
  })()`)
    .catch(() => null)

  const issues: DesignIssue[] = []
  const base = { tile: meta.tile, route: meta.route, viewport: meta.viewport.label, theme: meta.theme }
  if (raw?.blankScreen) issues.push({ ...base, severity: 'P0', kind: 'blank-screen', detail: 'Rendered viewport appears blank (no text or visual media).' })
  if ((raw?.horizontalOverflowPx ?? 0) > 2) {
    issues.push({ ...base, severity: 'P0', kind: 'horizontal-overflow', detail: `Page overflows horizontally by ${raw!.horizontalOverflowPx}px at ${meta.viewport.width}px viewport.` })
  }
  for (const img of raw?.brokenImages ?? []) issues.push({ ...base, severity: 'P0', kind: 'broken-image', selector: img.selector, detail: `Broken image (${img.src || 'empty src'}).` })
  for (const err of meta.consoleErrors) issues.push({ ...base, severity: 'P0', kind: 'console-error', detail: err.slice(0, 180) })
  for (const c of raw?.clipped ?? []) issues.push({ ...base, severity: 'P1', kind: 'clipped-text', selector: c.selector, detail: `Clipped text "${c.text}" (dx=${c.dx}px, dy=${c.dy}px).` })
  for (const s of raw?.smallTargets ?? []) issues.push({ ...base, severity: 'P1', kind: 'small-touch-target', selector: s.selector, detail: `Touch target "${s.text || s.selector}" is ${s.w}x${s.h}px (<32px on mobile).` })

  return {
    tile: meta.tile,
    route: meta.route,
    viewport: meta.viewport.label,
    theme: meta.theme,
    file: meta.file,
    horizontalOverflowPx: raw?.horizontalOverflowPx ?? 0,
    clippedCount: raw?.clipped.length ?? 0,
    smallTouchCount: raw?.smallTargets.length ?? 0,
    brokenImages: raw?.brokenImages.length ?? 0,
    blankScreen: raw?.blankScreen ?? false,
    consoleErrors: [...meta.consoleErrors],
    issues,
  }
}

async function smoothScrollStep(cdp: CdpSession, targetY?: number) {
  await cdp
    .eval(
      `(async()=>{const all=[document.scrollingElement,...document.querySelectorAll('*')].filter(Boolean);let el=null,best=0;for(const e of all){const d=e.scrollHeight-e.clientHeight;if(d>120&&d>best&&(e===document.scrollingElement||/(auto|scroll)/.test(getComputedStyle(e).overflowY))){el=e;best=d}}if(!el)return;const max=${typeof targetY === 'number' ? `Math.min(best,${Math.max(0, Math.round(targetY))})` : 'Math.min(best,640)'},steps=18;const ease=t=>t<.5?2*t*t:1-Math.pow(-2*t+2,2)/2;for(let i=1;i<=steps;i++){el.scrollTop=Math.round(max*ease(i/steps));await new Promise(r=>setTimeout(r,30))}await new Promise(r=>setTimeout(r,260));${typeof targetY === 'number' ? '' : 'for(let i=steps-1;i>=0;i--){el.scrollTop=Math.round(max*ease(i/steps));await new Promise(r=>setTimeout(r,24))}'}})()`,
    )
    .catch(() => null)
}

async function discoverSafeNavClicks(cdp: CdpSession): Promise<Array<{ label: string; x: number; y: number }>> {
  const items = await cdp
    .eval<Array<{ label: string; x: number; y: number }>>(
      `(()=>{const bad=/delete|remove|sign out|log out|logout|submit|send|create|reset|clear|install|buy|pay|feedback/i,picked=[],seen=new Set();for(const el of document.querySelectorAll('[role="tab"],nav a,nav button')){if(el.tagName==='NAV')continue;const r=el.getBoundingClientRect();if(r.width<24||r.height<24||r.top<0||r.bottom>innerHeight+4)continue;if(el.getAttribute('aria-selected')==='true'||el.getAttribute('aria-current')==='page')continue;const label=(el.getAttribute('aria-label')||el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,32);if(!label||bad.test(label)||seen.has(label.toLowerCase()))continue;seen.add(label.toLowerCase());picked.push({label,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)});if(picked.length>=2)break}return picked})()`,
    )
    .catch(() => null)
  return Array.isArray(items) ? items : []
}

async function resolveClickTarget(cdp: CdpSession, step: Extract<ScriptStep, { action: 'click' }>): Promise<{ x: number; y: number } | null> {
  if (typeof step.x === 'number' && typeof step.y === 'number') return { x: step.x, y: step.y }
  if (step.selector) {
    return cdp.eval<{ x: number; y: number } | null>(
      `(() => { const el = document.querySelector(${JSON.stringify(step.selector)}); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`,
    )
  }
  if (step.text) {
    return cdp.eval<{ x: number; y: number } | null>(
      `(() => { const needle = ${JSON.stringify(step.text.trim().toLowerCase())}; const els = [...document.querySelectorAll('button,a,[role="button"],[role="tab"],label')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }); const labelOf = (el) => ({ aria: (el.getAttribute('aria-label') || '').trim().toLowerCase(), text: (el.textContent || '').trim().replace(/\\s+/g, ' ').toLowerCase() }); const pick = els.find((el) => { const l = labelOf(el); return l.aria === needle || l.text === needle; }) || els.find((el) => { const l = labelOf(el); return l.aria.includes(needle) || l.text.includes(needle); }); if (!pick) return null; pick.scrollIntoView({ block: 'center', inline: 'center' }); const r = pick.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`,
    )
  }
  return null
}

async function evaluateElementPresence(cdp: CdpSession, opts: { selector?: string; text?: string }): Promise<boolean> {
  if (opts.selector) {
    return Boolean(
      await cdp.eval<boolean>(
        `(() => { const el = document.querySelector(${JSON.stringify(opts.selector)}); if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) !== 0; })()`,
      ),
    )
  }
  if (opts.text) {
    return Boolean(
      await cdp.eval<boolean>(
        `(() => (document.body?.innerText || '').toLowerCase().includes(${JSON.stringify(opts.text.toLowerCase())}))()`,
      ),
    )
  }
  return false
}

async function recordWebWalkthrough(opts: {
  repoRoot: string
  outDir: string
  stage: 'before' | 'after'
  viewport: ViewportConfig
  routes: string[] | null
  steps: ScriptStep[] | null
  baseUrl: string
  captureScreenshots: boolean
}): Promise<{
  videoFile: string | null
  images: ProofImage[]
  consoleErrors: number | null
  designAudit: DesignAuditSummary | null
  stepTrace: StepTraceV2[]
  networkErrors: NetworkErrorV2[]
  assertionsPassed: number
  assertionsFailed: number
}> {
  const { repoRoot, outDir, stage, viewport, routes, steps, captureScreenshots } = opts
  const chromeBin = findChromeBinary()
  const ffmpeg = Bun.which('ffmpeg')
  if (!chromeBin || !ffmpeg) {
    return { videoFile: null, images: [], consoleErrors: null, designAudit: null, stepTrace: [], networkErrors: [], assertionsPassed: 0, assertionsFailed: 0 }
  }
  const baseUrl = opts.baseUrl.replace(/\/+$/, '')
  const framesDir = join(tmpdir(), `disposabl-frames-${stage}-${Date.now()}`)
  const shotDir = join(outDir, stage)
  mkdirSync(framesDir, { recursive: true })
  if (captureScreenshots) mkdirSync(shotDir, { recursive: true })

  const images: ProofImage[] = []
  const frames: Array<{ file: string; tsMs: number }> = []
  const tileAudits: TileAudit[] = []
  const stepTrace: StepTraceV2[] = []
  const networkLog: Array<{ url: string; status: number; method: string; tsOffsetMs: number }> = []
  const networkErrors: NetworkErrorV2[] = []
  const reqMethods = new Map<string, string>()
  let consoleErrorCount = 0
  let stepErrors: string[] = []
  let assertionsPassed = 0
  let assertionsFailed = 0
  const videoOut = join(outDir, `${stage}-raw.mp4`)
  const startMs = performance.now()
  const vpMeta = { width: viewport.width, height: viewport.height, dpr: viewport.scale }

  try {
    await withChromeCdp(chromeBin, viewport, async (cdp) => {
      cdp.on('Network.requestWillBeSent', (p) => {
        const reqId = typeof p.requestId === 'string' ? p.requestId : ''
        const method = String((p.request as { method?: string } | undefined)?.method ?? 'GET')
        if (reqId) reqMethods.set(reqId, method)
      })
      cdp.on('Network.responseReceived', (p) => {
        const reqId = typeof p.requestId === 'string' ? p.requestId : ''
        const resp = p.response as { url?: string; status?: number } | undefined
        const url = String(resp?.url ?? '')
        const status = Number(resp?.status ?? 0)
        const method = reqMethods.get(reqId) ?? 'GET'
        const tsOffsetMs = Math.round(performance.now() - startMs)
        networkLog.push({ url, status, method, tsOffsetMs })
        if (status >= 400 && !shouldIgnoreConsoleError(url)) {
          networkErrors.push({ url: url.slice(0, 220), status, method, tsOffsetMs })
        }
      })
      cdp.on('Runtime.exceptionThrown', (p) => {
        consoleErrorCount++
        const msg = String((p.exceptionDetails as { text?: string } | undefined)?.text ?? 'Uncaught exception')
        stepErrors.push(msg)
      })
      cdp.on('Runtime.consoleAPICalled', (p) => {
        if (p.type !== 'error') return
        const txt = (Array.isArray(p.args) ? p.args : [])
          .map((a: unknown) => String((a as { value?: unknown; description?: unknown })?.value ?? (a as { description?: unknown })?.description ?? ''))
          .join(' ')
        if (!shouldIgnoreConsoleError(txt)) {
          consoleErrorCount++
          stepErrors.push(txt)
        }
      })

      let seq = 0
      let currentRoute = routes?.[0] ?? '/'
      let currentTheme: 'dark' | 'light' = 'dark'
      const pushFrame = (b64: string, tsSec?: number) => {
        const file = join(framesDir, `frame-${String(seq++).padStart(5, '0')}.jpg`)
        writeFileSync(file, Buffer.from(b64, 'base64'))
        frames.push({ file, tsMs: tsSec ? tsSec * 1000 : performance.now() })
      }
      const captureKeyFrame = async (slug?: string) => {
        try {
          pushFrame((await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 92 })).data)
          if (slug) {
            const pngPath = join(shotDir, `${slug}.png`)
            if (captureScreenshots) {
              writeFileSync(pngPath, Buffer.from((await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
              images.push({ file: pngPath, device: slug, label: `${stage.toUpperCase()} · ${slug}`, stage, viewport: vpMeta })
            }
            const audit = await runDomDesignAudit(cdp, { tile: slug, route: currentRoute, viewport, theme: currentTheme, file: pngPath, consoleErrors: stepErrors })
            tileAudits.push(audit)
            stepErrors = []
          }
        } catch {
          // Ignore transient capture failure
        }
      }
      cdp.on('Page.screencastFrame', (p) => {
        if (typeof p.sessionId === 'number') void cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => null)
        if (typeof p.data === 'string') pushFrame(p.data, (p.metadata as { timestamp?: number } | undefined)?.timestamp)
      })
      const setTheme = async (value: 'dark' | 'light') => {
        currentTheme = value
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })
      }

      await setTheme('dark')
      await cdp.send('Page.navigate', { url: `${baseUrl}${currentRoute}` })
      await waitForAppReady(cdp)
      await ensureRecordingCursor(cdp)
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 })
      await captureKeyFrame(`${viewport.label}-dark`)

      if (steps?.length) {
        let snapIndex = 1
        for (const [idx, step] of steps.entries()) {
          const tsOffsetMs = Math.round(performance.now() - startMs)
          if (step.action === 'goto') {
            currentRoute = step.url.startsWith('/') ? step.url : `/${step.url}`
            await cdp.send('Page.navigate', { url: `${baseUrl}${currentRoute}` })
            await waitForAppReady(cdp, 6_000)
            await ensureRecordingCursor(cdp)
            stepTrace.push({ index: idx, action: 'goto', target: currentRoute, ok: true, tsOffsetMs })
          } else if (step.action === 'reload') {
            await cdp.send('Page.reload', { ignoreCache: true })
            await waitForAppReady(cdp, 8_000)
            await ensureRecordingCursor(cdp)
            stepTrace.push({ index: idx, action: 'reload', ok: true, tsOffsetMs })
          } else if (step.action === 'click') {
            const target = step.selector ?? step.text ?? `${step.x},${step.y}`
            const pt = await resolveClickTarget(cdp, step)
            if (pt) {
              const beforeFp = await capturePageStateFingerprint(cdp)
              const netCountBefore = networkLog.length
              await glideAndClick(cdp, pt.x, pt.y)
              await Bun.sleep(450)
              const afterFp = await capturePageStateFingerprint(cdp)
              const effectDetected = afterFp !== beforeFp || networkLog.length > netCountBefore
              stepTrace.push({ index: idx, action: 'click', target, ok: true, effectDetected, tsOffsetMs })
            } else {
              const msg = `Click target (${target}) matched no visible element on ${stage} stage`
              if (stage === 'after') console.error(`[verify-proof] FAIL: ${msg}`)
              stepTrace.push({ index: idx, action: 'click', target, ok: stage !== 'after', detail: msg, effectDetected: false, tsOffsetMs })
              await Bun.sleep(300)
            }
          } else if (step.action === 'type') {
            let found = true
            if (step.selector) {
              const pt = await resolveClickTarget(cdp, { action: 'click', selector: step.selector })
              if (pt) await glideAndClick(cdp, pt.x, pt.y)
              else found = false
            }
            if (!found) {
              const msg = `Type target (${step.selector}) matched no visible element on ${stage} stage`
              if (stage === 'after') console.error(`[verify-proof] FAIL: ${msg}`)
              stepTrace.push({ index: idx, action: 'type', target: step.selector, ok: stage !== 'after', detail: msg, effectDetected: false, tsOffsetMs })
            } else {
              if (step.clear) {
                await cdp.eval(`(() => { const a = document.activeElement; if (a && 'value' in a) { a.value = ''; a.dispatchEvent(new Event('input', { bubbles: true })); } })()`)
              }
              await cdp.send('Input.insertText', { text: step.text })
              await Bun.sleep(350)
              stepTrace.push({ index: idx, action: 'type', target: step.selector, ok: true, effectDetected: true, tsOffsetMs })
            }
          } else if (step.action === 'scroll') {
            await smoothScrollStep(cdp, step.y)
            stepTrace.push({ index: idx, action: 'scroll', ok: true, tsOffsetMs })
          } else if (step.action === 'theme') {
            await setTheme(step.value)
            await Bun.sleep(450)
            stepTrace.push({ index: idx, action: 'theme', target: step.value, ok: true, tsOffsetMs })
          } else if (step.action === 'wait') {
            await Bun.sleep(Math.min(5_000, Math.max(50, step.ms ?? 400)))
            stepTrace.push({ index: idx, action: 'wait', ok: true, tsOffsetMs })
          } else if (step.action === 'snap') {
            const slug = `${viewport.label}-${(step.label || `step-${snapIndex++}`).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
            await captureKeyFrame(slug)
            stepTrace.push({ index: idx, action: 'snap', target: slug, ok: true, tsOffsetMs })
          } else if (step.action === 'assertVisible') {
            const visible = await evaluateElementPresence(cdp, { selector: step.selector, text: step.text })
            if (stage === 'after') visible ? assertionsPassed++ : assertionsFailed++
            stepTrace.push({
              index: idx,
              action: 'assertVisible',
              target: step.selector ?? step.text,
              ok: stage !== 'after' || visible,
              detail: visible ? 'Visible' : `Expected visible: ${step.selector ?? step.text}`,
              tsOffsetMs,
            })
          } else if (step.action === 'assertAbsent') {
            const present = await evaluateElementPresence(cdp, { selector: step.selector, text: step.text })
            const ok = !present
            if (stage === 'after') ok ? assertionsPassed++ : assertionsFailed++
            stepTrace.push({
              index: idx,
              action: 'assertAbsent',
              target: step.selector ?? step.text,
              ok: stage !== 'after' || ok,
              detail: ok ? 'Absent' : `Expected absent but visible: ${step.selector ?? step.text}`,
              tsOffsetMs,
            })
          } else if (step.action === 'assertText') {
            const actual =
              (await cdp.eval<string>(
                step.selector
                  ? `(() => (document.querySelector(${JSON.stringify(step.selector)})?.textContent || '').trim())()`
                  : `(() => (document.body?.innerText || '').trim())()`,
              )) ?? ''
            const ok =
              (step.equals !== undefined ? actual === step.equals : true) &&
              (step.contains !== undefined ? actual.includes(step.contains) : true)
            if (stage === 'after') ok ? assertionsPassed++ : assertionsFailed++
            stepTrace.push({
              index: idx,
              action: 'assertText',
              target: step.selector ?? 'body',
              ok: stage !== 'after' || ok,
              detail: ok ? 'Matched text' : `Text mismatch (expected ${step.equals ?? step.contains}, got "${actual.slice(0, 80)}")`,
              tsOffsetMs,
            })
          } else if (step.action === 'assertUrl') {
            const href = (await cdp.eval<string>('location.href')) ?? ''
            const ok =
              (step.equals !== undefined ? href === step.equals : true) &&
              (step.includes !== undefined ? href.includes(step.includes) : true)
            if (stage === 'after') ok ? assertionsPassed++ : assertionsFailed++
            stepTrace.push({
              index: idx,
              action: 'assertUrl',
              target: step.equals ?? step.includes,
              ok: stage !== 'after' || ok,
              detail: ok ? `URL ${href}` : `URL mismatch (${href})`,
              tsOffsetMs,
            })
          } else if (step.action === 'assertNetwork') {
            const matched = networkLog.some(
              (n) =>
                n.url.includes(step.urlIncludes) &&
                (!step.method || n.method.toUpperCase() === step.method.toUpperCase()) &&
                (step.status === undefined ? n.status >= 200 && n.status < 400 : n.status === step.status),
            )
            if (stage === 'after') matched ? assertionsPassed++ : assertionsFailed++
            stepTrace.push({
              index: idx,
              action: 'assertNetwork',
              target: step.urlIncludes,
              ok: stage !== 'after' || matched,
              detail: matched ? 'Matched network request' : `No matching request for ${step.urlIncludes}`,
              tsOffsetMs,
            })
          }
        }
        await captureKeyFrame(`${viewport.label}-final-${currentTheme}`)
      } else {
        await Bun.sleep(750)
        await smoothScrollStep(cdp)
        await Bun.sleep(300)
        if (routes && routes.length > 1) {
          for (const r of routes.slice(1, 4)) {
            currentRoute = r.startsWith('/') ? r : `/${r}`
            const slug = `${viewport.label}-${r.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'view'}`
            await cdp.send('Page.navigate', { url: `${baseUrl}${currentRoute}` })
            await waitForAppReady(cdp, 6_000)
            await ensureRecordingCursor(cdp)
            await captureKeyFrame(slug)
            await Bun.sleep(750)
            await smoothScrollStep(cdp)
            await Bun.sleep(280)
          }
        } else {
          for (const tab of await discoverSafeNavClicks(cdp)) {
            await glideAndClick(cdp, tab.x, tab.y)
            await Bun.sleep(650)
            await captureKeyFrame(`${viewport.label}-${tab.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tab'}`)
            await smoothScrollStep(cdp)
            await Bun.sleep(300)
          }
        }
        await setTheme('light')
        await Bun.sleep(450)
        await captureKeyFrame(`${viewport.label}-light`)
        await Bun.sleep(700)
      }
      await cdp.send('Page.stopScreencast').catch(() => null)
    })

    const designAudit = tileAudits.length ? summarizeDesignAudit(tileAudits) : null
    if (frames.length < 2) {
      return { videoFile: null, images, consoleErrors: consoleErrorCount, designAudit, stepTrace, networkErrors, assertionsPassed, assertionsFailed }
    }
    const concatLines = ['ffconcat version 1.0']
    for (let i = 0; i < frames.length; i++) {
      const dur = i < frames.length - 1 ? Math.max(0.016, Math.min(2.0, (frames[i + 1].tsMs - frames[i].tsMs) / 1000)) : 0.45
      concatLines.push(`file '${frames[i].file.replace(/'/g, "'\\''")}'`, `duration ${dur.toFixed(4)}`)
    }
    concatLines.push(`file '${frames[frames.length - 1].file.replace(/'/g, "'\\''")}'`)
    const concatFile = join(framesDir, 'concat.txt')
    writeFileSync(concatFile, `${concatLines.join('\n')}\n`)
    const enc = runCmd(
      [ffmpeg, '-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-fps_mode', 'cfr', '-r', '30', ...H264_ARGS, videoOut],
      repoRoot,
      120_000,
    )
    return {
      videoFile: enc.ok && existsSync(videoOut) && statSync(videoOut).size > 0 ? videoOut : null,
      images,
      consoleErrors: consoleErrorCount,
      designAudit,
      stepTrace,
      networkErrors,
      assertionsPassed,
      assertionsFailed,
    }
  } catch (err) {
    console.warn(`[verify-proof] Web video recording skipped (${stage}):`, err instanceof Error ? err.message : err)
    return { videoFile: null, images, consoleErrors: null, designAudit: null, stepTrace, networkErrors, assertionsPassed, assertionsFailed }
  } finally {
    rmSync(framesDir, { recursive: true, force: true })
  }
}

const escDrawtext = (s: string) => s.replace(/[\\:']/g, (c) => `\\${c}`)

/** Build a crisp labeled contact sheet PNG via headless Chrome, with ffmpeg fallback. */
async function buildContactSheet(
  tiles: Array<{ file: string; label: string; ok: boolean; issueSummary?: string }>,
  outPath: string,
  cwd: string,
): Promise<boolean> {
  const valid = tiles.filter((t) => existsSync(t.file))
  if (!valid.length) return false
  const cols = valid.length <= 2 ? valid.length : valid.length <= 4 ? 2 : 3
  const rows = Math.ceil(valid.length / cols)
  const cellW = 460
  const cellH = 540
  const gap = 16
  const pad = 20
  const sheetW = cols * cellW + (cols - 1) * gap + pad * 2
  const sheetH = rows * (cellH + 44) + (rows - 1) * gap + pad * 2

  const chromeBin = findChromeBinary()
  if (chromeBin) {
    try {
      const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
      const cards = valid
        .map((t) => {
          const b64 = readFileSync(t.file).toString('base64')
          const mime = inferMimeType(t.file)
          const badgeColor = t.ok ? '#34d399' : '#fbbf24'
          const badgeBg = t.ok ? 'rgba(52,211,153,0.14)' : 'rgba(251,191,36,0.16)'
          return `<div class="card"><div class="hdr"><span class="lbl">${escHtml(t.label)}</span><span class="pill" style="color:${badgeColor};background:${badgeBg}">${escHtml(t.issueSummary ?? (t.ok ? 'OK' : 'WARN'))}</span></div><div class="frame"><img src="data:${mime};base64,${b64}" /></div></div>`
        })
        .join('')
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>
        *{box-sizing:border-box;margin:0;padding:0}
        body{background:#0b0e14;color:#e6edf3;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,system-ui,sans-serif;padding:${pad}px;width:${sheetW}px;height:${sheetH}px;overflow:hidden}
        .grid{display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:${gap}px}
        .card{background:#121721;border:1px solid #262f3f;border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
        .hdr{height:44px;padding:0 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #262f3f;background:#161b26}
        .lbl{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .pill{font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;flex-shrink:0}
        .frame{width:${cellW}px;height:${cellH}px;background:#080a0f;display:flex;align-items:center;justify-content:center;padding:8px}
        .frame img{max-width:100%;max-height:100%;object-fit:contain;border-radius:6px}
      </style></head><body><div class="grid">${cards}</div></body></html>`
      const htmlFile = join(tmpdir(), `disposabl-sheet-${Date.now()}.html`)
      writeFileSync(htmlFile, html)
      try {
        await withChromeCdp(chromeBin, { label: 'sheet', width: Math.min(1920, sheetW), height: Math.min(2400, sheetH), scale: 1, mobile: false }, async (cdp) => {
          await cdp.send('Emulation.setDeviceMetricsOverride', { width: sheetW, height: sheetH, deviceScaleFactor: 1, mobile: false })
          await cdp.send('Page.navigate', { url: `file://${htmlFile}` })
          await Bun.sleep(450)
          const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
          writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
        })
        if (existsSync(outPath) && statSync(outPath).size > 0) return true
      } finally {
        rmSync(htmlFile, { force: true })
      }
    } catch {
      // Fall through to ffmpeg
    }
  }

  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg) return false
  const inputs = valid.flatMap((t) => ['-i', t.file])
  const parts: string[] = []
  valid.forEach((_, i) => {
    parts.push(`[${i}:v]scale=${cellW - 16}:${cellH - 16}:force_original_aspect_ratio=decrease,pad=${cellW}:${cellH}:(ow-iw)/2:(oh-ih)/2:color=#121721[c${i}]`)
  })
  const totalCells = cols * rows
  for (let i = valid.length; i < totalCells; i++) parts.push(`color=c=#0b0e14:s=${cellW}x${cellH}:d=1[c${i}]`)
  const rowNames: string[] = []
  for (let r = 0; r < rows; r++) {
    const rowInputs = Array.from({ length: cols }, (_, c) => `[c${r * cols + c}]`).join('')
    parts.push(cols > 1 ? `${rowInputs}hstack=inputs=${cols}[r${r}]` : `${rowInputs}copy[r${r}]`)
    rowNames.push(`[r${r}]`)
  }
  parts.push(rows > 1 ? `${rowNames.join('')}vstack=inputs=${rows},format=rgb24[out]` : `${rowNames[0]}format=rgb24[out]`)
  const res = runCmd([ffmpeg, '-y', ...inputs, '-filter_complex', parts.join(';'), '-map', '[out]', '-frames:v', '1', '-update', '1', outPath], cwd, 60_000)
  return res.ok && existsSync(outPath) && statSync(outPath).size > 0
}

/** Fast Agent Design Hill-Climb probe: capture routes x viewports x themes + DOM design audit + labeled contact sheet. */
async function runDesignSheetProbe(opts: {
  repoRoot: string
  outDir: string
  stage: 'before' | 'after'
  baseUrl: string
  routes: string[]
  viewports: ViewportConfig[]
  themes: Array<'dark' | 'light'>
}): Promise<{ tiles: TileAudit[]; audit: DesignAuditSummary; sheetPath: string | null }> {
  const { repoRoot, outDir, stage, baseUrl, routes, viewports, themes } = opts
  const chromeBin = findChromeBinary()
  if (!chromeBin) throw new Error('Chrome/Chromium binary not found; cannot capture contact sheet.')
  const shotDir = join(outDir, 'sheet', stage)
  mkdirSync(shotDir, { recursive: true })

  const tiles: TileAudit[] = []
  const cleanUrl = baseUrl.replace(/\/+$/, '')

  for (const vp of viewports) {
    await withChromeCdp(chromeBin, vp, async (cdp) => {
      let currentErrors: string[] = []
      cdp.on('Runtime.exceptionThrown', (p) => currentErrors.push(String((p.exceptionDetails as { text?: string } | undefined)?.text ?? 'Uncaught exception')))
      cdp.on('Runtime.consoleAPICalled', (p) => {
        if (p.type !== 'error') return
        const txt = (Array.isArray(p.args) ? p.args : [])
          .map((a: unknown) => String((a as { value?: unknown; description?: unknown })?.value ?? (a as { description?: unknown })?.description ?? ''))
          .join(' ')
        if (!shouldIgnoreConsoleError(txt)) currentErrors.push(txt)
      })
      for (const route of routes) {
        const normRoute = route.startsWith('/') ? route : `/${route}`
        for (const theme of themes) {
          currentErrors = []
          await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
          await cdp.send('Page.navigate', { url: `${cleanUrl}${normRoute}` })
          await waitForAppReady(cdp, 8_000)
          const routeSlug = normRoute.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home'
          const tileName = `${vp.label}-${routeSlug}-${theme}`
          const pngPath = join(shotDir, `${tileName}.png`)
          const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })
          writeFileSync(pngPath, Buffer.from(shot.data, 'base64'))
          tiles.push(await runDomDesignAudit(cdp, { tile: tileName, route: normRoute, viewport: vp, theme, file: pngPath, consoleErrors: currentErrors }))
        }
      }
    })
  }

  const audit = summarizeDesignAudit(tiles)
  const sheetPath = join(outDir, stage === 'after' ? 'sheet.png' : 'sheet-before.png')
  const built = await buildContactSheet(
    tiles.map((t) => ({
      file: t.file,
      label: `${t.viewport} · ${t.route} · ${t.theme}`,
      ok: t.issues.length === 0,
      issueSummary: t.issues.length ? `${t.issues.length} issue${t.issues.length === 1 ? '' : 's'}` : 'OK',
    })),
    sheetPath,
    repoRoot,
  )
  return { tiles, audit, sheetPath: built ? sheetPath : null }
}

function runFfmpegCompose(ffmpeg: string, inputs: string[], filterWithText: string, filterPlain: string, dur: number, outFile: string, cwd: string): boolean {
  for (const filter of [filterWithText, filterPlain]) {
    const r = runCmd([ffmpeg, '-y', ...inputs, '-filter_complex', filter, '-map', '[v]', '-t', dur.toFixed(2), ...H264_ARGS, outFile], cwd, 120_000)
    if (r.ok && existsSync(outFile) && statSync(outFile).size > 0) return true
  }
  return false
}

async function composeProofVideo(opts: {
  repoRoot: string
  outDir: string
  after: StageResult
  before: StageResult | null
  viewport: ViewportConfig
  customVideoPath?: string
  shouldTrim: boolean
  maxSeconds?: number
  maxBytes?: number
}): Promise<ProofVideo | null> {
  const { repoRoot, outDir, after, before, viewport, customVideoPath, shouldTrim, maxSeconds, maxBytes } = opts
  const finalPath = join(outDir, 'proof.mp4')
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg) return null

  const finalize = (rawPath: string, label: string, trimmed = false): ProofVideo | null => {
    if (!existsSync(rawPath) || statSync(rawPath).size === 0) return null
    const byteLimit = maxBytes ?? MAX_GITHUB_VIDEO_BYTES
    if (statSync(rawPath).size <= byteLimit) writeFileSync(finalPath, readFileSync(rawPath))
    else if (!normalizeForGitHub(rawPath, finalPath, repoRoot, byteLimit)) return null
    if (rawPath !== finalPath) rmSync(rawPath, { force: true })
    if (!existsSync(finalPath) || statSync(finalPath).size === 0) return null
    const { posterFile, videoSheetFile } = extractVideoArtifacts(finalPath, outDir, repoRoot)
    return {
      file: finalPath,
      label,
      bytes: statSync(finalPath).size,
      durationSec: probeVideoDuration(finalPath, repoRoot),
      trimmed,
      posterFile,
      videoSheetFile,
    }
  }

  if (customVideoPath) {
    const resolved = resolve(repoRoot, customVideoPath)
    if (!existsSync(resolved)) {
      console.warn(`[verify-proof] Custom --video not found: ${resolved}`)
      return null
    }
    const candidate = join(outDir, 'custom-trimmed.mp4')
    const trimmed = shouldTrim && trimDeadAir(resolved, candidate, repoRoot, maxSeconds)
    const src = trimmed ? candidate : resolved
    const ok = normalizeForGitHub(src, finalPath, repoRoot, maxBytes ?? MAX_GITHUB_VIDEO_BYTES)
    rmSync(candidate, { force: true })
    if (!ok) return null
    const { posterFile, videoSheetFile } = extractVideoArtifacts(finalPath, outDir, repoRoot)
    return {
      file: finalPath,
      label: basename(resolved),
      bytes: statSync(finalPath).size,
      durationSec: probeVideoDuration(finalPath, repoRoot),
      trimmed,
      posterFile,
      videoSheetFile,
    }
  }

  let beforeVid = before?.videoFile ?? null
  let afterVid = after.videoFile
  let didTrim = false
  if (shouldTrim) {
    if (beforeVid && existsSync(beforeVid)) {
      const tb = join(outDir, 'before-trimmed.mp4')
      if (trimDeadAir(beforeVid, tb, repoRoot, maxSeconds)) {
        beforeVid = tb
        didTrim = true
      }
    }
    if (afterVid && existsSync(afterVid)) {
      const ta = join(outDir, 'after-trimmed.mp4')
      if (trimDeadAir(afterVid, ta, repoRoot, maxSeconds)) {
        afterVid = ta
        didTrim = true
      }
    }
  }

  const rawComposed = join(outDir, 'proof-composed.mp4')
  const aspect = viewport.width / viewport.height

  try {
    if (before && beforeVid && afterVid && existsSync(beforeVid) && existsSync(afterVid)) {
      const targetH = viewport.mobile ? 900 : 540
      const paneW = Math.round((targetH * aspect) / 2) * 2
      const totalW = paneW * 2 + 2
      const bDur = probeVideoDuration(beforeVid, repoRoot) ?? 6
      const aDur = probeVideoDuration(afterVid, repoRoot) ?? 6
      const maxDur = maxSeconds ? Math.min(maxSeconds, Math.max(bDur, aDur)) : Math.max(bDur, aDur)
      const padB = Math.max(0, +(maxDur - bDur).toFixed(2))
      const padA = Math.max(0, +(maxDur - aDur).toFixed(2))
      const left = `[0:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30${padB > 0.05 ? `,tpad=stop_mode=clone:stop_duration=${padB}` : ''}[left]`
      const right = `[1:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30${padA > 0.05 ? `,tpad=stop_mode=clone:stop_duration=${padA}` : ''}[right]`
      const base = `${left};${right};color=c=#30363d:s=2x${targetH}:r=30:d=${maxDur.toFixed(2)}[div];[left][div][right]hstack=inputs=3[side]`
      const bLbl = escDrawtext(`BEFORE  ${before.ref} (${before.commitSha})`)
      const aLbl = escDrawtext(`AFTER  ${after.ref} (${after.commitSha})`)
      const hdr = `color=c=#0d1117:s=${totalW}x44:r=30:d=${maxDur.toFixed(2)},drawbox=x=${paneW}:y=0:w=2:h=44:color=#30363d:t=fill,drawbox=x=0:y=43:w=${totalW}:h=1:color=#30363d:t=fill,drawtext=text='${bLbl}':fontcolor=#c9d1d9:fontsize=15:x=(${paneW}-text_w)/2:y=(44-text_h)/2,drawtext=text='${aLbl}':fontcolor=#34d399:fontsize=15:x=${paneW + 2}+(${paneW}-text_w)/2:y=(44-text_h)/2[hdr]`
      if (runFfmpegCompose(ffmpeg, ['-i', beforeVid, '-i', afterVid], `${base};${hdr};[hdr][side]vstack=inputs=2,format=yuv420p[v]`, `${base};[side]format=yuv420p[v]`, maxDur, rawComposed, repoRoot)) {
        return finalize(rawComposed, `Before (${before.ref}) vs After (${after.ref})`, didTrim)
      }
    }

    if (afterVid && existsSync(afterVid)) {
      const targetH = viewport.mobile ? 900 : 720
      const paneW = Math.round((targetH * aspect) / 2) * 2
      const dur = maxSeconds ? Math.min(maxSeconds, probeVideoDuration(afterVid, repoRoot) ?? 6) : probeVideoDuration(afterVid, repoRoot) ?? 6
      const aLbl = escDrawtext(`AFTER  ${after.ref} (${after.commitSha})`)
      const main = `[0:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30[main]`
      const hdr = `color=c=#0d1117:s=${paneW}x44:r=30:d=${dur.toFixed(2)},drawbox=x=0:y=43:w=${paneW}:h=1:color=#30363d:t=fill,drawtext=text='${aLbl}':fontcolor=#34d399:fontsize=15:x=(${paneW}-text_w)/2:y=(44-text_h)/2[hdr]`
      if (runFfmpegCompose(ffmpeg, ['-i', afterVid], `${main};${hdr};[hdr][main]vstack=inputs=2,format=yuv420p[v]`, `${main};[main]format=yuv420p[v]`, dur, rawComposed, repoRoot)) {
        return finalize(rawComposed, `After (${after.ref})`, didTrim)
      }
      if (normalizeForGitHub(afterVid, finalPath, repoRoot, maxBytes ?? MAX_GITHUB_VIDEO_BYTES)) {
        const { posterFile, videoSheetFile } = extractVideoArtifacts(finalPath, outDir, repoRoot)
        return {
          file: finalPath,
          label: `After (${after.ref})`,
          bytes: statSync(finalPath).size,
          durationSec: probeVideoDuration(finalPath, repoRoot),
          trimmed: didTrim,
          posterFile,
          videoSheetFile,
        }
      }
    }
    return null
  } finally {
    rmSync(join(outDir, 'before-trimmed.mp4'), { force: true })
    rmSync(join(outDir, 'after-trimmed.mp4'), { force: true })
  }
}

async function peachApi<T = Record<string, unknown>>(path: string, body?: unknown, timeoutMs = 60_000): Promise<T | null> {
  try {
    const res = await fetch(`${PEACH_URL}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return res.ok ? ((await res.json().catch(() => ({}))) as T) : null
  } catch {
    return null
  }
}

async function capturePeachCanvas(
  repoRoot: string,
  outDir: string,
  stage: 'before' | 'after',
  slots: string,
  devUrl: string,
  recordVideo: boolean,
): Promise<{ consoleErrors: number | null; images: ProofImage[]; videoFile: string | null }> {
  if (!(await peachApi('/health', undefined, 1500))) return { consoleErrors: null, images: [], videoFile: null }
  const port = new URL(devUrl).port
  await peachApi('/api/load', { target: port, slots })
  await Bun.sleep(2500)
  const errRes = await peachApi<{ results?: Array<{ output?: string }> }>('/api/sim', { slots, args: ['get', 'errors', '5'] }, 20_000)
  const consoleErrors = errRes?.results
    ? errRes.results.reduce(
        (n, r) =>
          n +
          (r.output || '')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !/0 errors|no errors|clean/i.test(l) && /error|exception|uncaught|failed/i.test(l)).length,
        0,
      )
    : null
  const shotDir = join(outDir, stage)
  mkdirSync(shotDir, { recursive: true })
  await peachApi('/api/capture', { slots, dir: shotDir })
  let videoFile: string | null = null
  if (recordVideo) {
    const firstSlot = slots === 'all' ? 'ios-17-pro' : slots.split(',')[0]?.trim() || 'ios-17-pro'
    const rawCanvasVideo = join(outDir, `${stage}-canvas.mp4`)
    const canvasBin = existsSync(join(repoRoot, 'scripts/disposabl-canvas.ts'))
      ? [process.execPath, join(repoRoot, 'scripts/disposabl-canvas.ts')]
      : ['disposabl-canvas']
    const rec = runCmd([...canvasBin, 'record', firstSlot, '--output', rawCanvasVideo, '--duration', '5'], repoRoot, 60_000)
    if (rec.ok && existsSync(rawCanvasVideo) && statSync(rawCanvasVideo).size > 0) videoFile = rawCanvasVideo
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
}

function loadChecksFromFile(filePath: string | undefined, cwd: string): Partial<CheckMetrics> | null {
  if (!filePath) return null
  const resolved = resolve(cwd, filePath)
  if (!existsSync(resolved)) return null
  try {
    return JSON.parse(readFileSync(resolved, 'utf8')) as Partial<CheckMetrics>
  } catch {
    return null
  }
}

async function runStage(opts: {
  repoRoot: string
  outDir: string
  stage: 'before' | 'after'
  ref: string
  explicitSha?: string
  slots: string
  viewport: ViewportConfig
  routes: string[] | null
  steps: ScriptStep[] | null
  previewUrl?: string
  beforeUrl?: string
  skipChecks: boolean
  precomputedChecks?: Partial<CheckMetrics> | null
  skipVerify: boolean
  skipPeach: boolean
  skipVideo: boolean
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
    skipPeach,
    skipVideo,
  } = opts
  const appDir = join(repoRoot, 'apps/app')
  const shaTarget = stage === 'before' ? ref : 'HEAD'
  const fullShaRes = explicitSha ? { ok: true, stdout: explicitSha } : runCmd(['git', 'rev-parse', shaTarget], repoRoot, 10_000)
  const fallbackShaRes = fullShaRes.ok ? fullShaRes : runCmd(['git', 'rev-parse', 'HEAD'], repoRoot, 10_000)
  const fullSha = fallbackShaRes.ok ? fallbackShaRes.stdout.trim() : ref
  const commitSha = fullSha.slice(0, 7)

  let checkErrors = 0
  let verifyMetrics: Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> = {
    verifyPassed: 0,
    verifyFailed: 0,
    overflows: 0,
    slowFramePct: null,
  }
  let unitTestMetrics: { propertyTestsPassed: number | null; propertyTestsFailed: number | null } = {
    propertyTestsPassed: null,
    propertyTestsFailed: null,
  }

  if (stage === 'after' && precomputedChecks) {
    checkErrors = precomputedChecks.checkErrors ?? 0
    verifyMetrics = {
      verifyPassed: precomputedChecks.verifyPassed ?? 0,
      verifyFailed: precomputedChecks.verifyFailed ?? 0,
      overflows: precomputedChecks.overflows ?? 0,
      slowFramePct: precomputedChecks.slowFramePct ?? null,
    }
    unitTestMetrics = {
      propertyTestsPassed: precomputedChecks.propertyTestsPassed ?? null,
      propertyTestsFailed: precomputedChecks.propertyTestsFailed ?? null,
    }
  } else if (!skipChecks) {
    const unitTests = findTestFiles(repoRoot)
    const [checkRes, vMetrics, uMetrics] = await Promise.all([
      runCmdAsync(['bunx', 'one', 'check', '--format', 'json'], appDir, 120_000),
      skipVerify
        ? Promise.resolve(verifyMetrics)
        : (async () => {
            let r = await runCmdAsync(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000)
            let j = parseJsonSafe(r.stdout)
            if (!r.ok && !j) {
              await Bun.sleep(1000)
              r = await runCmdAsync(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000)
              j = parseJsonSafe(r.stdout)
            }
            return parseVerifyOutput(j, r.ok)
          })(),
      unitTests.length
        ? (async () => {
            const backendPrefix = 'packages/backend/'
            const backendTests = unitTests.filter((p) => p.startsWith(backendPrefix)).map((p) => p.slice(backendPrefix.length))
            const otherTests = unitTests.filter((p) => !p.startsWith(backendPrefix))
            const env = { ...process.env, CONVEX_SITE_URL: process.env.CONVEX_SITE_URL || 'https://example.convex.site' }
            const runs = await Promise.all([
              ...(backendTests.length ? [runCmdAsync(['bun', 'test', ...backendTests], join(repoRoot, 'packages/backend'), 120_000, env)] : []),
              ...(otherTests.length ? [runCmdAsync(['bun', 'test', ...otherTests], repoRoot, 120_000, env)] : []),
            ])
            let passed = 0
            let failed = 0
            for (const r of runs) {
              const txt = `${r.stdout}\n${r.stderr}`
              const p = txt.match(/(\d+)\s+pass/i)
              const f = txt.match(/(\d+)\s+fail/i)
              passed += p ? +p[1] : r.ok ? 1 : 0
              failed += f ? +f[1] : r.ok ? 0 : 1
            }
            return { propertyTestsPassed: passed, propertyTestsFailed: failed }
          })()
        : Promise.resolve(unitTestMetrics),
    ])
    checkErrors = countDiagnostics(parseJsonSafe(checkRes.stdout), checkRes.ok, `${checkRes.stdout}\n${checkRes.stderr}`)
    verifyMetrics = vMetrics
    unitTestMetrics = uMetrics
  }

  let images: ProofImage[] = []
  let videoFile: string | null = null
  let consoleErrors: number | null = null
  let designAudit: DesignAuditSummary | null = null
  let stepTrace: StepTraceV2[] = []
  let networkErrors: NetworkErrorV2[] = []
  let serverErrors: string[] = []
  let assertionsPassed = 0
  let assertionsFailed = 0

  const remoteTargetUrl = stage === 'after' ? previewUrl : beforeUrl
  const needDev = (!skipPeach || (!skipVideo && !remoteTargetUrl)) && existsSync(appDir)
  const dev = needDev ? await startLocalOneDev(appDir) : null
  try {
    if (!skipPeach && dev) {
      const peach = await capturePeachCanvas(repoRoot, outDir, stage, slots, dev.url, !skipVideo)
      images = peach.images
      videoFile = peach.videoFile
      consoleErrors = peach.consoleErrors
    }
    if (!skipVideo && !videoFile) {
      const targetUrl = remoteTargetUrl ?? dev?.url
      if (targetUrl) {
        console.log(`[verify-proof] Recording ${stage} walkthrough video (${viewport.label})...`)
        const web = await recordWebWalkthrough({
          repoRoot,
          outDir,
          stage,
          viewport,
          routes,
          steps,
          baseUrl: targetUrl,
          captureScreenshots: images.length === 0,
        })
        videoFile = web.videoFile
        designAudit = web.designAudit
        stepTrace = web.stepTrace
        networkErrors = web.networkErrors
        assertionsPassed = web.assertionsPassed
        assertionsFailed = web.assertionsFailed
        if (!images.length && web.images.length) images = web.images
        if (consoleErrors === null && web.consoleErrors !== null) consoleErrors = web.consoleErrors
      }
    }
    if (dev) serverErrors = dev.getServerErrors()
  } finally {
    dev?.stop()
  }

  return {
    ref,
    commitSha,
    fullSha,
    checks: {
      checkErrors,
      ...verifyMetrics,
      consoleErrors,
      ...unitTestMetrics,
      designScore: designAudit?.score ?? null,
      designIssues: designAudit ? designAudit.issues.length : null,
      p0Count: designAudit?.p0Count ?? null,
      p1Count: designAudit?.p1Count ?? null,
      assertionsPassed,
      assertionsFailed,
    },
    images,
    videoFile,
    designAudit,
    stepTrace,
    networkErrors,
    serverErrors,
  }
}

async function runRedOnBaseCheck(repoRoot: string, baseRef: string, changedFiles: string[]): Promise<RedOnBaseResult> {
  const changedTests = changedFiles.filter(
    (f) => /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(f) && !f.endsWith('.one.test.ts') && existsSync(join(repoRoot, f)),
  )
  if (!changedTests.length) {
    return { checked: false, passed: true, testedFiles: [], detail: 'No unit test files modified for red-on-base check.' }
  }
  const result = await withBaseWorktree(repoRoot, baseRef, async (wtDir) => {
    for (const rel of changedTests) {
      const dst = join(wtDir, rel)
      mkdirSync(resolve(dst, '..'), { recursive: true })
      writeFileSync(dst, readFileSync(join(repoRoot, rel)))
    }
    const env = { ...process.env, CONVEX_SITE_URL: process.env.CONVEX_SITE_URL || 'https://example.convex.site' }
    const backendPrefix = 'packages/backend/'
    const backendTests = changedTests.filter((p) => p.startsWith(backendPrefix)).map((p) => p.slice(backendPrefix.length))
    const otherTests = changedTests.filter((p) => !p.startsWith(backendPrefix))
    let anyFailedOnBase = false
    if (backendTests.length) {
      const r = await runCmdAsync(['bun', 'test', ...backendTests], join(wtDir, 'packages/backend'), 90_000, env)
      if (!r.ok) anyFailedOnBase = true
    }
    if (otherTests.length) {
      const r = await runCmdAsync(['bun', 'test', ...otherTests], wtDir, 90_000, env)
      if (!r.ok) anyFailedOnBase = true
    }
    return anyFailedOnBase
  })
  if (result === null) {
    return { checked: false, passed: true, testedFiles: changedTests, detail: `Base ref ${baseRef} unavailable for red-on-base worktree.` }
  }
  return {
    checked: true,
    passed: result,
    testedFiles: changedTests,
    detail: result
      ? `Regression test(s) failed on ${baseRef} and passed on HEAD (${changedTests.join(', ')}).`
      : `Regression test(s) already passed on ${baseRef} without the fix (${changedTests.join(', ')}).`,
  }
}

function buildProofManifest(opts: {
  repoRoot: string
  baseRef: string
  baseSha: string
  policyRef: string
  producer: ProofProducer
  after: StageResult
  before: StageResult | null
  video: ProofVideo | null
  summary?: string
  previewUrl?: string
  redOnBase?: RedOnBaseResult
  prTitle?: string
  prBody?: string
  labels?: string[]
}): ProofManifestV2 {
  const { repoRoot, baseRef, baseSha, policyRef, producer, after, before, video, summary, previewUrl, redOnBase, prTitle, prBody, labels } = opts
  const diffFilesRes = runCmd(['git', 'diff', '--name-only', '--no-renames', baseRef, 'HEAD'], repoRoot, 15_000)
  const changedFiles = diffFilesRes.ok ? diffFilesRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : []
  const diffTextRes = runCmd(['git', 'diff', '--unified=0', baseRef, 'HEAD'], repoRoot, 20_000)
  const diffStatRes = runCmd(['git', 'diff', '--shortstat', baseRef, 'HEAD'], repoRoot, 10_000)
  const ins = Number(/(\d+)\s+insertion/.exec(diffStatRes.stdout)?.[1] ?? 0)
  const del = Number(/(\d+)\s+deletion/.exec(diffStatRes.stdout)?.[1] ?? 0)

  const contract = compileProofContract({ changedFiles, prTitle, prBody, labels, linesChanged: ins + del })
  const tamperingFindings = scanDiffForTampering(diffTextRes.ok ? diffTextRes.stdout : '', changedFiles)

  const artifacts: ProofArtifactV2[] = []
  if (video && existsSync(video.file)) {
    artifacts.push({
      kind: 'video',
      path: basename(video.file),
      sha256: sha256File(video.file),
      bytes: video.bytes,
      device: 'video',
      stage: 'after',
      ...(video.url ? { url: video.url } : {}),
      ...(video.storageId ? { storageId: video.storageId } : {}),
    })
    if (video.posterFile && existsSync(video.posterFile)) {
      artifacts.push({ kind: 'poster', path: basename(video.posterFile), sha256: sha256File(video.posterFile), bytes: statSync(video.posterFile).size })
    }
    if (video.videoSheetFile && existsSync(video.videoSheetFile)) {
      artifacts.push({ kind: 'video-sheet', path: basename(video.videoSheetFile), sha256: sha256File(video.videoSheetFile), bytes: statSync(video.videoSheetFile).size })
    }
  }
  for (const img of [...(before?.images ?? []), ...after.images]) {
    if (!existsSync(img.file)) continue
    artifacts.push({
      kind: 'screenshot',
      path: `${img.stage}/${basename(img.file)}`,
      sha256: sha256File(img.file),
      bytes: statSync(img.file).size,
      device: img.device,
      stage: img.stage,
      ...(img.viewport ? { viewport: img.viewport } : {}),
      ...(img.url ? { url: img.url } : {}),
      ...(img.storageId ? { storageId: img.storageId } : {}),
    })
  }

  const hasPeachCaptures = after.images.some((i) => /^(?:ios|and)-/i.test(i.device))
  const claimVerdicts = contract.claims.map((claim): { id: string; verdict: ClaimVerdict; evidence: string } => {
    if (claim.id === 'deterministic-checks') {
      const ok = after.checks.checkErrors === 0 && after.checks.verifyFailed === 0 && (after.checks.propertyTestsFailed ?? 0) === 0
      return { id: claim.id, verdict: ok ? 'held' : 'broken', evidence: `check=${after.checks.checkErrors}err, tests=${after.checks.propertyTestsPassed ?? 0}pass/${after.checks.propertyTestsFailed ?? 0}fail` }
    }
    if (claim.id === 'web-visual-proof') {
      const hasVisual = Boolean(video || after.images.length)
      const clean =
        (after.checks.p0Count ?? 0) === 0 &&
        after.checks.overflows === 0 &&
        after.checks.assertionsFailed === 0 &&
        (after.checks.consoleErrors ?? 0) === 0 &&
        after.networkErrors.length === 0 &&
        after.stepTrace.every((s) => s.ok)
      if (!hasVisual) return { id: claim.id, verdict: 'unverified', evidence: 'No web video or screenshot proof captured' }
      return { id: claim.id, verdict: clean ? 'held' : 'broken', evidence: `design=${after.checks.designScore ?? 'n/a'}/100, assertions=${after.checks.assertionsPassed}pass/${after.checks.assertionsFailed}fail, netErr=${after.networkErrors.length}` }
    }
    if (claim.id === 'native-platform-proof') {
      if (hasPeachCaptures || producer === 'agent-peach') {
        return { id: claim.id, verdict: (after.checks.consoleErrors ?? 0) === 0 ? 'held' : 'broken', evidence: `Peach/native captures verified (${after.images.length} shots)` }
      }
      return { id: claim.id, verdict: 'unverified', evidence: 'Web-only capture (`ci-smoke`); native Peach/simulator capture required for auto-merge' }
    }
    if (claim.id === 'bugfix-red-on-base') {
      if (!redOnBase?.checked) return { id: claim.id, verdict: 'unverified', evidence: redOnBase?.detail ?? 'Red-on-base check not executed' }
      return { id: claim.id, verdict: redOnBase.passed ? 'held' : 'broken', evidence: redOnBase.detail }
    }
    if (claim.id === 'protected-surface-signoff') {
      return { id: claim.id, verdict: 'needs_human', evidence: `Protected paths: ${contract.protectedPaths.join(', ')}` }
    }
    return { id: claim.id, verdict: 'unverified', evidence: 'Unhandled claim' }
  })

  const confidence = evaluateProofConfidence({
    contract,
    producer,
    checks: {
      checkErrors: after.checks.checkErrors,
      verifyPassed: after.checks.verifyPassed,
      verifyFailed: after.checks.verifyFailed,
      overflows: after.checks.overflows,
      slowFramePct: after.checks.slowFramePct,
      consoleErrors: after.checks.consoleErrors,
      propertyTestsPassed: after.checks.propertyTestsPassed,
      propertyTestsFailed: after.checks.propertyTestsFailed,
      designScore: after.checks.designScore,
      p0Count: after.checks.p0Count,
      p1Count: after.checks.p1Count,
      assertionsPassed: after.checks.assertionsPassed,
      assertionsFailed: after.checks.assertionsFailed,
    },
    claimVerdicts,
    tamperingFindings,
    stepTrace: after.stepTrace,
    networkErrors: after.networkErrors,
    serverErrors: after.serverErrors,
    redOnBase,
    headShaMatches: true,
  })

  return {
    schemaVersion: 'disposabl.proof.v2',
    generatedAt: new Date().toISOString(),
    headSha: after.fullSha,
    baseSha,
    baseRef,
    policyRef,
    producer,
    summary,
    previewUrl,
    contract,
    checks: {
      checkErrors: after.checks.checkErrors,
      verifyPassed: after.checks.verifyPassed,
      verifyFailed: after.checks.verifyFailed,
      overflows: after.checks.overflows,
      slowFramePct: after.checks.slowFramePct,
      consoleErrors: after.checks.consoleErrors,
      propertyTestsPassed: after.checks.propertyTestsPassed,
      propertyTestsFailed: after.checks.propertyTestsFailed,
      designScore: after.checks.designScore,
      p0Count: after.checks.p0Count,
      p1Count: after.checks.p1Count,
      assertionsPassed: after.checks.assertionsPassed,
      assertionsFailed: after.checks.assertionsFailed,
    },
    claimVerdicts,
    stepTrace: after.stepTrace,
    networkErrors: after.networkErrors,
    serverErrors: after.serverErrors,
    tamperingFindings,
    ...(redOnBase ? { redOnBase } : {}),
    artifacts,
    confidence,
  }
}

const fmtDelta = (b: number | null, a: number | null, lowerIsBetter = true, suffix = '') => {
  if (b === null || a === null) return '—'
  const d = Number((a - b).toFixed(1))
  return d === 0 ? '—' : `${(lowerIsBetter ? d < 0 : d > 0) ? '✅' : '⚠️'} ${d > 0 ? '+' : ''}${d}${suffix}`
}
const relMediaPath = (outDir: string, file: string) => {
  const r = relative(outDir, file).replace(/\\/g, '/')
  return r.startsWith('.') ? r : `./${r}`
}

function tierBadge(tier: ProofManifestV2['confidence']['tier'], score: number): string {
  if (tier === 'auto_merge') return `🟢 **Auto-Merge Eligible** (\`${score}/100\`)`
  if (tier === 'auto_fix') return `🔴 **Auto-Fix Required** (\`${score}/100\`)`
  return `🟡 **Human Review Required** (\`${score}/100\`)`
}

function buildMarkdown(opts: {
  outDir: string
  after: StageResult
  before: StageResult | null
  video: ProofVideo | null
  manifest: ProofManifestV2
  summary?: string
  previewUrl?: string
  useLocalAttachPaths: boolean
}): string {
  const { outDir, after, before, video, manifest, summary, previewUrl, useLocalAttachPaths } = opts
  const failed = manifest.confidence.verdict === 'broken'
  const warn = manifest.confidence.verdict === 'unverified' || manifest.confidence.verdict === 'needs_human'
  const lines = [
    MARKER,
    `### 🎬 Verification Proof — ${failed ? '❌ Checks Failed' : warn ? '⚠️ Needs Review / Partial' : '✅ Verified'}`,
    '',
  ]
  if (summary?.trim()) lines.push(`> ${summary.trim().replace(/\n/g, '\n> ')}`, '')

  const meta = [
    before ? `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`) ← \`${before.ref}\` (\`${before.commitSha}\`)` : `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`)`,
    `**Producer:** \`${manifest.producer}\``,
    `**Confidence:** ${tierBadge(manifest.confidence.tier, manifest.confidence.score)}`,
    ...(previewUrl?.trim() ? [`**Preview:** [Open Web Preview](${previewUrl.trim()})`] : []),
    ...(video ? [`**Video:** ${video.label} (${[video.durationSec ? `${video.durationSec}s` : null, `${(video.bytes / 1048576).toFixed(1)} MB`, video.trimmed ? 'dead-air trimmed' : null].filter(Boolean).join(' · ')})`] : []),
  ]
  lines.push(meta.join(' · '), '')

  if (video) {
    if (useLocalAttachPaths) lines.push(`![Verification Video](${relMediaPath(outDir, video.file)})`, '')
    else if (video.gifUrl && video.url) lines.push(`[![Verification Video (${video.label})](${video.gifUrl})](${video.url})`, '', `[▶️ Open Full HD MP4 (${[video.durationSec ? `${video.durationSec}s` : null, `${(video.bytes / 1048576).toFixed(1)} MB`].filter(Boolean).join(' · ')})](${video.url})`, '')
    else if (video.url) lines.push(`[▶️ Watch Verification Video (${video.label})](${video.url})`, '')
    else lines.push(`_Video recorded locally at \`${video.file}\` (attach via \`gh pr comment --attach\` to render inline on GitHub)._`, '')
  }

  const pills = [
    `${after.checks.checkErrors === 0 ? '✅' : '❌'} \`one check\` ${after.checks.checkErrors} errors`,
    `${after.checks.verifyFailed === 0 ? '✅' : '❌'} \`one verify\` ${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail`,
    `${after.checks.overflows === 0 ? '✅' : '⚠️'} ${after.checks.overflows} overflows`,
    ...(after.checks.assertionsPassed + after.checks.assertionsFailed > 0
      ? [`${after.checks.assertionsFailed === 0 ? '✅' : '❌'} assertions ${after.checks.assertionsPassed} pass / ${after.checks.assertionsFailed} fail`]
      : []),
    ...(after.checks.designScore !== null ? [`${after.checks.designScore >= 90 ? '✅' : '⚠️'} design audit ${after.checks.designScore}/100`] : []),
    ...(after.checks.slowFramePct !== null ? [`⚡ ${after.checks.slowFramePct}% slow frames`] : []),
    ...(after.checks.consoleErrors !== null ? [`${after.checks.consoleErrors === 0 ? '✅' : '❌'} ${after.checks.consoleErrors} console errors`] : []),
    ...(after.networkErrors.length > 0 ? [`❌ ${after.networkErrors.length} HTTP errors`] : []),
    ...(after.checks.propertyTestsPassed !== null ? [`${(after.checks.propertyTestsFailed ?? 0) === 0 ? '✅' : '❌'} ${after.checks.propertyTestsPassed} unit tests`] : []),
  ]
  lines.push(`**Checks:** ${pills.join(' · ')}`, '')

  if (manifest.confidence.vetoes.length || manifest.confidence.reasons.length) {
    lines.push(
      '<details>',
      `<summary>🛡️ Proof Contract & Confidence Gate (${manifest.claimVerdicts.filter((c) => c.verdict === 'held').length}/${manifest.claimVerdicts.length} claims held)</summary>`,
      '',
      ...manifest.claimVerdicts.map((c) => `- **${c.verdict.toUpperCase()}** \`${c.id}\`: ${c.evidence}`),
      ...manifest.confidence.vetoes.map((v) => `- **VETO:** ${v}`),
      ...manifest.confidence.reasons.map((r) => `- **NOTE:** ${r}`),
      '',
      '</details>',
      '',
    )
  }

  const rows: Array<[string, string, string, string]> = [
    ['`one check` errors', String(before?.checks.checkErrors ?? ''), before ? String(after.checks.checkErrors) : after.checks.checkErrors === 0 ? '✅ 0' : `❌ ${after.checks.checkErrors}`, fmtDelta(before?.checks.checkErrors ?? null, after.checks.checkErrors)],
    ['`one verify` tests', before ? `${before.checks.verifyPassed} pass / ${before.checks.verifyFailed} fail` : '', `${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail`, fmtDelta(before?.checks.verifyFailed ?? null, after.checks.verifyFailed)],
    ['Layout overflows', String(before?.checks.overflows ?? ''), before ? String(after.checks.overflows) : after.checks.overflows === 0 ? '✅ 0' : `⚠️ ${after.checks.overflows}`, fmtDelta(before?.checks.overflows ?? null, after.checks.overflows)],
    ...(before?.checks.designScore != null || after.checks.designScore != null ? [['DOM design score', `${before?.checks.designScore ?? '—'}/100`, `${after.checks.designScore ?? '—'}/100`, fmtDelta(before?.checks.designScore ?? null, after.checks.designScore, false)] as [string, string, string, string]] : []),
    ...(before?.checks.slowFramePct != null || after.checks.slowFramePct != null ? [['Slow frames (>16ms)', `${before?.checks.slowFramePct ?? '—'}%`, `${after.checks.slowFramePct ?? '—'}%`, fmtDelta(before?.checks.slowFramePct ?? null, after.checks.slowFramePct, true, '%')] as [string, string, string, string]] : []),
    ...(before?.checks.consoleErrors != null || after.checks.consoleErrors != null ? [['Console errors', String(before?.checks.consoleErrors ?? '—'), String(after.checks.consoleErrors ?? '—'), fmtDelta(before?.checks.consoleErrors ?? null, after.checks.consoleErrors)] as [string, string, string, string]] : []),
    ...(before?.checks.propertyTestsPassed != null || after.checks.propertyTestsPassed != null ? [['Unit / property tests', `${before?.checks.propertyTestsPassed ?? 0} pass / ${before?.checks.propertyTestsFailed ?? 0} fail`, `${after.checks.propertyTestsPassed ?? 0} pass / ${after.checks.propertyTestsFailed ?? 0} fail`, fmtDelta(before?.checks.propertyTestsFailed ?? null, after.checks.propertyTestsFailed)] as [string, string, string, string]] : []),
  ]
  const metricLines = [
    before ? `| Check | Before (\`${before.ref}\`) | After (\`${after.ref}\`) | Delta |` : '| Check | Result |',
    before ? '| --- | --- | --- | --- |' : '| --- | --- |',
    ...rows.map(([l, b, a, d]) => (before ? `| ${l} | ${b} | ${a} | ${d} |` : `| ${l} | ${a} |`)),
  ]
  if (video) lines.push('<details>', '<summary>📊 Detailed Check Metrics</summary>', '', ...metricLines, '', '</details>', '')
  else lines.push(...metricLines, '')

  if (after.designAudit?.issues.length) {
    lines.push('<details>', `<summary>🎯 Agent Design Audit Findings (${after.designAudit.issues.length})</summary>`, '', ...after.designAudit.issues.slice(0, 15).map((i) => `- **${i.severity}** \`${i.tile}\` (${i.kind})${i.selector ? ` \`${i.selector}\`` : ''}: ${i.detail}`), '', '</details>', '')
  }

  const devices = [...new Set([...(before?.images.map((i) => i.device) ?? []), ...after.images.map((i) => i.device)])]
  if (devices.length) {
    const imgRef = (img: ProofImage | undefined, alt: string) =>
      !img ? '—' : useLocalAttachPaths ? `![${alt}](${relMediaPath(outDir, img.file)})` : img.url ? `![${alt}](${img.url})` : `\`${relMediaPath(outDir, img.file)}\``
    const shotLines = before?.images.length
      ? ['| View | Before | After |', '| --- | --- | --- |', ...devices.map((d) => `| \`${d}\` | ${imgRef(before.images.find((i) => i.device === d), `Before ${d}`)} | ${imgRef(after.images.find((i) => i.device === d), `After ${d}`)} |`)]
      : ['| View | Screenshot |', '| --- | --- |', ...after.images.map((a) => `| \`${a.device}\` | ${imgRef(a, a.device)} |`)]
    if (video) lines.push('<details>', `<summary>📸 ${before?.images.length ? 'Before vs. After Screenshots' : 'Screenshots'} (${devices.length})</summary>`, '', ...shotLines, '', '</details>', '')
    else lines.push('#### 📸 Visual Proof', '', ...shotLines, '')
  }

  lines.push(serializeEmbeddedProofManifest(manifest))
  return `${lines.join('\n').trimEnd()}\n`
}

async function attachToPreview(
  target: string,
  after: StageResult,
  before: StageResult | null,
  video: ProofVideo | null,
  manifest: ProofManifestV2,
  summary: string | undefined,
  repoRoot: string,
) {
  const [appId, previewSlug] = target.split(':')
  if (!appId || !previewSlug) throw new Error('--attach-preview expects <appId>:<previewSlug>')
  const uploadFile = async (filePath: string) => {
    const urlRes = await runCmdAsync(['disposabl', 'previews', 'create-proof-upload-url', '--no-update'], repoRoot, 30_000)
    if (!urlRes.ok) throw new Error(`create-proof-upload-url failed: ${urlRes.stderr || urlRes.stdout}`)
    const up = parseJsonSafe(urlRes.stdout)
    if (typeof up?.uploadUrl !== 'string') return null
    const res = await fetch(up.uploadUrl, { method: 'POST', headers: { 'Content-Type': inferMimeType(filePath) }, body: readFileSync(filePath) })
    if (!res.ok) throw new Error(`Proof upload failed (HTTP ${res.status}) for ${basename(filePath)}`)
    return ((await res.json().catch(() => null)) as { storageId?: string } | null)?.storageId ?? null
  }
  const allImages = [...(before?.images ?? []), ...after.images]
  const uploaded = (
    await Promise.all([
      video && existsSync(video.file)
        ? uploadFile(video.file).then((s) => (s ? ((video.storageId = s), { storageId: s, label: video.label, device: 'video', stage: 'after' as const }) : null))
        : Promise.resolve(null),
      ...allImages.map((img) =>
        uploadFile(img.file).then((s) => (s ? ((img.storageId = s), { storageId: s, label: img.label, device: img.device, stage: img.stage }) : null)),
      ),
    ])
  ).filter((x): x is { storageId: string; label: string; device: string; stage: 'before' | 'after' } => x !== null)

  const payload = {
    appId,
    previewSlug,
    proofs: uploaded,
    verification: {
      ...(summary && { summary }),
      ...(before && { baseRef: before.ref }),
      baseSha: manifest.baseSha,
      commitSha: after.fullSha,
      producer: manifest.producer,
      confidenceScore: manifest.confidence.score,
      mergeTier: manifest.confidence.tier,
      verdict: manifest.confidence.verdict,
      checks: {
        checkErrors: after.checks.checkErrors,
        verifyPassed: after.checks.verifyPassed,
        verifyFailed: after.checks.verifyFailed,
        overflows: after.checks.overflows,
        ...(after.checks.slowFramePct !== null && { slowFramePct: after.checks.slowFramePct }),
        ...(after.checks.consoleErrors !== null && { consoleErrors: after.checks.consoleErrors }),
        ...(after.checks.propertyTestsPassed !== null && { propertyTestsPassed: after.checks.propertyTestsPassed }),
        ...(after.checks.propertyTestsFailed !== null && { propertyTestsFailed: after.checks.propertyTestsFailed }),
        ...(after.checks.designScore !== null && { designScore: after.checks.designScore }),
        ...(after.checks.p0Count !== null && { p0Count: after.checks.p0Count }),
        ...(after.checks.p1Count !== null && { p1Count: after.checks.p1Count }),
        assertionsPassed: after.checks.assertionsPassed,
        assertionsFailed: after.checks.assertionsFailed,
      },
    },
  }
  const attachRes = runCmd(['disposabl', 'previews', 'attach-proof', '--no-update', '--json', JSON.stringify(payload)], repoRoot, 30_000)
  if (!attachRes.ok) {
    throw new Error(`disposabl previews attach-proof failed (${attachRes.code}): ${attachRes.stderr || attachRes.stdout}`)
  }
  const attachJson = parseJsonSafe(attachRes.stdout)
  const proofUrls = Array.isArray(attachJson?.proofUrls) ? (attachJson.proofUrls as Array<{ storageId?: string; url?: string }>) : []
  if (video?.storageId) {
    const u = proofUrls.find((x) => x.storageId === video.storageId)?.url
    if (u) video.url = u
  }
  for (const img of allImages) {
    const u = proofUrls.find((x) => x.storageId === img.storageId)?.url
    if (u) img.url = u
  }
}

const ghSupportsAttach = (cwd: string) => {
  const h = runCmd(['gh', 'pr', 'comment', '--help'], cwd, 10_000)
  return h.ok && h.stdout.includes('--attach')
}

const resolvePrNumber = (cwd: string, explicit?: string) =>
  explicit && /^\d+$/.test(explicit)
    ? +explicit
    : typeof parseJsonSafe(runCmd(['gh', 'pr', 'view', '--json', 'number,url'], cwd, 15_000).stdout)?.number === 'number'
      ? Number(parseJsonSafe(runCmd(['gh', 'pr', 'view', '--json', 'number,url'], cwd, 15_000).stdout)?.number)
      : null

function uploadAssetsToPrRelease(opts: { repoRoot: string; outDir: string; prNumber: number; commitSha: string; video: ProofVideo | null; images: ProofImage[] }): boolean {
  const { repoRoot, outDir, prNumber, commitSha, video, images } = opts
  const tag = 'pr-proof-assets'
  const repo = parseJsonSafe(runCmd(['gh', 'repo', 'view', '--json', 'nameWithOwner'], repoRoot, 15_000).stdout)?.nameWithOwner
  if (typeof repo !== 'string') return false
  if (
    !runCmd(['gh', 'release', 'view', tag], repoRoot, 15_000).ok &&
    !runCmd(['gh', 'release', 'create', tag, '--prerelease', '--title', 'PR Verification Proof Assets', '--notes', 'Automated storage for PR verification videos and screenshots.'], repoRoot, 20_000).ok
  ) {
    return false
  }

  const stageDir = join(tmpdir(), `disposabl-rel-assets-${Date.now()}`)
  const prefix = `pr-${prNumber}-${commitSha}`
  const baseUrl = `https://github.com/${repo}/releases/download/${tag}`
  mkdirSync(stageDir, { recursive: true })
  const uploadPaths: string[] = []
  const applyUrls: Array<() => void> = []
  try {
    if (video && existsSync(video.file)) {
      const mp4Name = `${prefix}-proof.mp4`
      const mp4Copy = join(stageDir, mp4Name)
      writeFileSync(mp4Copy, readFileSync(video.file))
      uploadPaths.push(mp4Copy)
      applyUrls.push(() => {
        video.url = `${baseUrl}/${mp4Name}`
      })
      const gifName = `${prefix}-proof.gif`
      const gifPath = join(stageDir, gifName)
      const ffmpeg = Bun.which('ffmpeg')
      if (
        ffmpeg &&
        runCmd(
          [ffmpeg, '-y', '-i', video.file, '-vf', 'fps=8,scale=560:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3', '-loop', '0', gifPath],
          repoRoot,
          120_000,
        ).ok &&
        existsSync(gifPath) &&
        statSync(gifPath).size > 0
      ) {
        uploadPaths.push(gifPath)
        applyUrls.push(() => {
          video.gifUrl = `${baseUrl}/${gifName}`
        })
      }
    }
    for (const img of images) {
      if (!existsSync(img.file)) continue
      const ext = extname(img.file) || '.png'
      const name = `${prefix}-${img.stage}-${img.device.replace(/[^a-z0-9._-]+/gi, '-')}${ext}`
      const copy = join(stageDir, name)
      writeFileSync(copy, readFileSync(img.file))
      uploadPaths.push(copy)
      applyUrls.push(() => {
        img.url = `${baseUrl}/${name}`
      })
    }
    if (!uploadPaths.length || !runCmd(['gh', 'release', 'upload', tag, '--clobber', ...uploadPaths], repoRoot, 120_000).ok) return false
    for (const fn of applyUrls) fn()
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
  manifest: ProofManifestV2
  summary?: string
  previewUrl?: string
  explicitPr?: string
}) {
  const { repoRoot, outDir, reportPath, after, before, video, images, manifest, summary, previewUrl, explicitPr } = opts
  const num = resolvePrNumber(repoRoot, explicitPr)
  if (!num) return console.warn('[verify-proof] No open PR found for current branch; skipping --post-pr.')
  let existingIds: number[] = []
  try {
    existingIds = (JSON.parse(runCmd(['gh', 'api', `repos/{owner}/{repo}/issues/${num}/comments`], repoRoot, 15_000).stdout) as Array<{ id?: number; body?: string }>)
      .filter((c) => typeof c.id === 'number' && c.body?.includes(MARKER))
      .map((c) => c.id as number)
  } catch {
    // Ignore comment fetch failure
  }

  const attachFiles = [...(video && existsSync(video.file) ? [video.file] : []), ...images.filter((i) => existsSync(i.file)).map((i) => i.file)]
  if (ghSupportsAttach(repoRoot) && attachFiles.length) {
    const postRes = runCmd(['gh', 'pr', 'comment', String(num), '--body-file', reportPath, ...attachFiles.flatMap((f) => ['--attach', f])], repoRoot, 120_000)
    if (postRes.ok) {
      console.log(`[verify-proof] Posted PR #${num} verification comment with ${attachFiles.length} inline attachment(s).`)
      for (const oldId of existingIds) runCmd(['gh', 'api', '-X', 'DELETE', `repos/{owner}/{repo}/issues/comments/${oldId}`], repoRoot, 15_000)
      return
    }
  }
  if (attachFiles.length && (!video?.url || images.some((i) => !i.url))) {
    uploadAssetsToPrRelease({ repoRoot, outDir, prNumber: num, commitSha: after.commitSha, video, images })
  }
  const fallbackMd = buildMarkdown({ outDir, after, before, video, manifest, summary, previewUrl, useLocalAttachPaths: false })
  const existingId = existingIds[existingIds.length - 1]
  if (existingId && runCmd(['gh', 'api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existingId}`, '-f', `body=${fallbackMd}`], repoRoot, 20_000).ok) {
    return console.log(`[verify-proof] Updated PR #${num} verification comment.`)
  }
  const r = runCmd(['gh', 'pr', 'comment', String(num), '--body', fallbackMd], repoRoot, 20_000)
  console[r.ok ? 'log' : 'warn'](`[verify-proof] ${r.ok ? `Posted PR #${num} verification comment.` : `Failed to post PR comment: ${r.stderr}`}`)
}

async function withBaseWorktree<T>(repoRoot: string, baseRef: string, fn: (wtDir: string) => Promise<T>): Promise<T | null> {
  if (!runCmd(['git', 'rev-parse', '--verify', baseRef], repoRoot, 10_000).ok) return null
  const wtDir = join(tmpdir(), `disposabl-verify-before-${Date.now()}`)
  if (!runCmd(['git', 'worktree', 'add', '--detach', wtDir, baseRef], repoRoot, 30_000).ok) return null
  try {
    for (const rel of ['node_modules', 'apps/app/node_modules', 'packages/legacy-ui/node_modules', 'packages/backend/node_modules', 'packages/cli/node_modules']) {
      const src = join(repoRoot, rel)
      const dst = join(wtDir, rel)
      if (existsSync(src) && !existsSync(dst)) {
        mkdirSync(resolve(dst, '..'), { recursive: true })
        symlinkSync(src, dst, 'dir')
      }
    }
    return await fn(wtDir)
  } finally {
    runCmd(['git', 'worktree', 'remove', '--force', wtDir], repoRoot, 20_000)
    rmSync(wtDir, { recursive: true, force: true })
  }
}

function writeStepSummary(title: string, lines: string[]) {
  if (!process.env.GITHUB_STEP_SUMMARY) return
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### ${title}\n\n${lines.join('\n')}\n`)
}

function writeGithubOutput(pairs: Record<string, string>) {
  if (!process.env.GITHUB_OUTPUT) return
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(pairs)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
  )
}

/** Layer-2 fast CI gate (~10-15s): verify embedded Layer-1 manifest, contract, tampering, and non-UI skip. */
async function runVerifyManifestMode(opts: {
  repoRoot: string
  baseRef: string
  headSha: string
  explicitPr?: string
  checksFrom?: string
  runRedOnBase: boolean
  allowFallback: boolean
}) {
  const { repoRoot, baseRef, headSha, explicitPr, checksFrom, runRedOnBase, allowFallback } = opts
  const diffFilesRes = runCmd(['git', 'diff', '--name-only', '--no-renames', baseRef, 'HEAD'], repoRoot, 15_000)
  const changedFiles = diffFilesRes.ok ? diffFilesRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : []
  const diffTextRes = runCmd(['git', 'diff', '--unified=0', baseRef, 'HEAD'], repoRoot, 20_000)
  const diffStatRes = runCmd(['git', 'diff', '--shortstat', baseRef, 'HEAD'], repoRoot, 10_000)
  const ins = Number(/(\d+)\s+insertion/.exec(diffStatRes.stdout)?.[1] ?? 0)
  const del = Number(/(\d+)\s+deletion/.exec(diffStatRes.stdout)?.[1] ?? 0)

  let labels: string[] = []
  try {
    const parsed = JSON.parse(process.env.PR_LABELS || '[]')
    if (Array.isArray(parsed)) labels = parsed.map(String)
  } catch {
    // ignore
  }
  const contract = compileProofContract({
    changedFiles,
    prTitle: process.env.PR_TITLE,
    prBody: process.env.PR_BODY,
    labels,
    linesChanged: ins + del,
  })
  const tamperingFindings = scanDiffForTampering(diffTextRes.ok ? diffTextRes.stdout : '', changedFiles)
  const precomputed = loadChecksFromFile(checksFrom, repoRoot)
  const redOnBase = runRedOnBase && contract.redOnBaseRequired ? await runRedOnBaseCheck(repoRoot, baseRef, changedFiles) : undefined

  // Look for an embedded Layer-1 Proof v2 manifest on the PR.
  let embedded: ProofManifestV2 | null = null
  const prNum = resolvePrNumber(repoRoot, explicitPr)
  if (prNum) {
    const commentsRes = runCmd(['gh', 'api', `repos/{owner}/{repo}/issues/${prNum}/comments`], repoRoot, 15_000)
    if (commentsRes.ok) {
      try {
        const comments = JSON.parse(commentsRes.stdout) as Array<{ body?: string }>
        for (const c of [...comments].reverse()) {
          if (!c.body) continue
          const m = extractEmbeddedProofManifest(c.body)
          if (m) {
            embedded = m
            break
          }
        }
      } catch {
        // ignore
      }
    }
  }

  // Case 1: Valid Layer-1 manifest bound to exact PR headSha!
  if (embedded && embedded.headSha === headSha) {
    const mergedChecks = {
      ...embedded.checks,
      ...(precomputed?.checkErrors !== undefined ? { checkErrors: precomputed.checkErrors } : {}),
      ...(precomputed?.propertyTestsPassed !== undefined ? { propertyTestsPassed: precomputed.propertyTestsPassed } : {}),
      ...(precomputed?.propertyTestsFailed !== undefined ? { propertyTestsFailed: precomputed.propertyTestsFailed } : {}),
    }
    const confidence = evaluateProofConfidence({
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
    })
    console.log(`[pr-gate] Verified Layer-1 proof manifest (${embedded.producer}) for ${headSha.slice(0, 7)} — score ${confidence.score}/100, tier=${confidence.tier}, verdict=${confidence.verdict}`)
    writeGithubOutput({
      proof_status: 'verified',
      needs_fallback: 'false',
      needs_visual_proof: String(contract.needsVisualProof),
      confidence_score: String(confidence.score),
      merge_tier: confidence.tier,
      verdict: confidence.verdict,
    })
    writeStepSummary('Disposabl Proof Gate — Layer-1 Manifest Verified', [
      `- **Commit:** \`${headSha.slice(0, 7)}\` (SHA-matched)`,
      `- **Producer:** \`${embedded.producer}\``,
      `- **Confidence:** ${tierBadge(confidence.tier, confidence.score)}`,
      `- **Claims:** ${embedded.claimVerdicts.filter((c) => c.verdict === 'held').length}/${embedded.claimVerdicts.length} held`,
      ...confidence.vetoes.map((v) => `- **Veto:** ${v}`),
      ...confidence.reasons.map((r) => `- **Finding:** ${r}`),
    ])
    if (confidence.verdict === 'broken') process.exitCode = 1
    return
  }

  // Case 2: Non-UI PR (backend / docs / scripts / CLI / CI only) — skip browser video completely!
  if (!contract.needsVisualProof) {
    const checks = {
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
    }
    const claimVerdicts = contract.claims.map((claim): { id: string; verdict: ClaimVerdict; evidence: string } => {
      if (claim.id === 'deterministic-checks') {
        const ok = checks.checkErrors === 0 && (checks.propertyTestsFailed ?? 0) === 0
        return { id: claim.id, verdict: ok ? 'held' : 'broken', evidence: `check=${checks.checkErrors}err, tests=${checks.propertyTestsPassed ?? 0}pass/${checks.propertyTestsFailed ?? 0}fail` }
      }
      if (claim.id === 'bugfix-red-on-base') {
        if (!redOnBase?.checked) return { id: claim.id, verdict: 'unverified', evidence: redOnBase?.detail ?? 'Red-on-base check not executed' }
        return { id: claim.id, verdict: redOnBase.passed ? 'held' : 'broken', evidence: redOnBase.detail }
      }
      if (claim.id === 'protected-surface-signoff') {
        return { id: claim.id, verdict: 'needs_human', evidence: `Protected paths: ${contract.protectedPaths.join(', ')}` }
      }
      return { id: claim.id, verdict: 'held', evidence: 'No visual UI modified' }
    })
    const confidence = evaluateProofConfidence({
      contract,
      producer: 'ci-smoke',
      checks,
      claimVerdicts,
      tamperingFindings,
      stepTrace: [],
      networkErrors: [],
      serverErrors: [],
      redOnBase,
      headShaMatches: true,
    })
    console.log(`[pr-gate] Non-UI PR (${contract.classes.join(', ')}) — skipping browser video. Score ${confidence.score}/100, tier=${confidence.tier}, verdict=${confidence.verdict}`)
    writeGithubOutput({
      proof_status: 'not_required',
      needs_fallback: 'false',
      needs_visual_proof: 'false',
      confidence_score: String(confidence.score),
      merge_tier: confidence.tier,
      verdict: confidence.verdict,
    })
    writeStepSummary('Disposabl Proof Gate — Non-UI Change (Visual Recording Skipped)', [
      `- **Commit:** \`${headSha.slice(0, 7)}\``,
      `- **Change Classes:** ${contract.classes.map((c) => `\`${c}\``).join(', ') || '`chore`'}`,
      `- **Confidence:** ${tierBadge(confidence.tier, confidence.score)}`,
      ...confidence.vetoes.map((v) => `- **Veto:** ${v}`),
      ...confidence.reasons.map((r) => `- **Finding:** ${r}`),
    ])
    if (confidence.verdict === 'broken') process.exitCode = 1
    return
  }

  // Case 3: UI changed and no fresh Layer-1 proof manifest matches headSha → request lean ci-smoke fallback.
  console.log(
    `[pr-gate] Visual proof required for routes (${contract.requiredRoutes.join(', ')}) and ${embedded ? `existing manifest headSha (${embedded.headSha.slice(0, 7)}) is stale vs ${headSha.slice(0, 7)}` : 'no Layer-1 proof manifest found'} → running ci-smoke fallback.`,
  )
  writeGithubOutput({
    proof_status: 'needs_fallback',
    needs_fallback: 'true',
    needs_visual_proof: 'true',
    required_routes: contract.requiredRoutes.join(','),
  })
  if (!allowFallback) process.exitCode = 2
}

async function runSheetMode(opts: {
  repoRoot: string
  outDir: string
  baseRef?: string
  previewUrl?: string
  beforeUrl?: string
  routes: string[]
  viewports: ViewportConfig[]
  themes: Array<'dark' | 'light'>
}) {
  const { repoRoot, outDir, baseRef, previewUrl, beforeUrl, routes, viewports, themes } = opts
  mkdirSync(outDir, { recursive: true })
  rmSync(join(outDir, 'sheet'), { recursive: true, force: true })
  const appDir = join(repoRoot, 'apps/app')
  const dev = previewUrl ? null : await startLocalOneDev(appDir)
  const targetUrl = previewUrl ?? dev?.url
  if (!targetUrl) throw new Error('Could not start local One dev server for --sheet probe.')
  let afterProbe: Awaited<ReturnType<typeof runDesignSheetProbe>>
  try {
    console.log(`[verify-proof] Probing contact sheet (${routes.join(', ')} × ${viewports.map((v) => v.label).join(', ')} × ${themes.join(', ')})...`)
    afterProbe = await runDesignSheetProbe({ repoRoot, outDir, stage: 'after', baseUrl: targetUrl, routes, viewports, themes })
  } finally {
    dev?.stop()
  }

  let beforeProbe: Awaited<ReturnType<typeof runDesignSheetProbe>> | null = null
  let diffSheetPath: string | null = null
  if (beforeUrl) {
    beforeProbe = await runDesignSheetProbe({ repoRoot, outDir, stage: 'before', baseUrl: beforeUrl, routes, viewports, themes })
  } else if (baseRef) {
    beforeProbe = await withBaseWorktree(repoRoot, baseRef, async (wtDir) => {
      const bDev = await startLocalOneDev(join(wtDir, 'apps/app'))
      if (!bDev) return null
      try {
        return await runDesignSheetProbe({ repoRoot, outDir, stage: 'before', baseUrl: bDev.url, routes, viewports, themes })
      } finally {
        bDev.stop()
      }
    })
  }
  if (beforeProbe && afterProbe.tiles.length) {
    const paired = afterProbe.tiles.flatMap((a) => {
      const b = beforeProbe!.tiles.find((x) => x.tile === a.tile)
      return [
        ...(b ? [{ file: b.file, label: `BEFORE · ${b.tile}`, ok: b.issues.length === 0 }] : []),
        { file: a.file, label: `AFTER · ${a.tile} ${a.issues.length ? `(${a.issues.length})` : 'OK'}`, ok: a.issues.length === 0 },
      ]
    })
    const candidate = join(outDir, 'sheet-diff.png')
    if (await buildContactSheet(paired, candidate, repoRoot)) diffSheetPath = candidate
  }

  const hillclimb = {
    mode: 'sheet',
    generatedAt: new Date().toISOString(),
    routes,
    viewports: viewports.map((v) => v.label),
    themes,
    sheetPath: afterProbe.sheetPath,
    beforeSheetPath: beforeProbe?.sheetPath ?? null,
    diffSheetPath,
    audit: afterProbe.audit,
    beforeAudit: beforeProbe?.audit ?? null,
    tiles: afterProbe.tiles.map((t) => ({
      tile: t.tile,
      file: t.file,
      route: t.route,
      viewport: t.viewport,
      theme: t.theme,
      horizontalOverflowPx: t.horizontalOverflowPx,
      clippedCount: t.clippedCount,
      smallTouchCount: t.smallTouchCount,
      brokenImages: t.brokenImages,
      blankScreen: t.blankScreen,
      consoleErrors: t.consoleErrors,
    })),
  }
  writeFileSync(join(outDir, 'hillclimb.json'), JSON.stringify(hillclimb, null, 2))
  console.log(`\n[verify-proof] Design Hill-Climb Probe — Score ${afterProbe.audit.score}/100 (${afterProbe.audit.p0Count} P0, ${afterProbe.audit.p1Count} P1)`)
  if (afterProbe.sheetPath) console.log(`  Contact sheet: ${afterProbe.sheetPath}`)
  if (diffSheetPath) console.log(`  Before/After sheet: ${diffSheetPath}`)
  console.log(`  Diagnostics JSON: ${join(outDir, 'hillclimb.json')}`)
  for (const issue of afterProbe.audit.issues.slice(0, 12)) {
    console.log(`  [${issue.severity}] ${issue.tile} (${issue.kind})${issue.selector ? ` ${issue.selector}` : ''}: ${issue.detail}`)
  }
  if (!afterProbe.audit.pass) process.exitCode = 1
}

async function main() {
  const argv = process.argv.slice(2)
  const repoRoot = resolve(process.cwd())
  const outDir = resolve(repoRoot, getFlag(argv, '--out') ?? '.verify')
  const mode = (getFlag(argv, '--mode') ?? 'record') as 'record' | 'verify-manifest' | 'ci-smoke'
  const baseRef = getFlag(argv, '--base')
  const explicitPr = getFlag(argv, '--pr')
  const checksFrom = getFlag(argv, '--checks-from')

  if (mode === 'verify-manifest') {
    const headSha = getFlag(argv, '--head-sha') ?? runCmd(['git', 'rev-parse', 'HEAD'], repoRoot, 10_000).stdout.trim()
    await runVerifyManifestMode({
      repoRoot,
      baseRef: baseRef ?? 'origin/main',
      headSha,
      explicitPr,
      checksFrom,
      runRedOnBase: argv.includes('--red-on-base'),
      allowFallback: argv.includes('--allow-fallback'),
    })
    return
  }

  const slots = argv.includes('--all') ? 'all' : getFlag(argv, '--slots') ?? DEFAULT_SLOTS
  const viewportFlag = getFlag(argv, '--viewport')
  const viewport = parseViewport(viewportFlag)
  const routesRaw = getFlag(argv, '--routes')
  const routes = routesRaw ? routesRaw.split(',').map((r) => r.trim()).filter(Boolean) : null
  const steps = parseStepsInput(getFlag(argv, '--steps'), repoRoot)
  const saveFlowPath = getFlag(argv, '--save-flow')
  const customVideoPath = getFlag(argv, '--video')
  const previewUrl = getFlag(argv, '--preview-url')
  const beforeUrl = getFlag(argv, '--before-url')
  const skipPeach = argv.includes('--no-peach') || mode === 'ci-smoke'
  const skipVerify = argv.includes('--no-verify') || mode === 'ci-smoke'
  const skipChecks = argv.includes('--skip-checks') || mode === 'ci-smoke'
  const skipVideo = argv.includes('--no-video')
  const shouldTrim = !argv.includes('--no-trim')
  const maxSecondsRaw = Number(getFlag(argv, '--max-seconds'))
  const maxSeconds = Number.isFinite(maxSecondsRaw) && maxSecondsRaw > 0 ? maxSecondsRaw : undefined
  const maxBytesRaw = Number(getFlag(argv, '--max-bytes'))
  const maxBytes = Number.isFinite(maxBytesRaw) && maxBytesRaw > 0 ? maxBytesRaw : undefined
  const summary = getFlag(argv, '--summary')
  const attachTarget = getFlag(argv, '--attach-preview')
  const explicitProducer = getFlag(argv, '--producer') as ProofProducer | undefined
  const producer: ProofProducer =
    explicitProducer ?? (mode === 'ci-smoke' ? 'ci-smoke' : !skipPeach ? 'agent-peach' : previewUrl ? 'agent-web' : 'dev-local')

  if (argv.includes('--sheet')) {
    const viewportsRaw = getFlag(argv, '--viewports')
    const viewports = viewportsRaw
      ? viewportsRaw.split(',').map((v) => parseViewport(v.trim()))
      : viewportFlag
        ? [viewport]
        : [parseViewport('mobile'), parseViewport('desktop')]
    const themesRaw = getFlag(argv, '--themes')
    const themes = (themesRaw ? themesRaw.split(',').map((t) => t.trim()) : ['dark', 'light']).filter(
      (t): t is 'dark' | 'light' => t === 'dark' || t === 'light',
    )
    await runSheetMode({ repoRoot, outDir, baseRef, previewUrl, beforeUrl, routes: routes ?? ['/'], viewports, themes: themes.length ? themes : ['dark', 'light'] })
    return
  }

  mkdirSync(outDir, { recursive: true })
  rmSync(join(outDir, 'before'), { recursive: true, force: true })
  rmSync(join(outDir, 'after'), { recursive: true, force: true })

  const branchRes = runCmd(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], repoRoot, 10_000)
  const currentRef = branchRes.ok && branchRes.stdout.trim() !== 'HEAD' ? branchRes.stdout.trim() : process.env.GITHUB_HEAD_REF || 'HEAD'
  const explicitHeadSha = getFlag(argv, '--head-sha')
  const baseSha = baseRef ? runCmd(['git', 'rev-parse', baseRef], repoRoot, 10_000).stdout.trim() || baseRef : ''
  const precomputedChecks = loadChecksFromFile(checksFrom, repoRoot)

  const commonStage = {
    outDir,
    slots,
    viewport,
    routes,
    steps,
    skipChecks,
    precomputedChecks,
    skipVerify,
    skipPeach,
    skipVideo: skipVideo || Boolean(customVideoPath),
  }

  let after: StageResult
  let before: StageResult | null = null

  if (beforeUrl && skipPeach) {
    // Fast remote Before/After comparison (e.g. prod URL vs preview URL) — zero local worktree or dev server!
    ;[after, before] = await Promise.all([
      runStage({ ...commonStage, repoRoot, stage: 'after', ref: currentRef, explicitSha: explicitHeadSha, previewUrl }),
      runStage({ ...commonStage, repoRoot, stage: 'before', ref: baseRef ?? 'main', explicitSha: baseSha || undefined, beforeUrl, skipChecks: true, precomputedChecks: null }),
    ])
  } else if (baseRef && skipPeach) {
    ;[after, before] = await Promise.all([
      runStage({ ...commonStage, repoRoot, stage: 'after', ref: currentRef, explicitSha: explicitHeadSha, previewUrl }),
      withBaseWorktree(repoRoot, baseRef, (wtDir) =>
        runStage({ ...commonStage, repoRoot: wtDir, stage: 'before', ref: baseRef, explicitSha: baseSha || undefined, skipChecks: true, precomputedChecks: null }),
      ),
    ])
  } else {
    after = await runStage({ ...commonStage, repoRoot, stage: 'after', ref: currentRef, explicitSha: explicitHeadSha, previewUrl })
    if (beforeUrl) {
      before = await runStage({ ...commonStage, repoRoot, stage: 'before', ref: baseRef ?? 'main', explicitSha: baseSha || undefined, beforeUrl, skipChecks: true, precomputedChecks: null })
    } else if (baseRef) {
      before = await withBaseWorktree(repoRoot, baseRef, (wtDir) =>
        runStage({ ...commonStage, repoRoot: wtDir, stage: 'before', ref: baseRef, explicitSha: baseSha || undefined, skipChecks: true, precomputedChecks: null }),
      )
    }
  }

  const video = !skipVideo || customVideoPath ? await composeProofVideo({ repoRoot, outDir, after, before, viewport, customVideoPath, shouldTrim, maxSeconds, maxBytes }) : null
  for (const f of ['before-raw.mp4', 'after-raw.mp4', 'before-peach.mp4', 'after-peach.mp4']) rmSync(join(outDir, f), { force: true })

  let redOnBase: RedOnBaseResult | undefined
  if (argv.includes('--red-on-base') && baseRef) {
    const diffFilesRes = runCmd(['git', 'diff', '--name-only', '--no-renames', baseRef, 'HEAD'], repoRoot, 15_000)
    const changedFiles = diffFilesRes.ok ? diffFilesRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : []
    redOnBase = await runRedOnBaseCheck(repoRoot, baseRef, changedFiles)
  }

  let labels: string[] = []
  try {
    const parsed = JSON.parse(process.env.PR_LABELS || '[]')
    if (Array.isArray(parsed)) labels = parsed.map(String)
  } catch {
    // ignore
  }

  const manifest = buildProofManifest({
    repoRoot,
    baseRef: baseRef ?? 'origin/main',
    baseSha: baseSha || before?.fullSha || '',
    policyRef: baseSha || baseRef || 'origin/main',
    producer,
    after,
    before,
    video,
    summary,
    previewUrl,
    redOnBase,
    prTitle: process.env.PR_TITLE,
    prBody: process.env.PR_BODY,
    labels,
  })

  if (attachTarget) await attachToPreview(attachTarget, after, before, video, manifest, summary, repoRoot)

  // Save reusable zero-LLM deterministic replay flow when --save-flow is passed and all steps succeeded.
  if (saveFlowPath && steps?.length && after.stepTrace.every((s) => s.ok) && after.checks.assertionsFailed === 0) {
    const dest = resolve(repoRoot, saveFlowPath)
    mkdirSync(resolve(dest, '..'), { recursive: true })
    writeFileSync(dest, JSON.stringify({ routes: routes ?? ['/'], viewport: viewport.label, steps }, null, 2) + '\n')
    console.log(`[verify-proof] Saved reusable replay flow to ${dest}`)
  }

  const reportPath = join(outDir, 'report.md')
  const md = buildMarkdown({ outDir, after, before, video, manifest, summary, previewUrl, useLocalAttachPaths: ghSupportsAttach(repoRoot) })
  writeFileSync(join(outDir, 'proof.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(join(outDir, 'report.json'), JSON.stringify({ before, after, video, manifest, summary: summary ?? null, previewUrl: previewUrl ?? null }, null, 2))
  writeFileSync(reportPath, md)
  console.log(`\n${md}`)

  writeStepSummary(`Disposabl Proof (${manifest.producer})`, [
    `- **Commit:** \`${after.commitSha}\``,
    `- **Confidence:** ${tierBadge(manifest.confidence.tier, manifest.confidence.score)}`,
    `- **Verdict:** \`${manifest.confidence.verdict}\``,
    ...manifest.confidence.vetoes.map((v) => `- **Veto:** ${v}`),
    ...manifest.confidence.reasons.map((r) => `- **Finding:** ${r}`),
  ])

  if (argv.includes('--post-pr')) {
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
    })
  }

  const verifyRegressed = before ? after.checks.verifyFailed > before.checks.verifyFailed : after.checks.verifyFailed > 0
  const hasHardFailure =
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

  if (hasHardFailure) process.exitCode = 1
}

if (import.meta.main) await main()
