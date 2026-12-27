#!/usr/bin/env bun
/** Disposabl Canvas — 10-device local simulator canvas (4 iOS + 4 Android + 2 Foldable iPhone Duos). */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { ServerWebSocket } from 'bun'

export type Posture = 'closed' | 'book' | 'open' | 'laptop' | 'tent'
export type Platform = 'ios' | 'android' | 'duo'
export type DeviceSlot = { id: string; name: string; platform: Platform; device: string; spec: string; ptW: number; ptH: number; posture?: Posture; foldable?: boolean }

export const SLOTS: DeviceSlot[] = [
  { id: 'ios-17-pro', name: 'iPhone 17 Pro', platform: 'ios', device: 'iphone-17-pro', spec: '402×874', ptW: 402, ptH: 874 },
  { id: 'ios-16', name: 'iPhone 16', platform: 'ios', device: 'iphone-16', spec: '393×852', ptW: 393, ptH: 852 },
  { id: 'ios-se', name: 'iPhone SE', platform: 'ios', device: 'iphone-se', spec: '375×667', ptW: 375, ptH: 667 },
  { id: 'ios-ipad-11', name: 'iPad Pro 11"', platform: 'ios', device: 'ipad-pro-11', spec: '834×1210', ptW: 834, ptH: 1210 },
  { id: 'and-pixel-10', name: 'Pixel 10', platform: 'android', device: 'pixel-10', spec: '360×808', ptW: 360, ptH: 808 },
  { id: 'and-pixel-8-3btn', name: 'Pixel 8 (3-Btn)', platform: 'android', device: 'pixel-8-three-button', spec: '411×914', ptW: 411, ptH: 914 },
  { id: 'and-s24', name: 'Galaxy S24', platform: 'android', device: 'galaxy-s24', spec: '360×780', ptW: 360, ptH: 780 },
  { id: 'and-s24-ultra', name: 'Galaxy S24 Ultra', platform: 'android', device: 'galaxy-s24-ultra', spec: '384×832', ptW: 384, ptH: 832 },
  { id: 'ios-duo-closed', name: 'iPhone Duo (Closed)', platform: 'duo', device: 'iphone-duo', spec: '466×678 · closed', ptW: 466, ptH: 678, posture: 'closed', foldable: true },
  { id: 'ios-duo-book', name: 'iPhone Duo (Book)', platform: 'duo', device: 'iphone-duo', spec: '951×669 · book', ptW: 951, ptH: 669, posture: 'book', foldable: true },
]

export const SLOT_IDS = new Set(SLOTS.map((s) => s.id))
export const POSTURES = new Set<Posture>(['closed', 'book', 'open', 'laptop', 'tent'])

export function resolveSlotSelection<T extends { id: string; platform: Platform }>(
  items: readonly T[],
  sel: string | string[] | undefined,
): T[] {
  if (sel == null || sel === 'all') return [...items]
  const rawParts = Array.isArray(sel) ? sel.flatMap((s) => s.split(',')) : sel.split(',')
  const parts = rawParts.map((s) => s.trim()).filter(Boolean)
  if (!parts.length) return []
  const byId = new Map(items.map((item) => [item.id, item]))
  const out: T[] = []
  const seen = new Set<string>()
  const add = (item: T) => {
    if (!seen.has(item.id)) {
      seen.add(item.id)
      out.push(item)
    }
  }
  for (const tok of parts) {
    if (tok === 'all') {
      for (const item of items) add(item)
    } else if (tok === 'ios' || tok === 'android' || tok === 'duo') {
      for (const item of items) {
        if (item.platform === tok) add(item)
      }
    } else {
      const match = byId.get(tok)
      if (match) add(match)
    }
  }
  return out
}
export const SIM_VERBS = new Set([
  'describe', 'do', 'find', 'assert', 'get', 'device', 'settings', 'permissions',
  'location', 'push', 'state', 'defaults', 'reset', 'camera', 'perf', 'shell', 'mode', 'wait', 'storage', 'test',
])
const MUTATING_VERBS = new Set(['do', 'device', 'settings', 'permissions', 'location', 'push', 'defaults', 'reset', 'camera', 'shell', 'mode', 'storage'])
const FORBIDDEN_FLAGS = new Set(['--sim', '--port', '--bridge-port'])

export function validateSimArgs(raw: unknown): { ok: true; args: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || !raw.length) return { ok: false, error: 'Non-empty simulator args[] array is required.' }
  const args: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.length || item.includes('\0')) return { ok: false, error: 'Simulator args must be non-empty strings without NUL bytes.' }
    if (FORBIDDEN_FLAGS.has(item) || item.startsWith('--sim=') || item.startsWith('--port=') || item.startsWith('--bridge-port=')) {
      return { ok: false, error: `Flag "${item}" is managed by Disposabl Canvas and cannot be overridden.` }
    }
    args.push(item)
  }
  return SIM_VERBS.has(args[0]!) ? { ok: true, args } : { ok: false, error: `Unsupported simulator command "${args[0]}".` }
}

const HOME = os.homedir()
const RUNTIME_HOME = process.env.PEACH_HOME || path.join(HOME, '.peach')
const RUNTIME_BIN = existsSync(path.join(HOME, '.local/bin/peach')) ? path.join(HOME, '.local/bin/peach') : existsSync('/usr/local/bin/peach') ? '/usr/local/bin/peach' : 'peach'
const ENV_WITH_PATH = { ...process.env, PATH: `${path.join(HOME, '.bun/bin')}:${path.join(HOME, '.local/bin')}:/usr/local/bin:${process.env.PATH ?? ''}` }
const getFlag = (argv: string[], name: string) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[i + 1] : undefined }

async function runRuntime(args: string[], timeoutMs = 25000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const proc = Bun.spawn([RUNTIME_BIN, ...args], { env: ENV_WITH_PATH, stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => proc.kill('SIGTERM'), timeoutMs)
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { ok: code === 0, stdout, stderr }
  } finally { clearTimeout(timer) }
}

const HELP = `Disposabl Canvas — 10-device local simulator canvas (4 iOS + 4 Android + 2 Foldable Duos)
Usage:
  disposabl-canvas [serve] [--port 7670] [--app-port <port>] [--resolution low|medium|high] [--max-active <n>] [--no-open]
  disposabl-canvas status|load|clear|capture|record|stop [options]
  disposabl-canvas [slotId] <sim-cmd> [args...] | --slots <sel> <sim-cmd> [args...]`

