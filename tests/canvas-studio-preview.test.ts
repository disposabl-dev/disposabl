import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clampSplitPercent,
  computeDraggedSplitPercent,
  DEFAULT_SPLIT_PCT,
} from '../apps/app/components/duo/splitMath'
import {
  computeStudioPollPlan,
  MAX_IDLE_ATTACH_ATTEMPTS,
  STUDIO_ATTACH_POLL_MS,
  STUDIO_PASSIVE_POLL_MS,
} from '../apps/app/lib/studioPoll'
import { resolveAppLiveUrl, type AppItem } from '../apps/app/lib/types'
import {
  buildEnsureStudioProxyCommand,
  CANVAS_STUDIO_FRAME_ANCESTORS,
  CANVAS_STUDIO_PROXY_SCRIPT,
  CANVAS_STUDIO_PROXY_VERSION,
} from '../packages/backend/convex/agent/canvasStudioProxy'
import {
  buildCanvasServiceHelperScript,
  buildCanvasStartCheckScript,
  buildCanvasStudioRefreshPreamble,
} from '../packages/backend/convex/agent/sandboxCore'
import {
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_VERSION,
} from '../packages/backend/convex/agent/toolchainSync'
import { buildTemplateSyncCommand } from '../packages/backend/convex/agent/sandbox'
import { SLOTS, viewportForSlot } from '../scripts/disposabl-canvas'

function pickPort(start = 8700): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryNext = (p: number) => {
      const srv = net.createServer()
      srv.once('error', () => {
        if (p < 9290) tryNext(p + 1)
        else reject(new Error('No free port'))
      })
      srv.listen(p, '127.0.0.1', () => {
        const addr = srv.address()
        const chosen = typeof addr === 'object' && addr ? addr.port : p
        srv.close(() => resolve(chosen))
      })
    }
    tryNext(start)
  })
}

