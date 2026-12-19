#!/usr/bin/env bun
/**
 * Generate a Before / After Verification Proof (with inline PR video) for any Disposabl app or PR.
 * Usage: bun scripts/verify-proof.ts [--base <ref>] [--slots <list>|--all] [--no-peach] [--no-verify]
 *   [--no-video] [--video <path>] [--routes <list>] [--viewport mobile|desktop|WxH]
 *   [--preview-url <url>] [--pr <number>] [--summary <text>] [--out <dir>] [--attach-preview <appId:slug>] [--post-pr]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'

const MARKER = '<!-- disposabl-verify-proof -->'
const PEACH_URL = 'http://127.0.0.1:7670'
const DEFAULT_SLOTS = 'ios-17-pro,and-pixel-10,ios-duo-book'
const MAX_GITHUB_VIDEO_BYTES = 9.5 * 1024 * 1024
const H264_ARGS = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-movflags', '+faststart', '-an']

interface CheckMetrics {
  checkErrors: number; verifyPassed: number; verifyFailed: number; overflows: number
  slowFramePct: number | null; consoleErrors: number | null
  propertyTestsPassed: number | null; propertyTestsFailed: number | null
}
interface ProofImage { file: string; device: string; label: string; stage: 'before' | 'after'; url?: string; storageId?: string }
interface ProofVideo { file: string; label: string; bytes: number; durationSec: number | null; url?: string; gifUrl?: string; storageId?: string }
interface StageResult { ref: string; commitSha: string; checks: CheckMetrics; images: ProofImage[]; videoFile: string | null }
interface ViewportConfig { label: string; width: number; height: number; scale: number; mobile: boolean }

const getFlag = (argv: string[], name: string) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined }
const runCmd = (cmd: string[], cwd: string, timeoutMs = 180_000) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs })
  return { ok: r.exitCode === 0, code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}
async function runCmdAsync(cmd: string[], cwd: string, timeoutMs = 180_000) {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => proc.kill(), timeoutMs)
  try {
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { ok: code === 0, code, stdout, stderr }
  } finally { clearTimeout(timer) }
}
function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const t = raw.trim()
  if (!t) return null
  try { return JSON.parse(t) as Record<string, unknown> } catch {
    const s = t.indexOf('{'), e = t.lastIndexOf('}')
    if (s >= 0 && e > s) try { return JSON.parse(t.slice(s, e + 1)) as Record<string, unknown> } catch { return null }
    return null
  }
}
function parseViewport(raw?: string): ViewportConfig {
  if (raw === 'desktop') return { label: 'desktop', width: 1280, height: 800, scale: 1, mobile: false }
  const m = raw?.match(/^(\d{3,4})x(\d{3,4})$/i)
  if (m) {
    const width = Math.max(320, Math.min(1920, +m[1])), height = Math.max(480, Math.min(1200, +m[2])), mobile = width <= 600
    return { label: `${width}x${height}`, width, height, scale: mobile ? 2 : 1, mobile }
  }
  return { label: 'mobile', width: 390, height: 844, scale: 2, mobile: true }
}

function countDiagnostics(json: Record<string, unknown> | null, ok: boolean, out: string): number {
  if (json) {
    if (typeof json.errors === 'number') return json.errors
    if (Array.isArray(json.errors)) return json.errors.length
    if (Array.isArray(json.diagnostics)) return json.diagnostics.filter((d) => !d || typeof d !== 'object' || (d as { severity?: string }).severity !== 'warning').length
  }
  return ok ? 0 : Math.max(1, out.match(/\berror\b/gi)?.length ?? 1)
}

function parseVerifyOutput(json: Record<string, unknown> | null, ok: boolean): Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> {
  if (!json) return { verifyPassed: ok ? 1 : 0, verifyFailed: ok ? 0 : 1, overflows: 0, slowFramePct: null }
  const audits = Array.isArray(json.audits) ? (json.audits as Array<Record<string, unknown>>) : []
  const tests = Array.isArray(json.tests) ? (json.tests as Array<Record<string, unknown>>) : []
  let verifyPassed = 0, verifyFailed = 0, overflows = 0
  const slowPcts: number[] = []
  for (const a of audits) {
    if (a.passed === true) verifyPassed++; else if (a.passed === false) verifyFailed++
    if (Array.isArray(a.overflow)) overflows += a.overflow.length
    if (Array.isArray(a.dynamicTypeOverflow)) overflows += a.dynamicTypeOverflow.length
    const pct = (a.scroll as { performance?: { overRefreshPct?: number } } | undefined)?.performance?.overRefreshPct
    if (typeof pct === 'number') slowPcts.push(pct)
  }
  for (const t of tests) { if (t.passed === true || t.status === 'passed') verifyPassed++; else if (t.passed === false || t.status === 'failed') verifyFailed++ }
  if (!audits.length && !tests.length) { verifyPassed = json.passed === true || ok ? 1 : 0; verifyFailed = verifyPassed ? 0 : 1 }
  return { verifyPassed, verifyFailed, overflows, slowFramePct: slowPcts.length ? Number((slowPcts.reduce((s, n) => s + n, 0) / slowPcts.length).toFixed(1)) : null }
}

const findTestFiles = (root: string) =>
  [...new Bun.Glob('**/*.test.{ts,tsx,js,mjs}').scanSync({ cwd: root })].filter((p) => !p.includes('node_modules/') && !p.includes('/dist/') && !p.includes('.one/') && !p.endsWith('.one.test.ts'))

