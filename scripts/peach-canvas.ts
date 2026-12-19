#!/usr/bin/env bun
/**
 * Unified 10-Device 100% Local Peach Canvas (4 iOS + 4 Android + 2 Foldable iPhone Duos).
 * Zero connection to peachsim.com — runs all 10 simulators simultaneously inside ONE shared
 * headless Chromium browser against the local Peach runtime bridge (:7668).
 *
 * Scenarios handled:
 *   1. Blank simulators by default when no app is running yet (boots clean OS Home Screen, 0 errors).
 *   2. Instant live app loading onto all 10 devices or specific subsets (`load <port>`).
 *   3. Multi-app sharing: run different apps side-by-side on different slots, switch all 10 at once,
 *      eject back to blank (`clear`), or run a second canvas on `--port 7671`.
 *   4. Interactive local Figma-like Canvas UI (`http://127.0.0.1:7670`) + full CLI & HTTP API
 *      for coding agents (`status`, `load`, `clear`, `posture`, `capture`, `describe`, `errors`, `stop`).
 *
 * Usage:
 *   bun scripts/peach-canvas.ts [serve] [--port 7670] [--app-port <port>] [--resolution low|medium|high] [--no-open]
 *   bun scripts/peach-canvas.ts status [--port 7670] [--json]
 *   bun scripts/peach-canvas.ts load <port|url> [--slots all|ios|android|duo|id1,id2] [--app-name <name>] [--port 7670]
 *   bun scripts/peach-canvas.ts clear [--slots all|ios|android|duo|id1,id2] [--port 7670]
 *   bun scripts/peach-canvas.ts posture <slotId> <closed|book|open|laptop|tent> [--port 7670]
 *   bun scripts/peach-canvas.ts capture [--dir /tmp/peach-canvas-shots] [--slots ...] [--port 7670]
 *   bun scripts/peach-canvas.ts describe <slotId> [--port 7670]
 *   bun scripts/peach-canvas.ts errors [--slots ...] [--port 7670]
 *   bun scripts/peach-canvas.ts stop [--port 7670]
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { ServerWebSocket } from 'bun'

type Posture = 'closed' | 'book' | 'open' | 'laptop' | 'tent'
type Platform = 'ios' | 'android' | 'duo'

type DeviceSlot = {
  id: string
  name: string
  platform: Platform
  device: string
  spec: string
  ptW: number
  ptH: number
  posture?: Posture
  foldable?: boolean
}

const SLOTS: DeviceSlot[] = [
  // --- 4 iOS Simulators ---
  { id: 'ios-17-pro', name: 'iPhone 17 Pro', platform: 'ios', device: 'iphone-17-pro', spec: '402×874', ptW: 402, ptH: 874 },
  { id: 'ios-16', name: 'iPhone 16', platform: 'ios', device: 'iphone-16', spec: '393×852', ptW: 393, ptH: 852 },
  { id: 'ios-se', name: 'iPhone SE', platform: 'ios', device: 'iphone-se', spec: '375×667', ptW: 375, ptH: 667 },
  { id: 'ios-ipad-11', name: 'iPad Pro 11"', platform: 'ios', device: 'ipad-pro-11', spec: '834×1210', ptW: 834, ptH: 1210 },

  // --- 4 Android Emulators ---
  { id: 'and-pixel-10', name: 'Pixel 10', platform: 'android', device: 'pixel-10', spec: '360×808', ptW: 360, ptH: 808 },
  { id: 'and-pixel-8-3btn', name: 'Pixel 8 (3-Btn)', platform: 'android', device: 'pixel-8-three-button', spec: '411×914', ptW: 411, ptH: 914 },
  { id: 'and-s24', name: 'Galaxy S24', platform: 'android', device: 'galaxy-s24', spec: '360×780', ptW: 360, ptH: 780 },
  { id: 'and-s24-ultra', name: 'Galaxy S24 Ultra', platform: 'android', device: 'galaxy-s24-ultra', spec: '384×832', ptW: 384, ptH: 832 },

  // --- 2 Foldable iPhone Duos ---
  { id: 'ios-duo-closed', name: 'iPhone Duo (Closed)', platform: 'duo', device: 'iphone-duo', spec: '466×678 · closed', ptW: 466, ptH: 678, posture: 'closed', foldable: true },
  { id: 'ios-duo-book', name: 'iPhone Duo (Book)', platform: 'duo', device: 'iphone-duo', spec: '951×669 · book', ptW: 951, ptH: 669, posture: 'book', foldable: true },
]

const HOME = os.homedir()
const PEACH_HOME = process.env.PEACH_HOME || path.join(HOME, '.peach')
const PEACH_BIN = existsSync(path.join(HOME, '.local/bin/peach'))
  ? path.join(HOME, '.local/bin/peach')
  : existsSync('/usr/local/bin/peach')
    ? '/usr/local/bin/peach'
    : 'peach'

const ENV_WITH_PATH = {
  ...process.env,
  PATH: `${path.join(HOME, '.bun/bin')}:${path.join(HOME, '.local/bin')}:/usr/local/bin:${process.env.PATH ?? ''}`,
}

function getFlag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name)
  return idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--') ? argv[idx + 1] : undefined
}

async function runPeach(args: string[], timeoutMs = 25000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const proc = Bun.spawn([PEACH_BIN, ...args], {
    env: ENV_WITH_PATH,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const timer = setTimeout(() => proc.kill('SIGTERM'), timeoutMs)
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { ok: exitCode === 0, stdout, stderr }
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// Client CLI subcommands (talk to running local Canvas HTTP API on :7670)
// ---------------------------------------------------------------------------
const SUBCOMMANDS = new Set(['status', 'load', 'clear', 'posture', 'capture', 'record', 'describe', 'do', 'errors', 'stop', 'help'])
const rawArgv = process.argv.slice(2)
const firstArg = rawArgv[0]

if (firstArg === '-h' || firstArg === '--help' || firstArg === 'help') {
  console.log(`Disposabl 10-Device Local Peach Canvas (4 iOS + 4 Android + 2 Foldable iPhone Duos)

Usage:
  peach-canvas [serve] [--port 7670] [--app-port <port>] [--resolution low|medium|high] [--max-active <n>] [--no-open]
  peach-canvas status [--port 7670] [--json]
  peach-canvas load <port|url> [--slots all|ios|android|duo|id1,id2] [--app-name <name>] [--port 7670]
  peach-canvas clear [--slots all|ios|android|duo|id1,id2] [--port 7670]
  peach-canvas posture <slotId> <closed|book|open|laptop|tent> [--port 7670]
  peach-canvas capture [--dir /tmp/peach-canvas-shots] [--slots ...] [--fresh] [--port 7670]
  peach-canvas record <slotId> [--output /tmp/peach-canvas.mp4] [--duration 5] [--port 7670]
  peach-canvas describe <slotId> [--port 7670]
  peach-canvas do <slotId> <peach-do-args...> [--port 7670]
  peach-canvas errors [--slots ...] [--port 7670]
  peach-canvas stop [--port 7670]

Slot IDs:
  iOS:     ios-17-pro, ios-16, ios-se, ios-ipad-11
  Android: and-pixel-10, and-pixel-8-3btn, and-s24, and-s24-ultra
  Duo:     ios-duo-closed, ios-duo-book`)
  process.exit(0)
}

if (firstArg && SUBCOMMANDS.has(firstArg)) {
  const canvasPort = Number(getFlag(rawArgv, '--port') ?? 7670)
  const base = `http://127.0.0.1:${canvasPort}`

  async function apiJson(route: string, init?: RequestInit) {
    const res = await fetch(`${base}${route}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error((body as { error?: string }).error || `HTTP ${res.status}`)
    }
    return body
  }

  try {
    if (firstArg === 'status') {
      const data = (await apiJson('/health')) as {
        ok: boolean
        bridgePort: number
        items: Array<{ id: string; name: string; platform: string; device: string; simId: string | null; status: string; appLabel: string | null; posture: string | null }>
      }
      if (rawArgv.includes('--json')) {
        console.log(JSON.stringify(data, null, 2))
      } else {
        console.log(`Local Peach Canvas (:${canvasPort}, bridge :${data.bridgePort})`)
        for (const it of data.items) {
          const app = it.appLabel ?? 'Blank Home'
          const pos = it.posture ? ` [${it.posture}]` : ''
          console.log(`  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${app.padEnd(16)} ${it.simId ?? '-'}${pos}`)
        }
      }
    } else if (firstArg === 'load') {
      const target = rawArgv[1]
      if (!target || target.startsWith('--')) {
        console.error('Usage: peach-canvas load <port|url> [--slots all|ios|android|duo|id1,id2] [--app-name <name>]')
        process.exit(2)
      }
      const slots = getFlag(rawArgv, '--slots') ?? 'all'
      const appName = getFlag(rawArgv, '--app-name')
      const res = await apiJson('/api/load', {
        method: 'POST',
        body: JSON.stringify({ target, slots, appName }),
      })
      console.log(JSON.stringify(res, null, 2))
    } else if (firstArg === 'clear') {
      const slots = getFlag(rawArgv, '--slots') ?? 'all'
      const res = await apiJson('/api/clear', {
        method: 'POST',
        body: JSON.stringify({ slots }),
      })
      console.log(JSON.stringify(res, null, 2))
    } else if (firstArg === 'posture') {
      const slotId = rawArgv[1]
      const posture = rawArgv[2]
      if (!slotId || !posture) {
        console.error('Usage: peach-canvas posture <slotId> <closed|book|open|laptop|tent>')
        process.exit(2)
      }
      const res = await apiJson('/api/posture', {
        method: 'POST',
        body: JSON.stringify({ id: slotId, posture }),
      })
      console.log(JSON.stringify(res, null, 2))
    } else if (firstArg === 'capture') {
      const dir = getFlag(rawArgv, '--dir') ?? '/tmp/peach-canvas-shots'
      const slots = getFlag(rawArgv, '--slots') ?? 'all'
      const fresh = rawArgv.includes('--fresh')
      const res = (await apiJson('/api/capture', {
        method: 'POST',
        body: JSON.stringify({ dir, slots, fresh }),
      })) as { files: Array<{ id: string; name: string; path: string; bytes: number }> }
      for (const f of res.files) {
        console.log(`${f.id}\t${f.path}\t(${Math.round(f.bytes / 1024)} KB)`)
      }
    } else if (firstArg === 'record') {
      const slotId = rawArgv[1] && !rawArgv[1].startsWith('--') ? rawArgv[1] : 'ios-17-pro'
      const output = getFlag(rawArgv, '--output') ?? '/tmp/peach-canvas.mp4'
      const duration = Math.max(2, Math.min(30, Number(getFlag(rawArgv, '--duration') ?? 5) || 5))
      const res = (await apiJson('/api/record', {
        method: 'POST',
        body: JSON.stringify({ id: slotId, output, duration }),
      })) as { ok: boolean; id: string; path: string; bytes: number }
      console.log(`${res.id}\t${res.path}\t(${Math.round(res.bytes / 1024)} KB)`)
    } else if (firstArg === 'describe') {
      const slotId = rawArgv[1]
      if (!slotId) {
        console.error('Usage: peach-canvas describe <slotId>')
        process.exit(2)
      }
      const res = (await apiJson(`/api/describe?id=${encodeURIComponent(slotId)}`)) as { output: string }
      console.log(res.output)
    } else if (firstArg === 'do') {
      const slotId = rawArgv[1]
      const actionArgs: string[] = []
      for (let i = 2; i < rawArgv.length; i++) {
        if (rawArgv[i] === '--port' && rawArgv[i + 1]) {
          i++
          continue
        }
        actionArgs.push(rawArgv[i])
      }
      if (!slotId || actionArgs.length === 0) {
        console.error('Usage: peach-canvas do <slotId> <tap|tap-text|swipe|type|key> [args...]')
        process.exit(2)
      }
      const res = (await apiJson('/api/do', {
        method: 'POST',
        body: JSON.stringify({ id: slotId, args: actionArgs }),
      })) as { output: string }
      if (res.output.trim()) console.log(res.output.trim())
    } else if (firstArg === 'errors') {
      const slots = getFlag(rawArgv, '--slots') ?? 'all'
      const res = (await apiJson(`/api/errors?slots=${encodeURIComponent(slots)}`)) as {
        results: Array<{ id: string; errors: string }>
      }
      for (const r of res.results) {
        console.log(`=== ${r.id} ===\n${r.errors.trim()}`)
      }
    } else if (firstArg === 'stop') {
      await apiJson('/api/stop', { method: 'POST' }).catch(() => {})
      console.log(`Stopped Local Peach Canvas on :${canvasPort}.`)
    }
    process.exit(0)
  } catch (err) {
    console.error(`peach-canvas ${firstArg} failed: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

// ---------------------------------------------------------------------------
// Server mode (`serve` or default)
// ---------------------------------------------------------------------------
function parseServeArgs(argv: string[]) {
  const args = argv[0] === 'serve' ? argv.slice(1) : argv
  let appTarget: string | null = null
  let appName: string | null = null
  let canvasPort = 7670
  let canvasHost = process.platform === 'linux' ? '0.0.0.0' : '127.0.0.1'
  let bridgePort = 7668
  let resolution: 'low' | 'medium' | 'high' = process.platform === 'linux' ? 'low' : 'medium'
  let shouldOpen = process.platform === 'darwin'
  // Auto-size live Chromium context pool: all 10 live on >=14 GiB RAM (MacBook),
  // 4 live + instant LRU standby wake/park on 8 GiB Boat VMs (~3.5 GiB peak, >4 GiB free RAM).
  let maxActive = os.totalmem() >= 14 * 1024 ** 3 ? SLOTS.length : 4

  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--port' && args[i + 1]) canvasPort = Number(args[++i])
    else if (a === '--host' && args[i + 1]) canvasHost = args[++i]
    else if (a === '--app-port' && args[i + 1]) appTarget = args[++i]
    else if (a === '--app-name' && args[i + 1]) appName = args[++i]
    else if (a === '--bridge-port' && args[i + 1]) bridgePort = Number(args[++i])
    else if (a === '--resolution' && args[i + 1]) resolution = args[++i] as 'low' | 'medium' | 'high'
    else if (a === '--max-active' && args[i + 1]) maxActive = Math.max(1, Math.min(SLOTS.length, Number(args[++i])))
    else if (a === '--no-open') shouldOpen = false
    else if (a === '--open') shouldOpen = true
    else if (a === '--project-root' && args[i + 1]) i++
    else if (/^\d+$/.test(a)) appTarget = a
  }

  return { appTarget, appName, canvasPort, canvasHost, bridgePort, resolution, shouldOpen, maxActive }
}

const opts = parseServeArgs(rawArgv)

function findPlaywrightCore(): string {
  const base = path.join(PEACH_HOME, 'playwright-core')
  if (!existsSync(base)) {
    throw new Error(`Playwright not found at ${base}. Run one 'peach open --driver playwright' to install it.`)
  }
  const versions = readdirSync(base)
    .filter((d) => existsSync(path.join(base, d, 'node_modules/playwright-core')))
    .sort()
  if (!versions.length) throw new Error(`No playwright-core version found under ${base}.`)
  return path.join(base, versions[versions.length - 1], 'node_modules/playwright-core')
}

function readBridgeMetadata(preferredPort: number): { bridgePort: number; activeRuntime: string; spki?: string; fetchProxyPort?: number } {
  // Check user's PEACH_HOME and system shared bridge metadata (/run/peachd/bridge.json)
  const candidates = [
    path.join(PEACH_HOME, 'daemon.json'),
    '/run/peachd/daemon.json',
    '/var/lib/peachd/.peach/daemon.json',
  ]
  let daemon: { bridgePort?: number; activeRuntime?: string } | null = null
  let daemonDir = PEACH_HOME
  for (const file of candidates) {
    if (existsSync(file)) {
      try {
        daemon = JSON.parse(readFileSync(file, 'utf8'))
        daemonDir = path.dirname(file)
        break
      } catch {
        // continue
      }
    }
  }

  const bridgePort = daemon?.bridgePort ?? preferredPort
  let activeRuntime = daemon?.activeRuntime ?? ''
  if (!activeRuntime) {
    const rtDir = path.join(PEACH_HOME, 'runtimes')
    if (existsSync(rtDir)) {
      const dirs = readdirSync(rtDir).filter((d) => !d.startsWith('.')).sort()
      activeRuntime = dirs[dirs.length - 1] ?? ''
    }
  }
  if (!activeRuntime) {
    throw new Error(`No installed Peach runtime found under ${PEACH_HOME}/runtimes.`)
  }

  let spki: string | undefined
  let fetchProxyPort: number | undefined
  for (const ftFile of [
    path.join(daemonDir, 'fetch-transport', `${bridgePort}.json`),
    path.join(PEACH_HOME, 'fetch-transport', `${bridgePort}.json`),
    `/run/peachd/fetch-transport-${bridgePort}.json`,
  ]) {
    if (existsSync(ftFile)) {
      try {
        const ft = JSON.parse(readFileSync(ftFile, 'utf8')) as { spki?: string; port?: number }
        spki = ft.spki
        fetchProxyPort = ft.port
        break
      } catch {
        // continue
      }
    }
  }

  return { bridgePort, activeRuntime, spki, fetchProxyPort }
}

async function isDevServerListening(target: string | null): Promise<boolean> {
  if (!target) return false
  const probeUrl = /^\d+$/.test(target) ? `http://127.0.0.1:${target}/` : target
  try {
    const res = await fetch(probeUrl, { signal: AbortSignal.timeout(1500) })
    return res.status < 500
  } catch {
    return false
  }
}

function buildTargetUrl(
  meta: { bridgePort: number; activeRuntime: string; fetchProxyPort?: number },
  slot: DeviceSlot,
  posture: Posture | undefined,
  appTarget: string | null,
): string {
  const verHex = Buffer.from(meta.activeRuntime).toString('hex')
  const baseOrigin = `http://${verHex}.runtime.localhost:${meta.bridgePort}`
  const qs = new URLSearchParams({
    device: slot.device,
    renderResolution: opts.resolution,
    orientation: posture === 'open' ? 'landscape' : 'portrait',
    landscapeSide: 'left',
  })
  if (posture) {
    qs.set('posture', posture)
    qs.set('rest', posture)
  }
  if (meta.fetchProxyPort) {
    qs.set('fetchProxyOrigin', `https://127.0.0.1:${meta.fetchProxyPort}`)
  }

  if (!appTarget) {
    // Blank simulator — boots clean OS Home Screen with zero errors
    return `${baseOrigin}/?${qs.toString()}`
  }

  if (/^\d+$/.test(appTarget)) {
    qs.set('bundle', `http://127.0.0.1:${appTarget}/native.bundle?host=peach&hot=false`)
    return `${baseOrigin}/rn/${appTarget}?${qs.toString()}`
  }

  const u = new URL(appTarget)
  const bundle = u.pathname && u.pathname !== '/' ? appTarget : `${appTarget.replace(/\/+$/, '')}/native.bundle?host=peach&hot=false`
  qs.set('bundle', bundle)
  return `${baseOrigin}${u.port ? `/rn/${u.port}` : '/rn'}?${qs.toString()}`
}

type PlaywrightBrowser = {
  newContext: (opts: Record<string, unknown>) => Promise<PlaywrightContext>
  close: () => Promise<void>
}
type PlaywrightContext = {
  newPage: () => Promise<PlaywrightPage>
  close: () => Promise<void>
}
type PlaywrightPage = {
  goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>
  title: () => Promise<string>
  bringToFront: () => Promise<void>
  screenshot: (opts?: Record<string, unknown>) => Promise<Buffer>
  close: () => Promise<void>
}

type SlotState = {
  slot: DeviceSlot
  context?: PlaywrightContext
  page?: PlaywrightPage
  simId: string | null
  status: 'idle' | 'booting' | 'ready' | 'standby' | 'error'
  appTarget: string | null
  appLabel: string | null
  posture?: Posture
  ptW: number
  ptH: number
  error?: string
  lastErrors: string
  lastUsedAt: number
  touched: boolean
  frameBase64?: string
  busy: Promise<void>
}

const PRIMARY_HOT_IDS = new Set(['ios-17-pro', 'and-pixel-10', 'ios-duo-closed', 'ios-duo-book'])

const slotStates = new Map<string, SlotState>()
for (const slot of SLOTS) {
  slotStates.set(slot.id, {
    slot,
    simId: null,
    status: 'idle',
    appTarget: null,
    appLabel: null,
    posture: slot.posture,
    ptW: slot.ptW,
    ptH: slot.ptH,
    lastErrors: 'no errors captured',
    lastUsedAt: 0,
    touched: false,
    busy: Promise.resolve(),
  })
}

function enqueueSlot<T>(id: string, fn: (st: SlotState) => Promise<T>): Promise<T> {
  const st = slotStates.get(id)!
  const next = st.busy.then(() => fn(st), () => fn(st))
  st.busy = next.then(() => undefined, () => undefined)
  return next
}

function resolveSlotSelection(selector: string | string[] | undefined): SlotState[] {
  if (!selector || selector === 'all') return [...slotStates.values()]
  const parts = Array.isArray(selector) ? selector : selector.split(',').map((s) => s.trim()).filter(Boolean)
  const chosen: SlotState[] = []
  const seen = new Set<string>()
  for (const token of parts) {
    if (token === 'all') {
      for (const st of slotStates.values()) if (!seen.has(st.slot.id)) { seen.add(st.slot.id); chosen.push(st) }
    } else if (token === 'ios' || token === 'android' || token === 'duo') {
      for (const st of slotStates.values()) {
        if (st.slot.platform === token && !seen.has(st.slot.id)) { seen.add(st.slot.id); chosen.push(st) }
      }
    } else if (slotStates.has(token) && !seen.has(token)) {
      seen.add(token)
      chosen.push(slotStates.get(token)!)
    }
  }
  return chosen
}

type WsData = { kind: 'ui' } | { kind: 'tunnel'; port: number }
type TunnelPending = {
  resolve: (res: Response) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}
type TunnelEntry = {
  port: number
  ws: ServerWebSocket<WsData>
  proxy: ReturnType<typeof Bun.serve>
  pending: Map<string, TunnelPending>
}

const clients = new Set<ServerWebSocket<WsData>>()
const tunnels = new Map<number, TunnelEntry>()

const HOP_HEADERS = new Set(['host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailers', 'transfer-encoding', 'upgrade', 'content-length', 'content-encoding', 'accept-encoding'])

function stopTunnel(port: number, expectedWs?: ServerWebSocket<WsData>, closeReason?: string): boolean {
  const entry = tunnels.get(port)
  if (!entry) return false
  if (expectedWs && entry.ws !== expectedWs) return false
  tunnels.delete(port)
  try {
    entry.proxy.stop(true)
  } catch {
    // ignore
  }
  for (const p of entry.pending.values()) {
    clearTimeout(p.timer)
    p.reject(new Error('Reverse tunnel disconnected'))
  }
  entry.pending.clear()
  if (closeReason) {
    try {
      entry.ws.send(JSON.stringify({ type: 'stopped', port, reason: closeReason }))
    } catch {
      // ignore
    }
    try {
      entry.ws.close(1000, closeReason.slice(0, 120))
    } catch {
      // ignore
    }
  }
  return true
}

function matchesTargetPort(target: string | null, port: number): boolean {
  if (!target) return false
  if (target === String(port)) return true
  try {
    const u = new URL(target)
    return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && Number(u.port) === port
  } catch {
    return false
  }
}

function startTunnel(port: number, ws: ServerWebSocket<WsData>) {
  stopTunnel(port, undefined, `Replaced by a newer tunnel on port ${port}`)
  const pending = new Map<string, TunnelPending>()
  const proxy = Bun.serve({
    port,
    hostname: '127.0.0.1',
    idleTimeout: 60,
    async fetch(req) {
      const entry = tunnels.get(port)
      if (!entry || entry.ws !== ws) {
        return new Response('Reverse tunnel not connected', { status: 502 })
      }
      const reqUrl = new URL(req.url)
      const id = crypto.randomUUID()
      const headers: Record<string, string> = {}
      req.headers.forEach((v, k) => {
        if (!HOP_HEADERS.has(k.toLowerCase())) headers[k] = v
      })
      const bodyBase64 =
        req.method !== 'GET' && req.method !== 'HEAD'
          ? Buffer.from(await req.arrayBuffer()).toString('base64')
          : ''
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          resolve(new Response('Reverse tunnel request timed out', { status: 504 }))
        }, 45000)
        pending.set(id, { resolve, reject, timer })
        try {
          ws.send(
            JSON.stringify({
              type: 'req',
              id,
              method: req.method,
              path: reqUrl.pathname + reqUrl.search,
              headers,
              bodyBase64,
            }),
          )
        } catch {
          clearTimeout(timer)
          pending.delete(id)
          resolve(new Response('Reverse tunnel send failed', { status: 502 }))
        }
      })
    },
  })
  tunnels.set(port, { port, ws, proxy, pending })
  ws.send(JSON.stringify({ type: 'ready', port }))
}
let focusedSlotId: string | null = null
let sharedBrowser: PlaywrightBrowser | null = null
let bridgeMeta: { bridgePort: number; activeRuntime: string; spki?: string; fetchProxyPort?: number } | null = null

function broadcast(msg: unknown) {
  const payload = JSON.stringify(msg)
  for (const ws of clients) {
    try {
      ws.send(payload)
    } catch {
      clients.delete(ws)
    }
  }
}

function serializeSlot(st: SlotState, includeFrame = false) {
  return {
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
  }
}

function pushSlotUpdate(st: SlotState, includeFrame = false) {
  broadcast({ type: 'slot', ...serializeSlot(st, includeFrame) })
}

async function waitForTabSimId(page: PlaywrightPage, timeoutMs = 15000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const title = await page.title()
      const m = title.match(/\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i)
      if (m) return m[1]
    } catch {
      // ignore during navigation
    }
    await Bun.sleep(200)
  }
  return null
}

async function captureSlotFrame(st: SlotState, preferInProcess = false): Promise<Buffer | null> {
  if (!bridgeMeta) return null
  if (preferInProcess && st.page) {
    try {
      const bytes = await st.page.screenshot({ type: 'png' })
      if (bytes.byteLength > 1000) {
        st.frameBase64 = bytes.toString('base64')
        st.status = 'ready'
        st.error = undefined
        pushSlotUpdate(st, true)
        return bytes
      }
    } catch {
      // fall through to bridge screenshot
    }
  }
  if (st.simId) {
    const outPath = `/tmp/peach-canvas-${opts.canvasPort}-${st.slot.id}.png`
    const res = await runPeach(['--sim', st.simId, '--port', String(bridgeMeta.bridgePort), 'screenshot', outPath], 12000)
    if (res.ok && existsSync(outPath)) {
      const bytes = Buffer.from(await Bun.file(outPath).arrayBuffer())
      if (bytes.byteLength > 1000) {
        st.frameBase64 = bytes.toString('base64')
        st.status = 'ready'
        st.error = undefined
        pushSlotUpdate(st, true)
        return bytes
      }
    }
  }
  // Fallback to Playwright page screenshot (also guarantees crisp Home Screen capture for blank sims)
  if (st.page) {
    try {
      const bytes = await st.page.screenshot({ type: 'png' })
      if (bytes.byteLength > 1000) {
        st.frameBase64 = bytes.toString('base64')
        st.status = 'ready'
        st.error = undefined
        pushSlotUpdate(st, true)
        return bytes
      }
    } catch {
      // ignore
    }
  }
  return null
}

async function ensureSharedBrowser(): Promise<void> {
  if (sharedBrowser && bridgeMeta) return

  // Wait up to 20s for Peach bridge (:7668) to be up (e.g. during cold sandbox boot)
  for (let i = 0; i < 40; i++) {
    try {
      const meta = readBridgeMetadata(opts.bridgePort)
      const res = await fetch(`http://127.0.0.1:${meta.bridgePort}/`, { signal: AbortSignal.timeout(1000) }).catch(() => null)
      if (res) {
        bridgeMeta = meta
        break
      }
    } catch {
      // keep waiting
    }
    await Bun.sleep(500)
  }
  if (!bridgeMeta) {
    bridgeMeta = readBridgeMetadata(opts.bridgePort)
  }

  const pwPath = findPlaywrightCore()
  const require = createRequire(import.meta.url)
  const { chromium } = require(pwPath) as { chromium: { launch: (o: Record<string, unknown>) => Promise<PlaywrightBrowser> } }

  const isLinux = process.platform === 'linux'
  const launchArgs = [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--auto-accept-this-tab-capture',
    '--js-flags=--no-concurrent-marking',
  ]
  if (isLinux) {
    launchArgs.push('--enable-unsafe-swiftshader', '--disable-gpu', '--disable-lcd-text', '--font-render-hinting=none')
  } else {
    launchArgs.push('--use-angle=metal', '--enable-gpu', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu')
  }
  if (bridgeMeta.spki) {
    launchArgs.push(`--ignore-certificate-errors-spki-list=${bridgeMeta.spki}`)
  }

  sharedBrowser = await chromium.launch({ headless: true, args: launchArgs })
}

async function parkSlot(st: SlotState): Promise<void> {
  if (!st.context) return
  await st.context.close().catch(() => {})
  st.context = undefined
  st.page = undefined
  st.simId = null
  if (st.status === 'ready') {
    st.status = 'standby'
    pushSlotUpdate(st, false)
  }
}

async function evictIfNeeded(excludeId: string): Promise<void> {
  if (opts.maxActive >= SLOTS.length) return
  const active = [...slotStates.values()]
    .filter((s) => s.context && s.slot.id !== excludeId)
    .sort((a, b) => {
      // Always prefer evicting blank Home Screen slots before slots running an app
      const aHasApp = a.appTarget ? 1 : 0
      const bHasApp = b.appTarget ? 1 : 0
      if (aHasApp !== bHasApp) return aHasApp - bHasApp
      return a.lastUsedAt - b.lastUsedAt
    })
  while (active.length >= opts.maxActive) {
    const victim = active.shift()
    if (!victim) break
    await parkSlot(victim)
  }
}

async function navigateSlot(st: SlotState, appTarget: string | null, appName?: string | null): Promise<void> {
  await ensureSharedBrowser()
  if (!sharedBrowser || !bridgeMeta) return

  st.status = 'booting'
  st.error = undefined
  st.appTarget = appTarget
  st.appLabel = appTarget ? (appName || (/^\d+$/.test(appTarget) ? `:${appTarget}` : appTarget)) : null
  pushSlotUpdate(st, false)

  try {
    // Isolate each simulator in its own BrowserContext inside the single shared Chromium browser.
    // This gives every device its own 4 GB virtual V8/Wasm cage (preventing Swift/CanvasKit Wasm OOM)
    // and cleanly frees previous app Wasm/RAM when switching apps or ejecting back to blank.
    if (st.context) {
      await st.context.close().catch(() => {})
      st.context = undefined
      st.page = undefined
      st.simId = null
    }
    await evictIfNeeded(st.slot.id)
    st.context = await sharedBrowser.newContext({
      viewport: { width: 460, height: 920 },
      ignoreHTTPSErrors: true,
      deviceScaleFactor: opts.resolution === 'low' ? 1 : 2,
    })
    st.page = await st.context.newPage()
    st.lastUsedAt = Date.now()
    await st.page.bringToFront()
    const url = buildTargetUrl(bridgeMeta, st.slot, st.posture, appTarget)
    await st.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })

    const simId = await waitForTabSimId(st.page, 18000)
    st.simId = simId

    if (simId && appTarget) {
      await Bun.sleep(600)
      for (let attempt = 0; attempt < 2; attempt++) {
        const w = await runPeach(['--sim', simId, '--port', String(bridgeMeta.bridgePort), 'wait', 'ready', '--max-ms', '20000'], 25000)
        if (w.ok) break
        const nextId = await waitForTabSimId(st.page, 3000)
        if (nextId && nextId !== st.simId) st.simId = nextId
        await Bun.sleep(800)
      }
    } else {
      // Blank OS Home Screen settles cleanly in ~1.8s
      await Bun.sleep(1800)
    }

    await captureSlotFrame(st)
    if (st.simId) {
      const errRes = await runPeach(['--sim', st.simId, '--port', String(bridgeMeta.bridgePort), 'get', 'errors', '5'], 8000)
      st.lastErrors = (errRes.stdout || errRes.stderr).trim() || 'no errors captured'
    }
    st.lastUsedAt = Date.now()
  } catch (err) {
    st.status = 'error'
    st.error = err instanceof Error ? err.message.slice(0, 140) : String(err)
    pushSlotUpdate(st, false)
  }
}

async function ensureSlotActive(st: SlotState): Promise<boolean> {
  if (st.context && st.simId && st.status === 'ready') {
    st.lastUsedAt = Date.now()
    return true
  }
  await navigateSlot(st, st.appTarget, st.appLabel)
  return Boolean(st.simId)
}

function orderForPool(slots: SlotState[]): SlotState[] {
  // Boot/load secondary slots first and primary 4 slots last so on 8 GiB pooled VMs
  // the 4 primary slots (iPhone 17 Pro, Pixel 10, Duo Closed, Duo Book) remain live & hot.
  if (opts.maxActive >= SLOTS.length) return slots
  return [
    ...slots.filter((s) => !PRIMARY_HOT_IDS.has(s.slot.id)),
    ...slots.filter((s) => PRIMARY_HOT_IDS.has(s.slot.id)),
  ]
}

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let idx = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++]
      await worker(current)
    }
  })
  await Promise.all(runners)
}

async function bootAllSlots() {
  const appUp = await isDevServerListening(opts.appTarget)
  const initialTarget = appUp ? opts.appTarget : null
  if (opts.appTarget && !appUp) {
    console.log(`  App port ${opts.appTarget} is not listening yet — booting 10 blank simulators (run 'peach-canvas load ${opts.appTarget}' once ready).`)
  }
  await ensureSharedBrowser()
  const ordered = orderForPool([...slotStates.values()])
  const concurrency = Math.max(2, Math.min(opts.maxActive, 4))
  await runWithConcurrency(ordered, concurrency, (st) =>
    enqueueSlot(st.slot.id, async (s) => {
      if (s.touched) return
      await navigateSlot(s, initialTarget, opts.appName)
    }),
  )
  console.log(`  All ${SLOTS.length} simulators ready in 1 shared Chromium browser (maxActive=${opts.maxActive}, ${initialTarget ? `loaded ${initialTarget}` : 'blank OS Home Screen'}).`)
}

// Live refresh for focused device when someone has the Canvas open in a browser (in-process Playwright screenshot — 0 CLI spawns)
setInterval(() => {
  if (clients.size === 0 || !focusedSlotId || !slotStates.has(focusedSlotId)) return
  const st = slotStates.get(focusedSlotId)!
  if (st.status !== 'ready') return
  void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s, true))
}, 600)

// Gentle periodic refresh for all ready devices while a browser viewer is connected (in-process Playwright screenshot — 0 CLI spawns)
setInterval(() => {
  if (clients.size === 0) return
  for (const st of slotStates.values()) {
    if (st.slot.id === focusedSlotId || st.status !== 'ready') continue
    void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s, true))
  }
}, 4000)

let shuttingDown = false
async function handleShutdown() {
  if (shuttingDown) return
  shuttingDown = true
  console.log('\nStopping Local Peach Canvas and shared Chromium browser...')
  if (sharedBrowser) {
    await sharedBrowser.close().catch(() => {})
    sharedBrowser = null
  }
  for (const port of [...tunnels.keys()]) stopTunnel(port, undefined, 'Peach Canvas stopped')
  process.exit(0)
}
process.on('SIGINT', handleShutdown)
process.on('SIGTERM', handleShutdown)

// ---------------------------------------------------------------------------
// 100% Local Figma-like 10-Device Canvas UI
// ---------------------------------------------------------------------------
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Disposabl · Local 10-Device Canvas</title>
  <style>
    :root {
      --bg: #141418;
      --dot: rgba(255, 255, 255, 0.085);
      --panel: rgba(24, 24, 30, 0.94);
      --panel-border: rgba(255, 255, 255, 0.11);
      --section-bg: rgba(255, 255, 255, 0.025);
      --section-border: rgba(255, 255, 255, 0.09);
      --text: #f4f4f7;
      --muted: #9898a8;
      --accent: #0d99ff;
      --accent-soft: rgba(13, 153, 255, 0.18);
      --ios: #38bdf8;
      --android: #4ade80;
      --duo: #c084fc;
      --bezel: #0a0a0d;
      --bezel-ring: rgba(255, 255, 255, 0.16);
      --shadow: 0 26px 64px rgba(0, 0, 0, 0.55);
    }
    body.light {
      --bg: #eaebef;
      --dot: rgba(0, 0, 0, 0.11);
      --panel: rgba(255, 255, 255, 0.94);
      --panel-border: rgba(0, 0, 0, 0.1);
      --section-bg: rgba(255, 255, 255, 0.45);
      --section-border: rgba(0, 0, 0, 0.09);
      --text: #16161a;
      --muted: #606070;
      --bezel: #18181f;
      --bezel-ring: rgba(0, 0, 0, 0.2);
      --shadow: 0 20px 50px rgba(15, 23, 42, 0.18);
    }
    * { box-sizing: border-box; user-select: none; }
    html, body {
      margin: 0; width: 100%; height: 100%; overflow: hidden;
      background: var(--bg); color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    #viewport {
      position: fixed; inset: 0; overflow: hidden; cursor: grab;
      background-color: var(--bg);
      background-image: radial-gradient(circle, var(--dot) 1.25px, transparent 1.25px);
      background-size: 24px 24px;
    }
    #viewport.panning { cursor: grabbing; }
    #world { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
    .section-box {
      position: absolute; border-radius: 28px;
      background: var(--section-bg); border: 1.5px solid var(--section-border);
      pointer-events: none;
    }
    .section-label {
      position: absolute; top: -40px; left: 4px;
      display: inline-flex; align-items: center; gap: 8px;
      font-size: 13px; font-weight: 700; color: var(--text);
      background: var(--panel); border: 1px solid var(--panel-border);
      padding: 6px 14px; border-radius: 999px; backdrop-filter: blur(14px);
    }
    .section-dot { width: 8px; height: 8px; border-radius: 999px; }
    .device-frame { position: absolute; display: flex; flex-direction: column; }
    .device-frame.selected .bezel { outline: 2.5px solid var(--accent); outline-offset: 6px; }
    .device-frame.interactive .bezel { outline: 3px solid #22c55e; outline-offset: 6px; }
    .frame-header {
      height: 38px; display: flex; align-items: center; justify-content: space-between;
      gap: 8px; padding: 0 4px; cursor: move;
    }
    .frame-title-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .live-dot { width: 7px; height: 7px; border-radius: 999px; background: #64748b; flex-shrink: 0; }
    .live-dot.booting { background: #f59e0b; animation: pulse 1s ease-in-out infinite; }
    .live-dot.ready { background: #22c55e; box-shadow: 0 0 8px rgba(34, 197, 94, 0.7); }
    .live-dot.standby { background: #38bdf8; box-shadow: 0 0 6px rgba(56, 189, 248, 0.55); }
    .live-dot.error { background: #ef4444; }
    @keyframes pulse { 0%,100% { opacity: 0.35; } 50% { opacity: 1; } }
    .platform-pill {
      font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em;
      padding: 2px 6px; border-radius: 6px; flex-shrink: 0;
    }
    .platform-pill.ios { background: rgba(56, 189, 248, 0.16); color: var(--ios); }
    .platform-pill.android { background: rgba(74, 222, 128, 0.16); color: var(--android); }
    .platform-pill.duo { background: rgba(192, 132, 252, 0.18); color: var(--duo); }
    .app-pill {
      font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 6px;
      background: rgba(128, 128, 150, 0.16); color: var(--muted); white-space: nowrap;
    }
    .app-pill.loaded { background: var(--accent-soft); color: var(--accent); }
    .frame-title { font-size: 13px; font-weight: 600; color: var(--text); white-space: nowrap; }
    .frame-spec { font-size: 11px; color: var(--muted); white-space: nowrap; }
    .frame-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
    .mini-btn {
      appearance: none; border: 1px solid var(--panel-border); background: var(--panel); color: var(--text);
      font-size: 11px; font-weight: 600; padding: 3px 7px; border-radius: 7px; cursor: pointer; line-height: 1.2;
    }
    .mini-btn:hover { border-color: var(--accent); color: var(--accent); }
    .mini-btn.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
    .bezel {
      position: relative; padding: 10px; border-radius: 34px;
      background: var(--bezel); border: 1.5px solid var(--bezel-ring);
      box-shadow: var(--shadow); transition: width 0.2s ease, height 0.2s ease;
    }
    .bezel.tablet { border-radius: 26px; padding: 12px; }
    .bezel.foldable { border-radius: 24px; padding: 10px; }
    .screen-wrap {
      position: relative; width: 100%; height: 100%; border-radius: 24px;
      overflow: hidden; background: #121218;
    }
    .bezel.tablet .screen-wrap { border-radius: 16px; }
    .bezel.foldable .screen-wrap { border-radius: 14px; }
    .screen-wrap img.screen { display: block; width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
    .device-frame.interactive .screen-wrap { cursor: pointer; }
    .stage-overlay {
      position: absolute; inset: 0; z-index: 4;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 10px; color: var(--muted); font-size: 12px;
      background: rgba(16, 16, 22, 0.82); padding: 16px; text-align: center;
    }
    .stage-overlay.hidden { display: none; }
    .spinner {
      width: 22px; height: 22px; border-radius: 999px;
      border: 2px solid var(--panel-border); border-top-color: var(--accent);
      animation: spin 0.75s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .enter-hint {
      position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%) translateY(4px);
      opacity: 0; transition: opacity 0.15s ease, transform 0.15s ease;
      background: rgba(16, 16, 22, 0.92); color: #fff; font-size: 11px; font-weight: 600;
      padding: 5px 11px; border-radius: 999px; border: 1px solid rgba(255, 255, 255, 0.16);
      pointer-events: none; white-space: nowrap; z-index: 6;
    }
    .screen-wrap:hover .enter-hint { opacity: 1; transform: translateX(-50%) translateY(0); }
    .device-frame.interactive .enter-hint { display: none; }
    .tap-ripple {
      position: absolute; width: 28px; height: 28px; border-radius: 999px;
      border: 2px solid #22c55e; background: rgba(34, 197, 94, 0.25);
      transform: translate(-50%, -50%) scale(0.5); opacity: 1; pointer-events: none; z-index: 10;
      animation: ripple 0.4s ease-out forwards;
    }
    @keyframes ripple { to { transform: translate(-50%, -50%) scale(1.7); opacity: 0; } }
    #topbar {
      position: fixed; top: 14px; left: 50%; transform: translateX(-50%); z-index: 100;
      display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 14px;
      background: var(--panel); border: 1px solid var(--panel-border);
      backdrop-filter: blur(18px); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.34);
      max-width: calc(100vw - 24px); flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 7px; padding: 0 6px 0 4px; font-size: 13px; font-weight: 700; white-space: nowrap; }
    .brand-dot { width: 9px; height: 9px; border-radius: 999px; background: #22c55e; box-shadow: 0 0 10px rgba(34, 197, 94, 0.7); }
    .sep { width: 1px; height: 20px; background: var(--panel-border); }
    .seg { display: inline-flex; background: rgba(128, 128, 150, 0.12); padding: 2px; border-radius: 9px; gap: 2px; }
    .seg button, .tool-btn {
      appearance: none; border: 0; background: transparent; color: var(--muted);
      font-size: 12px; font-weight: 600; padding: 5px 9px; border-radius: 7px; cursor: pointer; white-space: nowrap;
    }
    .seg button:hover, .tool-btn:hover { color: var(--text); }
    .seg button.active { background: var(--accent); color: #fff; }
    .tool-btn { border: 1px solid var(--panel-border); color: var(--text); }
    .app-input {
      width: 112px; padding: 5px 8px; border-radius: 7px; font-size: 12px;
      border: 1px solid var(--panel-border); background: rgba(128, 128, 150, 0.12); color: var(--text);
      user-select: text;
    }
    #hud {
      position: fixed; bottom: 14px; left: 14px; right: 14px; z-index: 100;
      display: flex; align-items: center; justify-content: space-between; pointer-events: none;
    }
    .hud-pill {
      pointer-events: auto; display: inline-flex; align-items: center; gap: 8px;
      padding: 7px 12px; border-radius: 12px; background: var(--panel); border: 1px solid var(--panel-border);
      backdrop-filter: blur(18px); font-size: 12px; color: var(--muted); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
    }
    .hud-pill strong { color: var(--text); }
    .zoom-val { min-width: 44px; text-align: center; font-weight: 700; color: var(--text); font-variant-numeric: tabular-nums; }
    #interact-banner {
      display: none; position: fixed; bottom: 62px; left: 50%; transform: translateX(-50%); z-index: 110;
      background: rgba(22, 163, 74, 0.94); color: #fff; font-size: 12px; font-weight: 600;
      padding: 7px 14px; border-radius: 999px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      align-items: center; gap: 10px;
    }
    #interact-banner.show { display: inline-flex; }
    #interact-banner button {
      border: 0; background: rgba(255, 255, 255, 0.22); color: #fff; font-weight: 700;
      font-size: 11px; padding: 3px 9px; border-radius: 999px; cursor: pointer;
    }
  </style>
</head>
<body>
  <div id="topbar">
    <div class="brand"><span class="brand-dot"></span><span>Disposabl 10-Device Canvas</span></div>
    <div class="sep"></div>
    <div class="seg" id="filter-seg">
      <button data-filter="all" class="active">All (10)</button>
      <button data-filter="ios">iOS (4)</button>
      <button data-filter="android">Android (4)</button>
      <button data-filter="duo">iPhone Duo (2)</button>
    </div>
    <div class="sep"></div>
    <input id="app-target-input" class="app-input" placeholder="Port (e.g. 3100)" value="${opts.appTarget ?? ''}" />
    <button id="load-app-btn" class="tool-btn">Load App</button>
    <button id="clear-app-btn" class="tool-btn">Blank</button>
    <div class="sep"></div>
    <button id="refresh-all-btn" class="tool-btn">↻ Refresh</button>
    <button id="fit-btn" class="tool-btn">Fit All</button>
    <button id="bg-btn" class="tool-btn">Dark</button>
  </div>
  <div id="interact-banner">
    <span id="interact-label">Interacting with device</span>
    <button id="exit-interact-btn">Done (Esc)</button>
  </div>
  <div id="viewport"><div id="world"></div></div>
  <div id="hud">
    <div class="hud-pill">
      <strong id="boot-status">Booting 10 simulators...</strong>
      <span>·</span>
      <span>100% Local · 1 Shared Browser · Zero peachsim.com</span>
      <span>·</span>
      <span>Double-click any device to tap/swipe/type · Esc exit</span>
    </div>
    <div class="hud-pill">
      <button class="mini-btn" id="zoom-out">−</button>
      <span class="zoom-val" id="zoom-val">40%</span>
      <button class="mini-btn" id="zoom-in">+</button>
      <button class="mini-btn" id="zoom-100">100%</button>
      <button class="mini-btn" id="reset-layout">Reset</button>
    </div>
  </div>
  <script>
    const SLOTS = ${JSON.stringify(SLOTS)};
    const viewport = document.getElementById('viewport');
    const world = document.getElementById('world');
    const zoomVal = document.getElementById('zoom-val');
    const bootStatus = document.getElementById('boot-status');
    const interactBanner = document.getElementById('interact-banner');
    const interactLabel = document.getElementById('interact-label');
    const appTargetInput = document.getElementById('app-target-input');

    const state = { filter: 'all', tx: 40, ty: 90, scale: 0.4, selectedId: null, interactiveId: null, positions: {}, slots: {} };
    const frames = new Map();
    const sections = [];
    let ws;

    function getLogicalDims(slot) {
      const posture = state.slots[slot.id]?.posture ?? slot.posture;
      if (slot.foldable) return posture === 'closed' ? { ptW: 466, ptH: 678 } : { ptW: 951, ptH: 669 };
      return { ptW: slot.ptW, ptH: slot.ptH };
    }
    function getVisualDims(slot) {
      const { ptW, ptH } = getLogicalDims(slot);
      const targetH = slot.device.startsWith('ipad') ? 690 : (slot.foldable ? 520 : 660);
      const scale = targetH / ptH;
      return { w: Math.round(ptW * scale) + 20, h: Math.round(ptH * scale) + 20 };
    }
    function connectWs() {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(\`\${proto}//\${location.host}/ws\`);
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'snapshot') { for (const item of msg.items) applySlotUpdate(item); updateBootCounter(); }
        else if (msg.type === 'slot') { applySlotUpdate(msg); updateBootCounter(); }
      });
      ws.addEventListener('close', () => setTimeout(connectWs, 1200));
    }
    function sendWs(obj) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
    function getFilteredSlots() {
      if (state.filter === 'all') return SLOTS;
      return SLOTS.filter(d => d.platform === state.filter);
    }
    function applySlotUpdate(msg) {
      const prev = state.slots[msg.id] || {};
      const postureChanged = msg.posture && prev.posture && msg.posture !== prev.posture;
      state.slots[msg.id] = { ...prev, ...msg, frame: msg.frame !== undefined ? msg.frame : prev.frame };
      const entry = frames.get(msg.id);
      if (!entry) return;
      const cur = state.slots[msg.id];
      entry.dot.className = 'live-dot ' + cur.status;
      entry.appPill.textContent = cur.appLabel || 'Blank';
      entry.appPill.className = 'app-pill' + (cur.appLabel ? ' loaded' : '');

      if (cur.frame) { entry.img.src = 'data:image/png;base64,' + cur.frame; entry.overlay.classList.add('hidden'); }
      else if (cur.status === 'booting') {
        entry.overlay.classList.remove('hidden');
        entry.overlay.innerHTML = \`<div class="spinner"></div><span>Starting \${entry.slot.name}...</span>\`;
      } else if (cur.status === 'error') {
        entry.overlay.classList.remove('hidden');
        entry.overlay.innerHTML = \`<span style="color:#f87171;font-weight:600">Error</span><span>\${cur.error || ''}</span>\`;
      }
      if (cur.posture && entry.slot.foldable) {
        entry.header.querySelectorAll('[data-posture]').forEach(b => b.classList.toggle('active', b.dataset.posture === cur.posture));
        entry.specEl.textContent = (cur.posture === 'closed' ? '466×678' : '951×669') + ' · ' + cur.posture;
        if (postureChanged) {
          const d = getVisualDims(entry.slot);
          entry.bezel.style.width = d.w + 'px';
          entry.bezel.style.height = d.h + 'px';
        }
      }
    }
    function updateBootCounter() {
      const visible = getFilteredSlots();
      const ready = visible.filter(s => ['ready', 'standby'].includes(state.slots[s.id]?.status)).length;
      const live = visible.filter(s => state.slots[s.id]?.status === 'ready').length;
      bootStatus.textContent = ready >= visible.length
        ? (live < ready ? \`\${ready}/\${visible.length} Ready (\${live} Live)\` : \`\${ready}/\${visible.length} Live\`)
        : \`Booting \${ready}/\${visible.length}...\`;
    }
    function computeLayout(slots) {
      const groups = [
        { list: slots.filter(d => d.platform === 'ios'), title: 'iOS Simulators', color: 'var(--ios)' },
        { list: slots.filter(d => d.platform === 'android'), title: 'Android Emulators', color: 'var(--android)' },
        { list: slots.filter(d => d.platform === 'duo'), title: 'Foldable iPhone Duos', color: 'var(--duo)' },
      ];
      const GAP_X = 48, PAD = 56, layout = {}, sectionBoxes = [];
      let cursorY = 40;
      for (const g of groups) {
        if (!g.list.length) continue;
        let x = PAD, y = cursorY + PAD, rowH = 0, maxX = 0;
        for (const slot of g.list) {
          const dims = getVisualDims(slot);
          layout[slot.id] = { x, y };
          maxX = Math.max(maxX, x + dims.w);
          x += dims.w + GAP_X;
          rowH = Math.max(rowH, dims.h + 42);
        }
        const endY = y + rowH + PAD;
        sectionBoxes.push({ title: \`\${g.title} (\${g.list.length})\`, color: g.color, x: 0, y: cursorY, w: Math.max(maxX + PAD, 880), h: endY - cursorY });
        cursorY = endY + 96;
      }
      return { layout, sectionBoxes };
    }
    function applyTransform() {
      world.style.transform = \`translate(\${state.tx}px, \${state.ty}px) scale(\${state.scale})\`;
      const gridStep = Math.max(12, 24 * state.scale);
      viewport.style.backgroundSize = \`\${gridStep}px \${gridStep}px\`;
      viewport.style.backgroundPosition = \`\${state.tx % gridStep}px \${state.ty % gridStep}px\`;
      zoomVal.textContent = \`\${Math.round(state.scale * 100)}%\`;
    }
    function fitAll() {
      const slots = getFilteredSlots();
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const slot of slots) {
        const pos = state.positions[slot.id]; if (!pos) continue;
        const dims = getVisualDims(slot);
        minX = Math.min(minX, pos.x - 56); minY = Math.min(minY, pos.y - 84);
        maxX = Math.max(maxX, pos.x + dims.w + 56); maxY = Math.max(maxY, pos.y + dims.h + 72);
      }
      if (!isFinite(minX)) return;
      const vw = window.innerWidth, vh = window.innerHeight - 130;
      const s = Math.max(0.14, Math.min(1.0, Math.min(vw / (maxX - minX), vh / (maxY - minY)) * 0.94));
      state.scale = s;
      state.tx = (vw - (maxX - minX) * s) / 2 - minX * s;
      state.ty = 76 + (vh - (maxY - minY) * s) / 2 - minY * s;
      applyTransform();
    }
    function zoomAt(factor, cx, cy) {
      const prev = state.scale, next = Math.max(0.12, Math.min(2.4, prev * factor)), ratio = next / prev;
      state.tx = cx - (cx - state.tx) * ratio; state.ty = cy - (cy - state.ty) * ratio; state.scale = next;
      applyTransform();
    }
    function setInteractive(id) {
      if (state.interactiveId && frames.has(state.interactiveId)) frames.get(state.interactiveId).el.classList.remove('interactive');
      state.interactiveId = id;
      sendWs({ type: 'focus', id: id ?? null });
      if (id && frames.has(id)) {
        const entry = frames.get(id);
        entry.el.classList.add('interactive', 'selected');
        state.selectedId = id;
        interactLabel.textContent = \`Live control: \${entry.slot.name} (tap, drag to scroll, type)\`;
        interactBanner.classList.add('show');
      } else {
        interactBanner.classList.remove('show');
      }
    }
    function mapToLogicalPt(entry, clientX, clientY) {
      const rect = entry.screenWrap.getBoundingClientRect();
      const { ptW, ptH } = getLogicalDims(entry.slot);
      const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      return { x: Math.round(rx * ptW), y: Math.round(ry * ptH), rx, ry };
    }
    function showRipple(screenWrap, rx, ry) {
      const r = document.createElement('div');
      r.className = 'tap-ripple'; r.style.left = (rx * 100) + '%'; r.style.top = (ry * 100) + '%';
      screenWrap.appendChild(r); setTimeout(() => r.remove(), 420);
    }
    function buildWorld(resetPositions = false) {
      const slots = getFilteredSlots();
      const { layout, sectionBoxes } = computeLayout(slots);
      for (const s of sections) s.remove(); sections.length = 0;
      for (const box of sectionBoxes) {
        const el = document.createElement('div'); el.className = 'section-box';
        el.style.left = box.x + 'px'; el.style.top = box.y + 'px'; el.style.width = box.w + 'px'; el.style.height = box.h + 'px';
        el.innerHTML = \`<div class="section-label"><span class="section-dot" style="background:\${box.color}"></span>\${box.title}</div>\`;
        world.appendChild(el); sections.push(el);
      }
      const visibleSet = new Set(slots.map(s => s.id));
      for (const [id, entry] of frames) entry.el.style.display = visibleSet.has(id) ? 'flex' : 'none';
      for (const slot of slots) {
        if (resetPositions || !state.positions[slot.id]) state.positions[slot.id] = { ...layout[slot.id] };
        const pos = state.positions[slot.id], dims = getVisualDims(slot);
        let entry = frames.get(slot.id);
        if (!entry) {
          const el = document.createElement('div'); el.className = 'device-frame';
          const header = document.createElement('div'); header.className = 'frame-header';
          header.innerHTML = \`
            <div class="frame-title-wrap">
              <span class="live-dot"></span>
              <span class="platform-pill \${slot.platform}">\${slot.platform}</span>
              <span class="frame-title">\${slot.name}</span>
              <span class="app-pill">Blank</span>
              <span class="frame-spec">\${slot.spec}</span>
            </div>
            <div class="frame-actions"></div>\`;
          const dot = header.querySelector('.live-dot'), appPill = header.querySelector('.app-pill'), specEl = header.querySelector('.frame-spec'), actions = header.querySelector('.frame-actions');
          if (slot.foldable) {
            for (const p of ['closed', 'book', 'open', 'laptop', 'tent']) {
              const btn = document.createElement('button');
              btn.className = 'mini-btn' + (slot.posture === p ? ' active' : ''); btn.textContent = p; btn.dataset.posture = p;
              btn.addEventListener('click', (e) => { e.stopPropagation(); sendWs({ type: 'posture', id: slot.id, posture: p }); });
              actions.appendChild(btn);
            }
          }
          const refreshBtn = document.createElement('button'); refreshBtn.className = 'mini-btn'; refreshBtn.textContent = '↻';
          refreshBtn.addEventListener('click', (e) => { e.stopPropagation(); sendWs({ type: 'refresh', id: slot.id }); });
          actions.appendChild(refreshBtn);
          const interactBtn = document.createElement('button'); interactBtn.className = 'mini-btn'; interactBtn.textContent = 'Interact';
          interactBtn.addEventListener('click', (e) => { e.stopPropagation(); setInteractive(state.interactiveId === slot.id ? null : slot.id); });
          actions.appendChild(interactBtn);

          const bezel = document.createElement('div');
          bezel.className = 'bezel' + (slot.device.startsWith('ipad') ? ' tablet' : (slot.foldable ? ' foldable' : ''));
          const screenWrap = document.createElement('div'); screenWrap.className = 'screen-wrap';
          const img = document.createElement('img'); img.className = 'screen'; img.draggable = false;
          const overlay = document.createElement('div'); overlay.className = 'stage-overlay';
          overlay.innerHTML = \`<div class="spinner"></div><span>Starting \${slot.name}...</span>\`;
          const hint = document.createElement('div'); hint.className = 'enter-hint'; hint.textContent = \`Double-click to drive \${slot.name}\`;

          let downPt = null;
          screenWrap.addEventListener('mousedown', (e) => { if (state.interactiveId !== slot.id) return; e.stopPropagation(); downPt = mapToLogicalPt(entry, e.clientX, e.clientY); });
          screenWrap.addEventListener('mouseup', (e) => {
            if (state.interactiveId !== slot.id || !downPt) return; e.stopPropagation();
            const upPt = mapToLogicalPt(entry, e.clientX, e.clientY); showRipple(screenWrap, upPt.rx, upPt.ry);
            if (Math.hypot(upPt.x - downPt.x, upPt.y - downPt.y) < 12) sendWs({ type: 'tap', id: slot.id, x: upPt.x, y: upPt.y });
            else sendWs({ type: 'swipe', id: slot.id, x1: downPt.x, y1: downPt.y, x2: upPt.x, y2: upPt.y });
            downPt = null;
          });
          screenWrap.addEventListener('wheel', (e) => {
            if (state.interactiveId !== slot.id || e.ctrlKey || e.metaKey) return; e.preventDefault(); e.stopPropagation();
            const pt = mapToLogicalPt(entry, e.clientX, e.clientY), dy = Math.max(-280, Math.min(280, -e.deltaY * 1.4));
            if (Math.abs(dy) > 10) sendWs({ type: 'swipe', id: slot.id, x1: pt.x, y1: pt.y, x2: pt.x, y2: Math.round(pt.y + dy) });
          }, { passive: false });
          screenWrap.addEventListener('click', (e) => {
            if (state.interactiveId === slot.id) { e.stopPropagation(); return; }
            e.stopPropagation(); for (const f of frames.values()) f.el.classList.remove('selected');
            el.classList.add('selected'); state.selectedId = slot.id; if (state.interactiveId) setInteractive(null);
          });
          screenWrap.addEventListener('dblclick', (e) => {
            e.stopPropagation(); setInteractive(slot.id);
            if (state.scale < 0.72) {
              const p = state.positions[slot.id], d = getVisualDims(slot);
              state.scale = 0.88; state.tx = window.innerWidth / 2 - (p.x + d.w / 2) * state.scale; state.ty = window.innerHeight / 2 - (p.y + d.h / 2) * state.scale; applyTransform();
            }
          });
          header.addEventListener('mousedown', (e) => {
            if (e.target.closest('button')) return; e.stopPropagation();
            const startX = e.clientX, startY = e.clientY, origX = state.positions[slot.id].x, origY = state.positions[slot.id].y;
            const onMove = (ev) => { state.positions[slot.id].x = origX + (ev.clientX - startX) / state.scale; state.positions[slot.id].y = origY + (ev.clientY - startY) / state.scale; el.style.left = state.positions[slot.id].x + 'px'; el.style.top = state.positions[slot.id].y + 'px'; };
            const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
            window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
          });
          screenWrap.append(img, overlay, hint); bezel.appendChild(screenWrap); el.append(header, bezel); world.appendChild(el);
          entry = { slot, el, header, dot, appPill, specEl, bezel, screenWrap, img, overlay };
          frames.set(slot.id, entry);
        }
        entry.el.style.left = pos.x + 'px'; entry.el.style.top = pos.y + 'px';
        entry.bezel.style.width = dims.w + 'px'; entry.bezel.style.height = dims.h + 'px';
      }
      updateBootCounter();
    }

    let isPanning = false, panStartX = 0, panStartY = 0, origTx = 0, origTy = 0;
    viewport.addEventListener('mousedown', (e) => {
      if (state.interactiveId && e.target.closest('.device-frame.interactive')) return;
      if (state.interactiveId) setInteractive(null);
      isPanning = true; panStartX = e.clientX; panStartY = e.clientY; origTx = state.tx; origTy = state.ty; viewport.classList.add('panning');
    });
    window.addEventListener('mousemove', (e) => { if (!isPanning) return; state.tx = origTx + (e.clientX - panStartX); state.ty = origTy + (e.clientY - panStartY); applyTransform(); });
    window.addEventListener('mouseup', () => { isPanning = false; viewport.classList.remove('panning'); });
    viewport.addEventListener('wheel', (e) => {
      if (state.interactiveId && !e.ctrlKey && !e.metaKey) return; e.preventDefault();
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.008), e.clientX, e.clientY);
      else { state.tx -= e.deltaX; state.ty -= e.deltaY; applyTransform(); }
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (document.activeElement === appTargetInput) return;
      if (e.key === 'Escape') { setInteractive(null); return; }
      if (state.interactiveId && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        if (e.key === 'Backspace') sendWs({ type: 'key', id: state.interactiveId, key: 'delete' });
        else if (e.key === 'Enter') sendWs({ type: 'key', id: state.interactiveId, key: 'return' });
        else if (e.key.length === 1) sendWs({ type: 'type', id: state.interactiveId, text: e.key });
      }
    });
    document.getElementById('filter-seg').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter]'); if (!btn) return;
      document.querySelectorAll('#filter-seg button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active'); state.filter = btn.dataset.filter; buildWorld(true); fitAll();
    });
    document.getElementById('load-app-btn').addEventListener('click', () => {
      const target = appTargetInput.value.trim(); if (!target) return;
      const slots = state.selectedId ? [state.selectedId] : state.filter;
      fetch('/api/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, slots }) });
    });
    document.getElementById('clear-app-btn').addEventListener('click', () => {
      const slots = state.selectedId ? [state.selectedId] : state.filter;
      fetch('/api/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slots }) });
    });
    document.getElementById('refresh-all-btn').addEventListener('click', () => sendWs({ type: 'refreshAll' }));
    document.getElementById('fit-btn').addEventListener('click', fitAll);
    document.getElementById('reset-layout').addEventListener('click', () => { buildWorld(true); fitAll(); });
    document.getElementById('bg-btn').addEventListener('click', (e) => {
      const isLight = document.body.classList.toggle('light'); e.target.textContent = isLight ? 'Light' : 'Dark';
    });
    document.getElementById('zoom-in').addEventListener('click', () => zoomAt(1.25, window.innerWidth / 2, window.innerHeight / 2));
    document.getElementById('zoom-out').addEventListener('click', () => zoomAt(1 / 1.25, window.innerWidth / 2, window.innerHeight / 2));
    document.getElementById('zoom-100').addEventListener('click', () => { state.scale = 1; applyTransform(); });
    document.getElementById('exit-interact-btn').addEventListener('click', () => setInteractive(null));

    buildWorld(true); fitAll(); connectWs();
  </script>
</body>
</html>`

const server = Bun.serve<WsData>({
  port: opts.canvasPort,
  hostname: opts.canvasHost,
  idleTimeout: 120,
  async fetch(req, srv) {
    const url = new URL(req.url)
    if (url.pathname === '/ws') {
      if (srv.upgrade(req, { data: { kind: 'ui' } })) return undefined
      return new Response('Upgrade failed', { status: 400 })
    }
    if (url.pathname === '/tunnel') {
      const port = Number(url.searchParams.get('port') ?? 3100)
      if (!Number.isInteger(port) || port < 3000 || port > 9999 || port === opts.canvasPort || port === opts.bridgePort) {
        return Response.json({ error: `Invalid tunnel port ${port}` }, { status: 400 })
      }
      if (srv.upgrade(req, { data: { kind: 'tunnel', port } })) return undefined
      return new Response('Tunnel upgrade failed', { status: 400 })
    }
    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        canvasPort: opts.canvasPort,
        bridgePort: bridgeMeta?.bridgePort ?? opts.bridgePort,
        total: SLOTS.length,
        maxActive: opts.maxActive,
        tunnels: [...tunnels.keys()],
        items: [...slotStates.values()].map((st) => serializeSlot(st, false)),
      })
    }
    if (url.pathname === '/api/load' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { target?: string; slots?: string | string[]; appName?: string }
      const target = body.target?.trim()
      if (!target) return Response.json({ error: 'target port or URL is required' }, { status: 400 })
      const chosen = orderForPool(resolveSlotSelection(body.slots))
      for (const st of chosen) st.touched = true
      const concurrency = Math.max(2, Math.min(opts.maxActive, 4))
      await runWithConcurrency(chosen, concurrency, (st) => enqueueSlot(st.slot.id, (s) => navigateSlot(s, target, body.appName)))
      return Response.json({ ok: true, target, loaded: resolveSlotSelection(body.slots).map((s) => serializeSlot(s, false)) })
    }
    if (url.pathname === '/api/clear' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { slots?: string | string[] }
      const chosen = orderForPool(resolveSlotSelection(body.slots))
      for (const st of chosen) st.touched = true
      const concurrency = Math.max(2, Math.min(opts.maxActive, 4))
      await runWithConcurrency(chosen, concurrency, (st) => enqueueSlot(st.slot.id, (s) => navigateSlot(s, null, null)))
      return Response.json({ ok: true, cleared: resolveSlotSelection(body.slots).map((s) => serializeSlot(s, false)) })
    }
    if (url.pathname === '/api/posture' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { id?: string; posture?: Posture }
      const st = body.id ? slotStates.get(body.id) : undefined
      if (!st || !body.posture) return Response.json({ error: 'valid foldable slot id and posture are required' }, { status: 400 })
      await enqueueSlot(st.slot.id, async (s) => {
        s.posture = body.posture
        s.ptW = body.posture === 'closed' ? 466 : 951
        s.ptH = body.posture === 'closed' ? 678 : 669
        if (await ensureSlotActive(s) && s.simId && bridgeMeta) {
          await runPeach(['--sim', s.simId, '--port', String(bridgeMeta.bridgePort), 'device', 'posture', body.posture!])
          await Bun.sleep(260)
          await captureSlotFrame(s)
        }
      })
      return Response.json({ ok: true, slot: serializeSlot(st, false) })
    }
    if (url.pathname === '/api/capture' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { dir?: string; slots?: string | string[]; fresh?: boolean; includeData?: boolean }
      const dir = body.dir || '/tmp/peach-canvas-shots'
      if (!body.includeData) mkdirSync(dir, { recursive: true })
      const chosen = orderForPool(resolveSlotSelection(body.slots))
      const files: Array<{ id: string; name: string; path: string; bytes: number; dataBase64?: string }> = []
      const concurrency = Math.max(2, Math.min(opts.maxActive, 4))
      await runWithConcurrency(chosen, concurrency, (st) =>
        enqueueSlot(st.slot.id, async (s) => {
          let bytes: Buffer | null = null
          if (s.context && s.simId) {
            bytes = await captureSlotFrame(s)
          } else if (body.fresh || !s.frameBase64) {
            if (await ensureSlotActive(s)) bytes = await captureSlotFrame(s)
          } else {
            bytes = Buffer.from(s.frameBase64, 'base64')
          }
          if (bytes) {
            const out = path.join(dir, `${s.slot.id}.png`)
            if (!body.includeData) writeFileSync(out, bytes)
            files.push({
              id: s.slot.id,
              name: s.slot.name,
              path: out,
              bytes: bytes.byteLength,
              ...(body.includeData ? { dataBase64: bytes.toString('base64') } : {}),
            })
          }
        }),
      )
      return Response.json({ ok: true, dir, files })
    }
    if (url.pathname === '/api/record' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { id?: string; output?: string; duration?: number }
      const slotId = body.id || 'ios-17-pro'
      const st = slotStates.get(slotId)
      if (!st) return Response.json({ error: `slot '${slotId}' not found` }, { status: 404 })
      const output = path.resolve(body.output || '/tmp/peach-canvas.mp4')
      const duration = Math.max(2, Math.min(30, Number(body.duration ?? 5) || 5))
      mkdirSync(path.dirname(output), { recursive: true })
      let result: { ok: boolean; bytes: number; error?: string } = { ok: false, bytes: 0 }
      await enqueueSlot(st.slot.id, async (s) => {
        if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) {
          result = { ok: false, bytes: 0, error: `slot '${slotId}' failed to activate` }
          return
        }
        const rec = await runPeach([
          '--sim',
          s.simId,
          '--port',
          String(bridgeMeta.bridgePort),
          'record',
          '--format',
          'mp4',
          '--duration',
          String(duration),
          '--output',
          output,
        ])
        if (rec.ok && existsSync(output)) {
          const bytes = Bun.file(output).size
          result = { ok: bytes > 0, bytes, ...(bytes === 0 ? { error: 'recorded file is empty' } : {}) }
        } else {
          result = { ok: false, bytes: 0, error: (rec.stderr || rec.stdout || 'peach record failed').trim() }
        }
      })
      if (!result.ok) return Response.json({ error: result.error || 'record failed' }, { status: 500 })
      return Response.json({ ok: true, id: st.slot.id, path: output, bytes: result.bytes })
    }
    if (url.pathname === '/api/describe') {
      const id = url.searchParams.get('id') ?? ''
      const st = slotStates.get(id)
      if (!st) return Response.json({ error: `slot '${id}' not found` }, { status: 404 })
      let result: { ok: boolean; output: string; simId: string | null } = { ok: false, output: '', simId: null }
      await enqueueSlot(st.slot.id, async (s) => {
        if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) return
        const res = await runPeach(['--sim', s.simId, '--port', String(bridgeMeta.bridgePort), 'describe'])
        result = { ok: res.ok, output: res.stdout || res.stderr, simId: s.simId }
      })
      if (!result.simId) return Response.json({ error: `slot '${id}' failed to activate` }, { status: 500 })
      return Response.json({ ok: result.ok, id, simId: result.simId, output: result.output })
    }
    if (url.pathname === '/api/do' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { id?: string; args?: string[] }
      const st = body.id ? slotStates.get(body.id) : undefined
      if (!st || !Array.isArray(body.args) || body.args.length === 0) {
        return Response.json({ error: 'valid slot id and args[] are required' }, { status: 400 })
      }
      let result: { ok: boolean; output: string; simId: string | null } = { ok: false, output: '', simId: null }
      await enqueueSlot(st.slot.id, async (s) => {
        if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) return
        const res = await runPeach(['--sim', s.simId, '--port', String(bridgeMeta.bridgePort), 'do', ...body.args!])
        await Bun.sleep(150)
        await captureSlotFrame(s)
        result = { ok: res.ok, output: res.stdout || res.stderr, simId: s.simId }
      })
      if (!result.simId) return Response.json({ error: `slot '${body.id}' failed to activate` }, { status: 500 })
      return Response.json({ ok: result.ok, id: st.slot.id, simId: result.simId, output: result.output })
    }
    if (url.pathname === '/api/errors') {
      const chosen = resolveSlotSelection(url.searchParams.get('slots') ?? 'all')
      const results = await Promise.all(
        chosen.map(async (st) => {
          if (st.simId && bridgeMeta) {
            const res = await runPeach(['--sim', st.simId, '--port', String(bridgeMeta.bridgePort), 'get', 'errors', '5'])
            st.lastErrors = (res.stdout || res.stderr).trim() || 'no errors captured'
            return { id: st.slot.id, errors: st.lastErrors }
          }
          return { id: st.slot.id, errors: st.lastErrors || '(standby — no errors captured)' }
        }),
      )
      return Response.json({ ok: true, results })
    }
    if (url.pathname === '/api/tunnel/stop' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { port?: number | string; clearSlots?: boolean }
      const port = Number(body.port)
      if (!Number.isInteger(port) || port < 3000 || port > 9999) {
        return Response.json({ error: `Invalid tunnel port ${body.port}` }, { status: 400 })
      }
      const disconnected = stopTunnel(port, undefined, `Stopped tunnel for port ${port}`)
      const clearedSlots: string[] = []
      if (body.clearSlots !== false) {
        const matching = [...slotStates.values()].filter((st) => matchesTargetPort(st.appTarget, port))
        if (matching.length > 0) {
          const ordered = orderForPool(matching)
          for (const st of ordered) st.touched = true
          const concurrency = opts.maxActive < SLOTS.length ? 1 : 2
          await runWithConcurrency(ordered, concurrency, (st) =>
            enqueueSlot(st.slot.id, (s) => navigateSlot(s, null, null)),
          )
          for (const st of matching) clearedSlots.push(st.slot.id)
        }
      }
      return Response.json({
        ok: true,
        port,
        disconnected,
        clearedSlots,
        tunnels: [...tunnels.keys()],
      })
    }
    if (url.pathname === '/api/stop' && req.method === 'POST') {
      setTimeout(() => void handleShutdown(), 50)
      return Response.json({ ok: true })
    }
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
  },
  websocket: {
    maxPayloadLength: 64 * 1024 * 1024,
    open(ws) {
      if (ws.data?.kind === 'tunnel') {
        try {
          startTunnel(ws.data.port, ws)
        } catch (err) {
          ws.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : String(err) }))
          ws.close(1011, 'tunnel bind failed')
        }
        return
      }
      clients.add(ws)
      ws.send(JSON.stringify({ type: 'snapshot', items: [...slotStates.values()].map((st) => serializeSlot(st, true)) }))
    },
    close(ws) {
      const data = ws.data
      if (data?.kind === 'tunnel') {
        stopTunnel(data.port, ws)
        return
      }
      clients.delete(ws)
    },
    async message(ws, raw) {
      try {
        const data = ws.data
        const msg = JSON.parse(String(raw)) as Record<string, unknown>
        if (data?.kind === 'tunnel') {
          if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong' }))
            return
          }
          if (msg.type === 'res' && typeof msg.id === 'string') {
            const entry = tunnels.get(data.port)
            const pending = entry?.pending.get(msg.id)
            if (pending) {
              entry!.pending.delete(msg.id)
              const { timer, resolve: resolvePending } = pending
              clearTimeout(timer)
              const resHeaders = new Headers()
              const rawHeaders = (msg.headers ?? {}) as Record<string, string>
              for (const [k, v] of Object.entries(rawHeaders)) {
                if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === 'string') {
                  resHeaders.set(k, v)
                }
              }
              const bodyBuf = typeof msg.bodyBase64 === 'string' && msg.bodyBase64 ? Buffer.from(msg.bodyBase64, 'base64') : null
              resolvePending(new Response(bodyBuf, { status: Number(msg.status ?? 200), headers: resHeaders }))
            }
          }
          return
        }
        if (msg.type === 'refreshAll') {
          for (const st of slotStates.values()) void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s))
          return
        }
        if (msg.type === 'focus') {
          focusedSlotId = msg.id ? String(msg.id) : null
          if (focusedSlotId && slotStates.has(focusedSlotId)) {
            void enqueueSlot(focusedSlotId, (s) => captureSlotFrame(s))
          }
          return
        }
        const st = slotStates.get(String(msg.id ?? ''))
        if (!st || !bridgeMeta) return
        await enqueueSlot(st.slot.id, async (s) => {
          if (msg.type === 'refresh') {
            if (await ensureSlotActive(s)) await captureSlotFrame(s)
            return
          }
          if (!(await ensureSlotActive(s)) || !s.simId) return
          const port = String(bridgeMeta!.bridgePort)
          if (msg.type === 'posture') {
            const p = String(msg.posture) as Posture
            s.posture = p
            s.ptW = p === 'closed' ? 466 : 951
            s.ptH = p === 'closed' ? 678 : 669
            await runPeach(['--sim', s.simId, '--port', port, 'device', 'posture', p])
            await Bun.sleep(260)
            await captureSlotFrame(s)
          } else if (msg.type === 'tap') {
            await runPeach(['--sim', s.simId, '--port', port, 'do', 'tap', String(msg.x), String(msg.y)])
            await Bun.sleep(120)
            await captureSlotFrame(s)
          } else if (msg.type === 'swipe') {
            await runPeach(['--sim', s.simId, '--port', port, 'do', 'swipe', String(msg.x1), String(msg.y1), String(msg.x2), String(msg.y2)])
            await Bun.sleep(150)
            await captureSlotFrame(s)
          } else if (msg.type === 'type') {
            await runPeach(['--sim', s.simId, '--port', port, 'do', 'type', String(msg.text)])
            await Bun.sleep(100)
            await captureSlotFrame(s)
          } else if (msg.type === 'key') {
            await runPeach(['--sim', s.simId, '--port', port, 'do', 'key', String(msg.key)])
            await Bun.sleep(100)
            await captureSlotFrame(s)
          }
        })
      } catch {
        // ignore malformed ws message
      }
    },
  },
})

const canvasUrl = `http://localhost:${server.port}`
console.log(`Disposabl Local 10-Device Peach Canvas running at ${canvasUrl}`)
console.log(`  Devices: 4 iOS + 4 Android + 2 Foldable iPhone Duos (1 shared Chromium browser · 0 peachsim.com)`)
console.log(`  Initial: ${opts.appTarget ? `app ${opts.appTarget} (falls back to blank if not listening)` : 'Blank OS Home Screens'}`)

if (opts.shouldOpen && process.platform === 'darwin') {
  Bun.spawn(['open', canvasUrl], { stdout: 'ignore', stderr: 'ignore' })
}

void bootAllSlots()