async function waitForJson(url: string, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return await res.json()
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

describe('Preview liveUrl & 30/70 split layout helpers', () => {
  const baseApp: AppItem = {
    _id: 'app_1',
    name: 'Orbit',
    slug: 'orbit',
    url: 'https://orbit.disposabl.xyz',
    platforms: ['web', 'ios', 'android'],
    visibility: 'private',
    _creationTime: 1000,
    activePreviewCount: 0,
    lastActivityAt: 1000,
    deployments: [
      {
        _id: 'd1',
        platform: 'web',
        environment: 'production',
        status: 'success',
        type: 'native',
        commitSha: '1234567',
        url: 'https://orbit.disposabl.xyz',
        updatedAt: 1000,
      },
    ],
  }

  test('resolveAppLiveUrl prefers connected customDomain over production deployment and default url', () => {
    expect(resolveAppLiveUrl(baseApp)).toBe('https://orbit.disposabl.xyz')
    expect(resolveAppLiveUrl({ ...baseApp, customDomain: 'orbit.app' })).toBe('https://orbit.app')
    expect(
      resolveAppLiveUrl({ ...baseApp, deployments: [], url: 'https://fallback.disposabl.xyz' }),
    ).toBe('https://fallback.disposabl.xyz')
  })

  test('DuoContainer defaults to 30% chat / 70% preview and clamps percentage drags cleanly', () => {
    expect(DEFAULT_SPLIT_PCT).toBe(30)
    expect(clampSplitPercent(30)).toBe(30)
    expect(clampSplitPercent(10)).toBe(24)
    expect(clampSplitPercent(80)).toBe(55)
    expect(clampSplitPercent(Number.NaN)).toBe(30)
    expect(computeDraggedSplitPercent(30, 120, 1200)).toBe(40)
    expect(computeDraggedSplitPercent(30, -120, 1200)).toBe(24)
    expect(computeDraggedSplitPercent(30, 50, 0)).toBe(30)
  })

  test('computeStudioPollPlan retries unfinished standby attach with a bounded idle cap and stays passive once ready', () => {
    // Idle stopped sandbox does not poll
    expect(
      computeStudioPollPlan({
        running: false,
        boardReady: false,
        studioUrl: null,
        chatActive: false,
        studioPreviewOpen: false,
        idleAttachAttempts: 0,
      }),
    ).toEqual({ intervalMs: null, attach: false })

    // Idle running sandbox with studioUrl but boardReady: false retries attach until capped
    expect(
      computeStudioPollPlan({
        running: true,
        boardReady: false,
        studioUrl: 'https://preview.example',
        chatActive: false,
        studioPreviewOpen: true,
        idleAttachAttempts: 1,
      }),
    ).toEqual({ intervalMs: STUDIO_ATTACH_POLL_MS, attach: true })

    // Once idle retries hit cap, drops to 30s passive-only so Cubicle auto-pause fires
    expect(
      computeStudioPollPlan({
        running: true,
        boardReady: false,
        studioUrl: 'https://preview.example',
        chatActive: false,
        studioPreviewOpen: true,
        idleAttachAttempts: MAX_IDLE_ATTACH_ATTEMPTS,
      }),
    ).toEqual({ intervalMs: STUDIO_PASSIVE_POLL_MS, attach: false })

    // Once boardReady && studioUrl, stays passive-only even with preview open
    expect(
      computeStudioPollPlan({
        running: true,
        boardReady: true,
        studioUrl: 'https://preview.example',
        chatActive: false,
        studioPreviewOpen: true,
        idleAttachAttempts: 0,
      }),
    ).toEqual({ intervalMs: STUDIO_PASSIVE_POLL_MS, attach: false })

    // Active chat keeps retrying attach even past the idle attempt count
    expect(
      computeStudioPollPlan({
        running: true,
        boardReady: false,
        studioUrl: null,
        chatActive: true,
        studioPreviewOpen: true,
        idleAttachAttempts: MAX_IDLE_ATTACH_ATTEMPTS + 2,
      }),
    ).toEqual({ intervalMs: STUDIO_ATTACH_POLL_MS, attach: true })
  })

  test('disposabl-canvas simulator daemon retains only the 4 active Canvas mobile targets and sizes frameless 1:1 viewports cleanly', () => {
    expect(SLOTS.map((s) => s.id)).toEqual([
      'ios-17-pro',
      'and-pixel-10',
      'ios-duo-closed',
      'ios-duo-book',
    ])
    expect(viewportForSlot({ foldable: false })).toEqual({ width: 402, height: 874 })
    expect(viewportForSlot(SLOTS[0]!)).toEqual({ width: 402, height: 874 })
    expect(viewportForSlot(SLOTS[1]!)).toEqual({ width: 360, height: 808 })
    expect(viewportForSlot({ foldable: true }, 'closed')).toEqual({ width: 466, height: 678 })
    expect(viewportForSlot({ foldable: true }, 'book')).toEqual({ width: 951, height: 669 })
    expect(viewportForSlot({ foldable: true }, 'open')).toEqual({ width: 951, height: 669 })
    expect(viewportForSlot({ foldable: true }, 'laptop')).toEqual({ width: 669, height: 951 })
  })

  test('toolchainSync v14 runs Peach upgrade/install and Linux x64 native host install as peachd in CI mode, detects stale runtime, and passes bash -n', () => {
    expect(TOOLCHAIN_SYNC_VERSION).toBe('v14')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('peach_runtime_stale')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('PEACH_PENDING_FILE=')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('reload_pending_peach')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('if [ "$bridge_ok" -eq 1 ] && peach_runtime_current')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('as_sb env CI=1 timeout 180 "$peach_bin" upgrade')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('grep -Eq "Sign-in needed|needs a Peach sign-in"')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('env CI=1 HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY"')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('if [ "$(uname -m)" = "x86_64" ] && [ -n "$PEACH_KEY" ] && id peachd >/dev/null 2>&1; then')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('has_peach_native_host')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain(
      'timeout 180 sudo -u peachd -g "$SB_USER" -H env CI=1 HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY" PATH="/usr/local/bin:/usr/bin:/bin" /usr/local/bin/peach desktop install --native --yes',
    )
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('for sub in runtimes compilers kotlin cache desktop host; do')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('-print -quit')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('chown -hR "peachd:$SB_USER"')
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('[ ! -L "$SB_HOME/.peach/$sub" ]')
    const check = Bun.spawnSync(['bash', '-n'], {
      stdin: new TextEncoder().encode(SANDBOX_TOOLCHAIN_SYNC_SCRIPT),
    })
    expect(check.exitCode).toBe(0)
    const setupCheck = Bun.spawnSync(['bash', '-n', 'scripts/sandbox/setup-disposabl-sandbox.sh'])
    expect(setupCheck.exitCode).toBe(0)
  })

  test('buildTemplateSyncCommand avoids duplicate toolchain-sync when needsFullSetup delegates to setup script', () => {
    const full = buildTemplateSyncCommand({
      user: 'cubicle',
      needsFullSetup: true,
      setupSha: 'abc123',
      hasPeachKey: true,
    })
    expect(full).toContain('bash /tmp/setup-disposabl-sandbox.sh')
    expect(full).not.toContain("sudo '/usr/local/sbin/disposabl-toolchain-sync' --force --no-restart")

    const fast = buildTemplateSyncCommand({
      user: 'cubicle',
      needsFullSetup: false,
      setupSha: 'abc123',
      hasPeachKey: true,
    })
    expect(fast).not.toContain('bash /tmp/setup-disposabl-sandbox.sh')
    expect(fast).toContain("sudo '/usr/local/sbin/disposabl-toolchain-sync' --force --no-restart")
  })

  test('canvas idle refresh preamble checks canvasRoute, stream, canvasAuth, frameless, and peachState capabilities, bounds curl, stages as user, and passes bash -n', () => {
    const helper = buildCanvasServiceHelperScript()
    const preamble = buildCanvasStudioRefreshPreamble()
    const checkScript = buildCanvasStartCheckScript({
      provider: 'cubicle',
      peachKey: 'pk_test',
      triggerToolchainSync: true,
    })
    expect(helper).toContain('"canvasRoute":true')
    expect(helper).toContain('"stream":true')
    expect(helper).toContain('"canvasAuth":true')
    expect(helper).toContain('"frameless":true')
    expect(helper).toContain('"peachState":true')
    expect(helper).toContain('"/api/stream"')
    expect(helper).toContain('canvasAuth: true')
    expect(helper).toContain('"/api/canvas-auth"')
    expect(helper).toContain('frameless: true')
    expect(helper).toContain('peachState: true')
    expect(helper).toContain('canvas-reload.pending')
    expect(helper).toContain('canvas_disk_has_route_cap')
    expect(helper).toContain('--retry 1 --connect-timeout 5 --max-time 8 --retry-max-time 10')
    expect(helper).toContain('mktemp /tmp/.disposabl-canvas.ts.XXXXXX')
    expect(helper).not.toContain('sudo mktemp')
    expect(preamble).toContain('/run/peachd/daemon.json')
    expect(preamble).toContain('"canvasAuth":true')
    expect(preamble).toContain('"frameless":true')
    expect(preamble).toContain('"peachState":true')
    expect(preamble).toContain('nohup bash -c')
    expect(preamble).toContain(') >/dev/null 2>&1 || true')
    const checkHelper = Bun.spawnSync(['bash', '-n'], {
      stdin: new TextEncoder().encode(helper),
    })
    expect(checkHelper.exitCode).toBe(0)
    const check = Bun.spawnSync(['bash', '-n'], {
      stdin: new TextEncoder().encode(preamble),
    })
    expect(check.exitCode).toBe(0)
    const checkStart = Bun.spawnSync(['bash', '-n'], {
      stdin: new TextEncoder().encode(checkScript),
    })
    expect(checkStart.exitCode).toBe(0)
  })
})

describe('Sandbox Canvas Studio embed proxy', () => {
  test('proxies active @disposabl/kit board with iframe-safe CSP, injects token upstream, and restricts dev proxy ports', async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), 'dsp-studio-proxy-'))
    const boardPort = await pickPort(8810)
    const devPort = await pickPort(4350)
    const proxyPort = await pickPort(7710)
    const token = 'a'.repeat(48)

    const devServer = http.createServer((req, res) => {
      if (req.url === '/assets/app.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
        res.end('console.log("orbit-dev-asset");')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Frame-Options': 'DENY',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      })
      res.end(
        `<html><head><script src="/assets/app.js"></script></head><body>Dev app ${req.url}</body></html>`,
      )
    })
    await new Promise<void>((r) => devServer.listen(devPort, '127.0.0.1', () => r()))

    const boardServer = http.createServer((req, res) => {
      const host = String(req.headers.host || '')
      if (host !== `127.0.0.1:${boardPort}`) {
        res.writeHead(403)
        res.end('Forbidden Host')
        return
      }
      if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
        res.writeHead(403)
        res.end('Cross-site blocked')
        return
      }
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, appId: 'orbit' }))
        return
      }
      const cookieOk = String(req.headers.cookie || '').includes(`canvas_token_${boardPort}=${token}`)
      const headerOk = req.headers['x-canvas-token'] === token
      if (!cookieOk && !headerOk) {
        res.writeHead(401)
        res.end('Unauthorized')
        return
      }
      if (req.url === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Frame-Options': 'DENY',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Set-Cookie': `canvas_token_${boardPort}=${token}; HttpOnly; SameSite=Strict`,
        })
        res.end('<html><body>Mock Kit Canvas</body></html>')
        return
      }
      if (req.url === '/api/objects/screen.png') {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'X-Frame-Options': 'DENY',
          'Cross-Origin-Resource-Policy': 'same-origin',
        })
        res.end(Buffer.from('PNGDATA'))
        return
      }
      if (req.url === '/api/state') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Frame-Options': 'DENY' })
        res.end(JSON.stringify({ ok: true, devUrl: `http://127.0.0.1:${devPort}` }))
        return
      }
      if (req.url === '/api/dev-server/ensure' && req.method === 'POST') {
        if (req.headers['x-test-target'] === 'ios') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            devUrl: `http://127.0.0.1:${devPort}`,
            liveKind: 'peach',
            interactive: true,
            liveUrl: 'http://abc.runtime.localhost:7668/rn/4320',
          }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Frame-Options': 'DENY' })
        res.end(
          JSON.stringify({
            ok: true,
            devUrl: `http://127.0.0.1:${devPort}`,
            liveUrl: `http://127.0.0.1:${devPort}/pricing`,
            liveKind: 'web',
            interactive: true,
          }),
        )
        return
      }
      res.writeHead(404)
      res.end('Not found')
    })
    await new Promise<void>((r) => boardServer.listen(boardPort, '127.0.0.1', () => r()))

    const instDir = join(tmpHome, 'workspace', 'orbit', '.disposabl', 'canvas', 'orbit')
    mkdirSync(instDir, { recursive: true })
    writeFileSync(
      join(instDir, 'instance.json'),
      JSON.stringify({
        pid: process.pid,
        port: boardPort,
        url: `http://127.0.0.1:${boardPort}`,
        appId: 'orbit',
        authToken: token,
      }),
    )

    const scriptFile = join(tmpHome, 'proxy.mjs')
    writeFileSync(scriptFile, CANVAS_STUDIO_PROXY_SCRIPT, 'utf8')
    const proc = spawn(process.execPath, [scriptFile], {
      env: { ...process.env, HOME: tmpHome, CANVAS_STUDIO_PROXY_PORT: String(proxyPort) },
      stdio: 'ignore',
    })

    try {
      const base = `http://127.0.0.1:${proxyPort}`
      expect(CANVAS_STUDIO_PROXY_VERSION).toBe('v5')
      const health = (await waitForJson(`${base}/__proxy_health`)) as Record<string, unknown>
      expect(health).toMatchObject({
        ok: true,
        version: 'v5',
        boardReady: true,
        appId: 'orbit',
        port: boardPort,
      })

      // Cross-site iframe GET / works, strips X-Frame-Options, COOP/COEP/CORP, and Set-Cookie, sets frame-ancestors CSP
      const rootRes = await fetch(`${base}/`, {
        headers: {
          Origin: 'https://www.disposabl.dev',
          'Sec-Fetch-Site': 'cross-site',
        },
      })
      expect(rootRes.status).toBe(200)
      expect(await rootRes.text()).toContain('Mock Kit Canvas')
      expect(rootRes.headers.get('x-frame-options')).toBeNull()
      expect(rootRes.headers.get('cross-origin-opener-policy')).toBeNull()
      expect(rootRes.headers.get('cross-origin-embedder-policy')).toBeNull()
      expect(rootRes.headers.get('cross-origin-resource-policy')).toBeNull()
      expect(rootRes.headers.get('set-cookie')).toBeNull()
      expect(rootRes.headers.get('content-security-policy')).toBe(
        `frame-ancestors ${CANVAS_STUDIO_FRAME_ANCESTORS}`,
      )

      // Object image loads without browser cookies and without CORP restrictions
      const imgRes = await fetch(`${base}/api/objects/screen.png`, {
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      })
      expect(imgRes.status).toBe(200)
      expect(imgRes.headers.get('cross-origin-resource-policy')).toBeNull()
      expect(await imgRes.text()).toBe('PNGDATA')

      // Non-allowlisted dev port is rejected (SSRF protection)
      const blockedDev = await fetch(`${base}/__dev__/7670/`)
      expect(blockedDev.status).toBe(403)

      // /api/dev-server/ensure rewrites loopback devUrl/liveUrl and unlocks ONLY that devPort
      const ensureRes = await fetch(`${base}/api/dev-server/ensure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'web-desktop' }),
      })
      expect(ensureRes.status).toBe(200)
      expect(await ensureRes.json()).toMatchObject({
        ok: true,
        devUrl: `/__dev__/${devPort}`,
        liveUrl: `/__dev__/${devPort}/pricing`,
      })

      const devProxied = await fetch(`${base}/__dev__/${devPort}/pricing`)
      expect(devProxied.status).toBe(200)
      expect(await devProxied.text()).toContain('Dev app /pricing')
      expect(devProxied.headers.get('x-frame-options')).toBeNull()
      expect(devProxied.headers.get('cross-origin-opener-policy')).toBeNull()
      expect(devProxied.headers.get('cross-origin-embedder-policy')).toBeNull()
      expect(devProxied.headers.get('cross-origin-resource-policy')).toBeNull()
      expect(devProxied.headers.get('referrer-policy')).toBe('same-origin')

      const mobile = await fetch(`${base}/api/dev-server/ensure`, {
        method: 'POST',
        headers: { 'x-test-target': 'ios' },
      })
      expect(await mobile.json()).toEqual({
        devUrl: `/__dev__/${devPort}`,
        liveKind: 'remote-sandbox',
        interactive: false,
        liveUrl: null,
      })

      // Root-relative dev assets route to the active dev server even without a Referer header
      const assetRes = await fetch(`${base}/assets/app.js`)
      expect(assetRes.status).toBe(200)
      expect(await assetRes.text()).toContain('orbit-dev-asset')

      // /api/state also rewrites loopback devUrl for the Canvas toolbar "Open live app" link
      const stateRes = await fetch(`${base}/api/state`)
      expect(stateRes.status).toBe(200)
      expect(await stateRes.json()).toMatchObject({
        ok: true,
        devUrl: `/__dev__/${devPort}`,
      })
    } finally {
      proc.kill('SIGTERM')
      boardServer.close()
      devServer.close()
      rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  test('Cubicle reaches the guest interface only through the assigned preview host', async () => {
    const guest = Object.values(networkInterfaces()).flat().find(
      (addr) => addr?.family === 'IPv4' && !addr.internal,
    )?.address
    if (!guest) return
    const home = mkdtempSync(join(tmpdir(), 'dsp-studio-guest-'))
    const port = await pickPort(7740)
    const script = join(home, 'proxy.mjs')
    writeFileSync(script, CANVAS_STUDIO_PROXY_SCRIPT)
    const host = 'studio.preview.example'
    const proc = spawn(process.execPath, [script], {
      env: {
        ...process.env,
        HOME: home,
        CANVAS_STUDIO_PROXY_PORT: String(port),
        CANVAS_STUDIO_PROXY_PID_FILE: join(home, 'proxy.pid'),
        CANVAS_STUDIO_CUBICLE_HOST: host,
      },
      stdio: 'ignore',
    })
    try {
      const local = `http://127.0.0.1:${port}`
      const external = `http://${guest}:${port}`
      await waitForJson(`${local}/__proxy_health`)
      const headers = { Host: host, 'X-Forwarded-Proto': 'https' }
      expect((await fetch(external, { headers })).status).toBe(200)
      expect((await fetch(external)).status).toBe(403)
      expect((await fetch(external, { headers: { ...headers, Host: 'other.example' } })).status).toBe(403)
      expect((await fetch(`${external}/__proxy_select`, { headers, method: 'POST' })).status).toBe(403)
      expect((await fetch(`${local}/__proxy_select`, { method: 'POST' })).status).toBe(200)
    } finally {
      proc.kill('SIGTERM')
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('returns standby HTML and 503 for /api/* instead of serving old board while switching apps', async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), 'dsp-studio-switch-'))
    const oldBoardPort = await pickPort(8850)
    const oldDevPort = await pickPort(4380)
    const proxyPort = await pickPort(7760)
    const token = 'b'.repeat(48)

    const oldBoard = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, appId: 'orbit' }))
        return
      }
      if (req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<html><body>OLD ORBIT BOARD</body></html>')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, appId: 'orbit', devUrl: `http://127.0.0.1:${oldDevPort}` }))
    })
    await new Promise<void>((r) => oldBoard.listen(oldBoardPort, '127.0.0.1', () => r()))

    const oldInstDir = join(tmpHome, 'workspace', 'orbit', '.disposabl', 'canvas', 'orbit')
    mkdirSync(oldInstDir, { recursive: true })
    writeFileSync(
      join(oldInstDir, 'instance.json'),
      JSON.stringify({
        pid: process.pid,
        port: oldBoardPort,
        devPort: oldDevPort,
        url: `http://127.0.0.1:${oldBoardPort}`,
        appId: 'orbit',
        authToken: token,
      }),
    )

    // Create a second matching workspace with a no-op kit entry so maybeStartBoard succeeds without starting a real board
    const newWsDir = join(tmpHome, 'workspace', 'comet')
    const newKitDir = join(newWsDir, 'node_modules', '@disposabl', 'kit', 'canvas')
    mkdirSync(newKitDir, { recursive: true })
    writeFileSync(join(newKitDir, 'index.mjs'), 'export {};\n')
    writeFileSync(join(newWsDir, 'disposabl.json'), JSON.stringify({ slug: 'comet', name: 'Comet' }))

    const scriptFile = join(tmpHome, 'proxy.mjs')
    writeFileSync(scriptFile, CANVAS_STUDIO_PROXY_SCRIPT, 'utf8')
    const proc = spawn(process.execPath, [scriptFile], {
      env: { ...process.env, HOME: tmpHome, CANVAS_STUDIO_PROXY_PORT: String(proxyPort) },
      stdio: 'ignore',
    })

    try {
      const base = `http://127.0.0.1:${proxyPort}`
      const initial = (await waitForJson(`${base}/__proxy_health`)) as Record<string, unknown>
      expect(initial).toMatchObject({ ok: true, boardReady: true, appId: 'orbit' })

      const selectRes = await fetch(`${base}/__proxy_select`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appSlug: 'comet', repoName: 'comet', autoStart: true }),
      })
      expect(selectRes.status).toBe(200)
      expect(await selectRes.json()).toMatchObject({
        ok: true,
        boardReady: false,
        boardStarting: true,
        appId: null,
        devPort: null,
        workspaceFound: true,
      })

      // Main handler must serve STANDBY_HTML for GET / and 503 for /api/* (never OLD ORBIT BOARD)
      const rootRes = await fetch(`${base}/`)
      expect(rootRes.status).toBe(200)
      const rootHtml = await rootRes.text()
      expect(rootHtml).toContain('Starting Disposabl Canvas')
      expect(rootHtml).not.toContain('OLD ORBIT BOARD')

      const apiRes = await fetch(`${base}/api/state`)
      expect(apiRes.status).toBe(503)
      expect(await apiRes.json()).toEqual({ error: 'Canvas board is starting' })

      // Old app's dev port must not be reachable after switching apps
      const oldDevRes = await fetch(`${base}/__dev__/${oldDevPort}/`)
      expect(oldDevRes.status).toBe(403)
    } finally {
      proc.kill('SIGTERM')
      oldBoard.close()
      rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  test('buildEnsureStudioProxyCommand avoids self-killing pkill, closes flock fd 9, and passes bash -n', async () => {
    const cmd = buildEnsureStudioProxyCommand({ appSlug: 'orbit', repoName: 'orbit' })
    expect(cmd).not.toContain('pkill')
    expect(cmd).toContain('9>&-')
    const check = Bun.spawnSync(['bash', '-n'], { stdin: new TextEncoder().encode(cmd) })
    expect(check.exitCode).toBe(0)
  })
})