function findChromeBinary(): string | null {
  for (const p of [
    process.env.CHROME_PATH, process.env.CHROMIUM_PATH, process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ]) if (p && existsSync(p)) return p
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) { const f = Bun.which(bin); if (f) return f }
  for (const base of [join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]) {
    if (!existsSync(base)) continue
    for (const dir of readdirSync(base).filter((d) => d.startsWith('chromium')).sort().reverse()) {
      for (const rel of ['chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-linux/chrome', 'chrome-linux64/chrome']) {
        const c = join(base, dir, rel); if (existsSync(c)) return c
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

function normalizeForGitHub(inputPath: string, outputPath: string, cwd: string): boolean {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg || !existsSync(inputPath)) return false
  for (const { crf, maxH } of [{ crf: 23, maxH: 1080 }, { crf: 28, maxH: 840 }, { crf: 32, maxH: 680 }]) {
    const r = runCmd([ffmpeg, '-y', '-i', inputPath, '-vf', `scale=-2:'min(${maxH},ih)',scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`, '-r', '30', '-c:v', 'libx264', '-preset', 'fast', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-movflags', '+faststart', '-an', outputPath], cwd, 120_000)
    if (!r.ok || !existsSync(outputPath)) return false
    const sz = statSync(outputPath).size
    if (sz > 0 && sz <= MAX_GITHUB_VIDEO_BYTES) return true
  }
  return existsSync(outputPath) && statSync(outputPath).size > 0
}

class CdpSession {
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners = new Map<string, Array<(p: Record<string, unknown>) => void>>()
  private constructor(private ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: Record<string, unknown> }
        if (typeof m.id === 'number') {
          const p = this.pending.get(m.id); this.pending.delete(m.id)
          if (p) m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result)
        } else if (m.method) for (const fn of this.listeners.get(m.method) ?? []) fn(m.params ?? {})
      } catch { /* ignore */ }
    })
  }
  static async connect(wsUrl: string) {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP WebSocket connect timed out')), 10_000)
      ws.addEventListener('open', () => { clearTimeout(t); res() })
      ws.addEventListener('error', () => { clearTimeout(t); rej(new Error('CDP WebSocket connection failed')) })
    })
    return new CdpSession(ws)
  }
  on(method: string, fn: (p: Record<string, unknown>) => void) { const l = this.listeners.get(method) ?? []; l.push(fn); this.listeners.set(method, l) }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP timeout: ${method}`)) }, timeoutMs)
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); res(v as T) }, reject: (e) => { clearTimeout(t); rej(e) } })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval<T = unknown>(expression: string): Promise<T | null> {
    return (await this.send<{ result?: { value?: T } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))?.result?.value ?? null
  }
  close() { try { this.ws.close() } catch { /* ignore */ } }
}

async function withChromeCdp<T>(chromeBin: string, viewport: ViewportConfig, fn: (cdp: CdpSession) => Promise<T>): Promise<T> {
  const port = 9300 + Math.floor(Math.random() * 500)
  const profileDir = join(tmpdir(), `disposabl-cdp-${Date.now()}-${Math.floor(Math.random() * 10_000)}`)
  mkdirSync(profileDir, { recursive: true })
  const chrome = Bun.spawn([
    chromeBin, '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--hide-scrollbars', '--mute-audio',
    '--no-first-run', '--no-default-browser-check', `--window-size=${viewport.width},${viewport.height}`,
    `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, 'about:blank',
  ], { stdout: 'ignore', stderr: 'ignore' })
  try {
    let wsUrl: string | null = null
    for (let i = 0; i < 40 && !wsUrl; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(500) })
        if (res.ok) wsUrl = ((await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>).find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? null
      } catch { /* wait */ }
      if (!wsUrl) await Bun.sleep(200)
    }
    if (!wsUrl) throw new Error('Timed out waiting for headless Chrome DevTools endpoint')
    const cdp = await CdpSession.connect(wsUrl)
    try {
      await cdp.send('Page.enable'); await cdp.send('Runtime.enable')
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.scale, mobile: viewport.mobile })
      return await fn(cdp)
    } finally { cdp.close() }
  } finally {
    try { chrome.kill() } catch { /* ignore */ }
    await Bun.sleep(150); rmSync(profileDir, { recursive: true, force: true })
  }
}