async function runLocalCli(rawArgv: string[]) {
  const first = rawArgv[0]
  if (first === '-h' || first === '--help' || first === 'help') { console.log(HELP); process.exit(0) }
  const port = Number(getFlag(rawArgv, '--port') ?? 7670), base = `http://127.0.0.1:${port}`
  const api = async (route: string, body?: unknown) => {
    const res = await fetch(`${base}${route}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error((json as { error?: string }).error || `HTTP ${res.status}`)
    return json
  }
  try {
    if (first === 'status') {
      const data = (await api('/health')) as { bridgePort: number; items: Array<{ id: string; simId: string | null; status: string; appLabel: string | null; posture: string | null }> }
      if (rawArgv.includes('--json')) console.log(JSON.stringify(data, null, 2))
      else {
        console.log(`Disposabl Canvas (:${port}, bridge :${data.bridgePort})`)
        for (const it of data.items) console.log(`  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${(it.appLabel ?? 'Blank Home').padEnd(16)} ${it.simId ?? '-'}${it.posture ? ` [${it.posture}]` : ''}`)
      }
    } else if (first === 'load') {
      const target = rawArgv[1]; if (!target || target.startsWith('--')) throw new Error('Usage: disposabl-canvas load <port|url> [--slots ...] [--app-name <name>]')
      console.log(JSON.stringify(await api('/api/load', { target, slots: getFlag(rawArgv, '--slots') ?? 'all', appName: getFlag(rawArgv, '--app-name') }), null, 2))
    } else if (first === 'clear') {
      console.log(JSON.stringify(await api('/api/clear', { slots: getFlag(rawArgv, '--slots') ?? 'all' }), null, 2))
    } else if (first === 'capture') {
      const res = (await api('/api/capture', { dir: getFlag(rawArgv, '--dir') ?? '/tmp/disposabl-canvas-shots', slots: getFlag(rawArgv, '--slots') ?? 'all', fresh: rawArgv.includes('--fresh') })) as { files: Array<{ id: string; path: string; bytes: number }> }
      for (const f of res.files) console.log(`${f.id}\t${f.path}\t(${Math.round(f.bytes / 1024)} KB)`)
    } else if (first === 'record') {
      const id = rawArgv[1] && !rawArgv[1].startsWith('--') ? rawArgv[1] : 'ios-17-pro'
      const duration = Math.max(2, Math.min(30, Number(getFlag(rawArgv, '--duration') ?? 5) || 5))
      const res = (await api('/api/record', { id, output: getFlag(rawArgv, '--output') ?? '/tmp/disposabl-canvas.mp4', duration })) as { id: string; path: string; bytes: number }
      console.log(`${res.id}\t${res.path}\t(${Math.round(res.bytes / 1024)} KB)`)
    } else if (first === 'stop') {
      await api('/api/stop', {}).catch(() => {}); console.log(`Stopped Disposabl Canvas on :${port}.`)
    } else {
      let id: string | undefined, slots: string | undefined
      const simArgs: string[] = []
      for (let i = 0; i < rawArgv.length; i++) {
        const a = rawArgv[i]!
        if (!simArgs.length && a === '--port' && rawArgv[i + 1]) { i++; continue }
        if (!simArgs.length && a === '--slot' && rawArgv[i + 1]) { id = rawArgv[++i]; continue }
        if (!simArgs.length && a.startsWith('--slot=')) { id = a.slice(7); continue }
        if (!simArgs.length && a === '--slots' && rawArgv[i + 1]) { slots = rawArgv[++i]; continue }
        if (!simArgs.length && a.startsWith('--slots=')) { slots = a.slice(8); continue }
        if (!simArgs.length && !id && !slots && SLOT_IDS.has(a)) { id = a; continue }
        simArgs.push(a)
      }
      if (!simArgs.length) throw new Error(HELP)
      const res = (await api('/api/sim', { ...(slots ? { slots } : { id: id ?? 'ios-17-pro' }), args: simArgs })) as { ok: boolean; results: Array<{ id: string; output: string }> }
      if (res.results.length === 1) { const out = res.results[0]!.output.trim(); if (out) console.log(out) }
      else for (const r of res.results) console.log(`=== ${r.id} ===\n${r.output.trim() || '(no output)'}`)
      if (!res.ok) process.exit(1)
    }
    process.exit(0)
  } catch (err) {
    console.error(`disposabl-canvas ${first} failed: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

function startCanvasServer(rawArgv: string[]) {
  const args = rawArgv[0] === 'serve' ? rawArgv.slice(1) : rawArgv
  let appTarget: string | null = null, appName: string | null = null, canvasPort = 7670, bridgePort = 7668
  let canvasHost = process.platform === 'linux' ? '0.0.0.0' : '127.0.0.1'
  let resolution: 'low' | 'medium' | 'high' = process.platform === 'linux' ? 'low' : 'medium'
  let shouldOpen = process.platform === 'darwin'
  let maxActive = os.totalmem() >= 14 * 1024 ** 3 ? SLOTS.length : 4
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--port' && args[i + 1]) canvasPort = Number(args[++i])
    else if (a === '--host' && args[i + 1]) canvasHost = args[++i]!
    else if (a === '--app-port' && args[i + 1]) appTarget = args[++i]!
    else if (a === '--app-name' && args[i + 1]) appName = args[++i]!
    else if (a === '--bridge-port' && args[i + 1]) bridgePort = Number(args[++i])
    else if (a === '--resolution' && args[i + 1]) resolution = args[++i] as 'low' | 'medium' | 'high'
    else if (a === '--max-active' && args[i + 1]) maxActive = Math.max(1, Math.min(SLOTS.length, Number(args[++i])))
    else if (a === '--no-open') shouldOpen = false
    else if (a === '--open') shouldOpen = true
    else if (a === '--project-root' && args[i + 1]) i++
    else if (a && /^\d+$/.test(a)) appTarget = a
  }
  const poolConcurrency = () => Math.max(2, Math.min(maxActive, 4))

  type PlaywrightBrowser = { newContext: (o: Record<string, unknown>) => Promise<PlaywrightContext>; close: () => Promise<void> }
  type PlaywrightContext = { newPage: () => Promise<PlaywrightPage>; close: () => Promise<void> }
  type PlaywrightPage = { goto: (u: string, o?: Record<string, unknown>) => Promise<unknown>; title: () => Promise<string>; bringToFront: () => Promise<void>; screenshot: (o?: Record<string, unknown>) => Promise<Buffer>; close: () => Promise<void> }
  type SlotState = {
    slot: DeviceSlot; context?: PlaywrightContext; page?: PlaywrightPage; simId: string | null
    status: 'idle' | 'booting' | 'ready' | 'standby' | 'error'; appTarget: string | null; appLabel: string | null
    posture?: Posture; ptW: number; ptH: number; error?: string; lastErrors: string
    lastUsedAt: number; touched: boolean; loadGen: number; frameBase64?: string; frameHash?: bigint; busy: Promise<void>
  }
  type WsData = { kind: 'ui' } | { kind: 'tunnel'; port: number; tunnelId: string }
  type TunnelEntry = { port: number; tunnelId: string; ws: ServerWebSocket<WsData>; proxy: ReturnType<typeof Bun.serve>; pending: Map<string, { resolve: (r: Response) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }> }

  const PRIMARY_HOT_IDS = new Set(['ios-17-pro', 'and-pixel-10', 'ios-duo-closed', 'ios-duo-book'])
  const HOP_HEADERS = new Set(['host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailers', 'transfer-encoding', 'upgrade', 'content-length', 'content-encoding', 'accept-encoding'])
  const slotStates = new Map<string, SlotState>(SLOTS.map((slot) => [slot.id, {
    slot, simId: null, status: 'idle', appTarget: null, appLabel: null, posture: slot.posture,
    ptW: slot.ptW, ptH: slot.ptH, lastErrors: 'no errors captured', lastUsedAt: 0, touched: false, loadGen: 0, busy: Promise.resolve(),
  }]))
  const clients = new Set<ServerWebSocket<WsData>>()
  const tunnels = new Map<number, TunnelEntry>()
  let focusedSlotId: string | null = null, sharedBrowser: PlaywrightBrowser | null = null
  let bridgeMeta: { bridgePort: number; activeRuntime: string; spki?: string; fetchProxyPort?: number } | null = null

  const enqueueSlot = <T>(id: string, fn: (st: SlotState) => Promise<T>): Promise<T> => {
    const st = slotStates.get(id)!, next = st.busy.then(() => fn(st), () => fn(st))
    st.busy = next.then(() => undefined, () => undefined)
    return next
  }
  const orderForPool = (slots: SlotState[]) => maxActive >= SLOTS.length ? slots : [...slots.filter((s) => !PRIMARY_HOT_IDS.has(s.slot.id)), ...slots.filter((s) => PRIMARY_HOT_IDS.has(s.slot.id))]
  const runPool = async (slots: SlotState[], worker: (st: SlotState) => Promise<void>) => {
    let i = 0; const ordered = orderForPool(slots)
    await Promise.all(Array.from({ length: Math.min(poolConcurrency(), ordered.length) }, async () => { while (i < ordered.length) await worker(ordered[i++]!) }))
  }
  const resolveSlots = (sel: string | string[] | undefined): SlotState[] =>
    resolveSlotSelection(SLOTS, sel).map((slot) => slotStates.get(slot.id)!)
  const serializeSlot = (st: SlotState, includeFrame = false) => ({
    id: st.slot.id, name: st.slot.name, platform: st.slot.platform, device: st.slot.device,
    simId: st.simId, status: st.status, appTarget: st.appTarget, appLabel: st.appLabel,
    posture: st.posture ?? null, ptW: st.ptW, ptH: st.ptH, error: st.error ?? null, ...(includeFrame ? { frame: st.frameBase64 ?? null } : {}),
  })
  const pushSlot = (st: SlotState, includeFrame = false) => {
    const payload = JSON.stringify({ type: 'slot', ...serializeSlot(st, includeFrame) })
    for (const ws of clients) { try { ws.send(payload) } catch { clients.delete(ws) } }
  }
  const runSim = (simId: string, simArgs: string[], timeoutMs = 25000) => runRuntime(['--sim', simId, '--port', String(bridgeMeta!.bridgePort), ...simArgs], timeoutMs)

  function stopTunnel(port: number, optsStop?: { expectedWs?: ServerWebSocket<WsData>; expectedTunnelId?: string; closeReason?: string }): boolean {
    const entry = tunnels.get(port)
    if (!entry || (optsStop?.expectedWs && entry.ws !== optsStop.expectedWs) || (optsStop?.expectedTunnelId && entry.tunnelId !== optsStop.expectedTunnelId)) return false
    tunnels.delete(port)
    try { entry.proxy.stop(true) } catch {}
    for (const p of entry.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Reverse tunnel disconnected')) }
    entry.pending.clear()
    if (optsStop?.closeReason) {
      try { entry.ws.send(JSON.stringify({ type: 'stopped', port, reason: optsStop.closeReason })) } catch {}
      try { entry.ws.close(1000, optsStop.closeReason.slice(0, 120)) } catch {}
    }
    return true
  }

  function startTunnel(port: number, tunnelId: string, ws: ServerWebSocket<WsData>) {
    stopTunnel(port, { closeReason: `Replaced by a newer tunnel on port ${port}` })
    const pending: TunnelEntry['pending'] = new Map()
    const proxy = Bun.serve({
      port, hostname: '127.0.0.1', idleTimeout: 60,
      async fetch(req) {
        const entry = tunnels.get(port)
        if (!entry || entry.ws !== ws) return new Response('Reverse tunnel not connected', { status: 502 })
        const reqUrl = new URL(req.url), id = crypto.randomUUID(), headers: Record<string, string> = {}
        req.headers.forEach((v, k) => { if (!HOP_HEADERS.has(k.toLowerCase())) headers[k] = v })
        const bodyBase64 = req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.from(await req.arrayBuffer()).toString('base64') : ''
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => { pending.delete(id); resolve(new Response('Reverse tunnel request timed out', { status: 504 })) }, 45000)
          pending.set(id, { resolve, reject, timer })
          try { ws.send(JSON.stringify({ type: 'req', id, method: req.method, path: reqUrl.pathname + reqUrl.search, headers, bodyBase64 })) }
          catch { clearTimeout(timer); pending.delete(id); resolve(new Response('Reverse tunnel send failed', { status: 502 })) }
        })
      },
    })
    tunnels.set(port, { port, tunnelId, ws, proxy, pending })
    ws.send(JSON.stringify({ type: 'ready', port, tunnelId }))
  }

  function readBridgeMetadata() {
    let daemon: { bridgePort?: number; activeRuntime?: string } | null = null, daemonDir = RUNTIME_HOME
    for (const f of [path.join(RUNTIME_HOME, 'daemon.json'), '/run/peachd/daemon.json', '/var/lib/peachd/.peach/daemon.json']) {
      if (existsSync(f)) { try { daemon = JSON.parse(readFileSync(f, 'utf8')); daemonDir = path.dirname(f); break } catch {} }
    }
    const resolvedPort = daemon?.bridgePort ?? bridgePort
    let activeRuntime = daemon?.activeRuntime ?? ''
    if (!activeRuntime && existsSync(path.join(RUNTIME_HOME, 'runtimes'))) activeRuntime = readdirSync(path.join(RUNTIME_HOME, 'runtimes')).filter((d) => !d.startsWith('.')).sort().at(-1) ?? ''
    if (!activeRuntime) throw new Error(`No installed simulator runtime found under ${RUNTIME_HOME}/runtimes.`)
    let spki: string | undefined, fetchProxyPort: number | undefined
    for (const f of [path.join(daemonDir, 'fetch-transport', `${resolvedPort}.json`), path.join(RUNTIME_HOME, 'fetch-transport', `${resolvedPort}.json`), `/run/peachd/fetch-transport-${resolvedPort}.json`]) {
      if (existsSync(f)) { try { const ft = JSON.parse(readFileSync(f, 'utf8')) as { spki?: string; port?: number }; spki = ft.spki; fetchProxyPort = ft.port; break } catch {} }
    }
    return { bridgePort: resolvedPort, activeRuntime, spki, fetchProxyPort }
  }

  function buildTargetUrl(meta: NonNullable<typeof bridgeMeta>, slot: DeviceSlot, posture: Posture | undefined, target: string | null) {
    const baseOrigin = `http://${Buffer.from(meta.activeRuntime).toString('hex')}.runtime.localhost:${meta.bridgePort}`
    const qs = new URLSearchParams({ device: slot.device, renderResolution: resolution, orientation: posture === 'open' ? 'landscape' : 'portrait', landscapeSide: 'left' })
    if (posture) { qs.set('posture', posture); qs.set('rest', posture) }
    if (meta.fetchProxyPort) qs.set('fetchProxyOrigin', `https://127.0.0.1:${meta.fetchProxyPort}`)
    if (!target) return `${baseOrigin}/?${qs}`
    if (/^\d+$/.test(target)) { qs.set('bundle', `http://127.0.0.1:${target}/native.bundle?host=peach&hot=false`); return `${baseOrigin}/rn/${target}?${qs}` }
    const u = new URL(target)
    qs.set('bundle', u.pathname && u.pathname !== '/' ? target : `${target.replace(/\/+$/, '')}/native.bundle?host=peach&hot=false`)
    return `${baseOrigin}${u.port ? `/rn/${u.port}` : '/rn'}?${qs}`
  }

  async function ensureSharedBrowser() {
    if (sharedBrowser && bridgeMeta) return
    for (let i = 0; i < 40; i++) {
      try {
        const meta = readBridgeMetadata()
        if (await fetch(`http://127.0.0.1:${meta.bridgePort}/`, { signal: AbortSignal.timeout(1000) }).catch(() => null)) { bridgeMeta = meta; break }
      } catch {}
      await Bun.sleep(500)
    }
    bridgeMeta ??= readBridgeMetadata()
    const pwBase = path.join(RUNTIME_HOME, 'playwright-core')
    const pwVer = existsSync(pwBase) ? readdirSync(pwBase).filter((d) => existsSync(path.join(pwBase, d, 'node_modules/playwright-core'))).sort().at(-1) : undefined
    if (!pwVer) throw new Error(`Playwright not found under ${pwBase}.`)
    const { chromium } = createRequire(import.meta.url)(path.join(pwBase, pwVer, 'node_modules/playwright-core')) as { chromium: { launch: (o: Record<string, unknown>) => Promise<PlaywrightBrowser> } }
    sharedBrowser = await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio',
        '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        '--auto-accept-this-tab-capture', '--js-flags=--no-concurrent-marking',
        ...(process.platform === 'linux'
          ? ['--enable-unsafe-swiftshader', '--disable-gpu', '--disable-lcd-text', '--font-render-hinting=none']
          : ['--use-angle=metal', '--enable-gpu', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu']),
        ...(bridgeMeta.spki ? [`--ignore-certificate-errors-spki-list=${bridgeMeta.spki}`] : []),
      ],
    })
  }

  function commitFrame(st: SlotState, bytes: Buffer): Buffer {
    const hash = Bun.hash(bytes)
    st.status = 'ready'; st.error = undefined
    if (hash !== st.frameHash) { st.frameHash = hash; st.frameBase64 = bytes.toString('base64'); pushSlot(st, true) }
    return bytes
  }

  async function captureSlotFrame(st: SlotState, preferInProcess = true): Promise<Buffer | null> {
    if (!bridgeMeta) return null
    const shotPage = async () => {
      if (!st.page) return null
      try { const b = await st.page.screenshot({ type: 'png' }); return b.byteLength > 1000 ? commitFrame(st, b) : null } catch { return null }
    }
    if (preferInProcess) { const b = await shotPage(); if (b) return b }
    if (st.simId) {
      const out = `/tmp/disposabl-canvas-${canvasPort}-${st.slot.id}.png`
      if ((await runSim(st.simId, ['screenshot', out], 12000)).ok && existsSync(out)) {
        const bytes = Buffer.from(await Bun.file(out).arrayBuffer())
        if (bytes.byteLength > 1000) return commitFrame(st, bytes)
      }
    }
    return preferInProcess ? null : shotPage()
  }

  async function waitForSimId(page: PlaywrightPage, timeoutMs = 15000): Promise<string | null> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try { const m = (await page.title()).match(/\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i); if (m) return m[1]! } catch {}
      await Bun.sleep(200)
    }
    return null
  }

  async function navigateSlot(st: SlotState, target: string | null, label?: string | null) {
    await ensureSharedBrowser()
    if (!sharedBrowser || !bridgeMeta) return
    st.status = 'booting'; st.error = undefined; st.appTarget = target
    st.appLabel = target ? (label || (/^\d+$/.test(target) ? `:${target}` : target)) : null
    pushSlot(st, false)
    try {
      if (st.context) { await st.context.close().catch(() => {}); st.context = st.page = undefined; st.simId = null }
      if (maxActive < SLOTS.length) {
        const active = [...slotStates.values()].filter((s) => s.context && s.slot.id !== st.slot.id)
          .sort((a, b) => (Number(Boolean(a.appTarget)) - Number(Boolean(b.appTarget))) || (a.lastUsedAt - b.lastUsedAt))
        while (active.length >= maxActive) {
          const v = active.shift()!; await v.context?.close().catch(() => {}); v.context = v.page = undefined; v.simId = null
          if (v.status === 'ready') { v.status = 'standby'; pushSlot(v, false) }
        }
      }
      st.context = await sharedBrowser.newContext({ viewport: { width: 460, height: 920 }, ignoreHTTPSErrors: true, deviceScaleFactor: resolution === 'low' ? 1 : 2 })
      st.page = await st.context.newPage(); st.lastUsedAt = Date.now(); await st.page.bringToFront()
      await st.page.goto(buildTargetUrl(bridgeMeta, st.slot, st.posture, target), { waitUntil: 'domcontentloaded', timeout: 30000 })
      st.simId = await waitForSimId(st.page, 18000)
      if (st.simId && target) {
        await Bun.sleep(600)
        for (let a = 0; a < 2; a++) {
          if ((await runSim(st.simId, ['wait', 'ready', '--max-ms', '20000'], 25000)).ok) break
          const nextId = await waitForSimId(st.page, 3000); if (nextId && nextId !== st.simId) st.simId = nextId
          await Bun.sleep(800)
        }
      } else await Bun.sleep(1800)
      await captureSlotFrame(st)
      if (st.simId) { const err = await runSim(st.simId, ['get', 'errors', '5'], 8000); st.lastErrors = (err.stdout || err.stderr).trim() || 'no errors captured' }
      st.lastUsedAt = Date.now()
    } catch (err) {
      st.status = 'error'; st.error = err instanceof Error ? err.message.slice(0, 140) : String(err); pushSlot(st, false)
    }
  }

  const ensureSlotActive = async (st: SlotState) => {
    if (st.context && st.simId && st.status === 'ready') { st.lastUsedAt = Date.now(); return true }
    await navigateSlot(st, st.appTarget, st.appLabel)
    return Boolean(st.simId)
  }

  async function applyPosture(s: SlotState, posture: Posture) {
    s.posture = posture; s.ptW = posture === 'closed' ? 466 : 951; s.ptH = posture === 'closed' ? 678 : 669
    if (await ensureSlotActive(s) && s.simId && bridgeMeta) {
      const res = await runSim(s.simId, ['device', 'posture', posture])
      await Bun.sleep(260); await captureSlotFrame(s)
      return { ok: res.ok, output: res.stdout || res.stderr }
    }
    return { ok: false, output: `slot '${s.slot.id}' failed to activate` }
  }

  let shuttingDown = false
  async function handleShutdown() {
    if (shuttingDown) return; shuttingDown = true
    if (sharedBrowser) { await sharedBrowser.close().catch(() => {}); sharedBrowser = null }
    for (const p of [...tunnels.keys()]) stopTunnel(p, { closeReason: 'Disposabl Canvas stopped' })
    process.exit(0)
  }
  process.on('SIGINT', handleShutdown); process.on('SIGTERM', handleShutdown)
  setInterval(() => { if (clients.size && focusedSlotId) { const st = slotStates.get(focusedSlotId); if (st?.status === 'ready') void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s, true)) } }, 600)
  setInterval(() => { if (clients.size) for (const st of slotStates.values()) if (st.slot.id !== focusedSlotId && st.status === 'ready') void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s, true)) }, 4000)

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Disposabl · 10-Device Canvas</title>
<style>
:root{--bg:#141418;--dot:rgba(255,255,255,.085);--panel:rgba(24,24,30,.94);--panel-border:rgba(255,255,255,.11);--section-bg:rgba(255,255,255,.025);--section-border:rgba(255,255,255,.09);--text:#f4f4f7;--muted:#9898a8;--accent:#0d99ff;--accent-soft:rgba(13,153,255,.18);--ios:#38bdf8;--android:#4ade80;--duo:#c084fc;--bezel:#0a0a0d;--bezel-ring:rgba(255,255,255,.16);--shadow:0 26px 64px rgba(0,0,0,.55)}
body.light{--bg:#eaebef;--dot:rgba(0,0,0,.11);--panel:rgba(255,255,255,.94);--panel-border:rgba(0,0,0,.1);--section-bg:rgba(255,255,255,.45);--section-border:rgba(0,0,0,.09);--text:#16161a;--muted:#606070;--bezel:#18181f;--bezel-ring:rgba(0,0,0,.2);--shadow:0 20px 50px rgba(15,23,42,.18)}
*{box-sizing:border-box;user-select:none}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Inter","SF Pro Text",sans-serif;-webkit-font-smoothing:antialiased}
#viewport{position:fixed;inset:0;overflow:hidden;cursor:grab;background:var(--bg) radial-gradient(circle,var(--dot) 1.25px,transparent 1.25px);background-size:24px 24px}#viewport.panning{cursor:grabbing}
#world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}
.section-box{position:absolute;border-radius:28px;background:var(--section-bg);border:1.5px solid var(--section-border);pointer-events:none}
.section-label{position:absolute;top:-40px;left:4px;display:inline-flex;align-items:center;gap:8px;font:700 13px/1 inherit;color:var(--text);background:var(--panel);border:1px solid var(--panel-border);padding:6px 14px;border-radius:999px;backdrop-filter:blur(14px)}
.section-dot{width:8px;height:8px;border-radius:999px}.device-frame{position:absolute;display:flex;flex-direction:column}
.device-frame.selected .bezel{outline:2.5px solid var(--accent);outline-offset:6px}.device-frame.interactive .bezel{outline:3px solid #22c55e;outline-offset:6px}
.frame-header{height:38px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 4px;cursor:move}
.frame-title-wrap,.frame-actions{display:flex;align-items:center;gap:6px;min-width:0}.frame-actions{gap:4px;flex-shrink:0}
.live-dot{width:7px;height:7px;border-radius:999px;background:#64748b;flex-shrink:0}.live-dot.booting{background:#f59e0b;animation:pulse 1s ease-in-out infinite}.live-dot.ready{background:#22c55e;box-shadow:0 0 8px rgba(34,197,94,.7)}.live-dot.standby{background:#38bdf8;box-shadow:0 0 6px rgba(56,189,248,.55)}.live-dot.error{background:#ef4444}
@keyframes pulse{0%,100%{opacity:.35}50%{opacity:1}}@keyframes spin{to{transform:rotate(360deg)}}@keyframes ripple{to{transform:translate(-50%,-50%) scale(1.7);opacity:0}}
.platform-pill{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;padding:2px 6px;border-radius:6px;flex-shrink:0}.platform-pill.ios{background:rgba(56,189,248,.16);color:var(--ios)}.platform-pill.android{background:rgba(74,222,128,.16);color:var(--android)}.platform-pill.duo{background:rgba(192,132,252,.18);color:var(--duo)}
.app-pill{font-size:10px;font-weight:600;padding:2px 6px;border-radius:6px;background:rgba(128,128,150,.16);color:var(--muted);white-space:nowrap}.app-pill.loaded{background:var(--accent-soft);color:var(--accent)}
.frame-title{font-size:13px;font-weight:600;white-space:nowrap}.frame-spec{font-size:11px;color:var(--muted);white-space:nowrap}
.mini-btn{appearance:none;border:1px solid var(--panel-border);background:var(--panel);color:var(--text);font:600 11px/1.2 inherit;padding:3px 7px;border-radius:7px;cursor:pointer}.mini-btn:hover,.mini-btn.active{border-color:var(--accent);color:var(--accent)}.mini-btn.active{background:var(--accent-soft)}
.bezel{position:relative;padding:10px;border-radius:34px;background:var(--bezel);border:1.5px solid var(--bezel-ring);box-shadow:var(--shadow);transition:width .2s,height .2s}.bezel.tablet{border-radius:26px;padding:12px}.bezel.foldable{border-radius:24px}
.screen-wrap{position:relative;width:100%;height:100%;border-radius:24px;overflow:hidden;background:#121218}.bezel.tablet .screen-wrap{border-radius:16px}.bezel.foldable .screen-wrap{border-radius:14px}
.screen-wrap img.screen{display:block;width:100%;height:100%;object-fit:cover;pointer-events:none}.device-frame.interactive .screen-wrap{cursor:pointer}
.stage-overlay{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:var(--muted);font-size:12px;background:rgba(16,16,22,.82);padding:16px;text-align:center}.stage-overlay.hidden{display:none}
.spinner{width:22px;height:22px;border-radius:999px;border:2px solid var(--panel-border);border-top-color:var(--accent);animation:spin .75s linear infinite}
.enter-hint{position:absolute;bottom:14px;left:50%;transform:translateX(-50%) translateY(4px);opacity:0;transition:opacity .15s,transform .15s;background:rgba(16,16,22,.92);color:#fff;font-size:11px;font-weight:600;padding:5px 11px;border-radius:999px;border:1px solid rgba(255,255,255,.16);pointer-events:none;white-space:nowrap;z-index:6}
.screen-wrap:hover .enter-hint{opacity:1;transform:translateX(-50%)}.device-frame.interactive .enter-hint{display:none}
.tap-ripple{position:absolute;width:28px;height:28px;border-radius:999px;border:2px solid #22c55e;background:rgba(34,197,94,.25);transform:translate(-50%,-50%) scale(.5);pointer-events:none;z-index:10;animation:ripple .4s ease-out forwards}
#topbar{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:100;display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:14px;background:var(--panel);border:1px solid var(--panel-border);backdrop-filter:blur(18px);box-shadow:0 12px 32px rgba(0,0,0,.34);max-width:calc(100vw - 24px);flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:7px;padding:0 6px 0 4px;font-size:13px;font-weight:700;white-space:nowrap}.brand-dot{width:9px;height:9px;border-radius:999px;background:#22c55e;box-shadow:0 0 10px rgba(34,197,94,.7)}.sep{width:1px;height:20px;background:var(--panel-border)}
.seg{display:inline-flex;background:rgba(128,128,150,.12);padding:2px;border-radius:9px;gap:2px}.seg button,.tool-btn{appearance:none;border:0;background:transparent;color:var(--muted);font:600 12px/1 inherit;padding:5px 9px;border-radius:7px;cursor:pointer;white-space:nowrap}.seg button:hover,.tool-btn:hover{color:var(--text)}.seg button.active{background:var(--accent);color:#fff}.tool-btn{border:1px solid var(--panel-border);color:var(--text)}
.app-input{width:112px;padding:5px 8px;border-radius:7px;font-size:12px;border:1px solid var(--panel-border);background:rgba(128,128,150,.12);color:var(--text);user-select:text}
#hud{position:fixed;bottom:14px;left:14px;right:14px;z-index:100;display:flex;align-items:center;justify-content:space-between;pointer-events:none}
.hud-pill{pointer-events:auto;display:inline-flex;align-items:center;gap:8px;padding:7px 12px;border-radius:12px;background:var(--panel);border:1px solid var(--panel-border);backdrop-filter:blur(18px);font-size:12px;color:var(--muted);box-shadow:0 8px 24px rgba(0,0,0,.25)}.hud-pill strong{color:var(--text)}.zoom-val{min-width:44px;text-align:center;font-weight:700;color:var(--text);font-variant-numeric:tabular-nums}
#interact-banner{display:none;position:fixed;bottom:62px;left:50%;transform:translateX(-50%);z-index:110;background:rgba(22,163,74,.94);color:#fff;font-size:12px;font-weight:600;padding:7px 14px;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,.35);align-items:center;gap:10px}#interact-banner.show{display:inline-flex}#interact-banner button{border:0;background:rgba(255,255,255,.22);color:#fff;font:700 11px/1 inherit;padding:3px 9px;border-radius:999px;cursor:pointer}
</style></head><body>
<div id="topbar">
  <div class="brand"><span class="brand-dot"></span><span>Disposabl Canvas</span></div><div class="sep"></div>
  <div class="seg" id="filter-seg"><button data-filter="all" class="active">All (10)</button><button data-filter="ios">iOS (4)</button><button data-filter="android">Android (4)</button><button data-filter="duo">iPhone Duo (2)</button></div><div class="sep"></div>
  <input id="app-target-input" class="app-input" placeholder="Port (e.g. 3100)" value="${appTarget ?? ''}" />
  <button id="load-app-btn" class="tool-btn">Load App</button><button id="clear-app-btn" class="tool-btn">Blank</button><div class="sep"></div>
  <button id="refresh-all-btn" class="tool-btn">↻ Refresh</button><button id="fit-btn" class="tool-btn">Fit All</button><button id="bg-btn" class="tool-btn">Dark</button>
</div>
<div id="interact-banner"><span id="interact-label">Interacting with device</span><button id="exit-interact-btn">Done (Esc)</button></div>
<div id="viewport"><div id="world"></div></div>
<div id="hud">
  <div class="hud-pill"><strong id="boot-status">Booting 10 simulators...</strong><span>·</span><span>Disposabl Canvas · 10 Live Simulators</span><span>·</span><span>Double-click any device to tap/swipe/type · Esc exit</span></div>
  <div class="hud-pill"><button class="mini-btn" id="zoom-out">−</button><span class="zoom-val" id="zoom-val">40%</span><button class="mini-btn" id="zoom-in">+</button><button class="mini-btn" id="zoom-100">100%</button><button class="mini-btn" id="reset-layout">Reset</button></div>
</div>
<script>
const SLOTS=${JSON.stringify(SLOTS)},$=id=>document.getElementById(id),viewport=$('viewport'),world=$('world'),zoomVal=$('zoom-val'),bootStatus=$('boot-status'),interactBanner=$('interact-banner'),interactLabel=$('interact-label'),appTargetInput=$('app-target-input');
const state={filter:'all',tx:40,ty:90,scale:.4,selectedId:null,interactiveId:null,positions:{},slots:{}},frames=new Map(),sections=[];let ws;
const getLogicalDims=s=>{const p=state.slots[s.id]?.posture??s.posture;return s.foldable?(p==='closed'?{ptW:466,ptH:678}:{ptW:951,ptH:669}):{ptW:s.ptW,ptH:s.ptH}};
const getVisualDims=s=>{const{ptW,ptH}=getLogicalDims(s),h=s.device.startsWith('ipad')?690:(s.foldable?520:660);return{w:Math.round(ptW*(h/ptH))+20,h:Math.round(h)+20}};
const getFiltered=()=>state.filter==='all'?SLOTS:SLOTS.filter(d=>d.platform===state.filter);
const sendWs=o=>{if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify(o))};
function connectWs(){ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.type==='snapshot')m.items.forEach(applySlotUpdate);else if(m.type==='slot')applySlotUpdate(m);updateBootCounter()};ws.onclose=()=>setTimeout(connectWs,1200)}
function applySlotUpdate(msg){
  const prev=state.slots[msg.id]||{},postureChanged=msg.posture&&prev.posture&&msg.posture!==prev.posture;
  const cur=state.slots[msg.id]={...prev,...msg,frame:msg.frame!==undefined?msg.frame:prev.frame},e=frames.get(msg.id);if(!e)return;
  e.dot.className='live-dot '+cur.status;e.appPill.textContent=cur.appLabel||'Blank';e.appPill.className='app-pill'+(cur.appLabel?' loaded':'');
  if(cur.frame){e.img.src='data:image/png;base64,'+cur.frame;e.overlay.classList.add('hidden')}
  else if(cur.status==='booting'){e.overlay.classList.remove('hidden');e.overlay.innerHTML='<div class="spinner"></div><span>Starting '+e.slot.name+'...</span>'}
  else if(cur.status==='error'){e.overlay.classList.remove('hidden');e.overlay.innerHTML='<span style="color:#f87171;font-weight:600">Error</span><span>'+(cur.error||'')+'</span>'}
  if(cur.posture&&e.slot.foldable){e.header.querySelectorAll('[data-posture]').forEach(b=>b.classList.toggle('active',b.dataset.posture===cur.posture));e.specEl.textContent=(cur.posture==='closed'?'466×678':'951×669')+' · '+cur.posture;if(postureChanged){const d=getVisualDims(e.slot);e.bezel.style.width=d.w+'px';e.bezel.style.height=d.h+'px'}}
}
function updateBootCounter(){const v=getFiltered(),ready=v.filter(s=>['ready','standby'].includes(state.slots[s.id]?.status)).length,live=v.filter(s=>state.slots[s.id]?.status==='ready').length;bootStatus.textContent=ready>=v.length?(live<ready?ready+'/'+v.length+' Ready ('+live+' Live)':ready+'/'+v.length+' Live'):'Booting '+ready+'/'+v.length+'...'}
function computeLayout(slots){const groups=[{list:slots.filter(d=>d.platform==='ios'),title:'iOS Simulators',color:'var(--ios)'},{list:slots.filter(d=>d.platform==='android'),title:'Android Emulators',color:'var(--android)'},{list:slots.filter(d=>d.platform==='duo'),title:'Foldable iPhone Duos',color:'var(--duo)'}],layout={},sectionBoxes=[];let cursorY=40;for(const g of groups){if(!g.list.length)continue;let x=56,y=cursorY+56,rowH=0,maxX=0;for(const s of g.list){const d=getVisualDims(s);layout[s.id]={x,y};maxX=Math.max(maxX,x+d.w);x+=d.w+48;rowH=Math.max(rowH,d.h+42)}const endY=y+rowH+56;sectionBoxes.push({title:g.title+' ('+g.list.length+')',color:g.color,x:0,y:cursorY,w:Math.max(maxX+56,880),h:endY-cursorY});cursorY=endY+96}return{layout,sectionBoxes}}
function applyTransform(){world.style.transform='translate('+state.tx+'px,'+state.ty+'px) scale('+state.scale+')';const step=Math.max(12,24*state.scale);viewport.style.backgroundSize=step+'px '+step+'px';viewport.style.backgroundPosition=(state.tx%step)+'px '+(state.ty%step)+'px';zoomVal.textContent=Math.round(state.scale*100)+'%'}
function fitAll(){let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;for(const s of getFiltered()){const p=state.positions[s.id];if(!p)continue;const d=getVisualDims(s);minX=Math.min(minX,p.x-56);minY=Math.min(minY,p.y-84);maxX=Math.max(maxX,p.x+d.w+56);maxY=Math.max(maxY,p.y+d.h+72)}if(!isFinite(minX))return;const vw=innerWidth,vh=innerHeight-130,sc=Math.max(.14,Math.min(1,Math.min(vw/(maxX-minX),vh/(maxY-minY))*.94));state.scale=sc;state.tx=(vw-(maxX-minX)*sc)/2-minX*sc;state.ty=76+(vh-(maxY-minY)*sc)/2-minY*sc;applyTransform()}
function zoomAt(f,cx,cy){const p=state.scale,n=Math.max(.12,Math.min(2.4,p*f)),r=n/p;state.tx=cx-(cx-state.tx)*r;state.ty=cy-(cy-state.ty)*r;state.scale=n;applyTransform()}
function setInteractive(id){if(state.interactiveId&&frames.has(state.interactiveId))frames.get(state.interactiveId).el.classList.remove('interactive');state.interactiveId=id;sendWs({type:'focus',id:id??null});if(id&&frames.has(id)){const e=frames.get(id);e.el.classList.add('interactive','selected');state.selectedId=id;interactLabel.textContent='Live control: '+e.slot.name+' (tap, drag to scroll, type)';interactBanner.classList.add('show')}else interactBanner.classList.remove('show')}
function mapPt(e,cx,cy){const r=e.screenWrap.getBoundingClientRect(),{ptW,ptH}=getLogicalDims(e.slot),rx=Math.max(0,Math.min(1,(cx-r.left)/r.width)),ry=Math.max(0,Math.min(1,(cy-r.top)/r.height));return{x:Math.round(rx*ptW),y:Math.round(ry*ptH),rx,ry}}
function showRipple(w,rx,ry){const r=document.createElement('div');r.className='tap-ripple';r.style.left=rx*100+'%';r.style.top=ry*100+'%';w.appendChild(r);setTimeout(()=>r.remove(),420)}
function buildWorld(reset=false){
  const slots=getFiltered(),{layout,sectionBoxes}=computeLayout(slots);sections.splice(0).forEach(s=>s.remove());
  for(const b of sectionBoxes){const el=document.createElement('div');el.className='section-box';Object.assign(el.style,{left:b.x+'px',top:b.y+'px',width:b.w+'px',height:b.h+'px'});el.innerHTML='<div class="section-label"><span class="section-dot" style="background:'+b.color+'"></span>'+b.title+'</div>';world.appendChild(el);sections.push(el)}
  const vis=new Set(slots.map(s=>s.id));for(const[id,e]of frames)e.el.style.display=vis.has(id)?'flex':'none';
  for(const slot of slots){
    if(reset||!state.positions[slot.id])state.positions[slot.id]={...layout[slot.id]};
    const pos=state.positions[slot.id],dims=getVisualDims(slot);let e=frames.get(slot.id);
    if(!e){
      const el=document.createElement('div');el.className='device-frame';const header=document.createElement('div');header.className='frame-header';
      header.innerHTML='<div class="frame-title-wrap"><span class="live-dot"></span><span class="platform-pill '+slot.platform+'">'+slot.platform+'</span><span class="frame-title">'+slot.name+'</span><span class="app-pill">Blank</span><span class="frame-spec">'+slot.spec+'</span></div><div class="frame-actions"></div>';
      const dot=header.querySelector('.live-dot'),appPill=header.querySelector('.app-pill'),specEl=header.querySelector('.frame-spec'),actions=header.querySelector('.frame-actions');
      const mkBtn=(txt,fn,extra='')=>{const b=document.createElement('button');b.className='mini-btn'+extra;b.textContent=txt;b.onclick=ev=>{ev.stopPropagation();fn(b)};actions.appendChild(b);return b};
      if(slot.foldable)for(const p of['closed','book','open','laptop','tent'])mkBtn(p,()=>sendWs({type:'posture',id:slot.id,posture:p}),slot.posture===p?' active':'').dataset.posture=p;
      mkBtn('↻',()=>sendWs({type:'refresh',id:slot.id}));mkBtn('Interact',()=>setInteractive(state.interactiveId===slot.id?null:slot.id));
      const bezel=document.createElement('div');bezel.className='bezel'+(slot.device.startsWith('ipad')?' tablet':slot.foldable?' foldable':'');
      const screenWrap=document.createElement('div');screenWrap.className='screen-wrap';const img=document.createElement('img');img.className='screen';img.draggable=false;
      const overlay=document.createElement('div');overlay.className='stage-overlay';overlay.innerHTML='<div class="spinner"></div><span>Starting '+slot.name+'...</span>';
      const hint=document.createElement('div');hint.className='enter-hint';hint.textContent='Double-click to drive '+slot.name;let downPt=null;
      screenWrap.onmousedown=ev=>{if(state.interactiveId!==slot.id)return;ev.stopPropagation();downPt=mapPt(e,ev.clientX,ev.clientY)};
      screenWrap.onmouseup=ev=>{if(state.interactiveId!==slot.id||!downPt)return;ev.stopPropagation();const up=mapPt(e,ev.clientX,ev.clientY);showRipple(screenWrap,up.rx,up.ry);Math.hypot(up.x-downPt.x,up.y-downPt.y)<12?sendWs({type:'tap',id:slot.id,x:up.x,y:up.y}):sendWs({type:'swipe',id:slot.id,x1:downPt.x,y1:downPt.y,x2:up.x,y2:up.y});downPt=null};
      screenWrap.addEventListener('wheel',ev=>{if(state.interactiveId!==slot.id||ev.ctrlKey||ev.metaKey)return;ev.preventDefault();ev.stopPropagation();const pt=mapPt(e,ev.clientX,ev.clientY),dy=Math.max(-280,Math.min(280,-ev.deltaY*1.4));if(Math.abs(dy)>10)sendWs({type:'swipe',id:slot.id,x1:pt.x,y1:pt.y,x2:pt.x,y2:Math.round(pt.y+dy)})},{passive:false});
      screenWrap.onclick=ev=>{ev.stopPropagation();if(state.interactiveId===slot.id)return;frames.forEach(f=>f.el.classList.remove('selected'));el.classList.add('selected');state.selectedId=slot.id;if(state.interactiveId)setInteractive(null)};
      screenWrap.ondblclick=ev=>{ev.stopPropagation();setInteractive(slot.id);if(state.scale<.72){const p=state.positions[slot.id],d=getVisualDims(slot);state.scale=.88;state.tx=innerWidth/2-(p.x+d.w/2)*state.scale;state.ty=innerHeight/2-(p.y+d.h/2)*state.scale;applyTransform()}};
      header.onmousedown=ev=>{if(ev.target.closest('button'))return;ev.stopPropagation();const sx=ev.clientX,sy=ev.clientY,ox=state.positions[slot.id].x,oy=state.positions[slot.id].y;const mv=m=>{state.positions[slot.id].x=ox+(m.clientX-sx)/state.scale;state.positions[slot.id].y=oy+(m.clientY-sy)/state.scale;el.style.left=state.positions[slot.id].x+'px';el.style.top=state.positions[slot.id].y+'px'};const up=()=>{removeEventListener('mousemove',mv);removeEventListener('mouseup',up)};addEventListener('mousemove',mv);addEventListener('mouseup',up)};
      screenWrap.append(img,overlay,hint);bezel.appendChild(screenWrap);el.append(header,bezel);world.appendChild(el);
      e={slot,el,header,dot,appPill,specEl,bezel,screenWrap,img,overlay};frames.set(slot.id,e);
    }
    e.el.style.left=pos.x+'px';e.el.style.top=pos.y+'px';e.bezel.style.width=dims.w+'px';e.bezel.style.height=dims.h+'px';
  }
  updateBootCounter();
}
let pan=false,px=0,py=0,ox=0,oy=0;
viewport.onmousedown=e=>{if(state.interactiveId&&e.target.closest('.device-frame.interactive'))return;if(state.interactiveId)setInteractive(null);pan=true;px=e.clientX;py=e.clientY;ox=state.tx;oy=state.ty;viewport.classList.add('panning')};
addEventListener('mousemove',e=>{if(!pan)return;state.tx=ox+e.clientX-px;state.ty=oy+e.clientY-py;applyTransform()});addEventListener('mouseup',()=>{pan=false;viewport.classList.remove('panning')});
viewport.addEventListener('wheel',e=>{if(state.interactiveId&&!e.ctrlKey&&!e.metaKey)return;e.preventDefault();if(e.ctrlKey||e.metaKey)zoomAt(Math.exp(-e.deltaY*.008),e.clientX,e.clientY);else{state.tx-=e.deltaX;state.ty-=e.deltaY;applyTransform()}},{passive:false});
addEventListener('keydown',e=>{if(document.activeElement===appTargetInput)return;if(e.key==='Escape')return setInteractive(null);if(state.interactiveId&&!e.metaKey&&!e.ctrlKey){e.preventDefault();if(e.key==='Backspace')sendWs({type:'key',id:state.interactiveId,key:'delete'});else if(e.key==='Enter')sendWs({type:'key',id:state.interactiveId,key:'return'});else if(e.key.length===1)sendWs({type:'type',id:state.interactiveId,text:e.key})}});
$('filter-seg').onclick=e=>{const b=e.target.closest('button[data-filter]');if(!b)return;document.querySelectorAll('#filter-seg button').forEach(x=>x.classList.remove('active'));b.classList.add('active');state.filter=b.dataset.filter;buildWorld(true);fitAll()};
$('load-app-btn').onclick=()=>{const t=appTargetInput.value.trim();if(t)fetch('/api/load',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({target:t,slots:state.selectedId?[state.selectedId]:state.filter})})};
$('clear-app-btn').onclick=()=>fetch('/api/clear',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slots:state.selectedId?[state.selectedId]:state.filter})});
$('refresh-all-btn').onclick=()=>sendWs({type:'refreshAll'});$('fit-btn').onclick=fitAll;$('reset-layout').onclick=()=>{buildWorld(true);fitAll()};
$('bg-btn').onclick=e=>{e.target.textContent=document.body.classList.toggle('light')?'Light':'Dark'};
$('zoom-in').onclick=()=>zoomAt(1.25,innerWidth/2,innerHeight/2);$('zoom-out').onclick=()=>zoomAt(.8,innerWidth/2,innerHeight/2);$('zoom-100').onclick=()=>{state.scale=1;applyTransform()};$('exit-interact-btn').onclick=()=>setInteractive(null);
buildWorld(true);fitAll();connectWs();
</script></body></html>`

  const server = Bun.serve<WsData>({
    port: canvasPort, hostname: canvasHost, idleTimeout: 120,
    async fetch(req, srv) {
      const url = new URL(req.url)
      if (url.pathname === '/ws') return srv.upgrade(req, { data: { kind: 'ui' } }) ? undefined : new Response('Upgrade failed', { status: 400 })
      if (url.pathname === '/tunnel') {
        const port = Number(url.searchParams.get('port') ?? 3100)
        if (!Number.isInteger(port) || port < 3000 || port > 9999 || port === canvasPort || port === bridgePort) return Response.json({ error: `Invalid tunnel port ${port}` }, { status: 400 })
        return srv.upgrade(req, { data: { kind: 'tunnel', port, tunnelId: url.searchParams.get('id')?.trim() || crypto.randomUUID() } }) ? undefined : new Response('Tunnel upgrade failed', { status: 400 })
      }
      if (url.pathname === '/health') {
        return Response.json({ ok: true, apiSim: true, canvasPort, bridgePort: bridgeMeta?.bridgePort ?? bridgePort, total: SLOTS.length, maxActive, clients: clients.size, tunnels: [...tunnels.keys()], items: [...slotStates.values()].map((s) => serializeSlot(s, false)) })
      }
      if ((url.pathname === '/api/load' || url.pathname === '/api/clear') && req.method === 'POST') {
        const isLoad = url.pathname === '/api/load'
        const body = (await req.json().catch(() => ({}))) as { target?: string; slots?: string | string[]; appName?: string }
        const target = isLoad ? body.target?.trim() : null
        if (isLoad && !target) return Response.json({ error: 'target port or URL is required' }, { status: 400 })
        const chosen = resolveSlots(body.slots)
        if (!chosen.length) return Response.json({ error: `slot '${String(body.slots)}' not found` }, { status: 404 })
        for (const st of chosen) { st.touched = true; st.loadGen++ }
        await runPool(chosen, (st) => enqueueSlot(st.slot.id, (s) => navigateSlot(s, target ?? null, isLoad ? body.appName : null)))
        const items = chosen.map((s) => serializeSlot(s, false))
        return Response.json(isLoad ? { ok: true, target, loaded: items } : { ok: true, cleared: items })
      }
      if (url.pathname === '/api/capture' && req.method === 'POST') {
        const body = (await req.json().catch(() => ({}))) as { dir?: string; outDir?: string; slots?: string | string[]; fresh?: boolean; includeData?: boolean }
        const chosen = resolveSlots(body.slots)
        if (!chosen.length) return Response.json({ error: `slot '${String(body.slots)}' not found` }, { status: 404 })
        const dir = body.dir || body.outDir || '/tmp/disposabl-canvas-shots'
        if (!body.includeData) mkdirSync(dir, { recursive: true })
        const files: Array<{ id: string; name: string; path: string; bytes: number; dataBase64?: string }> = []
        await runPool(chosen, (st) => enqueueSlot(st.slot.id, async (s) => {
          const bytes = s.context && s.simId ? await captureSlotFrame(s) : body.fresh || !s.frameBase64 ? ((await ensureSlotActive(s)) ? await captureSlotFrame(s) : null) : Buffer.from(s.frameBase64, 'base64')
          if (!bytes) return
          const out = path.join(dir, `${s.slot.id}.png`)
          if (!body.includeData) writeFileSync(out, bytes)
          files.push({ id: s.slot.id, name: s.slot.name, path: out, bytes: bytes.byteLength, ...(body.includeData ? { dataBase64: bytes.toString('base64') } : {}) })
        }))
        return Response.json({ ok: true, dir, files })
      }
      if (url.pathname === '/api/record' && req.method === 'POST') {
        const body = (await req.json().catch(() => ({}))) as { id?: string; output?: string; duration?: number; includeData?: boolean }
        const slotId = body.id || 'ios-17-pro', st = slotStates.get(slotId)
        if (!st) return Response.json({ error: `slot '${slotId}' not found` }, { status: 404 })
        const out = body.includeData ? `/tmp/disposabl-canvas-rec-${crypto.randomUUID()}.mp4` : path.resolve(body.output || '/tmp/disposabl-canvas.mp4')
        const duration = Math.max(2, Math.min(30, Number(body.duration ?? 5) || 5))
        mkdirSync(path.dirname(out), { recursive: true })
        let result: { ok: boolean; bytes: number; dataBase64?: string; error?: string } = { ok: false, bytes: 0 }
        try {
          await enqueueSlot(st.slot.id, async (s) => {
            if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) { result = { ok: false, bytes: 0, error: `slot '${slotId}' failed to activate` }; return }
            const rec = await runSim(s.simId, ['record', '--format', 'mp4', '--duration', String(duration), '--output', out], (duration + 25) * 1000)
            if (rec.ok && existsSync(out)) {
              const bytes = Buffer.from(await Bun.file(out).arrayBuffer())
              result = { ok: bytes.byteLength > 0, bytes: bytes.byteLength, ...(body.includeData && bytes.byteLength > 0 ? { dataBase64: bytes.toString('base64') } : {}), ...(bytes.byteLength === 0 ? { error: 'recorded file is empty' } : {}) }
            } else result = { ok: false, bytes: 0, error: (rec.stderr || rec.stdout || 'simulator record failed').trim() }
          })
        } finally { if (body.includeData) rmSync(out, { force: true }) }
        return result.ok ? Response.json({ ok: true, id: st.slot.id, path: body.includeData ? null : out, bytes: result.bytes, ...(result.dataBase64 ? { dataBase64: result.dataBase64 } : {}) }) : Response.json({ error: result.error || 'record failed' }, { status: 500 })
      }
      if (url.pathname === '/api/sim' && req.method === 'POST') {
        const body = (await req.json().catch(() => ({}))) as { id?: string; slots?: string | string[]; args?: unknown }
        const checked = validateSimArgs(body.args)
        if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 })
        const simArgs = checked.args
        const targets = body.slots !== undefined ? resolveSlots(body.slots) : slotStates.has(body.id || 'ios-17-pro') ? [slotStates.get(body.id || 'ios-17-pro')!] : []
        if (!targets.length) return Response.json({ error: `slot '${String(body.slots ?? body.id)}' not found` }, { status: 404 })
        const byId = new Map<string, { id: string; simId: string | null; ok: boolean; output: string }>()
        if (simArgs[0] === 'get' && simArgs[1] === 'errors') {
          await Promise.all(targets.map((st) => enqueueSlot(st.slot.id, async (s) => {
            const simId = s.simId
            if (simId && bridgeMeta) {
              const res = await runSim(simId, simArgs), out = (res.stdout || res.stderr).trim() || 'no errors captured'
              s.lastErrors = out; byId.set(s.slot.id, { id: s.slot.id, simId, ok: res.ok, output: out })
            } else byId.set(s.slot.id, { id: s.slot.id, simId: null, ok: true, output: s.lastErrors || '(standby — no errors captured)' })
          })))
        } else {
          await runPool(targets, (st) => enqueueSlot(st.slot.id, async (s) => {
            if (simArgs[0] === 'device' && simArgs[1] === 'posture' && POSTURES.has(simArgs[2] as Posture) && s.slot.foldable) {
              const pRes = await applyPosture(s, simArgs[2] as Posture); byId.set(s.slot.id, { id: s.slot.id, simId: s.simId, ok: pRes.ok, output: pRes.output }); return
            }
            if (!(await ensureSlotActive(s)) || !s.simId || !bridgeMeta) { byId.set(s.slot.id, { id: s.slot.id, simId: null, ok: false, output: `slot '${s.slot.id}' failed to activate` }); return }
            const res = await runSim(s.simId, simArgs)
            if (MUTATING_VERBS.has(simArgs[0]!)) { await Bun.sleep(150); await captureSlotFrame(s) }
            byId.set(s.slot.id, { id: s.slot.id, simId: s.simId, ok: res.ok, output: res.stdout || res.stderr })
          }))
        }
        const results = targets.map((t) => byId.get(t.slot.id)!)
        return Response.json({ ok: results.every((r) => r.ok), results, ...(results.length === 1 ? results[0] : {}) })
      }
      if (url.pathname === '/api/tunnel/stop' && req.method === 'POST') {
        const body = (await req.json().catch(() => ({}))) as { port?: number | string; clearSlots?: boolean; tunnelId?: string }
        const port = Number(body.port)
        if (!Number.isInteger(port) || port < 3000 || port > 9999) return Response.json({ error: `Invalid tunnel port ${body.port}` }, { status: 400 })
        const expectedTunnelId = typeof body.tunnelId === 'string' && body.tunnelId ? body.tunnelId : undefined
        const current = tunnels.get(port)
        const ownedByOther = Boolean(expectedTunnelId && current && current.tunnelId !== expectedTunnelId)
        const disconnected = ownedByOther ? false : stopTunnel(port, { expectedTunnelId, closeReason: `Stopped tunnel for port ${port}` })
        const clearedSlots: string[] = []
        if (body.clearSlots !== false && !ownedByOther) {
          const matching = [...slotStates.values()].filter((st) => st.appTarget === String(port) || (() => { try { const u = new URL(st.appTarget || ''); return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && Number(u.port) === port } catch { return false } })())
          const genById = new Map<string, number>()
          for (const st of matching) {
            st.touched = true
            genById.set(st.slot.id, ++st.loadGen)
            clearedSlots.push(st.slot.id)
          }
          // Clear matching slots asynchronously through the bounded pool with a generation guard so responses return immediately and newer loads are never clobbered.
          if (matching.length) void runPool(matching, (st) => enqueueSlot(st.slot.id, async (s) => { if (s.loadGen === genById.get(s.slot.id)) await navigateSlot(s, null, null) }))
        }
        return Response.json({ ok: true, port, disconnected, clearedSlots, tunnels: [...tunnels.keys()] })
      }
      if (url.pathname === '/api/stop' && req.method === 'POST') { setTimeout(() => void handleShutdown(), 50); return Response.json({ ok: true }) }
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
        if (ws.data?.kind === 'tunnel') {
          try { startTunnel(ws.data.port, ws.data.tunnelId, ws) }
          catch (err) { ws.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : String(err) })); ws.close(1011, 'tunnel bind failed') }
          return
        }
        clients.add(ws)
        ws.send(JSON.stringify({ type: 'snapshot', items: [...slotStates.values()].map((st) => serializeSlot(st, true)) }))
      },
      close(ws) { if (ws.data?.kind === 'tunnel') stopTunnel(ws.data.port, { expectedWs: ws }); else clients.delete(ws) },
      async message(ws, raw) {
        try {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>
          if (ws.data?.kind === 'tunnel') {
            if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return }
            if (msg.type === 'res' && typeof msg.id === 'string') {
              const entry = tunnels.get(ws.data.port), pending = entry?.pending.get(msg.id)
              if (pending) {
                entry!.pending.delete(msg.id); clearTimeout(pending.timer)
                const resHeaders = new Headers()
                for (const [k, v] of Object.entries((msg.headers ?? {}) as Record<string, string>)) if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === 'string') resHeaders.set(k, v)
                pending.resolve(new Response(typeof msg.bodyBase64 === 'string' && msg.bodyBase64 ? Buffer.from(msg.bodyBase64, 'base64') : null, { status: Number(msg.status ?? 200), headers: resHeaders }))
              }
            }
            return
          }
          if (msg.type === 'refreshAll') { for (const st of slotStates.values()) void enqueueSlot(st.slot.id, (s) => captureSlotFrame(s)); return }
          if (msg.type === 'focus') { focusedSlotId = msg.id ? String(msg.id) : null; if (focusedSlotId && slotStates.has(focusedSlotId)) void enqueueSlot(focusedSlotId, (s) => captureSlotFrame(s)); return }
          const st = slotStates.get(String(msg.id ?? ''))
          if (!st || !bridgeMeta) return
          await enqueueSlot(st.slot.id, async (s) => {
            if (msg.type === 'refresh') { if (await ensureSlotActive(s)) await captureSlotFrame(s); return }
            if (msg.type === 'posture' && POSTURES.has(String(msg.posture) as Posture)) { await applyPosture(s, String(msg.posture) as Posture); return }
            if (!(await ensureSlotActive(s)) || !s.simId) return
            const actions: Record<string, [string[], number]> = {
              tap: [['do', 'tap', String(msg.x), String(msg.y)], 120],
              swipe: [['do', 'swipe', String(msg.x1), String(msg.y1), String(msg.x2), String(msg.y2)], 150],
              type: [['do', 'type', String(msg.text)], 100],
              key: [['do', 'key', String(msg.key)], 100],
            }
            const action = actions[String(msg.type)]
            if (action) { await runSim(s.simId, action[0]); await Bun.sleep(action[1]); await captureSlotFrame(s) }
          })
        } catch {}
      },
    },
  })

  const canvasUrl = `http://localhost:${server.port}`
  console.log(`Disposabl Canvas running at ${canvasUrl} (4 iOS + 4 Android + 2 Foldable Duos)`)
  if (shouldOpen && process.platform === 'darwin') Bun.spawn(['open', canvasUrl], { stdout: 'ignore', stderr: 'ignore' })
  void (async () => {
    const appUp = appTarget ? await fetch(/^\d+$/.test(appTarget) ? `http://127.0.0.1:${appTarget}/` : appTarget, { signal: AbortSignal.timeout(1500) }).then((r) => r.status < 500, () => false) : false
    const initial = appUp ? appTarget : null
    await ensureSharedBrowser()
    const toBoot = maxActive < SLOTS.length ? [...slotStates.values()].filter((s) => PRIMARY_HOT_IDS.has(s.slot.id)) : [...slotStates.values()]
    if (maxActive < SLOTS.length) for (const s of slotStates.values()) if (!PRIMARY_HOT_IDS.has(s.slot.id)) { s.status = 'standby'; s.appTarget = initial; s.appLabel = appName }
    await runPool(toBoot, (st) => enqueueSlot(st.slot.id, async (s) => { if (!s.touched) await navigateSlot(s, initial, appName) }))
    console.log(`  Booted ${toBoot.length}/${SLOTS.length} simulators (maxActive=${maxActive}, ${initial ? `loaded ${initial}` : 'blank OS Home Screen'}).`)
  })()
}

if (import.meta.main) {
  const rawArgv = process.argv.slice(2)
  const CLI_SUBS = new Set(['status', 'load', 'clear', 'capture', 'record', 'stop', 'help', '-h', '--help'])
  const SERVER_FLAGS = new Set(['--port', '--host', '--app-port', '--app-name', '--bridge-port', '--resolution', '--max-active', '--no-open', '--open', '--project-root'])
  const first = rawArgv[0]
  const isCli = Boolean(first && first !== 'serve' && (CLI_SUBS.has(first) || SLOT_IDS.has(first) || SIM_VERBS.has(first) || first === '--slot' || first.startsWith('--slot=') || first === '--slots' || first.startsWith('--slots=') || (SERVER_FLAGS.has(first) && rawArgv.some((t) => CLI_SUBS.has(t) || SLOT_IDS.has(t) || SIM_VERBS.has(t)))))
  if (isCli) await runLocalCli(rawArgv)
  else startCanvasServer(rawArgv)
}