async function startLocalOneDev(appDir: string): Promise<{ url: string; stop: () => void } | null> {
  const port = 3400 + Math.floor(Math.random() * 450)
  const devProc = Bun.spawn(['bunx', 'one', 'dev', '--port', String(port)], { cwd: appDir, stdout: 'ignore', stderr: 'ignore' })
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${url}/`, { signal: AbortSignal.timeout(500) }); if (r.ok || r.status < 500) return { url, stop: () => { try { devProc.kill() } catch { /* ignore */ } } } } catch { /* wait */ }
    await Bun.sleep(500)
  }
  try { devProc.kill() } catch { /* ignore */ }
  return null
}

async function waitForAppReady(cdp: CdpSession, maxMs = 10_000) {
  const start = Date.now()
  while (Date.now() - start < maxMs) {
    const ready = await cdp.eval<boolean>(`document.readyState === 'complete' && ((document.body?.innerText || '').trim().length > 0 || !!document.querySelector('canvas,svg,img,main,button,input'))`).catch(() => false)
    if (ready) { await cdp.eval(`document.fonts?.ready?.then(() => true)`).catch(() => null); await Bun.sleep(350); return }
    await Bun.sleep(200)
  }
}

async function smoothScrollStep(cdp: CdpSession) {
  await cdp.eval(`(async()=>{const all=[document.scrollingElement,...document.querySelectorAll('*')].filter(Boolean);let el=null,best=0;for(const e of all){const d=e.scrollHeight-e.clientHeight;if(d>120&&d>best&&(e===document.scrollingElement||/(auto|scroll)/.test(getComputedStyle(e).overflowY))){el=e;best=d}}if(!el)return;const max=Math.min(best,640),steps=18;const ease=t=>t<.5?2*t*t:1-Math.pow(-2*t+2,2)/2;for(let i=1;i<=steps;i++){el.scrollTop=Math.round(max*ease(i/steps));await new Promise(r=>setTimeout(r,32))}await new Promise(r=>setTimeout(r,280));for(let i=steps-1;i>=0;i--){el.scrollTop=Math.round(max*ease(i/steps));await new Promise(r=>setTimeout(r,26))}})()`).catch(() => null)
}

async function discoverSafeNavClicks(cdp: CdpSession): Promise<Array<{ label: string; x: number; y: number }>> {
  const items = await cdp.eval<Array<{ label: string; x: number; y: number }>>(`(()=>{const bad=/delete|remove|sign out|log out|logout|submit|send|create|reset|clear|install|buy|pay|feedback/i,picked=[],seen=new Set();for(const el of document.querySelectorAll('[role="tab"],nav a,nav button')){if(el.tagName==='NAV')continue;const r=el.getBoundingClientRect();if(r.width<24||r.height<24||r.top<0||r.bottom>innerHeight+4)continue;if(el.getAttribute('aria-selected')==='true'||el.getAttribute('aria-current')==='page')continue;const label=(el.getAttribute('aria-label')||el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,32);if(!label||bad.test(label)||seen.has(label.toLowerCase()))continue;seen.add(label.toLowerCase());picked.push({label,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)});if(picked.length>=2)break}return picked})()`).catch(() => null)
  return Array.isArray(items) ? items : []
}

async function recordWebWalkthrough(opts: {
  repoRoot: string; outDir: string; stage: 'before' | 'after'; viewport: ViewportConfig
  routes: string[] | null; baseUrl: string; captureScreenshots: boolean
}): Promise<{ videoFile: string | null; images: ProofImage[]; consoleErrors: number | null }> {
  const { repoRoot, outDir, stage, viewport, routes, captureScreenshots } = opts
  const chromeBin = findChromeBinary(), ffmpeg = Bun.which('ffmpeg')
  if (!chromeBin || !ffmpeg) return { videoFile: null, images: [], consoleErrors: null }
  const baseUrl = opts.baseUrl.replace(/\/+$/, '')
  const framesDir = join(tmpdir(), `disposabl-frames-${stage}-${Date.now()}`), shotDir = join(outDir, stage)
  mkdirSync(framesDir, { recursive: true })
  if (captureScreenshots) mkdirSync(shotDir, { recursive: true })

  const images: ProofImage[] = [], frames: Array<{ file: string; tsMs: number }> = []
  let consoleErrorCount = 0
  const videoOut = join(outDir, `${stage}-raw.mp4`)

  try {
    await withChromeCdp(chromeBin, viewport, async (cdp) => {
      cdp.on('Runtime.exceptionThrown', () => { consoleErrorCount++ })
      cdp.on('Runtime.consoleAPICalled', (p) => {
        if (p.type !== 'error') return
        const txt = (Array.isArray(p.args) ? p.args : []).map((a: any) => String(a?.value ?? a?.description ?? '')).join(' ')
        if (!/favicon\.ico|404 \(Not Found\)/i.test(txt)) consoleErrorCount++
      })
      let seq = 0
      const pushFrame = (b64: string, tsSec?: number) => {
        const file = join(framesDir, `frame-${String(seq++).padStart(5, '0')}.jpg`)
        writeFileSync(file, Buffer.from(b64, 'base64'))
        frames.push({ file, tsMs: tsSec ? tsSec * 1000 : performance.now() })
      }
      const captureKeyFrame = async (slug?: string) => {
        try {
          pushFrame((await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 92 })).data)
          if (captureScreenshots && slug) {
            const pngPath = join(shotDir, `${slug}.png`)
            writeFileSync(pngPath, Buffer.from((await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
            images.push({ file: pngPath, device: slug, label: `${stage.toUpperCase()} · ${slug}`, stage })
          }
        } catch { /* ignore */ }
      }
      cdp.on('Page.screencastFrame', (p) => {
        if (typeof p.sessionId === 'number') void cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => null)
        if (typeof p.data === 'string') pushFrame(p.data, (p.metadata as { timestamp?: number } | undefined)?.timestamp)
      })
      const setTheme = (value: 'dark' | 'light') => cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })

      await setTheme('dark')
      await cdp.send('Page.navigate', { url: `${baseUrl}${routes?.[0] ?? '/'}` })
      await waitForAppReady(cdp)
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 })
      await captureKeyFrame(`${viewport.label}-dark`); await Bun.sleep(950); await smoothScrollStep(cdp); await Bun.sleep(350)

      if (routes && routes.length > 1) {
        for (const r of routes.slice(1, 4)) {
          const slug = `${viewport.label}-${r.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'view'}`
          await cdp.send('Page.navigate', { url: `${baseUrl}${r.startsWith('/') ? r : `/${r}`}` })
          await waitForAppReady(cdp, 6_000); await captureKeyFrame(slug); await Bun.sleep(900); await smoothScrollStep(cdp); await Bun.sleep(300)
        }
      } else {
        for (const tab of await discoverSafeNavClicks(cdp)) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tab.x, y: tab.y, button: 'left', clickCount: 1 })
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tab.x, y: tab.y, button: 'left', clickCount: 1 })
          await Bun.sleep(750)
          await captureKeyFrame(`${viewport.label}-${tab.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tab'}`)
          await smoothScrollStep(cdp); await Bun.sleep(350)
        }
      }
      await setTheme('light'); await Bun.sleep(500); await captureKeyFrame(`${viewport.label}-light`); await Bun.sleep(900)
      await cdp.send('Page.stopScreencast').catch(() => null)
    })

    if (frames.length < 2) return { videoFile: null, images, consoleErrors: consoleErrorCount }
    const concatLines = ['ffconcat version 1.0']
    for (let i = 0; i < frames.length; i++) {
      const dur = i < frames.length - 1 ? Math.max(0.016, Math.min(2.0, (frames[i + 1].tsMs - frames[i].tsMs) / 1000)) : 0.45
      concatLines.push(`file '${frames[i].file.replace(/'/g, "'\\''")}'`, `duration ${dur.toFixed(4)}`)
    }
    concatLines.push(`file '${frames[frames.length - 1].file.replace(/'/g, "'\\''")}'`)
    const concatFile = join(framesDir, 'concat.txt')
    writeFileSync(concatFile, `${concatLines.join('\n')}\n`)
    const enc = runCmd([ffmpeg, '-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-fps_mode', 'cfr', '-r', '30', ...H264_ARGS, videoOut], repoRoot, 120_000)
    return { videoFile: enc.ok && existsSync(videoOut) && statSync(videoOut).size > 0 ? videoOut : null, images, consoleErrors: consoleErrorCount }
  } catch (err) {
    console.warn(`[verify-proof] Web video recording skipped (${stage}):`, err instanceof Error ? err.message : err)
    return { videoFile: null, images, consoleErrors: null }
  } finally { rmSync(framesDir, { recursive: true, force: true }) }
}

const escDrawtext = (s: string) => s.replace(/[\\:']/g, (c) => `\\${c}`)

function runFfmpegCompose(ffmpeg: string, inputs: string[], filterWithText: string, filterPlain: string, dur: number, outFile: string, cwd: string): boolean {
  for (const filter of [filterWithText, filterPlain]) {
    const r = runCmd([ffmpeg, '-y', ...inputs, '-filter_complex', filter, '-map', '[v]', '-t', dur.toFixed(2), ...H264_ARGS, outFile], cwd, 120_000)
    if (r.ok && existsSync(outFile) && statSync(outFile).size > 0) return true
  }
  return false
}

async function composeProofVideo(opts: {
  repoRoot: string; outDir: string; after: StageResult; before: StageResult | null; viewport: ViewportConfig; customVideoPath?: string
}): Promise<ProofVideo | null> {
  const { repoRoot, outDir, after, before, viewport, customVideoPath } = opts
  const finalPath = join(outDir, 'proof.mp4'), ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg) return null

  const finalize = (rawPath: string, label: string): ProofVideo | null => {
    if (!existsSync(rawPath) || statSync(rawPath).size === 0) return null
    if (statSync(rawPath).size <= MAX_GITHUB_VIDEO_BYTES) writeFileSync(finalPath, readFileSync(rawPath))
    else if (!normalizeForGitHub(rawPath, finalPath, repoRoot)) return null
    if (rawPath !== finalPath) rmSync(rawPath, { force: true })
    return existsSync(finalPath) && statSync(finalPath).size > 0
      ? { file: finalPath, label, bytes: statSync(finalPath).size, durationSec: probeVideoDuration(finalPath, repoRoot) }
      : null
  }

  if (customVideoPath) {
    const resolved = resolve(repoRoot, customVideoPath)
    if (!existsSync(resolved)) { console.warn(`[verify-proof] Custom --video not found: ${resolved}`); return null }
    return normalizeForGitHub(resolved, finalPath, repoRoot) ? { file: finalPath, label: basename(resolved), bytes: statSync(finalPath).size, durationSec: probeVideoDuration(finalPath, repoRoot) } : null
  }

  const rawComposed = join(outDir, 'proof-composed.mp4')
  const aspect = viewport.width / viewport.height

  if (before?.videoFile && after.videoFile && existsSync(before.videoFile) && existsSync(after.videoFile)) {
    const targetH = viewport.mobile ? 900 : 540, paneW = Math.round((targetH * aspect) / 2) * 2, totalW = paneW * 2 + 2
    const bDur = probeVideoDuration(before.videoFile, repoRoot) ?? 6, aDur = probeVideoDuration(after.videoFile, repoRoot) ?? 6
    const maxDur = Math.max(bDur, aDur), padB = Math.max(0, +(maxDur - bDur).toFixed(2)), padA = Math.max(0, +(maxDur - aDur).toFixed(2))
    const left = `[0:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30${padB > 0.05 ? `,tpad=stop_mode=clone:stop_duration=${padB}` : ''}[left]`
    const right = `[1:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30${padA > 0.05 ? `,tpad=stop_mode=clone:stop_duration=${padA}` : ''}[right]`
    const base = `${left};${right};color=c=#30363d:s=2x${targetH}:r=30:d=${maxDur.toFixed(2)}[div];[left][div][right]hstack=inputs=3[side]`
    const bLbl = escDrawtext(`BEFORE  ${before.ref} (${before.commitSha})`), aLbl = escDrawtext(`AFTER  ${after.ref} (${after.commitSha})`)
    const hdr = `color=c=#0d1117:s=${totalW}x44:r=30:d=${maxDur.toFixed(2)},drawbox=x=${paneW}:y=0:w=2:h=44:color=#30363d:t=fill,drawbox=x=0:y=43:w=${totalW}:h=1:color=#30363d:t=fill,drawtext=text='${bLbl}':fontcolor=#c9d1d9:fontsize=15:x=(${paneW}-text_w)/2:y=(44-text_h)/2,drawtext=text='${aLbl}':fontcolor=#34d399:fontsize=15:x=${paneW + 2}+(${paneW}-text_w)/2:y=(44-text_h)/2[hdr]`
    if (runFfmpegCompose(ffmpeg, ['-i', before.videoFile, '-i', after.videoFile], `${base};${hdr};[hdr][side]vstack=inputs=2,format=yuv420p[v]`, `${base};[side]format=yuv420p[v]`, maxDur, rawComposed, repoRoot)) {
      return finalize(rawComposed, `Before (${before.ref}) vs After (${after.ref})`)
    }
  }

  if (after.videoFile && existsSync(after.videoFile)) {
    const targetH = viewport.mobile ? 900 : 720, paneW = Math.round((targetH * aspect) / 2) * 2
    const dur = probeVideoDuration(after.videoFile, repoRoot) ?? 6
    const aLbl = escDrawtext(`AFTER  ${after.ref} (${after.commitSha})`)
    const main = `[0:v]scale=${paneW}:${targetH}:force_original_aspect_ratio=decrease,pad=${paneW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0d1117,fps=30[main]`
    const hdr = `color=c=#0d1117:s=${paneW}x44:r=30:d=${dur.toFixed(2)},drawbox=x=0:y=43:w=${paneW}:h=1:color=#30363d:t=fill,drawtext=text='${aLbl}':fontcolor=#34d399:fontsize=15:x=(${paneW}-text_w)/2:y=(44-text_h)/2[hdr]`
    if (runFfmpegCompose(ffmpeg, ['-i', after.videoFile], `${main};${hdr};[hdr][main]vstack=inputs=2,format=yuv420p[v]`, `${main};[main]format=yuv420p[v]`, dur, rawComposed, repoRoot)) {
      return finalize(rawComposed, `After (${after.ref})`)
    }
    if (normalizeForGitHub(after.videoFile, finalPath, repoRoot)) return { file: finalPath, label: `After (${after.ref})`, bytes: statSync(finalPath).size, durationSec: probeVideoDuration(finalPath, repoRoot) }
  }
  return null
}

async function peachApi<T = Record<string, unknown>>(path: string, body?: unknown, timeoutMs = 60_000): Promise<T | null> {
  try {
    const res = await fetch(`${PEACH_URL}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return res.ok ? ((await res.json().catch(() => ({}))) as T) : null
  } catch { return null }
}

async function capturePeachCanvas(repoRoot: string, outDir: string, stage: 'before' | 'after', slots: string, devUrl: string, recordVideo: boolean): Promise<{ consoleErrors: number | null; images: ProofImage[]; videoFile: string | null }> {
  if (!(await peachApi('/health', undefined, 1500))) return { consoleErrors: null, images: [], videoFile: null }
  const port = new URL(devUrl).port
  await peachApi('/api/load', { target: port, slots })
  await Bun.sleep(2500)
  const errRes = await peachApi<{ results?: Array<{ errors?: string }> }>(`/api/errors?slots=${encodeURIComponent(slots)}`, undefined, 20_000)
  const consoleErrors = errRes?.results
    ? errRes.results.reduce((n, r) => n + (r.errors || '').split('\n').map((l) => l.trim()).filter((l) => l && !/0 errors|no errors|clean/i.test(l) && /error|exception|uncaught|failed/i.test(l)).length, 0)
    : null
  const shotDir = join(outDir, stage)
  mkdirSync(shotDir, { recursive: true })
  await peachApi('/api/capture', { slots, outDir: shotDir })
  let videoFile: string | null = null
  if (recordVideo) {
    const firstSlot = slots === 'all' ? 'ios-17-pro' : slots.split(',')[0]?.trim() || 'ios-17-pro'
    const rawPeachVideo = join(outDir, `${stage}-peach.mp4`)
    const peachBin = existsSync(join(repoRoot, 'scripts/peach-canvas.ts')) ? [process.execPath, join(repoRoot, 'scripts/peach-canvas.ts')] : ['peach-canvas']
    const rec = runCmd([...peachBin, 'record', firstSlot, '--output', rawPeachVideo, '--duration', '5'], repoRoot, 60_000)
    if (rec.ok && existsSync(rawPeachVideo) && statSync(rawPeachVideo).size > 0) videoFile = rawPeachVideo
  }
  const images: ProofImage[] = existsSync(shotDir)
    ? readdirSync(shotDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort().map((f) => {
        const device = f.replace(/\.(png|jpe?g|webp)$/i, '')
        return { file: join(shotDir, f), device, label: `${stage.toUpperCase()} · ${device}`, stage }
      })
    : []
  return { consoleErrors, images, videoFile }
}

async function runStage(opts: {
  repoRoot: string; outDir: string; stage: 'before' | 'after'; ref: string; slots: string
  viewport: ViewportConfig; routes: string[] | null; previewUrl?: string; skipVerify: boolean; skipPeach: boolean; skipVideo: boolean
}): Promise<StageResult> {
  const { repoRoot, outDir, stage, ref, slots, viewport, routes, previewUrl, skipVerify, skipPeach, skipVideo } = opts
  const appDir = join(repoRoot, 'apps/app')
  const shaRes = runCmd(['git', 'rev-parse', '--short', 'HEAD'], repoRoot, 10_000)
  const unitTests = findTestFiles(repoRoot)

  const [checkRes, verifyMetrics, unitTestMetrics] = await Promise.all([
    runCmdAsync(['bunx', 'one', 'check', '--format', 'json'], appDir, 120_000),
    skipVerify
      ? Promise.resolve({ verifyPassed: 0, verifyFailed: 0, overflows: 0, slowFramePct: null as number | null })
      : (async () => {
          let r = await runCmdAsync(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000), j = parseJsonSafe(r.stdout)
          if (!r.ok && !j) { await Bun.sleep(1000); r = await runCmdAsync(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000); j = parseJsonSafe(r.stdout) }
          return parseVerifyOutput(j, r.ok)
        })(),
    unitTests.length
      ? runCmdAsync(['bun', 'test', ...unitTests], repoRoot, 120_000).then((r) => {
          const txt = `${r.stdout}\n${r.stderr}`, p = txt.match(/(\d+)\s+pass/i), f = txt.match(/(\d+)\s+fail/i)
          return { propertyTestsPassed: p ? +p[1] : r.ok ? unitTests.length : 0, propertyTestsFailed: f ? +f[1] : r.ok ? 0 : 1 }
        })
      : Promise.resolve({ propertyTestsPassed: null as number | null, propertyTestsFailed: null as number | null }),
  ])

  let images: ProofImage[] = [], videoFile: string | null = null, consoleErrors: number | null = null
  const needDev = (!skipPeach || (!skipVideo && !(stage === 'after' && previewUrl))) && existsSync(appDir)
  const dev = needDev ? await startLocalOneDev(appDir) : null
  try {
    if (!skipPeach && dev) {
      const peach = await capturePeachCanvas(repoRoot, outDir, stage, slots, dev.url, !skipVideo)
      images = peach.images; videoFile = peach.videoFile; consoleErrors = peach.consoleErrors
    }
    if (!skipVideo && !videoFile) {
      const targetUrl = (stage === 'after' ? previewUrl : undefined) ?? dev?.url
      if (targetUrl) {
        console.log(`[verify-proof] Recording ${stage} walkthrough video (${viewport.label})...`)
        const web = await recordWebWalkthrough({ repoRoot, outDir, stage, viewport, routes, baseUrl: targetUrl, captureScreenshots: images.length === 0 })
        videoFile = web.videoFile
        if (!images.length && web.images.length) images = web.images
        if (consoleErrors === null && web.consoleErrors !== null) consoleErrors = web.consoleErrors
      }
    }
  } finally { dev?.stop() }

  return {
    ref, commitSha: shaRes.ok ? shaRes.stdout.trim() : ref,
    checks: { checkErrors: countDiagnostics(parseJsonSafe(checkRes.stdout), checkRes.ok, `${checkRes.stdout}\n${checkRes.stderr}`), ...verifyMetrics, consoleErrors, ...unitTestMetrics },
    images, videoFile,
  }
}

const fmtDelta = (b: number | null, a: number | null, lowerIsBetter = true, suffix = '') => {
  if (b === null || a === null) return '—'
  const d = Number((a - b).toFixed(1))
  return d === 0 ? '—' : `${(lowerIsBetter ? d < 0 : d > 0) ? '✅' : '⚠️'} ${d > 0 ? '+' : ''}${d}${suffix}`
}
const relMediaPath = (outDir: string, file: string) => { const r = relative(outDir, file).replace(/\\/g, '/'); return r.startsWith('.') ? r : `./${r}` }

function buildMarkdown(opts: { outDir: string; after: StageResult; before: StageResult | null; video: ProofVideo | null; summary?: string; previewUrl?: string; useLocalAttachPaths: boolean }): string {
  const { outDir, after, before, video, summary, previewUrl, useLocalAttachPaths } = opts
  const failed = after.checks.checkErrors > 0 || after.checks.verifyFailed > 0 || (after.checks.propertyTestsFailed ?? 0) > 0
  const warn = after.checks.overflows > 0 || (after.checks.consoleErrors ?? 0) > 0
  const lines = [MARKER, `### 🎬 Verification Proof — ${failed ? '❌ Checks Failed' : warn ? '⚠️ Passed with Warnings' : '✅ All Checks Passing'}`, '']
  if (summary?.trim()) lines.push(`> ${summary.trim().replace(/\n/g, '\n> ')}`, '')

  const meta = [
    before ? `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`) ← \`${before.ref}\` (\`${before.commitSha}\`)` : `**Branch:** \`${after.ref}\` (\`${after.commitSha}\`)`,
    ...(previewUrl?.trim() ? [`**Preview:** [Open Web Preview](${previewUrl.trim()})`] : []),
    ...(video ? [`**Video:** ${video.label} (${[video.durationSec ? `${video.durationSec}s` : null, `${(video.bytes / 1048576).toFixed(1)} MB`].filter(Boolean).join(' · ')})`] : []),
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
    ...(after.checks.slowFramePct !== null ? [`⚡ ${after.checks.slowFramePct}% slow frames`] : []),
    ...(after.checks.consoleErrors !== null ? [`${after.checks.consoleErrors === 0 ? '✅' : '⚠️'} ${after.checks.consoleErrors} console errors`] : []),
    ...(after.checks.propertyTestsPassed !== null ? [`${(after.checks.propertyTestsFailed ?? 0) === 0 ? '✅' : '❌'} ${after.checks.propertyTestsPassed} unit tests`] : []),
  ]
  lines.push(`**Checks:** ${pills.join(' · ')}`, '')

  const rows: Array<[string, string, string, string]> = [
    ['`one check` errors', String(before?.checks.checkErrors ?? ''), before ? String(after.checks.checkErrors) : after.checks.checkErrors === 0 ? '✅ 0' : `❌ ${after.checks.checkErrors}`, fmtDelta(before?.checks.checkErrors ?? null, after.checks.checkErrors)],
    ['`one verify` tests', before ? `${before.checks.verifyPassed} pass / ${before.checks.verifyFailed} fail` : '', `${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail`, fmtDelta(before?.checks.verifyFailed ?? null, after.checks.verifyFailed)],
    ['Layout overflows', String(before?.checks.overflows ?? ''), before ? String(after.checks.overflows) : after.checks.overflows === 0 ? '✅ 0' : `⚠️ ${after.checks.overflows}`, fmtDelta(before?.checks.overflows ?? null, after.checks.overflows)],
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

  const devices = [...new Set([...(before?.images.map((i) => i.device) ?? []), ...after.images.map((i) => i.device)])]
  if (devices.length) {
    const imgRef = (img: ProofImage | undefined, alt: string) => !img ? '—' : useLocalAttachPaths ? `![${alt}](${relMediaPath(outDir, img.file)})` : img.url ? `![${alt}](${img.url})` : `\`${relMediaPath(outDir, img.file)}\``
    const shotLines = before?.images.length
      ? ['| View | Before | After |', '| --- | --- | --- |', ...devices.map((d) => `| \`${d}\` | ${imgRef(before.images.find((i) => i.device === d), `Before ${d}`)} | ${imgRef(after.images.find((i) => i.device === d), `After ${d}`)} |`)]
      : ['| View | Screenshot |', '| --- | --- |', ...after.images.map((a) => `| \`${a.device}\` | ${imgRef(a, a.device)} |`)]
    if (video) lines.push('<details>', `<summary>📸 ${before?.images.length ? 'Before vs. After Screenshots' : 'Screenshots'} (${devices.length})</summary>`, '', ...shotLines, '', '</details>', '')
    else lines.push('#### 📸 Visual Proof', '', ...shotLines, '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

async function attachToPreview(target: string, after: StageResult, before: StageResult | null, video: ProofVideo | null, summary: string | undefined, repoRoot: string) {
  const [appId, previewSlug] = target.split(':')
  if (!appId || !previewSlug) throw new Error('--attach-preview expects <appId>:<previewSlug>')
  const uploadFile = async (filePath: string, contentType: string) => {
    const up = parseJsonSafe((await runCmdAsync(['disposabl', 'previews', 'create-proof-upload-url', '--no-update'], repoRoot, 30_000)).stdout)
    if (typeof up?.uploadUrl !== 'string') return null
    const res = await fetch(up.uploadUrl, { method: 'POST', headers: { 'Content-Type': contentType }, body: readFileSync(filePath) })
    return ((await res.json().catch(() => null)) as { storageId?: string } | null)?.storageId ?? null
  }
  const allImages = [...(before?.images ?? []), ...after.images]
  const uploaded = (await Promise.all([
    video && existsSync(video.file) ? uploadFile(video.file, 'video/mp4').then((s) => (s ? ((video.storageId = s), { storageId: s, label: video.label, device: 'video', stage: 'after' as const }) : null)) : Promise.resolve(null),
    ...allImages.map((img) => uploadFile(img.file, 'image/png').then((s) => (s ? ((img.storageId = s), { storageId: s, label: img.label, device: img.device, stage: img.stage }) : null))),
  ])).filter((x): x is { storageId: string; label: string; device: string; stage: 'before' | 'after' } => x !== null)

  const payload = {
    appId, previewSlug, proofs: uploaded,
    verification: {
      ...(summary && { summary }), ...(before && { baseRef: before.ref }), commitSha: after.commitSha,
      checks: {
        checkErrors: after.checks.checkErrors, verifyPassed: after.checks.verifyPassed, verifyFailed: after.checks.verifyFailed, overflows: after.checks.overflows,
        ...(after.checks.slowFramePct !== null && { slowFramePct: after.checks.slowFramePct }),
        ...(after.checks.consoleErrors !== null && { consoleErrors: after.checks.consoleErrors }),
        ...(after.checks.propertyTestsPassed !== null && { propertyTestsPassed: after.checks.propertyTestsPassed }),
      },
    },
  }
  const attachJson = parseJsonSafe(runCmd(['disposabl', 'previews', 'attach-proof', '--no-update', '--json', JSON.stringify(payload)], repoRoot, 30_000).stdout)
  const proofUrls = Array.isArray(attachJson?.proofUrls) ? (attachJson.proofUrls as Array<{ storageId?: string; url?: string }>) : []
  if (video?.storageId) { const u = proofUrls.find((x) => x.storageId === video.storageId)?.url; if (u) video.url = u }
  for (const img of allImages) { const u = proofUrls.find((x) => x.storageId === img.storageId)?.url; if (u) img.url = u }
}

const ghSupportsAttach = (cwd: string) => { const h = runCmd(['gh', 'pr', 'comment', '--help'], cwd, 10_000); return h.ok && h.stdout.includes('--attach') }
const resolvePrNumber = (cwd: string, explicit?: string) => explicit && /^\d+$/.test(explicit) ? +explicit : (typeof parseJsonSafe(runCmd(['gh', 'pr', 'view', '--json', 'number,url'], cwd, 15_000).stdout)?.number === 'number' ? Number(parseJsonSafe(runCmd(['gh', 'pr', 'view', '--json', 'number,url'], cwd, 15_000).stdout)?.number) : null)

function uploadAssetsToPrRelease(opts: { repoRoot: string; outDir: string; prNumber: number; commitSha: string; video: ProofVideo | null; images: ProofImage[] }): boolean {
  const { repoRoot, outDir, prNumber, commitSha, video, images } = opts, tag = 'pr-proof-assets'
  const repo = parseJsonSafe(runCmd(['gh', 'repo', 'view', '--json', 'nameWithOwner'], repoRoot, 15_000).stdout)?.nameWithOwner
  if (typeof repo !== 'string') return false
  if (!runCmd(['gh', 'release', 'view', tag], repoRoot, 15_000).ok && !runCmd(['gh', 'release', 'create', tag, '--prerelease', '--title', 'PR Verification Proof Assets', '--notes', 'Automated storage for PR verification videos and screenshots.'], repoRoot, 20_000).ok) return false

  const stageDir = join(tmpdir(), `disposabl-rel-assets-${Date.now()}`), prefix = `pr-${prNumber}-${commitSha}`, baseUrl = `https://github.com/${repo}/releases/download/${tag}`
  mkdirSync(stageDir, { recursive: true })
  const uploadPaths: string[] = [], applyUrls: Array<() => void> = []
  try {
    if (video && existsSync(video.file)) {
      const mp4Name = `${prefix}-proof.mp4`, mp4Copy = join(stageDir, mp4Name)
      writeFileSync(mp4Copy, readFileSync(video.file)); uploadPaths.push(mp4Copy); applyUrls.push(() => { video.url = `${baseUrl}/${mp4Name}` })
      const gifName = `${prefix}-proof.gif`, gifPath = join(stageDir, gifName), ffmpeg = Bun.which('ffmpeg')
      if (ffmpeg && runCmd([ffmpeg, '-y', '-i', video.file, '-vf', 'fps=8,scale=560:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3', '-loop', '0', gifPath], repoRoot, 120_000).ok && existsSync(gifPath) && statSync(gifPath).size > 0) {
        uploadPaths.push(gifPath); applyUrls.push(() => { video.gifUrl = `${baseUrl}/${gifName}` })
      }
    }
    for (const img of images) {
      if (!existsSync(img.file)) continue
      const name = `${prefix}-${img.stage}-${img.device.replace(/[^a-z0-9._-]+/gi, '-')}.png`, copy = join(stageDir, name)
      writeFileSync(copy, readFileSync(img.file)); uploadPaths.push(copy); applyUrls.push(() => { img.url = `${baseUrl}/${name}` })
    }
    if (!uploadPaths.length || !runCmd(['gh', 'release', 'upload', tag, '--clobber', ...uploadPaths], repoRoot, 120_000).ok) return false
    for (const fn of applyUrls) fn()
    return true
  } finally { rmSync(stageDir, { recursive: true, force: true }); rmSync(join(outDir, 'proof.gif'), { force: true }) }
}

function postOrUpdatePrComment(opts: { repoRoot: string; outDir: string; reportPath: string; after: StageResult; before: StageResult | null; video: ProofVideo | null; images: ProofImage[]; summary?: string; previewUrl?: string; explicitPr?: string }) {
  const { repoRoot, outDir, reportPath, after, before, video, images, summary, previewUrl, explicitPr } = opts
  const num = resolvePrNumber(repoRoot, explicitPr)
  if (!num) return console.warn('[verify-proof] No open PR found for current branch; skipping --post-pr.')
  let existingIds: number[] = []
  try { existingIds = (JSON.parse(runCmd(['gh', 'api', `repos/{owner}/{repo}/issues/${num}/comments`], repoRoot, 15_000).stdout) as Array<{ id?: number; body?: string }>).filter((c) => typeof c.id === 'number' && c.body?.includes(MARKER)).map((c) => c.id as number) } catch { /* ignore */ }

  const attachFiles = [...(video && existsSync(video.file) ? [video.file] : []), ...images.filter((i) => existsSync(i.file)).map((i) => i.file)]
  if (ghSupportsAttach(repoRoot) && attachFiles.length) {
    const postRes = runCmd(['gh', 'pr', 'comment', String(num), '--body-file', reportPath, ...attachFiles.flatMap((f) => ['--attach', f])], repoRoot, 120_000)
    if (postRes.ok) {
      console.log(`[verify-proof] Posted PR #${num} verification comment with ${attachFiles.length} inline attachment(s).`)
      for (const oldId of existingIds) runCmd(['gh', 'api', '-X', 'DELETE', `repos/{owner}/{repo}/issues/comments/${oldId}`], repoRoot, 15_000)
      return
    }
  }
  if (attachFiles.length && (!video?.url || images.some((i) => !i.url))) uploadAssetsToPrRelease({ repoRoot, outDir, prNumber: num, commitSha: after.commitSha, video, images })
  const fallbackMd = buildMarkdown({ outDir, after, before, video, summary, previewUrl, useLocalAttachPaths: false })
  const existingId = existingIds[existingIds.length - 1]
  if (existingId && runCmd(['gh', 'api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existingId}`, '-f', `body=${fallbackMd}`], repoRoot, 20_000).ok) {
    return console.log(`[verify-proof] Updated PR #${num} verification comment.`)
  }
  const r = runCmd(['gh', 'pr', 'comment', String(num), '--body', fallbackMd], repoRoot, 20_000)
  console[r.ok ? 'log' : 'warn'](`[verify-proof] ${r.ok ? `Posted PR #${num} verification comment.` : `Failed to post PR comment: ${r.stderr}`}`)
}

async function runBeforeWorktree(repoRoot: string, baseRef: string, stageOpts: Omit<Parameters<typeof runStage>[0], 'repoRoot' | 'stage' | 'ref' | 'previewUrl'>): Promise<StageResult | null> {
  if (!runCmd(['git', 'rev-parse', '--verify', baseRef], repoRoot, 10_000).ok) return null
  const wtDir = join(tmpdir(), `disposabl-verify-before-${Date.now()}`)
  if (!runCmd(['git', 'worktree', 'add', '--detach', wtDir, baseRef], repoRoot, 30_000).ok) return null
  try {
    for (const rel of ['node_modules', 'apps/app/node_modules', 'packages/disposabl-kit/node_modules', 'packages/backend/node_modules', 'packages/cli/node_modules']) {
      const src = join(repoRoot, rel), dst = join(wtDir, rel)
      if (existsSync(src) && !existsSync(dst)) { mkdirSync(resolve(dst, '..'), { recursive: true }); symlinkSync(src, dst, 'dir') }
    }
    return await runStage({ ...stageOpts, repoRoot: wtDir, stage: 'before', ref: baseRef })
  } finally {
    runCmd(['git', 'worktree', 'remove', '--force', wtDir], repoRoot, 20_000)
    rmSync(wtDir, { recursive: true, force: true })
  }
}

async function main() {
  const argv = process.argv.slice(2), repoRoot = resolve(process.cwd()), outDir = resolve(repoRoot, getFlag(argv, '--out') ?? '.verify')
  const baseRef = getFlag(argv, '--base'), slots = argv.includes('--all') ? 'all' : (getFlag(argv, '--slots') ?? DEFAULT_SLOTS)
  const viewport = parseViewport(getFlag(argv, '--viewport')), routesRaw = getFlag(argv, '--routes')
  const routes = routesRaw ? routesRaw.split(',').map((r) => r.trim()).filter(Boolean) : null
  const customVideoPath = getFlag(argv, '--video'), previewUrl = getFlag(argv, '--preview-url'), explicitPr = getFlag(argv, '--pr')
  const skipPeach = argv.includes('--no-peach'), skipVerify = argv.includes('--no-verify'), skipVideo = argv.includes('--no-video')
  const summary = getFlag(argv, '--summary'), attachTarget = getFlag(argv, '--attach-preview')

  mkdirSync(outDir, { recursive: true }); rmSync(join(outDir, 'before'), { recursive: true, force: true }); rmSync(join(outDir, 'after'), { recursive: true, force: true })
  const branchRes = runCmd(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], repoRoot, 10_000)
  const currentRef = branchRes.ok && branchRes.stdout.trim() !== 'HEAD' ? branchRes.stdout.trim() : (process.env.GITHUB_HEAD_REF || 'HEAD')
  const commonStage = { outDir, slots, viewport, routes, skipVerify, skipPeach, skipVideo: skipVideo || Boolean(customVideoPath) }

  let after: StageResult, before: StageResult | null = null
  if (baseRef && skipPeach) {
    ;[after, before] = await Promise.all([runStage({ ...commonStage, repoRoot, stage: 'after', ref: currentRef, previewUrl }), runBeforeWorktree(repoRoot, baseRef, commonStage)])
  } else {
    after = await runStage({ ...commonStage, repoRoot, stage: 'after', ref: currentRef, previewUrl })
    if (baseRef) before = await runBeforeWorktree(repoRoot, baseRef, commonStage)
  }

  const video = !skipVideo || customVideoPath ? await composeProofVideo({ repoRoot, outDir, after, before, viewport, customVideoPath }) : null
  for (const f of ['before-raw.mp4', 'after-raw.mp4', 'before-peach.mp4', 'after-peach.mp4']) rmSync(join(outDir, f), { force: true })
  if (attachTarget) await attachToPreview(attachTarget, after, before, video, summary, repoRoot)

  const reportPath = join(outDir, 'report.md')
  const md = buildMarkdown({ outDir, after, before, video, summary, previewUrl, useLocalAttachPaths: ghSupportsAttach(repoRoot) })
  writeFileSync(join(outDir, 'report.json'), JSON.stringify({ before, after, video, summary: summary ?? null, previewUrl: previewUrl ?? null }, null, 2))
  writeFileSync(reportPath, md)
  console.log(`\n${md}`)
  if (argv.includes('--post-pr')) postOrUpdatePrComment({ repoRoot, outDir, reportPath, after, before, video, images: [...(before?.images ?? []), ...after.images], summary, previewUrl, explicitPr })
  if (after.checks.checkErrors > 0 || after.checks.verifyFailed > 0 || (after.checks.propertyTestsFailed ?? 0) > 0) process.exitCode = 1
}

await main()
