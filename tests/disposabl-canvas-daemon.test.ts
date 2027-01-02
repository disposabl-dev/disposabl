import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { useCanUseLiveConvex } from '../apps/app/lib/liveConvex'
import { isEmbeddedFrame } from '../apps/app/lib/urlSync.web'

const appRequire = createRequire(resolve(import.meta.dir, '../apps/app/package.json'))
const { createElement } = appRequire('react') as typeof import('../apps/app/node_modules/react')
const { renderToStaticMarkup } = appRequire(
  'react-dom/server',
) as typeof import('../apps/app/node_modules/react-dom/server')
const { ConvexAvailableContext } = appRequire(
  '@disposabl/kit/client/auth',
) as typeof import('../node_modules/@disposabl/kit/client/auth/client')
import { findChromiumBinary, launchCdpBrowser } from '@disposabl/kit/canvas/cdp'
import { navigateViaCanvasBridge } from '@disposabl/kit/canvas/navigation'
import {
  applyCanvasAuthHandoff,
  applySimCacheUpdates,
  attachBrowserExitCleanup,
  attachChildExitCleanup,
  buildChromiumLaunchArgs,
  buildNativeHostOpenArgs,
  buildTargetUrl,
  CanvasHandoffStore,
  captureDisplayClip,
  captureSlotWithPeachState,
  captureValidatedFrame,
  closeRemoteCdpBrowser,
  detectLinuxNativeHost,
  executeInPlaceLaneSwitch,
  filterBenignRuntimeErrors,
  formatCaptureFileEntry,
  formatPeachStateErrors,
  groupSimCommands,
  isFrameAspectRatioMatch,
  isLoopbackAddress,
  isSuspiciouslyTinyFrame,
  laneIdForSlot,
  MAX_LIVE_SIMS,
  parsePeachDoChainResult,
  parsePeachStateJson,
  peachTreeToCanvasNodes,
  planLaneActivation,
  pushMjpegChunk,
  readPngDimensions,
  resetSharedLaneOnExplicitLoad,
  resolveDaemonChromiumBinary,
  resolveLocalDevPort,
  resolveNativeHostLocalDevPort,
  runGroupedSimBatch,
  shouldUseLinuxNativeHost,
  simBatchGroupTimeoutMs,
  SLOTS,
  viewportForSlot,
  waitForDisplayReady,
  waitForTenantAppMount,
} from '../scripts/canvas/daemon'

describe('disposabl-canvas direct CDP & binary discovery', () => {
  test('scripts/disposabl-canvas.ts has zero playwright-core or createRequire references', () => {
    const src = readFileSync(resolve(import.meta.dir, '../scripts/disposabl-canvas.ts'), 'utf8')
    expect(src).not.toContain('playwright-core')
    expect(src).not.toContain('createRequire')
  })

  test('coalesces consecutive do actions with --json for multi-step chains without crossing non-action barriers or mutating inputs', () => {
    const commands = [['do', 'tap', '4', '5'], ['do', 'type', 'hello world'], ['get', 'errors'], ['do', 'key', 'return']]
    expect(groupSimCommands(commands)).toEqual([
      { args: ['do', 'tap', '4', '5', '--then', 'type', 'hello world', '--json'], count: 2 },
      { args: ['get', 'errors'], count: 1 },
      { args: ['do', 'key', 'return'], count: 1 },
    ])
    expect(commands[0]).toHaveLength(4)
    expect(groupSimCommands(Array(9).fill(['do', 'tap', 'foo'])).map(g => g.count)).toEqual([4, 4, 1])
    expect(groupSimCommands(Array(9).fill(['do', 'tap', 'foo'])).map(g => g.args.includes('--json'))).toEqual([true, true, false])
    expect([1, 2, 3, 4].map(simBatchGroupTimeoutMs)).toEqual([25_000, 50_000, 75_000, 100_000])

    // Unbatchable peach do subcommands, long-running waits (sleep/settle), and chain-scoped flags stay isolated
    for (const unbatchable of ['reload', 'wait', 'tap-best', 'scan', 'keycode', 'dispatch', 'gesture', 'stop-animation', 'sleep', 'settle']) {
      expect(groupSimCommands([['do', unbatchable, 'arg'], ['do', 'tap', '1', '2']])).toEqual([
        { args: ['do', unbatchable, 'arg'], count: 1 },
        { args: ['do', 'tap', '1', '2'], count: 1 },
      ])
    }
    for (const flagged of [
      ['do', 'tap', '1', '2', '--json'],
      ['do', 'tap', '1', '2', '--no-wait'],
      ['do', 'tap', '1', '2', '--timeout', '5000'],
      ['do', 'tap', '1', '2', '--timeout=5000'],
      ['do', 'tap', '--text', 'Sign in'],
      ['do', 'tap', '--testid=submit'],
      ['do', 'settle', '1', '--strict'],
      ['do', 'tap', '1', '2', '--frames', '10'],
      ['do', 'tap', '1', '2', '--duration=500'],
      ['do', 'tap', '1', '2', '--output=/tmp/out.mp4'],
      ['do', 'tap', '--help'],
      ['do', 'tap', '-h'],
    ]) {
      expect(groupSimCommands([flagged, ['do', 'key', 'return']])).toEqual([
        { args: flagged, count: 1 },
        { args: ['do', 'key', 'return'], count: 1 },
      ])
      expect(groupSimCommands([['do', 'key', 'return'], flagged])).toEqual([
        { args: ['do', 'key', 'return'], count: 1 },
        { args: flagged, count: 1 },
      ])
    }
  })

  test('runGroupedSimBatch emits one marked grouped failure instead of duplicating failure across unrun actions', async () => {
    const executed: Array<{ args: string[]; count: number; timeoutMs: number }> = []
    let clearedRoute = false
    const res = await runGroupedSimBatch(
      [
        ['get', 'errors'],
        ['do', 'tap', '1', '2'],
        ['do', 'tap-text', 'Missing'],
        ['do', 'key', 'return'],
        ['get', 'errors'],
      ],
      async (args, count) => {
        executed.push({ args, count, timeoutMs: simBatchGroupTimeoutMs(count) })
        if (args[0] === 'get') return { id: 'ios-17-pro', simId: 'sim-1', ok: true, output: 'none' }
        return { id: 'ios-17-pro', simId: 'sim-1', ok: false, output: 'tap-text failed' }
      },
      () => {
        clearedRoute = true
      },
    )
    expect(executed).toEqual([
      { args: ['get', 'errors'], count: 1, timeoutMs: 25_000 },
      {
        args: ['do', 'tap', '1', '2', '--then', 'tap-text', 'Missing', '--then', 'key', 'return', '--json'],
        count: 3,
        timeoutMs: 75_000,
      },
    ])
    expect(clearedRoute).toBe(true)
    expect(res).toEqual([
      { id: 'ios-17-pro', simId: 'sim-1', ok: true, output: 'none' },
      {
        id: 'ios-17-pro',
        simId: 'sim-1',
        ok: false,
        output: 'tap-text failed',
        grouped: true,
        stepCount: 3,
        startIndex: 1,
      },
    ])
  })

  test('resolveDaemonChromiumBinary falls back to Snap Chromium and PATH entries on Linux', () => {
    const root = mkdtempSync(join(tmpdir(), 'disposabl-browser-find-'))
    try {
      const fakeHome = join(root, 'home')
      const binDir = join(root, 'bin')
      const snapBin = join(root, 'snap-chromium')
      mkdirSync(fakeHome, { recursive: true })
      mkdirSync(binDir, { recursive: true })
      writeFileSync(snapBin, '#!/bin/sh\n')

      const snapHit = resolveDaemonChromiumBinary({
        platform: 'linux',
        env: { PATH: binDir },
        homeDir: fakeHome,
        systemCandidates: [],
        snapPaths: [snapBin],
      })
      expect(snapHit).toEqual({
        executablePath: snapBin,
        isHeadlessShell: false,
        source: 'snap',
      })

      const pathBin = join(binDir, 'chromium')
      writeFileSync(pathBin, '#!/bin/sh\n')
      const pathHit = resolveDaemonChromiumBinary({
        platform: 'linux',
        env: { PATH: binDir },
        homeDir: fakeHome,
        systemCandidates: [],
        snapPaths: [join(root, 'missing-snap')],
      })
      expect(pathHit).toEqual({
        executablePath: pathBin,
        isHeadlessShell: false,
        source: 'path',
      })

      const shellBin = join(binDir, 'chrome-headless-shell')
      writeFileSync(shellBin, '#!/bin/sh\n')
      const shellHit = resolveDaemonChromiumBinary({
        platform: 'linux',
        env: { PATH: binDir },
        homeDir: fakeHome,
        systemCandidates: [],
        snapPaths: [join(root, 'missing-snap')],
      })
      expect(shellHit).toEqual({
        executablePath: shellBin,
        isHeadlessShell: true,
        source: 'path',
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('attachBrowserExitCleanup detaches on close() and synchronously cleans up on abrupt parent exit', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'disposabl-browser-exit-'))
    const beforeCount = process.listenerCount('exit')
    try {
      const fakeBrowser = {
        _child: { pid: 0, exitCode: 0, kill: () => true },
        _userDataDir: profileDir,
        close: async () => {},
      }
      attachBrowserExitCleanup(fakeBrowser)
      expect(process.listenerCount('exit')).toBe(beforeCount + 1)
      await fakeBrowser.close()
      expect(process.listenerCount('exit')).toBe(beforeCount)

      // Abrupt exit path in a child process cleans up profile directory synchronously
      const crashProfile = mkdtempSync(join(tmpdir(), 'disposabl-browser-crash-'))
      const daemonPath = resolve(import.meta.dir, '../scripts/canvas/daemon.ts')
      const child = spawn(
        'bun',
        [
          '-e',
          `import { attachBrowserExitCleanup } from ${JSON.stringify(daemonPath)}; attachBrowserExitCleanup({ _child: null, _userDataDir: ${JSON.stringify(crashProfile)}, close: async () => {} }); process.exit(1);`,
        ],
        { stdio: 'ignore' },
      )
      const code = await new Promise<number | null>((r) => child.once('close', r))
      expect(code).toBe(1)
      expect(existsSync(crashProfile)).toBe(false)
    } finally {
      rmSync(profileDir, { recursive: true, force: true })
    }
  })

  test('buildChromiumLaunchArgs preserves ANGLE+Metal on macOS, SwiftShader on Linux, CDPScreenshotNewSurface, and SPKI', () => {
    const macArgs = buildChromiumLaunchArgs('darwin', 'abcSPKI=')
    expect(macArgs).toContain('--use-gl=angle')
    expect(macArgs).toContain('--use-angle=metal')
    expect(macArgs).toContain('--enable-features=CDPScreenshotNewSurface')
    expect(macArgs).toContain('--ignore-certificate-errors-spki-list=abcSPKI=')
    expect(macArgs.filter((a) => a.startsWith('--enable-features='))).toHaveLength(1)

    const linuxArgs = buildChromiumLaunchArgs('linux')
    expect(linuxArgs).toContain('--use-gl=angle')
    expect(linuxArgs).toContain('--use-angle=swiftshader')
    expect(linuxArgs).toContain('--use-vulkan=swiftshader')
    expect(linuxArgs).toContain('--enable-features=CDPScreenshotNewSurface,Vulkan')
    expect(linuxArgs.filter((a) => a.startsWith('--enable-features='))).toHaveLength(1)
  })

  test('pushMjpegChunk enforces desiredSize backpressure and prunes closed controllers', () => {
    const enqueued: Uint8Array[] = []
    const healthy = {
      desiredSize: 1,
      enqueue: (chunk: Uint8Array) => enqueued.push(chunk),
    } as unknown as ReadableStreamDefaultController<Uint8Array>
    const stalled = {
      desiredSize: 0,
      enqueue: () => {
        throw new Error('must not enqueue stalled viewer')
      },
    } as unknown as ReadableStreamDefaultController<Uint8Array>
    const broken = {
      desiredSize: 1,
      enqueue: () => {
        throw new Error('stream closed')
      },
    } as unknown as ReadableStreamDefaultController<Uint8Array>

    const clients = new Set([healthy, stalled, broken])
    const res = pushMjpegChunk(clients, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    expect(res).toEqual({ sent: 1, dropped: 1, removed: 1 })
    expect(enqueued).toHaveLength(1)
    expect(clients.has(healthy)).toBe(true)
    expect(clients.has(stalled)).toBe(true)
    expect(clients.has(broken)).toBe(false)
  })

  test('buildTargetUrl sets frameless stage flags for all slots and target forms', () => {
    const meta = { bridgePort: 7668, activeRuntime: 'ios-26', fetchProxyPort: 7669 }
    const iosSlot = SLOTS.find((s) => s.id === 'ios-17-pro')!
    const androidSlot = SLOTS.find((s) => s.id === 'and-pixel-10')!
    const duoBookSlot = SLOTS.find((s) => s.id === 'ios-duo-book')!

    for (const rawUrl of [
      buildTargetUrl(meta, iosSlot, undefined, null, 'low'),
      buildTargetUrl(meta, iosSlot, undefined, '4320', 'medium'),
      buildTargetUrl(meta, androidSlot, undefined, 'http://127.0.0.1:4320', 'low'),
      buildTargetUrl(meta, duoBookSlot, 'book', '4320', 'high'),
    ]) {
      const u = new URL(rawUrl)
      expect(u.searchParams.get('frameless')).toBe('1')
      expect(u.searchParams.get('showFrame')).toBe('0')
      expect(u.searchParams.get('showMenuBar')).toBe('0')
      expect(u.searchParams.get('showRail')).toBe('0')
      expect(u.searchParams.get('transparentStage')).toBe('1')
    }

    const duoUrl = new URL(buildTargetUrl(meta, duoBookSlot, 'book', '4320', 'medium'))
    expect(duoUrl.searchParams.get('orientation')).toBe('landscape')
    expect(duoUrl.searchParams.get('posture')).toBe('book')
    expect(duoUrl.searchParams.get('rest')).toBe('book')
    expect(duoUrl.searchParams.get('bundle')).toContain('platform=ios')

    const androidUrl = new URL(
      buildTargetUrl(meta, androidSlot, undefined, 'http://127.0.0.1:4320', 'low'),
    )
    expect(androidUrl.searchParams.get('orientation')).toBe('portrait')
    expect(androidUrl.searchParams.get('bundle')).toContain('platform=android')
  })

  test('captureDisplayClip validates display host bounds, aspect ratio tolerance, and evaluate failures', async () => {
    const iosSlot = { ptW: 402, ptH: 874 }
    const duoBookSlot = { ptW: 951, ptH: 669 }
    const fakePage = (value: unknown) => ({ evaluate: async () => value })

    // Exact display match
    expect(
      await captureDisplayClip(fakePage({ x: 59, y: 43, width: 402, height: 874 }), iosSlot),
    ).toEqual({ x: 59, y: 43, width: 402, height: 874 })

    // Scaled match within <= 4pt aspect tolerance: (438 * 402) / 201 = 876 (diff = 2)
    expect(
      await captureDisplayClip(fakePage({ x: 10, y: 12, width: 201, height: 438 }), iosSlot),
    ).toEqual({ x: 10, y: 12, width: 201, height: 438 })

    // Aspect ratio mismatch (full viewport stage 520x960 != 402x874) -> null
    expect(
      await captureDisplayClip(fakePage({ x: 0, y: 0, width: 520, height: 960 }), iosSlot),
    ).toBeNull()

    // Foldable landscape slot accepts landscape host and rejects portrait host
    expect(
      await captureDisplayClip(fakePage({ x: 84, y: 115, width: 951, height: 669 }), duoBookSlot),
    ).toEqual({ x: 84, y: 115, width: 951, height: 669 })
    expect(
      await captureDisplayClip(fakePage({ x: 27, y: 141, width: 466, height: 678 }), duoBookSlot),
    ).toBeNull()

    // Unready inner <canvas> (e.g. unscaled corner or zero backing store) -> null
    expect(
      await captureDisplayClip(
        fakePage({ x: 0, y: 0, width: 402, height: 874, canvasReady: false }),
        iosSlot,
      ),
    ).toBeNull()
    expect(
      await captureDisplayClip(
        fakePage({ x: 0, y: 0, width: 402, height: 874, canvasReady: true }),
        iosSlot,
      ),
    ).toEqual({ x: 0, y: 0, width: 402, height: 874 })

    // Missing, invalid, negative, zero-sized, or throwing evaluate -> null
    for (const bad of [
      null,
      undefined,
      { x: -1, y: 0, width: 402, height: 874 },
      { x: 0, y: -2, width: 402, height: 874 },
      { x: 0, y: 0, width: 0, height: 874 },
      { x: 0, y: 0, width: 402, height: 0 },
      { x: Number.NaN, y: 0, width: 402, height: 874 },
    ]) {
      expect(await captureDisplayClip(fakePage(bad), iosSlot)).toBeNull()
    }
    expect(
      await captureDisplayClip(
        {
          evaluate: async () => {
            throw new Error('target closed')
          },
        },
        iosSlot,
      ),
    ).toBeNull()
  })

  test('launchCdpBrowser launches real headless Chromium over CDP, clips [data-sootsim-canvas-host], and cleans up on close', async () => {
    const found = findChromiumBinary()
    if (!found) return
    const browser = await launchCdpBrowser({
      executablePath: found.executablePath,
      extraArgs: buildChromiumLaunchArgs(process.platform),
      isHeadlessShell: found.isHeadlessShell,
    })
    const profileDir = browser._userDataDir
    try {
      expect(browser.isConnected()).toBe(true)
      expect(existsSync(profileDir)).toBe(true)
      const ctx = await browser.newContext({
        viewport: { width: 520, height: 960 },
        ignoreHTTPSErrors: true,
        deviceScaleFactor: 1,
      })
      const page = await ctx.newPage()
      await page.goto(
        'data:text/html,' +
          encodeURIComponent(
            '<!doctype html><title>Canvas [12345678-1234-1234-1234-1234567890ab]</title><style>html,body{margin:0;padding:0;background:#222;}#peach-display-host{position:relative;width:520px;height:960px;}[data-sootsim-canvas-host="true"]{position:absolute;left:59px;top:43px;width:402px;height:874px;background:#fff;}</style><div id="peach-display-host"><div data-sootsim-canvas-host="true">ok</div></div>',
          ),
      )
      expect(await page.title()).toContain('12345678-1234-1234-1234-1234567890ab')
      const clip = await captureDisplayClip(page, { ptW: 402, ptH: 874 })
      expect(clip).toEqual({ x: 59, y: 43, width: 402, height: 874 })
      const png = await page.screenshot({ type: 'png', clip })
      expect(png.byteLength).toBeGreaterThan(100)
      expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      // PNG IHDR width/height match the clipped display host, not the 520x960 stage
      expect(png.readUInt32BE(16)).toBe(402)
      expect(png.readUInt32BE(20)).toBe(874)

      // Full-viewport 1:1 frameless host with subpixel overflow (e.g. 402.4x874.4 in 402x874) clamps cleanly instead of returning null
      await page.setViewportSize({ width: 402, height: 874 })
      await page.goto(
        'data:text/html,' +
          encodeURIComponent(
            '<!doctype html><style>html,body{margin:0;padding:0;overflow:hidden;background:#f8f6f2;}[data-sootsim-canvas-host="true"]{position:absolute;left:0;top:0;width:402.4px;height:874.4px;background:#fff;}</style><div data-sootsim-canvas-host="true">live</div>',
          ),
      )
      const framelessClip = await captureDisplayClip(page, { ptW: 402, ptH: 874 })
      expect(framelessClip).toEqual({
        x: 0,
        y: 0,
        width: 402,
        height: 874,
      })

      // Compare clipped firstJpeg, saved PNG capture, and a real CDP Page.startScreencast JPEG at 402x874
      const readJpegSize = (buf: Buffer) => {
        let i = 2
        while (i + 9 < buf.byteLength) {
          if (buf[i] !== 0xff) {
            i += 1
            continue
          }
          const marker = buf[i + 1]!
          if (marker === 0xc0 || marker === 0xc2) {
            return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
          }
          const len = buf.readUInt16BE(i + 2)
          if (len < 2) break
          i += 2 + len
        }
        return null
      }
      const firstJpeg = await page.screenshot({
        type: 'jpeg',
        quality: 80,
        clip: framelessClip!,
      })
      const savedFramelessPng = await page.screenshot({
        type: 'png',
        clip: framelessClip!,
      })
      const cdp = await ctx.newCDPSession(page)
      const screencastJpeg = await new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for screencast frame')), 5000)
        cdp.on('Page.screencastFrame', async (params: { data: string; sessionId: number }) => {
          clearTimeout(timer)
          await cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
          resolve(Buffer.from(params.data, 'base64'))
        })
        void cdp
          .send('Page.startScreencast', {
            format: 'jpeg',
            quality: 80,
            maxWidth: 402,
            maxHeight: 874,
            everyNthFrame: 1,
          })
          .catch(reject)
      })
      await cdp.send('Page.stopScreencast').catch(() => {})
      expect(readJpegSize(firstJpeg)).toEqual({ width: 402, height: 874 })
      expect(readJpegSize(screencastJpeg)).toEqual({ width: 402, height: 874 })
      expect(savedFramelessPng.readUInt32BE(16)).toBe(402)
      expect(savedFramelessPng.readUInt32BE(20)).toBe(874)

      // Host clipped well outside viewport bounds (> 1px) still returns null
      await page.goto(
        'data:text/html,' +
          encodeURIComponent(
            '<!doctype html><style>html,body{margin:0;}[data-sootsim-canvas-host="true"]{position:absolute;left:200px;top:0;width:402px;height:874px;}</style><div data-sootsim-canvas-host="true"></div>',
          ),
      )
      expect(await captureDisplayClip(page, { ptW: 402, ptH: 874 })).toBeNull()

      // Inner <canvas> that has not yet resized to fill the host (20x45 miniature in 402x874 host) is rejected until resized
      await page.goto(
        'data:text/html,' +
          encodeURIComponent(
            '<!doctype html><style>html,body{margin:0;padding:0;overflow:hidden;}[data-sootsim-canvas-host="true"]{position:absolute;left:0;top:0;width:402px;height:874px;}</style><div data-sootsim-canvas-host="true"><canvas id="c" width="20" height="45" style="width:20px;height:45px;"></canvas></div>',
          ),
      )
      expect(await captureDisplayClip(page, { ptW: 402, ptH: 874 })).toBeNull()

      // Once <canvas> resizes asynchronously to fill the host with non-zero backing store, waitForDisplayReady resolves cleanly
      void page.evaluate(
        `setTimeout(() => { const c = document.getElementById('c'); if (c) { c.width = 402; c.height = 874; c.style.width = '402px'; c.style.height = '874px'; } }, 60)`,
      )
      expect(await waitForDisplayReady(page, { ptW: 402, ptH: 874 }, 2500, { pollIntervalMs: 30 })).toEqual({
        x: 0,
        y: 0,
        width: 402,
        height: 874,
      })

      await cdp.detach()
      await ctx.close()
    } finally {
      await browser.close()
    }
    expect(browser.isConnected()).toBe(false)
    expect(existsSync(profileDir)).toBe(false)
  }, 25_000)
})

describe('disposabl-canvas auth handoff, bridge navigation, and batch compatibility', () => {
  test('CanvasHandoffStore enforces single-use consumption, TTL expiry, and format validation', async () => {
    const store = new CanvasHandoffStore(50)
    const nonce = store.create({
      sessionTag: 'user-1',
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
    })
    expect(nonce).toMatch(/^[0-9a-f]{48}$/)
    expect(store.consume('not-a-valid-nonce')).toBeNull()
    expect(store.consume(nonce)).toEqual({
      sessionTag: 'user-1',
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
    })
    // Second read must return null (deleted immediately on first read)
    expect(store.consume(nonce)).toBeNull()

    const expiring = store.create({ sessionTag: 'user-2', accessToken: 'tok' }, 25)
    await Bun.sleep(45)
    expect(store.consume(expiring)).toBeNull()
    store.clear()
  })

  test('applyCanvasAuthHandoff never passes tokens in JS argv/logs, handles missing bridge gracefully, and short-circuits in 0ms', async () => {
    const store = new CanvasHandoffStore(10_000)
    const handoffServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.startsWith('/__canvas_handoff/')) {
          const nonce = url.pathname.slice('/__canvas_handoff/'.length)
          const payload = store.consume(nonce)
          if (!payload) {
            return Response.json(
              { error: 'not found' },
              { status: 404, headers: { 'Cache-Control': 'no-store' } },
            )
          }
          return Response.json(payload, {
            headers: { 'Cache-Control': 'no-store' },
          })
        }
        return new Response('not found', { status: 404 })
      },
    })

    const secretAccess = 'SUPER_SECRET_ACCESS_TOKEN_XYZ_987654'
    const secretRefresh = 'SUPER_SECRET_REFRESH_TOKEN_ABC_123456'
    const evaluatedExprs: string[] = []
    const receivedPayloads: unknown[] = []
    let capturedHandoffUrl: string | null = null

    try {
      // 1. Graceful handling when app does NOT expose __disposablCanvasBridge
      const noBridgeState = {
        slotId: 'ios-17-pro',
        simId: 'sim-1',
        currentSessionTag: null as string | null,
        currentRoute: '/rooms' as string | null,
      }
      const noBridgeRes = await applyCanvasAuthHandoff({
        state: noBridgeState,
        requestedSessionTag: 'user-abc',
        accessToken: secretAccess,
        refreshToken: secretRefresh,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: async (expr) => {
          evaluatedExprs.push(expr)
          return { ok: true, value: { supported: false } }
        },
        pollIntervalMs: 5,
      })
      expect(noBridgeRes).toEqual({
        ok: true,
        id: 'ios-17-pro',
        simId: 'sim-1',
        sessionId: null,
        sessionTag: null,
        supported: false,
        applied: false,
      })
      expect(noBridgeState.currentSessionTag).toBeNull()
      // Unused nonce must have been cleaned up immediately in finally
      expect(store.size()).toBe(0)

      // 2. Full handoff via single-use loopback fetch (zero tokens in argv/expr)
      const state = {
        slotId: 'ios-17-pro',
        simId: 'sim-1',
        currentSessionTag: null as string | null,
        currentRoute: '/rooms' as string | null,
      }
      const fakeGlobal: Record<string, unknown> = {
        __disposablCanvasBridge: {
          async applyHandoff(payload: unknown) {
            receivedPayloads.push(payload)
            return { ok: true }
          },
        },
      }
      const runInFakeTenant = async (expr: string) => {
        evaluatedExprs.push(expr)
        const urlMatch = /http:\/\/127\.0\.0\.1:\d+\/__canvas_handoff\/[0-9a-f]+/.exec(expr)
        if (urlMatch) capturedHandoffUrl = urlMatch[0]
        const fn = new Function('globalThis', 'fetch', `return (${expr})`)
        return { ok: true, value: fn(fakeGlobal, fetch) }
      }

      const applied = await applyCanvasAuthHandoff({
        state,
        requestedSessionTag: 'user-abc',
        accessToken: secretAccess,
        refreshToken: secretRefresh,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInFakeTenant,
        pollIntervalMs: 5,
      })
      expect(applied).toEqual({
        ok: true,
        id: 'ios-17-pro',
        simId: 'sim-1',
        sessionId: 'signed-in',
        sessionTag: 'user-abc',
        supported: true,
        applied: true,
      })
      expect(state.currentSessionTag).toBe('user-abc')
      expect(state.currentRoute).toBeNull()
      expect(receivedPayloads).toEqual([
        {
          sessionId: 'signed-in',
          sessionTag: 'user-abc',
          accessToken: secretAccess,
          refreshToken: secretRefresh,
        },
      ])

      // Verify zero tokens ever appeared in any CLI/JS expression
      for (const expr of evaluatedExprs) {
        expect(expr).not.toContain(secretAccess)
        expect(expr).not.toContain(secretRefresh)
      }

      // Replay of the single-use handoff URL must fail with 404 + Cache-Control: no-store
      expect(capturedHandoffUrl).toBeTruthy()
      const replay = await fetch(capturedHandoffUrl!)
      expect(replay.status).toBe(404)
      expect(replay.headers.get('cache-control')).toBe('no-store')

      // 3. 0ms short-circuit when currentSessionTag already matches
      const countBeforeSkip = evaluatedExprs.length
      const skipped = await applyCanvasAuthHandoff({
        state,
        requestedSessionTag: 'user-abc',
        accessToken: secretAccess,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInFakeTenant,
      })
      expect(skipped).toEqual({
        ok: true,
        id: 'ios-17-pro',
        simId: 'sim-1',
        sessionId: 'signed-in',
        sessionTag: 'user-abc',
        supported: true,
        applied: false,
        skipped: true,
      })
      expect(evaluatedExprs.length).toBe(countBeforeSkip)

      // 4. signed-out strips tokens cleanly
      const signedOut = await applyCanvasAuthHandoff({
        state,
        requestedSessionTag: 'signed-out',
        accessToken: secretAccess,
        refreshToken: secretRefresh,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInFakeTenant,
        pollIntervalMs: 5,
      })
      expect(signedOut.ok).toBe(true)
      expect(signedOut.sessionId).toBe('signed-out')
      expect(state.currentSessionTag).toBe('signed-out')
      expect(receivedPayloads.at(-1)).toEqual({ sessionId: 'signed-out', sessionTag: 'signed-out' })

      // 4b. @disposabl/kit@1.37.0 NativeCanvasControlBridgeImpl shape (setSession/clearSession + URL-only applyHandoff)
      const kitBridgeCalls: Array<{ fn: string; arg: unknown }> = []
      let kitAuthMode: 'normal' | 'no-auth' | 'stuck-auth' = 'normal'
      const kitGlobal: Record<string, unknown> = {
        __disposablCanvasBridge: {
          async applyHandoff(rawUrl: unknown) {
            kitBridgeCalls.push({ fn: 'applyHandoff', arg: rawUrl })
            // Real kit@1.37.0 applyHandoff rejects non-string inputs and returns current state without calling setSession
            return { isAuthenticated: false, isLoading: false, pathname: '/', theme: 'dark' }
          },
          async setSession(tokens: { accessToken: string; refreshToken: string } | null) {
            kitBridgeCalls.push({ fn: 'setSession', arg: tokens })
            if (kitAuthMode === 'no-auth') {
              return { isAuthenticated: false, isLoading: false, pathname: '/', theme: 'dark' }
            }
            return {
              isAuthenticated: Boolean(tokens?.accessToken && tokens?.refreshToken),
              isLoading: false,
              pathname: '/',
              theme: 'dark',
            }
          },
          async clearSession() {
            kitBridgeCalls.push({ fn: 'clearSession', arg: null })
            return {
              isAuthenticated: kitAuthMode === 'stuck-auth',
              isLoading: false,
              pathname: '/',
              theme: 'dark',
            }
          },
        },
      }
      const runInKitTenant = async (expr: string) => {
        const fn = new Function('globalThis', 'fetch', `return (${expr})`)
        return { ok: true, value: fn(kitGlobal, fetch) }
      }
      const kitState = {
        slotId: 'ios-17-pro',
        simId: 'sim-1',
        currentSessionId: null as 'signed-in' | 'signed-out' | null,
        currentSessionTag: null as string | null,
        currentRoute: '/apps' as string | null,
      }
      const kitSignedIn = await applyCanvasAuthHandoff({
        state: kitState,
        requestedSessionId: 'signed-in',
        requestedSessionTag: 'signed-in:abc',
        accessToken: secretAccess,
        refreshToken: secretRefresh,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInKitTenant,
        pollIntervalMs: 5,
      })
      expect(kitSignedIn).toEqual({
        ok: true,
        id: 'ios-17-pro',
        simId: 'sim-1',
        sessionId: 'signed-in',
        sessionTag: 'signed-in:abc',
        supported: true,
        applied: true,
      })
      expect(kitState.currentSessionId).toBe('signed-in')
      expect(kitState.currentSessionTag).toBe('signed-in:abc')
      expect(kitBridgeCalls).toEqual([
        { fn: 'setSession', arg: { accessToken: secretAccess, refreshToken: secretRefresh } },
      ])

      // Signed-out calls clearSession() and verifies isAuthenticated === false
      const kitSignedOut = await applyCanvasAuthHandoff({
        state: kitState,
        requestedSessionId: 'signed-out',
        requestedSessionTag: 'signed-out',
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInKitTenant,
        pollIntervalMs: 5,
      })
      expect(kitSignedOut.ok).toBe(true)
      expect(kitState.currentSessionId).toBe('signed-out')
      expect(kitState.currentSessionTag).toBe('signed-out')
      expect(kitBridgeCalls.at(-1)).toEqual({ fn: 'clearSession', arg: null })

      // Fails closed when bridge returns isAuthenticated: false on signed-in (e.g. NativeCanvasNoAuthBridge)
      kitAuthMode = 'no-auth'
      const kitNoAuth = await applyCanvasAuthHandoff({
        state: kitState,
        requestedSessionId: 'signed-in',
        requestedSessionTag: 'signed-in:noauth',
        accessToken: secretAccess,
        refreshToken: secretRefresh,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInKitTenant,
        pollIntervalMs: 5,
      })
      expect(kitNoAuth.ok).toBe(false)
      expect(kitNoAuth.error).toContain('did not become authenticated')
      expect(kitState.currentSessionId).toBeNull()
      expect(kitState.currentSessionTag).toBeNull()

      // Fails closed when signed-in is attempted without refreshToken
      kitAuthMode = 'normal'
      const kitMissingRefresh = await applyCanvasAuthHandoff({
        state: kitState,
        requestedSessionId: 'signed-in',
        requestedSessionTag: 'signed-in:missing-refresh',
        accessToken: secretAccess,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInKitTenant,
        pollIntervalMs: 5,
      })
      expect(kitMissingRefresh.ok).toBe(false)
      expect(kitMissingRefresh.error).toContain('accessToken and refreshToken')

      // Fails closed when clearSession leaves isAuthenticated: true
      kitAuthMode = 'stuck-auth'
      const kitStuckAuth = await applyCanvasAuthHandoff({
        state: kitState,
        requestedSessionId: 'signed-out',
        requestedSessionTag: 'signed-out',
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: runInKitTenant,
        pollIntervalMs: 5,
      })
      expect(kitStuckAuth.ok).toBe(false)
      expect(kitStuckAuth.error).toContain('remained authenticated')
      kitAuthMode = 'normal'

      // 5. Secrets are redacted even if an app bridge error echoes them
      const errState = {
        slotId: 'ios-17-pro',
        simId: 'sim-1',
        currentSessionTag: null as string | null,
        currentRoute: null as string | null,
      }
      const errRes = await applyCanvasAuthHandoff({
        state: errState,
        requestedSessionTag: 'user-err',
        accessToken: secretAccess,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: async () => ({ ok: false, error: `bad token ${secretAccess}` }),
      })
      expect(errRes.ok).toBe(false)
      expect(errRes.error).not.toContain(secretAccess)
      expect(errRes.error).toContain('[redacted]')

      // 6. Failed handoff after start resets prior currentSessionTag and cleans up resultKey
      const failState = {
        slotId: 'ios-17-pro',
        simId: 'sim-1',
        currentSessionTag: 'user-old' as string | null,
        currentRoute: '/rooms' as string | null,
      }
      const rejectingGlobal: Record<string, unknown> = {
        __disposablCanvasBridge: {
          async applyHandoff() {
            throw new Error('session write failed')
          },
        },
      }
      const rejRes = await applyCanvasAuthHandoff({
        state: failState,
        requestedSessionTag: 'user-new',
        accessToken: secretAccess,
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: async (expr) => {
          const fn = new Function('globalThis', 'fetch', `return (${expr})`)
          return { ok: true, value: fn(rejectingGlobal, fetch) }
        },
        pollIntervalMs: 5,
      })
      expect(rejRes.ok).toBe(false)
      expect(failState.currentSessionTag).toBeNull()
      expect(failState.currentRoute).toBeNull()

      // Poll error after start also resets currentSessionTag and deletes resultKey
      const pollErrState = {
        slotId: 'ios-17-pro',
        simId: 'sim-1',
        currentSessionTag: 'user-old' as string | null,
        currentRoute: '/rooms' as string | null,
      }
      const pollCalls: string[] = []
      let callIdx = 0
      const pollErrRes = await applyCanvasAuthHandoff({
        state: pollErrState,
        requestedSessionTag: 'user-new',
        handoffStore: store,
        canvasPort: handoffServer.port!,
        evalTenantJs: async (expr) => {
          pollCalls.push(expr)
          callIdx += 1
          if (callIdx === 1) return { ok: true, value: { supported: true, started: true } }
          if (callIdx === 2) return { ok: false, error: 'bridge disconnected' }
          return { ok: true, value: true }
        },
        pollIntervalMs: 5,
      })
      expect(pollErrRes.ok).toBe(false)
      expect(pollErrState.currentSessionTag).toBeNull()
      expect(pollErrState.currentRoute).toBeNull()
      expect(pollCalls.at(-1)).toContain('delete globalThis[')
    } finally {
      store.clear()
      handoffServer.stop(true)
    }
  })

  test('navigateViaCanvasBridge uses __disposablCanvasBridge.navigate first and falls back when absent', async () => {
    const missing = await navigateViaCanvasBridge({
      route: '/apps',
      evalTenantJs: async () => ({ ok: true, value: { supported: false } }),
    })
    expect(missing).toEqual({ supported: false })

    let current = '/'
    const fakeGlobal: Record<string, unknown> = {
      __disposablCanvasBridge: {
        currentRoute: () => current,
        navigate: (r: string) => {
          current = r
          return true
        },
      },
    }
    const evalFake = async (expr: string) => {
      const fn = new Function('globalThis', `return (${expr})`)
      return { ok: true, value: fn(fakeGlobal) }
    }

    const nav = await navigateViaCanvasBridge({
      route: '/apps/orbit',
      evalTenantJs: evalFake,
      pollIntervalMs: 5,
    })
    expect(nav).toEqual({ supported: true, skipped: false })
    expect(current).toBe('/apps/orbit')

    const same = await navigateViaCanvasBridge({
      route: '/apps/orbit',
      evalTenantJs: evalFake,
      pollIntervalMs: 5,
    })
    expect(same).toEqual({ supported: true, skipped: true })

    // Query-aware matching: `/` -> `/?demo=1` must navigate, reordered distinct keys skip,
    // and repeated keys preserve value order (do not collapse distinct orderings).
    current = '/'
    const toDemo = await navigateViaCanvasBridge({
      route: '/?demo=1',
      evalTenantJs: evalFake,
      pollIntervalMs: 5,
    })
    expect(toDemo).toEqual({ supported: true, skipped: false })
    expect(current).toBe('/?demo=1')

    current = '/?a=1&b=2'
    const reorderedSame = await navigateViaCanvasBridge({
      route: '/?b=2&a=1',
      evalTenantJs: evalFake,
      pollIntervalMs: 5,
    })
    expect(reorderedSame).toEqual({ supported: true, skipped: true })

    current = '/?step=first&step=second'
    const repeatedReordered = await navigateViaCanvasBridge({
      route: '/?step=second&step=first',
      evalTenantJs: evalFake,
      pollIntervalMs: 5,
    })
    expect(repeatedReordered).toEqual({ supported: true, skipped: false })
    expect(current).toBe('/?step=second&step=first')

    // Async navigate() without route getter must await the Promise and honor false/rejection
    const asyncFailGlobal: Record<string, unknown> = {
      __disposablCanvasBridge: {
        navigate: async () => false,
      },
    }
    const asyncFail = await navigateViaCanvasBridge({
      route: '/broken',
      evalTenantJs: async (expr) => {
        const fn = new Function('globalThis', `return (${expr})`)
        return { ok: true, value: fn(asyncFailGlobal) }
      },
      pollIntervalMs: 5,
    })
    expect(asyncFail).toEqual({ supported: false })

    const asyncRejectGlobal: Record<string, unknown> = {
      __disposablCanvasBridge: {
        navigate: async () => {
          throw new Error('route not found')
        },
      },
    }
    const asyncReject = await navigateViaCanvasBridge({
      route: '/missing',
      evalTenantJs: async (expr) => {
        const fn = new Function('globalThis', `return (${expr})`)
        return { ok: true, value: fn(asyncRejectGlobal) }
      },
      pollIntervalMs: 5,
    })
    expect(asyncReject).toEqual({ supported: false })

    const asyncOkGlobal: Record<string, unknown> = {
      __disposablCanvasBridge: {
        navigate: async () => ({ ok: true }),
      },
    }
    const asyncOk = await navigateViaCanvasBridge({
      route: '/ok',
      evalTenantJs: async (expr) => {
        const fn = new Function('globalThis', `return (${expr})`)
        return { ok: true, value: fn(asyncOkGlobal) }
      },
      pollIntervalMs: 5,
    })
    expect(asyncOk).toEqual({ supported: true, skipped: false })
  })

  test('applySimCacheUpdates clears currentSessionId and currentSessionTag on reset/defaults/storage and preserves them on do/settings', () => {
    const state = {
      currentRoute: '/apps' as string | null,
      currentTheme: 'dark' as 'light' | 'dark' | null,
      currentPosture: 'closed' as string | null,
      currentSessionId: 'signed-in' as 'signed-in' | 'signed-out' | null,
      currentSessionTag: 'user-1' as string | null,
    }
    applySimCacheUpdates(state, ['do', 'tap', 'Open'])
    expect(state.currentSessionId).toBe('signed-in')
    expect(state.currentSessionTag).toBe('user-1')
    applySimCacheUpdates(state, ['settings', '--theme', 'light'])
    expect(state.currentSessionId).toBe('signed-in')
    expect(state.currentSessionTag).toBe('user-1')
    for (const verb of ['reset', 'defaults', 'storage']) {
      state.currentSessionId = 'signed-in'
      state.currentSessionTag = 'user-1'
      applySimCacheUpdates(state, [verb])
      expect(state.currentSessionId).toBeNull()
      expect(state.currentSessionTag).toBeNull()
    }
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('10.0.0.5')).toBe(false)
  })

  test('live daemon accepts both steps[] and commands[] on /api/sim/batch and exposes canvasAuth + currentSessionTag', async () => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response('ok') })
    const port = probe.port!
    probe.stop(true)
    const scriptPath = resolve(import.meta.dir, '../scripts/disposabl-canvas.ts')
    const proc = spawn(
      process.execPath,
      [scriptPath, 'serve', '--port', String(port), '--host', '127.0.0.1'],
      { stdio: 'ignore' },
    )
    const base = `http://127.0.0.1:${port}`
    try {
      let health: Record<string, unknown> | null = null
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const r = await fetch(`${base}/health`).catch(() => null)
        if (r?.ok) {
          health = (await r.json()) as Record<string, unknown>
          break
        }
        await Bun.sleep(50)
      }
      expect(health).toMatchObject({
        ok: true,
        maxActive: 1,
        maxLiveSims: 2,
        liveSims: 0,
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
      })
      const items = health?.items as Array<Record<string, unknown>>
      expect(items).toHaveLength(SLOTS.length)
      for (const item of items) {
        expect(item).toHaveProperty('currentSessionId', null)
        expect(item).toHaveProperty('currentSessionTag', null)
      }

      // /api/sim/batch works with { steps } and returns slotState
      const stepsRes = await fetch(`${base}/api/sim/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot: 'ios-17-pro', steps: [['get', 'errors', '5']] }),
      })
      expect(stepsRes.status).toBe(200)
      expect(await stepsRes.json()).toMatchObject({
        ok: true,
        results: [{ id: 'ios-17-pro', ok: true }],
        slotState: { id: 'ios-17-pro', status: 'idle' },
      })

      // /api/sim/batch works with { commands }
      const commandsRes = await fetch(`${base}/api/sim/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'and-pixel-10', commands: [['get', 'errors', '5']] }),
      })
      expect(commandsRes.status).toBe(200)
      expect(await commandsRes.json()).toMatchObject({
        ok: true,
        results: [{ id: 'and-pixel-10', ok: true }],
      })

      // /api/sim/batch rejects missing steps/commands
      const emptyBatch = await fetch(`${base}/api/sim/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ios-17-pro' }),
      })
      expect(emptyBatch.status).toBe(400)

      // /api/canvas-auth validates slotId and sessionTag
      const badSlotAuth = await fetch(`${base}/api/canvas-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotId: 'bogus', sessionTag: 'u1' }),
      })
      expect(badSlotAuth.status).toBe(404)

      const missingTagAuth = await fetch(`${base}/api/canvas-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotId: 'ios-17-pro', sessionTag: '' }),
      })
      expect(missingTagAuth.status).toBe(400)

      const badTokenAuth = await fetch(`${base}/api/canvas-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotId: 'ios-17-pro', sessionTag: 'u1', accessToken: 12345 }),
      })
      expect(badTokenAuth.status).toBe(400)

      const badNestedTokens = await fetch(`${base}/api/canvas-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ios-17-pro', sessionId: 'signed-in', sessionTag: 'u1', tokens: ['nope'] }),
      })
      expect(badNestedTokens.status).toBe(400)

      const badSessionId = await fetch(`${base}/api/canvas-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ios-17-pro', sessionId: 'guest', sessionTag: 'u1' }),
      })
      expect(badSessionId.status).toBe(400)

      const conflictingSession = await fetch(`${base}/api/canvas-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'ios-17-pro',
          sessionId: 'signed-in',
          sessionTag: 'signed-out',
          tokens: { accessToken: 'a', refreshToken: 'r' },
        }),
      })
      expect(conflictingSession.status).toBe(400)

      const missingSignedInTokens = await fetch(`${base}/api/canvas-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ios-17-pro', sessionId: 'signed-in', sessionTag: 'u1', tokens: null }),
      })
      expect(missingSignedInTokens.status).toBe(400)

      // Unknown handoff nonce returns 404 with Cache-Control: no-store
      const missingHandoff = await fetch(`${base}/__canvas_handoff/${'a'.repeat(48)}`)
      expect(missingHandoff.status).toBe(404)
      expect(missingHandoff.headers.get('cache-control')).toBe('no-store')

      // Proxied requests with X-Forwarded-For or Forwarded are strictly rejected (403)
      const xffHandoff = await fetch(`${base}/__canvas_handoff/${'a'.repeat(48)}`, {
        headers: { 'X-Forwarded-For': '203.0.113.10' },
      })
      expect(xffHandoff.status).toBe(403)
      expect(xffHandoff.headers.get('cache-control')).toBe('no-store')

      const fwdHandoff = await fetch(`${base}/__canvas_handoff/${'a'.repeat(48)}`, {
        headers: { Forwarded: 'for=203.0.113.10' },
      })
      expect(fwdHandoff.status).toBe(403)
    } finally {
      await fetch(`${base}/api/stop`, { method: 'POST' }).catch(() => {})
      await new Promise<void>((res) => {
        const t = setTimeout(() => {
          proc.kill('SIGKILL')
          res()
        }, 2000)
        proc.once('exit', () => {
          clearTimeout(t)
          res()
        })
      })
    }
  })
})

describe('disposabl-canvas cold-boot readiness, tiny-frame retry, and runtime error filtering', () => {
  test('waitForDisplayReady polls until host width >= 50%, canvasReady is true, and two rAFs settle', async () => {
    const iosSlot = { ptW: 402, ptH: 874 }
    let clipPoll = 0
    let rafCalls = 0
    const page = {
      evaluate: async (expr: string) => {
        if (expr.includes('requestAnimationFrame')) {
          rafCalls += 1
          return true
        }
        clipPoll += 1
        // 1: missing host, 2: host too small (< 50% width), 3: unresized canvas, 4+: ready
        if (clipPoll === 1) return null
        if (clipPoll === 2) return { x: 0, y: 0, width: 100, height: 217, canvasReady: true }
        if (clipPoll === 3) return { x: 0, y: 0, width: 402, height: 874, canvasReady: false }
        return { x: 0, y: 0, width: 402, height: 874, canvasReady: true }
      },
    }

    const ready = await waitForDisplayReady(page, iosSlot, 1000, { pollIntervalMs: 5 })
    expect(ready).toEqual({ x: 0, y: 0, width: 402, height: 874 })
    expect(rafCalls).toBe(1)
    expect(clipPoll).toBe(5)

    // Times out cleanly when host stays too narrow (< ptW * 0.5)
    const tooSmall = await waitForDisplayReady(
      { evaluate: async () => ({ x: 0, y: 0, width: 80, height: 174, canvasReady: true }) },
      iosSlot,
      30,
      { pollIntervalMs: 5 },
    )
    expect(tooSmall).toBeNull()
  })

  test('isSuspiciouslyTinyFrame and captureValidatedFrame fast-path warm shots and retry tiny cold-boot captures', async () => {
    const androidSlot = { ptW: 360, ptH: 808 }
    const iosSlot = { ptW: 402, ptH: 874 }
    const tinyViewport = { ptW: 100, ptH: 100 }

    expect(isSuspiciouslyTinyFrame(2860, androidSlot)).toBe(true)
    expect(isSuspiciouslyTinyFrame(2979, iosSlot)).toBe(true)
    expect(isSuspiciouslyTinyFrame(45_000, iosSlot)).toBe(false)
    expect(isSuspiciouslyTinyFrame(2860, tinyViewport)).toBe(false)

    // 1. Warm slot returns immediately on first screenshot without retrying or invoking peach screenshot
    let shotCount = 0
    let simShotCount = 0
    const warmBuf = Buffer.alloc(42_000, 1)
    const warmRes = await captureValidatedFrame({
      slot: iosSlot,
      page: {
        evaluate: async () => ({ x: 0, y: 0, width: 402, height: 874, canvasReady: true }),
        screenshot: async () => {
          shotCount += 1
          return warmBuf
        },
      },
      captureSimScreenshot: async () => {
        simShotCount += 1
        return Buffer.alloc(50_000, 2)
      },
      retryDelayMs: 5,
      displayReadyTimeoutMs: 50,
    })
    expect(warmRes).toBe(warmBuf)
    expect(shotCount).toBe(1)
    expect(simShotCount).toBe(0)

    // 2. Cold slot with 2,860-byte corner frame waits, re-checks display ready, and commits valid retried frame
    shotCount = 0
    simShotCount = 0
    const tinyBuf = Buffer.alloc(2860, 1)
    const recoveredBuf = Buffer.alloc(38_000, 2)
    const retriedRes = await captureValidatedFrame({
      slot: androidSlot,
      page: {
        evaluate: async (expr) =>
          expr.includes('requestAnimationFrame')
            ? true
            : { x: 0, y: 0, width: 360, height: 808, canvasReady: true },
        screenshot: async () => {
          shotCount += 1
          return shotCount === 1 ? tinyBuf : recoveredBuf
        },
      },
      captureSimScreenshot: async () => {
        simShotCount += 1
        return Buffer.alloc(50_000, 3)
      },
      retryDelayMs: 5,
      displayReadyTimeoutMs: 50,
    })
    expect(retriedRes).toBe(recoveredBuf)
    expect(shotCount).toBe(2)
    expect(simShotCount).toBe(0)

    // 3. Persistent tiny clipped frame falls back to peach screenshot and returns the larger frame
    shotCount = 0
    simShotCount = 0
    const peachBuf = Buffer.alloc(41_000, 4)
    const fallbackRes = await captureValidatedFrame({
      slot: iosSlot,
      page: {
        evaluate: async (expr) =>
          expr.includes('requestAnimationFrame')
            ? true
            : { x: 0, y: 0, width: 402, height: 874, canvasReady: true },
        screenshot: async () => {
          shotCount += 1
          return Buffer.alloc(2979, 1)
        },
      },
      captureSimScreenshot: async () => {
        simShotCount += 1
        return peachBuf
      },
      retryDelayMs: 5,
      displayReadyTimeoutMs: 50,
    })
    expect(fallbackRes).toBe(peachBuf)
    expect(shotCount).toBe(2)
    expect(simShotCount).toBe(1)

    // 4. Legitimately minimal screen still returns largest available tiny frame instead of failing
    const minimalRes = await captureValidatedFrame({
      slot: iosSlot,
      page: {
        evaluate: async (expr) =>
          expr.includes('requestAnimationFrame')
            ? true
            : { x: 0, y: 0, width: 402, height: 874, canvasReady: true },
        screenshot: async () => Buffer.alloc(3200, 5),
      },
      captureSimScreenshot: async () => null,
      retryDelayMs: 5,
      displayReadyTimeoutMs: 50,
    })
    expect(minimalRes?.byteLength).toBe(3200)

    // 5. Explicitly unready display host (canvasReady: false) NEVER falls through to unclipped screenshot
    let unclippedCalled = false
    const unreadyRes = await captureValidatedFrame({
      slot: androidSlot,
      page: {
        evaluate: async () => ({ x: 0, y: 0, width: 360, height: 808, canvasReady: false }),
        screenshot: async (opts) => {
          if (!opts.clip) unclippedCalled = true
          return Buffer.alloc(4000, 6)
        },
      },
      captureSimScreenshot: async () => null,
      retryDelayMs: 5,
      displayReadyTimeoutMs: 30,
    })
    expect(unreadyRes).toBeNull()
    expect(unclippedCalled).toBe(false)
  })

  test('waitForTenantAppMount exits immediately when mounted and returns false cleanly on timeout', async () => {
    let calls = 0
    const immediate = await waitForTenantAppMount(
      async (expr) => {
        calls += 1
        expect(expr).toContain('__disposablCanvasBridge')
        expect(expr).toContain('__oneNative')
        return { ok: true, value: true }
      },
      1000,
      { pollIntervalMs: 5 },
    )
    expect(immediate).toBe(true)
    expect(calls).toBe(1)

    calls = 0
    const delayed = await waitForTenantAppMount(
      async () => {
        calls += 1
        return { ok: true, value: calls >= 3 }
      },
      1000,
      { pollIntervalMs: 5 },
    )
    expect(delayed).toBe(true)
    expect(calls).toBe(3)

    const timedOut = await waitForTenantAppMount(
      async () => ({ ok: true, value: false }),
      25,
      { pollIntervalMs: 5 },
    )
    expect(timedOut).toBe(false)
  })

  test('filterBenignRuntimeErrors strips Chromium ResizeObserver loop warnings while preserving real errors and counts', () => {
    expect(filterBenignRuntimeErrors('')).toBe('no errors captured')
    expect(filterBenignRuntimeErrors('   ')).toBe('no errors captured')
    expect(filterBenignRuntimeErrors('no errors captured')).toBe('no errors captured')

    // Single and multiple benign ResizeObserver errors -> "no errors captured"
    expect(
      filterBenignRuntimeErrors(
        '1 error(s):\n\nResizeObserver loop completed with undelivered notifications.',
      ),
    ).toBe('no errors captured')
    expect(
      filterBenignRuntimeErrors(
        '2 error(s):\n\n[12:00:00] ResizeObserver loop completed with undelivered notifications.\n    at window\n\n[12:00:01] ResizeObserver loop limit exceeded',
      ),
    ).toBe('no errors captured')
    expect(
      filterBenignRuntimeErrors('ResizeObserver loop completed with undelivered notifications.'),
    ).toBe('no errors captured')

    // Mixed benign + real errors with blank-line blocks -> updated count and real errors only
    expect(
      filterBenignRuntimeErrors(
        '3 error(s):\n\n[12:00:00] ResizeObserver loop completed with undelivered notifications.\n    at window\n\n[12:00:01] TypeError: Cannot read properties of undefined\n    at Workspace (app.js:42:10)\n\n[12:00:02] ReferenceError: foo is not defined',
      ),
    ).toBe(
      '2 error(s):\n\n[12:00:01] TypeError: Cannot read properties of undefined\n    at Workspace (app.js:42:10)\n\n[12:00:02] ReferenceError: foo is not defined',
    )

    // Mixed benign + real errors with single-newline entries + indented stack trace
    expect(
      filterBenignRuntimeErrors(
        '2 error(s):\nResizeObserver loop limit exceeded\nTypeError: boom\n    at fn (app.js:10:2)',
      ),
    ).toBe('1 error(s):\n\nTypeError: boom\n    at fn (app.js:10:2)')

    // Real errors without ResizeObserver warnings remain 100% untouched
    const realError =
      '1 error(s):\n\nError: core operation webView requires a Peach host adapter\n    at WebView (bundle.js:99:1)'
    expect(filterBenignRuntimeErrors(realError)).toBe(realError)

    // JSON output is filtered structurally without breaking JSON syntax
    expect(
      filterBenignRuntimeErrors(
        JSON.stringify([
          { message: 'ResizeObserver loop completed with undelivered notifications.' },
          { message: 'TypeError: real failure' },
        ]),
      ),
    ).toBe(JSON.stringify([{ message: 'TypeError: real failure' }]))
    expect(
      filterBenignRuntimeErrors(
        JSON.stringify([{ message: 'ResizeObserver loop limit exceeded' }]),
      ),
    ).toBe('no errors captured')
  })
})

describe('isEmbeddedFrame() loopback dev Canvas allowlist', () => {
  const originalWindow = globalThis.window
  const originalNodeEnv = process.env.NODE_ENV

  function withFakeWindow(
    opts: {
      nodeEnv: string
      embedded: boolean
      topThrows?: boolean
      windowOrigin?: string
      origin: string
      protocol?: string
      hostname: string
      hash: string
    },
    fn: () => void,
  ) {
    process.env.NODE_ENV = opts.nodeEnv
    const selfObj: Record<string, unknown> = {}
    const fakeWindow: Record<string, unknown> = {
      self: selfObj,
      origin: opts.windowOrigin ?? opts.origin,
      location: {
        origin: opts.origin,
        protocol: opts.protocol ?? 'http:',
        hostname: opts.hostname,
        hash: opts.hash,
      },
    }
    if (opts.topThrows) {
      Object.defineProperty(fakeWindow, 'top', {
        get() {
          throw new Error('cross-origin')
        },
      })
    } else {
      fakeWindow.top = opts.embedded ? {} : selfObj
    }
    ;(globalThis as { window?: unknown }).window = fakeWindow
    try {
      fn()
    } finally {
      process.env.NODE_ENV = originalNodeEnv
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = originalWindow
      }
    }
  }

  test('returns false for top-level windows regardless of env', () => {
    withFakeWindow(
      {
        nodeEnv: 'production',
        embedded: false,
        origin: 'https://www.disposabl.dev',
        protocol: 'https:',
        hostname: 'www.disposabl.dev',
        hash: '',
      },
      () => {
        expect(isEmbeddedFrame()).toBe(false)
      },
    )
  })

  test('returns false ONLY for loopback dev Canvas iframes with #__canvas_live', () => {
    for (const hostname of ['127.0.0.1', 'localhost', '[::1]']) {
      for (const hash of ['#__canvas_live', '#__canvas_live=1', '#__canvas_live=true', '#a=1&__canvas_live']) {
        withFakeWindow(
          {
            nodeEnv: 'development',
            embedded: true,
            origin: `http://${hostname}:3000`,
            hostname,
            hash,
          },
          () => {
            expect(isEmbeddedFrame()).toBe(false)
          },
        )
      }
    }

    // Even when accessing window.top throws cross-origin, loopback dev #__canvas_live is allowed
    withFakeWindow(
      {
        nodeEnv: 'development',
        embedded: true,
        topThrows: true,
        origin: 'http://127.0.0.1:4320',
        hostname: '127.0.0.1',
        hash: '#__canvas_live',
      },
      () => {
        expect(isEmbeddedFrame()).toBe(false)
      },
    )
  })

  test('returns true (strictly blocked) in production, sandboxed null-origin MCP iframes, non-loopback hosts, or without #__canvas_live', () => {
    // Production build on loopback with #__canvas_live -> strictly blocked
    withFakeWindow(
      {
        nodeEnv: 'production',
        embedded: true,
        origin: 'http://127.0.0.1:3000',
        hostname: '127.0.0.1',
        hash: '#__canvas_live',
      },
      () => {
        expect(isEmbeddedFrame()).toBe(true)
      },
    )

    // Sandboxed MCP iframe with origin === "null" -> strictly blocked
    withFakeWindow(
      {
        nodeEnv: 'development',
        embedded: true,
        origin: 'null',
        hostname: '127.0.0.1',
        hash: '#__canvas_live',
      },
      () => {
        expect(isEmbeddedFrame()).toBe(true)
      },
    )

    // Sandboxed iframe without allow-same-origin: location.origin is loopback, but window.origin is "null" -> strictly blocked
    withFakeWindow(
      {
        nodeEnv: 'development',
        embedded: true,
        windowOrigin: 'null',
        origin: 'http://127.0.0.1:3000',
        hostname: '127.0.0.1',
        hash: '#__canvas_live',
      },
      () => {
        expect(isEmbeddedFrame()).toBe(true)
      },
    )

    // Non-loopback hostnames -> strictly blocked
    for (const hostname of ['www.disposabl.dev', '127.0.0.1.evil.com', 'localhost.evil.com']) {
      withFakeWindow(
        {
          nodeEnv: 'development',
          embedded: true,
          origin: `https://${hostname}`,
          protocol: 'https:',
          hostname,
          hash: '#__canvas_live',
        },
        () => {
          expect(isEmbeddedFrame()).toBe(true)
        },
      )
    }

    // Missing or falsy #__canvas_live hash -> strictly blocked
    for (const hash of ['', '#', '#__canvas_live=0', '#__canvas_live=false', '#not__canvas_live']) {
      withFakeWindow(
        {
          nodeEnv: 'development',
          embedded: true,
          origin: 'http://127.0.0.1:3000',
          hostname: '127.0.0.1',
          hash,
        },
        () => {
          expect(isEmbeddedFrame()).toBe(true)
        },
      )
    }
  })

  test('useCanUseLiveConvex stays false in #__canvas_live iframes until ConvexAvailableContext is true', () => {
    const originalConvexUrl = process.env.VITE_CONVEX_URL
    function Probe() {
      return createElement('span', null, String(useCanUseLiveConvex(isEmbeddedFrame)))
    }
    try {
      process.env.VITE_CONVEX_URL = 'https://example.convex.cloud'
      withFakeWindow(
        {
          nodeEnv: 'development',
          embedded: true,
          origin: 'http://127.0.0.1:3000',
          hostname: '127.0.0.1',
          hash: '#__canvas_live',
        },
        () => {
          expect(isEmbeddedFrame()).toBe(false)

          // Default ConvexAvailableContext is false (e.g. @disposabl/kit@^1.33.1 WebAuthProvider skipping ConvexAuthProvider)
          expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>false</span>')
          expect(
            renderToStaticMarkup(
              createElement(ConvexAvailableContext.Provider, { value: false }, createElement(Probe)),
            ),
          ).toBe('<span>false</span>')

          // Once WebAuthProvider mounts ConvexAuthProvider (ConvexAvailableContext = true), live Convex activates
          expect(
            renderToStaticMarkup(
              createElement(ConvexAvailableContext.Provider, { value: true }, createElement(Probe)),
            ),
          ).toBe('<span>true</span>')

          // Still false when VITE_CONVEX_URL is absent even if ConvexAvailableContext is true
          delete process.env.VITE_CONVEX_URL
          expect(
            renderToStaticMarkup(
              createElement(ConvexAvailableContext.Provider, { value: true }, createElement(Probe)),
            ),
          ).toBe('<span>false</span>')
        },
      )

      // Even if ConvexAvailableContext were somehow true, sandboxed/prod embedded frames stay blocked
      process.env.VITE_CONVEX_URL = 'https://example.convex.cloud'
      withFakeWindow(
        {
          nodeEnv: 'production',
          embedded: true,
          origin: 'http://127.0.0.1:3000',
          hostname: '127.0.0.1',
          hash: '#__canvas_live',
        },
        () => {
          expect(
            renderToStaticMarkup(
              createElement(ConvexAvailableContext.Provider, { value: true }, createElement(Probe)),
            ),
          ).toBe('<span>false</span>')
        },
      )
    } finally {
      if (originalConvexUrl === undefined) delete process.env.VITE_CONVEX_URL
      else process.env.VITE_CONVEX_URL = originalConvexUrl
    }
  })
})

describe('Peach v2 2-sim shared iOS/Duo lane, peach state --json capture, and Linux native host', () => {
  const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const makeFakePng = (size = 6144, width = 804, height = 1748) => {
    const ihdr = Buffer.alloc(16)
    ihdr.writeUInt32BE(13, 0)
    ihdr.write('IHDR', 4, 'ascii')
    ihdr.writeUInt32BE(width, 8)
    ihdr.writeUInt32BE(height, 12)
    return Buffer.concat([PNG_HEADER, ihdr, Buffer.alloc(Math.max(0, size - 24), 0x42)])
  }

  test('maps all 3 iOS/Duo slots onto shared ios-lane and Pixel 10 onto android-lane with MAX_LIVE_SIMS = 2', () => {
    expect(MAX_LIVE_SIMS).toBe(2)
    expect(SLOTS.map((s) => [s.id, laneIdForSlot(s)])).toEqual([
      ['ios-17-pro', 'ios-lane'],
      ['and-pixel-10', 'android-lane'],
      ['ios-duo-closed', 'ios-lane'],
      ['ios-duo-book', 'ios-lane'],
    ])
    expect(viewportForSlot({ foldable: true }, 'closed')).toEqual({ width: 466, height: 678 })
    expect(viewportForSlot({ foldable: true }, 'book')).toEqual({ width: 951, height: 669 })
    expect(viewportForSlot({ foldable: true }, 'open')).toEqual({ width: 951, height: 669 })
    expect(viewportForSlot({ foldable: true }, 'laptop')).toEqual({ width: 669, height: 951 })

    const meta = { bridgePort: 7668, activeRuntime: '0.1.4348' }
    const duoSlot = SLOTS.find((s) => s.id === 'ios-duo-book')!
    const laptopUrl = new URL(buildTargetUrl(meta, duoSlot, 'laptop', '4320', 'low'))
    expect(laptopUrl.searchParams.get('orientation')).toBe('portrait')
    expect(laptopUrl.searchParams.get('posture')).toBe('laptop')
  })

  test('planLaneActivation and executeInPlaceLaneSwitch reuse shared ios-lane across ios-17-pro, ios-duo-closed, and ios-duo-book without cold booting', async () => {
    const iosSlot = SLOTS.find((s) => s.id === 'ios-17-pro')!
    const duoClosedSlot = SLOTS.find((s) => s.id === 'ios-duo-closed')!
    const duoBookSlot = SLOTS.find((s) => s.id === 'ios-duo-book')!

    const lane = {
      live: true,
      simId: 'sim-ios-1',
      activeSlotId: 'ios-17-pro' as string | null,
      activeDevice: 'iphone-17-pro' as string | null,
      activePosture: null as 'closed' | 'book' | 'open' | 'laptop' | 'tent' | null,
      appTarget: '4320' as string | null,
    }

    // 1. ios-17-pro -> ios-duo-closed on same target: in-place `device set iphone-duo` + `wait ready` + viewport 466x678
    const toClosedPlan = planLaneActivation({ lane, slot: duoClosedSlot, wantPosture: 'closed', target: '4320' })
    expect(toClosedPlan).toEqual({
      mode: 'in-place',
      needsDeviceSet: true,
      needsPostureSet: false,
      needsSessionReset: false,
      needsRouteReset: false,
      wantDevice: 'iphone-duo',
      wantPosture: 'closed',
      wantViewport: { width: 466, height: 678 },
    })

    const calls: string[] = []
    const viewports: Array<{ width: number; height: number }> = []
    const res1 = await executeInPlaceLaneSwitch({
      plan: toClosedPlan,
      simId: lane.simId!,
      slot: duoClosedSlot,
      hasTarget: true,
      runSim: async (simId, args) => {
        calls.push(`${simId}:${args.join(' ')}`)
        return { ok: true, stdout: 'ok', stderr: '' }
      },
      setViewportSize: async (vp) => {
        viewports.push(vp)
      },
      waitTenantMount: async () => {
        calls.push('waitTenantMount')
        return true
      },
      sleep: async () => {},
    })
    expect(res1).toEqual({
      ok: true,
      simId: 'sim-ios-1',
      deviceReloaded: true,
      activeDevice: 'iphone-duo',
      activePosture: 'closed',
    })
    expect(calls).toEqual([
      'sim-ios-1:device set iphone-duo',
      'sim-ios-1:wait ready --max-ms 10000',
      'waitTenantMount',
    ])
    expect(viewports).toEqual([{ width: 466, height: 678 }])

    lane.activeSlotId = 'ios-duo-closed'
    lane.activeDevice = 'iphone-duo'
    lane.activePosture = 'closed'

    // 2. ios-duo-closed -> ios-duo-book on same target: posture-only switch (NO device set, NO reload!) + viewport 951x669
    const toBookPlan = planLaneActivation({ lane, slot: duoBookSlot, wantPosture: 'book', target: '4320' })
    expect(toBookPlan).toEqual({
      mode: 'in-place',
      needsDeviceSet: false,
      needsPostureSet: true,
      needsSessionReset: false,
      needsRouteReset: false,
      wantDevice: 'iphone-duo',
      wantPosture: 'book',
      wantViewport: { width: 951, height: 669 },
    })

    calls.length = 0
    viewports.length = 0
    const res2 = await executeInPlaceLaneSwitch({
      plan: toBookPlan,
      simId: lane.simId!,
      slot: duoBookSlot,
      hasTarget: true,
      runSim: async (simId, args) => {
        calls.push(`${simId}:${args.join(' ')}`)
        return { ok: true, stdout: 'set posture: book', stderr: '' }
      },
      setViewportSize: async (vp) => {
        viewports.push(vp)
      },
      sleep: async () => {},
    })
    expect(res2).toEqual({
      ok: true,
      simId: 'sim-ios-1',
      deviceReloaded: false,
      activeDevice: 'iphone-duo',
      activePosture: 'book',
    })
    expect(calls).toEqual(['sim-ios-1:device posture book'])
    expect(viewports).toEqual([{ width: 951, height: 669 }])

    lane.activeSlotId = 'ios-duo-book'
    lane.activePosture = 'book'

    // 3. ios-duo-book -> ios-17-pro: in-place `device set iphone-17-pro` + viewport 402x874
    const backToIosPlan = planLaneActivation({ lane, slot: iosSlot, target: '4320' })
    expect(backToIosPlan.mode).toBe('in-place')
    expect(backToIosPlan.needsDeviceSet).toBe(true)
    expect(backToIosPlan.needsPostureSet).toBe(false)
    expect(backToIosPlan.wantViewport).toEqual({ width: 402, height: 874 })

    // 3b. Blank Home (`hasTarget: false`) waits on sim reconnect (`do wait 5`) instead of hanging on `wait ready`
    const blankCalls: string[] = []
    const blankRes = await executeInPlaceLaneSwitch({
      plan: backToIosPlan,
      simId: lane.simId!,
      slot: iosSlot,
      hasTarget: false,
      runSim: async (simId, args) => {
        blankCalls.push(`${simId}:${args.join(' ')}`)
        return { ok: true, stdout: 'ok', stderr: '' }
      },
      sleep: async () => {},
    })
    expect(blankRes.ok).toBe(true)
    expect(blankCalls).toEqual([
      'sim-ios-1:device set iphone-17-pro',
      'sim-ios-1:do wait 5',
    ])

    // 4. Switching to a DIFFERENT appTarget requires a clean cold boot
    const diffTargetPlan = planLaneActivation({ lane, slot: iosSlot, target: '4399' })
    expect(diffTargetPlan.mode).toBe('cold-boot')

    // 5. Internal ensureSlotActive on same slot + same device + same posture + same target is a noop
    const noopPlan = planLaneActivation({ lane, slot: duoBookSlot, wantPosture: 'book', target: '4320' })
    expect(noopPlan.mode).toBe('noop')

    // 6. Explicit POST /api/load on the SAME active slot + same target MUST cold-boot/reload edited bundle (never noop!)
    const explicitSameSlot = planLaneActivation({
      lane,
      slot: duoBookSlot,
      wantPosture: 'book',
      target: '4320',
      explicitLoad: true,
    })
    expect(explicitSameSlot.mode).toBe('cold-boot')

    // 7. Explicit POST /api/load switching logical slots on ios-lane requires auth session clear & route reset
    const explicitPostureSwitch = planLaneActivation({
      lane,
      slot: duoClosedSlot,
      wantPosture: 'closed',
      target: '4320',
      explicitLoad: true,
    })
    expect(explicitPostureSwitch).toMatchObject({
      mode: 'in-place',
      needsDeviceSet: false,
      needsPostureSet: true,
      needsSessionReset: true,
      needsRouteReset: true,
    })

    const explicitDeviceSwitch = planLaneActivation({
      lane,
      slot: iosSlot,
      target: '4320',
      explicitLoad: true,
    })
    expect(explicitDeviceSwitch).toMatchObject({
      mode: 'in-place',
      needsDeviceSet: true,
      needsSessionReset: true,
      needsRouteReset: true,
    })
  })

  test('resetSharedLaneOnExplicitLoad clears signed-in sessions and resets route to /, failing closed to cold-boot on error', async () => {
    // 1. Posture-only switch (ios-duo-closed -> ios-duo-book) after signed-in + deep route clears session AND navigates to /
    let cleared = 0
    let navigatedHome = 0
    const postureReset = await resetSharedLaneOnExplicitLoad({
      priorSessionId: 'signed-in',
      deviceReloaded: false,
      needsSessionReset: true,
      needsRouteReset: true,
      clearSession: async () => {
        cleared += 1
        return { ok: true, supported: true, applied: true }
      },
      navigateHome: async () => {
        navigatedHome += 1
        return { ok: true }
      },
    })
    expect(postureReset).toEqual({
      ok: true,
      sessionCleared: true,
      routeReset: true,
      sessionId: 'signed-out',
    })
    expect(cleared).toBe(1)
    expect(navigatedHome).toBe(1)

    // 2. Device switch (ios-17-pro -> ios-duo-closed) STILL clears persisted signed-in storage and verifies route /
    cleared = 0
    navigatedHome = 0
    const deviceReset = await resetSharedLaneOnExplicitLoad({
      priorSessionId: 'signed-in',
      deviceReloaded: true,
      needsSessionReset: true,
      needsRouteReset: true,
      clearSession: async () => {
        cleared += 1
        return { ok: true, supported: true, applied: true }
      },
      navigateHome: async () => {
        navigatedHome += 1
        return { ok: true }
      },
    })
    expect(deviceReset.ok).toBe(true)
    expect(cleared).toBe(1)
    expect(navigatedHome).toBe(1)

    // 3. Previously signed-in app without auth bridge fails closed to cold-boot (fresh CdpContext!)
    const unsupportedWhileSignedIn = await resetSharedLaneOnExplicitLoad({
      priorSessionId: 'signed-in',
      deviceReloaded: false,
      needsSessionReset: true,
      needsRouteReset: true,
      clearSession: async () => ({ ok: true, supported: false }),
      navigateHome: async () => ({ ok: true }),
    })
    expect(unsupportedWhileSignedIn).toEqual({
      ok: false,
      fallbackToColdBoot: true,
      reason: 'session-clear-unsupported',
    })

    // 4. Failed route reset fails closed to cold-boot
    const failedNav = await resetSharedLaneOnExplicitLoad({
      priorSessionId: 'signed-out',
      deviceReloaded: false,
      needsSessionReset: true,
      needsRouteReset: true,
      clearSession: async () => ({ ok: true, supported: true }),
      navigateHome: async () => ({ ok: false }),
    })
    expect(failedNav).toEqual({
      ok: false,
      fallbackToColdBoot: true,
      reason: 'route-reset-failed',
    })
  })

  test('parsePeachDoChainResult fails closed when exit code is 0 but JSON reports ok:false or a failed step, and maps per-step outputs', async () => {
    // 1. Exit 0 with top-level ok:false -> fails
    expect(
      parsePeachDoChainResult(JSON.stringify({ ok: false, error: 'element not visible' }), 2, true),
    ).toEqual({
      ok: false,
      errorOutput: 'element not visible',
    })

    // 2. Exit 0 with step 1 ok and step 2 ok:false -> fails at index 1 with exact error
    const midFail = parsePeachDoChainResult(
      `→ daemon :7668\n${JSON.stringify({
        ok: true,
        steps: [
          { ok: true, output: 'tapped email' },
          { ok: false, error: 'selector submit not found' },
          { ok: true, output: 'not reached' },
        ],
      })}`,
      3,
      true,
    )
    expect(midFail.ok).toBe(false)
    expect(midFail.failedIndex).toBe(1)
    expect(midFail.errorOutput).toBe('selector submit not found')

    // 3. Truncated results array (fewer steps returned than requested) -> fails
    const truncated = parsePeachDoChainResult(
      JSON.stringify({ ok: true, results: [{ ok: true, output: 'step 1' }] }),
      2,
      true,
    )
    expect(truncated.ok).toBe(false)
    expect(truncated.failedIndex).toBe(1)

    // 4. Clean success maps per-step outputs cleanly inside runGroupedSimBatch
    const mapped = await runGroupedSimBatch(
      [
        ['do', 'tap', 'email'],
        ['do', 'type', 'hi@example.com'],
      ],
      async (args, count) => {
        const parsed = parsePeachDoChainResult(
          JSON.stringify({
            ok: true,
            steps: [
              { ok: true, output: 'tapped email' },
              { ok: true, output: 'typed hi@example.com' },
            ],
          }),
          count,
          true,
        )
        return {
          id: 'ios-17-pro',
          simId: 'sim-1',
          ok: parsed.ok,
          output: args.join(' '),
          stepOutputs: parsed.stepOutputs,
        }
      },
    )
    expect(mapped).toEqual([
      { id: 'ios-17-pro', simId: 'sim-1', ok: true, output: 'tapped email' },
      { id: 'ios-17-pro', simId: 'sim-1', ok: true, output: 'typed hi@example.com' },
    ])

    // 5. Failed coalesced chain reports exact batch-relative failedIndex and sets grouped: true
    let routeInvalidated = false
    const failedBatch = await runGroupedSimBatch(
      [
        ['get', 'errors'],
        ['do', 'tap', 'email'],
        ['do', 'tap-text', 'Missing'],
        ['do', 'key', 'return'],
      ],
      async (args, count) => {
        if (args[0] === 'get') return { id: 'ios-17-pro', simId: 'sim-1', ok: true, output: 'none' }
        const parsed = parsePeachDoChainResult(
          JSON.stringify({
            ok: true,
            steps: [
              { ok: true, output: 'tapped email' },
              { ok: false, error: 'Missing not found' },
            ],
          }),
          count,
          true,
        )
        return {
          id: 'ios-17-pro',
          simId: 'sim-1',
          ok: parsed.ok,
          output: parsed.errorOutput ?? '',
          failedIndex: parsed.failedIndex,
        }
      },
      () => {
        routeInvalidated = true
      },
    )
    expect(routeInvalidated).toBe(true)
    expect(failedBatch).toEqual([
      { id: 'ios-17-pro', simId: 'sim-1', ok: true, output: 'none' },
      {
        id: 'ios-17-pro',
        simId: 'sim-1',
        ok: false,
        output: 'Missing not found',
        grouped: true,
        stepCount: 3,
        startIndex: 1,
        failedIndex: 2,
      },
    ])
  })

  test('parsePeachStateJson extracts balanced JSON amidst CLI noise, validates PNG magic header + >=1000 bytes, and extracts all fields', () => {
    const validPng = makeFakePng(2400)
    const payload = {
      capturedAt: 1798899233874,
      screenshot: `data:image/png;base64,${validPng.toString('base64')}`,
      tree: [{ nodeId: 1, type: 'button', text: 'Sign in {now}', geometry: { x: 10, y: 20, width: 120, height: 44 } }],
      route: { url: 'http://runtime.localhost:7668/rn/4320', screen: '/login', stack: ['/'] },
      recentErrors: [
        { message: 'ResizeObserver loop completed with undelivered notifications.' },
        { message: 'TypeError: boom' },
      ],
      keyboard: { visible: true, mode: 'letters' },
    }
    const noisyStdout = [
      '  → daemon bridge :7668 {hint: ok}',
      '{"log":"ignored-leading-json"}',
      JSON.stringify(payload),
      '  since last: 2 routes — {done}',
    ].join('\n')

    const parsed = parsePeachStateJson(noisyStdout)
    expect(parsed).not.toBeNull()
    expect(parsed!.png.equals(validPng)).toBe(true)
    expect(parsed!.tree).toHaveLength(1)
    expect(parsed!.route).toEqual(payload.route)
    expect(parsed!.recentErrors).toEqual(payload.recentErrors)
    expect(parsed!.keyboard).toEqual({ visible: true, mode: 'letters' })
    expect(formatPeachStateErrors(parsed!.recentErrors)).toBe('1 error(s):\n\nTypeError: boom')
    expect(
      formatPeachStateErrors([{ message: 'ResizeObserver loop limit exceeded' }]),
    ).toBe('no errors captured')

    // Fast-path clean JSON works directly without scanning
    const cleanParsed = parsePeachStateJson(JSON.stringify(payload))
    expect(cleanParsed?.png.equals(validPng)).toBe(true)

    // Unbalanced `{` in leading CLI log noise does NOT break valid trailing JSON
    const unbalancedLead = [
      '[peach] warn: unmatched { brace in log output',
      JSON.stringify(payload),
      '[peach] trailing } brace',
    ].join('\n')
    const unbalancedParsed = parsePeachStateJson(unbalancedLead)
    expect(unbalancedParsed).not.toBeNull()
    expect(unbalancedParsed!.png.equals(validPng)).toBe(true)

    // Raw base64 (without data: URI prefix) also works
    const rawB64Parsed = parsePeachStateJson(
      JSON.stringify({ screenshot: validPng.toString('base64'), tree: [] }),
    )
    expect(rawB64Parsed?.png.byteLength).toBe(2400)

    // Rejects PNG < 1000 bytes
    const tinyPng = makeFakePng(512)
    expect(
      parsePeachStateJson(JSON.stringify({ screenshot: `data:image/png;base64,${tinyPng.toString('base64')}`, tree: [] })),
    ).toBeNull()

    // Rejects non-PNG bytes (e.g. JPEG header) even if >= 1000 bytes
    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 1)])
    expect(
      parsePeachStateJson(JSON.stringify({ screenshot: fakeJpeg.toString('base64'), tree: [] })),
    ).toBeNull()

    // Rejects malformed / empty stdout
    expect(parsePeachStateJson('')).toBeNull()
    expect(parsePeachStateJson('→ bridge error: no sim')).toBeNull()
  })

  test('peachTreeToCanvasNodes converts, filters, clamps, dedupes, and caps at 400 Canvas DomNodes', () => {
    const tree = [
      {
        nodeId: 1,
        type: 'view',
        testID: 'sootsim-system-status-bar',
        geometry: { x: 0, y: 0, width: 402, height: 874 },
        children: [
          { nodeId: 2, type: 'text', text: '9:41', geometry: { x: 20, y: 10, width: 40, height: 20 } },
        ],
      },
      {
        nodeId: 10,
        type: 'view',
        // Generic unlabeled container is omitted, but its children are traversed
        geometry: { x: 0, y: 0, width: 402, height: 874 },
        children: [
          {
            nodeId: 11,
            type: 'button',
            testID: 'cta-primary',
            label: 'Continue   Now',
            geometry: { x: -20, y: 100, width: 220, height: 48 },
          },
          {
            // Duplicate rect -> deduped
            nodeId: 12,
            type: 'text',
            text: 'Continue Now',
            geometry: { x: 0, y: 100, width: 200, height: 48 },
          },
          {
            // Hidden subtree -> skipped
            nodeId: 13,
            type: 'button',
            visible: false,
            text: 'Hidden',
            geometry: { x: 10, y: 200, width: 100, height: 40 },
          },
          {
            // Hairline (< 6pt) -> skipped
            nodeId: 14,
            type: 'view',
            testID: 'divider',
            geometry: { x: 0, y: 260, width: 402, height: 1 },
          },
          {
            // Completely offscreen -> skipped
            nodeId: 15,
            type: 'text',
            text: 'Offscreen',
            geometry: { x: 500, y: 100, width: 100, height: 40 },
          },
        ],
      },
    ]

    const nodes = peachTreeToCanvasNodes(tree, { width: 402, height: 874 })
    expect(nodes).toEqual([
      {
        tag: 'button',
        selector: '[data-testid="cta-primary"]',
        label: 'Continue Now',
        source: null,
        rect: { x: 0, y: 100, w: 200, h: 48 },
      },
    ])

    // Cap at 400 nodes even when tree has 500 distinct visible nodes
    const many = Array.from({ length: 500 }, (_, i) => ({
      nodeId: 1000 + i,
      type: 'text',
      text: `Item ${i}`,
      geometry: { x: (i % 10) * 30, y: Math.floor(i / 10) * 15, width: 24, height: 12 },
    }))
    const capped = peachTreeToCanvasNodes(many, { width: 402, height: 874 })
    expect(capped).toHaveLength(400)
  })

  test('captureSlotWithPeachState validates size & PNG aspect ratio, retries tiny/mismatched frames, and falls back to screenshot --no-shell then CDP', async () => {
    const slot = { ptW: 402, ptH: 874 }
    const statePng = makeFakePng(7000, 804, 1748)
    const noShellPng = makeFakePng(7500, 804, 1748)
    const cdpPng = makeFakePng(8000, 804, 1748)

    expect(readPngDimensions(statePng)).toEqual({ width: 804, height: 1748 })
    expect(isFrameAspectRatioMatch(statePng, slot)).toBe(true)
    // Stale closed-Duo portrait frame (932x1356) fails aspect match for book-Duo (951x669)
    expect(isFrameAspectRatioMatch(makeFakePng(9000, 932, 1356), { ptW: 951, ptH: 669 })).toBe(false)

    // Tier 1: peach state --json hot path returns PNG + nodes + errors without invoking fallbacks or get errors
    let noShellCalls = 0
    let cdpCalls = 0
    let errCalls = 0
    const tier1 = await captureSlotWithPeachState({
      slot,
      simId: 'sim-1',
      includeErrors: true,
      retryDelayMs: 1,
      sleep: async () => {},
      runPeachState: async () => ({
        ok: true,
        stdout: JSON.stringify({
          screenshot: `data:image/png;base64,${statePng.toString('base64')}`,
          tree: [{ nodeId: 1, type: 'button', testID: 'go', text: 'Go', geometry: { x: 10, y: 20, width: 80, height: 40 } }],
          recentErrors: [{ message: 'ResizeObserver loop limit exceeded' }],
        }),
        stderr: '',
      }),
      captureNoShellScreenshot: async () => {
        noShellCalls += 1
        return noShellPng
      },
      captureCdpFallback: async () => {
        cdpCalls += 1
        return cdpPng
      },
      getErrors: async () => {
        errCalls += 1
        return 'should not be called'
      },
    })
    expect(tier1?.source).toBe('peach-state')
    expect(tier1?.png.equals(statePng)).toBe(true)
    expect(tier1?.nodes).toHaveLength(1)
    expect(tier1?.errors).toBe('no errors captured')
    expect(noShellCalls).toBe(0)
    expect(cdpCalls).toBe(0)
    expect(errCalls).toBe(0)

    // Tier 1b: suspiciously tiny frame retries once and recovers on 2nd peach state --json call
    let stateAttempt = 0
    const tinyPng = makeFakePng(2500, 804, 1748)
    const recovered = await captureSlotWithPeachState({
      slot,
      simId: 'sim-1',
      includeErrors: true,
      retryDelayMs: 1,
      sleep: async () => {},
      runPeachState: async () => {
        stateAttempt += 1
        const buf = stateAttempt === 1 ? tinyPng : statePng
        return {
          ok: true,
          stdout: JSON.stringify({ screenshot: `data:image/png;base64,${buf.toString('base64')}`, tree: [] }),
          stderr: '',
        }
      },
      captureNoShellScreenshot: async () => {
        noShellCalls += 1
        return noShellPng
      },
    })
    expect(stateAttempt).toBe(2)
    expect(recovered?.source).toBe('peach-state')
    expect(recovered?.png.equals(statePng)).toBe(true)
    expect(noShellCalls).toBe(0)

    // Tier 2: peach state --json returns persistently tiny or aspect-mismatched PNG -> falls back to screenshot --no-shell + get errors
    const wrongAspectPng = makeFakePng(9000, 1902, 1338)
    const tier2 = await captureSlotWithPeachState({
      slot,
      simId: 'sim-1',
      includeErrors: true,
      retryDelayMs: 1,
      sleep: async () => {},
      runPeachState: async () => ({
        ok: true,
        stdout: JSON.stringify({ screenshot: wrongAspectPng.toString('base64'), tree: [] }),
        stderr: '',
      }),
      captureNoShellScreenshot: async () => {
        noShellCalls += 1
        return noShellPng
      },
      captureCdpFallback: async () => {
        cdpCalls += 1
        return cdpPng
      },
      getErrors: async () => {
        errCalls += 1
        return '1 error(s):\n\nReferenceError: x'
      },
    })
    expect(tier2?.source).toBe('peach-screenshot')
    expect(tier2?.png.equals(noShellPng)).toBe(true)
    expect(tier2?.errors).toBe('1 error(s):\n\nReferenceError: x')
    expect(noShellCalls).toBe(1)
    expect(cdpCalls).toBe(0)
    expect(errCalls).toBe(1)

    // Tier 3: both peach state --json AND screenshot --no-shell return aspect-mismatched / tiny frames -> falls back to CDP
    const tier3 = await captureSlotWithPeachState({
      slot,
      simId: 'sim-1',
      includeErrors: true,
      retryDelayMs: 1,
      sleep: async () => {},
      runPeachState: async () => ({
        ok: true,
        stdout: JSON.stringify({ screenshot: wrongAspectPng.toString('base64'), tree: [] }),
        stderr: '',
      }),
      captureNoShellScreenshot: async () => wrongAspectPng,
      captureCdpFallback: async () => {
        cdpCalls += 1
        return cdpPng
      },
      getErrors: async () => {
        errCalls += 1
        return 'no errors captured'
      },
    })
    expect(tier3?.source).toBe('cdp')
    expect(tier3?.png.equals(cdpPng)).toBe(true)
    expect(cdpCalls).toBe(1)
    expect(errCalls).toBe(2)

    // Aspect-mismatched frames NEVER leak through even when CDP returns null
    const rejectedOnly = await captureSlotWithPeachState({
      slot,
      simId: 'sim-1',
      retryDelayMs: 1,
      sleep: async () => {},
      runPeachState: async () => ({
        ok: true,
        stdout: JSON.stringify({ screenshot: wrongAspectPng.toString('base64'), tree: [] }),
        stderr: '',
      }),
      captureNoShellScreenshot: async () => wrongAspectPng,
      captureCdpFallback: async () => null,
    })
    expect(rejectedOnly).toBeNull()
  })

  test('detectLinuxNativeHost and buildNativeHostOpenArgs gate cleanly on Linux x64 and keep Android on direct CDP', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'disposabl-native-host-'))
    try {
      const v1Dir = join(tmp, 'desktop', 'versions', '8602.1', 'bin')
      const v2Dir = join(tmp, 'desktop', 'versions', '8611.1', 'bin')
      mkdirSync(v1Dir, { recursive: true })
      mkdirSync(v2Dir, { recursive: true })
      const bin1 = join(v1Dir, 'peach-host')
      const bin2 = join(v2Dir, 'peach-host')
      writeFileSync(bin1, '#!/bin/sh\n')
      writeFileSync(bin2, '#!/bin/sh\n')
      chmodSync(bin1, 0o755)
      chmodSync(bin2, 0o755)

      // macOS and Linux arm64 stay off the Linux x64 native host path
      expect(detectLinuxNativeHost({ platform: 'darwin', arch: 'arm64', peachHome: tmp }).available).toBe(false)
      expect(detectLinuxNativeHost({ platform: 'linux', arch: 'arm64', peachHome: tmp }).available).toBe(false)
      expect(
        detectLinuxNativeHost({
          platform: 'linux',
          arch: 'x64',
          peachHome: tmp,
          env: { DISPOSABL_PEACH_NATIVE_HOST: '0' },
        }).available,
      ).toBe(false)

      // Linux x64 selects highest installed version by default, and honors PEACH_DESKTOP_VERSION pin
      expect(detectLinuxNativeHost({ platform: 'linux', arch: 'x64', peachHome: tmp, env: {} })).toEqual({
        available: true,
        binaryPath: bin2,
        version: '8611.1',
      })
      expect(
        detectLinuxNativeHost({
          platform: 'linux',
          arch: 'x64',
          peachHome: tmp,
          env: { PEACH_DESKTOP_VERSION: '8602.1' },
        }),
      ).toEqual({
        available: true,
        binaryPath: bin1,
        version: '8602.1',
      })

      // Non-executable file is ignored
      chmodSync(bin1, 0o644)
      chmodSync(bin2, 0o644)
      expect(detectLinuxNativeHost({ platform: 'linux', arch: 'x64', peachHome: tmp, env: {} }).available).toBe(false)

      // buildNativeHostOpenArgs refuses Android (must keep direct CDP `&platform=android`),
      // and passes port number + `--no-stream` + `--cdp-port` for iOS/Duo
      const androidSlot = SLOTS.find((s) => s.id === 'and-pixel-10')!
      const iosSlot = SLOTS.find((s) => s.id === 'ios-17-pro')!
      const duoBookSlot = SLOTS.find((s) => s.id === 'ios-duo-book')!

      expect(
        buildNativeHostOpenArgs({
          slot: androidSlot,
          localPort: 4320,
          bridgePort: 7668,
          cdpPort: 9222,
          resolution: 'low',
        }),
      ).toBeNull()

      const iosArgs = buildNativeHostOpenArgs({
        slot: iosSlot,
        localPort: 4320,
        bridgePort: 7668,
        cdpPort: 9222,
        resolution: 'low',
      })!
      expect(iosArgs.slice(0, 2)).toEqual(['open', '4320'])
      expect(iosArgs).toContain('--driver')
      expect(iosArgs).toContain('playwright')
      expect(iosArgs).toContain('--headless')
      expect(iosArgs).toContain('--no-describe')
      expect(iosArgs).toContain('--no-hmr')
      expect(iosArgs).toContain('--no-stream')
      expect(iosArgs).not.toContain('--stream')
      expect(iosArgs).toContain('--cdp-port')
      expect(iosArgs).toContain('9222')
      expect(iosArgs).toContain('iphone-17-pro')

      const duoArgs = buildNativeHostOpenArgs({
        slot: duoBookSlot,
        posture: 'book',
        localPort: 4320,
        bridgePort: 7668,
        cdpPort: 9223,
        resolution: 'medium',
      })!
      expect(duoArgs).toContain('--posture')
      expect(duoArgs).toContain('book')
      expect(duoArgs).toContain('--orientation')
      expect(duoArgs).toContain('landscape')
      expect(duoArgs).not.toContain('--stream')

      // shouldUseLinuxNativeHost gates unauthenticated $SB_USER sandboxes + circuit breaker + Android
      const availableHost = { available: true, binaryPath: bin2, version: '8611.1' }
      expect(
        shouldUseLinuxNativeHost({
          nativeHostInfo: availableHost,
          slot: iosSlot,
          localPort: 4320,
          env: {},
        }),
      ).toBe(false)
      expect(
        shouldUseLinuxNativeHost({
          nativeHostInfo: availableHost,
          slot: iosSlot,
          localPort: 4320,
          env: { DISPOSABL_CANVAS_NATIVE_HOST: '1' },
        }),
      ).toBe(true)
      expect(
        shouldUseLinuxNativeHost({
          nativeHostInfo: availableHost,
          slot: iosSlot,
          localPort: 4320,
          disabledReason: 'native-host-cdp-connect-failed',
          env: { DISPOSABL_CANVAS_NATIVE_HOST: '1' },
        }),
      ).toBe(false)
      expect(
        shouldUseLinuxNativeHost({
          nativeHostInfo: availableHost,
          slot: androidSlot,
          localPort: 4320,
          env: { DISPOSABL_CANVAS_NATIVE_HOST: '1' },
        }),
      ).toBe(false)

      // resolveLocalDevPort preserves local bundle URLs for canvas-route navigation,
      // while resolveNativeHostLocalDevPort restricts native-host boot to bare ports / root URLs!
      expect(resolveLocalDevPort('4320')).toBe(4320)
      expect(resolveLocalDevPort('http://127.0.0.1:4320/')).toBe(4320)
      expect(resolveLocalDevPort('http://localhost:4320/native.bundle?platform=ios')).toBe(4320)
      expect(resolveNativeHostLocalDevPort('4320')).toBe(4320)
      expect(resolveNativeHostLocalDevPort('http://127.0.0.1:4320/')).toBe(4320)
      expect(resolveNativeHostLocalDevPort('http://127.0.0.1:4320/custom.bundle')).toBeNull()
      expect(resolveNativeHostLocalDevPort('http://127.0.0.1:4320/?variant=test')).toBeNull()

      // parsePeachDoChainResult rejects exit-0 top-level success:false / error payloads without steps
      expect(parsePeachDoChainResult('{"success":false,"error":"target missing"}', 2, true)).toEqual({
        ok: false,
        errorOutput: 'target missing',
      })
      expect(parsePeachDoChainResult('{"error":"boom"}', 1, true)).toEqual({
        ok: false,
        errorOutput: 'boom',
      })

      // attachChildExitCleanup registers and detaches exit listener cleanly
      const beforeExitListeners = process.listenerCount('exit')
      const detach = attachChildExitCleanup({ pid: 0, exitCode: 0, kill: () => true })
      expect(process.listenerCount('exit')).toBe(beforeExitListeners + 1)
      detach()
      expect(process.listenerCount('exit')).toBe(beforeExitListeners)

      // formatCaptureFileEntry returns ptW, ptH, nodes, errors, and optional dataBase64 for /api/capture
      const fakePng = makeFakePng(7000, 1902, 1338)
      const capEntry = formatCaptureFileEntry({
        slot: duoBookSlot,
        posture: 'laptop',
        outPath: '/tmp/ios-duo-book.png',
        bytes: fakePng,
        includeData: true,
        nodes: [
          {
            tag: 'button',
            selector: '[data-testid="save"]',
            label: 'Save',
            source: null,
            rect: { x: 10, y: 20, w: 100, h: 44 },
          },
        ],
        errors: 'no errors captured',
      })
      expect(capEntry).toEqual({
        id: 'ios-duo-book',
        name: 'iPhone Duo (Book)',
        path: '/tmp/ios-duo-book.png',
        bytes: 7000,
        ptW: 669,
        ptH: 951,
        dataBase64: fakePng.toString('base64'),
        nodes: [
          {
            tag: 'button',
            selector: '[data-testid="save"]',
            label: 'Save',
            source: null,
            rect: { x: 10, y: 20, w: 100, h: 44 },
          },
        ],
        errors: 'no errors captured',
      })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('closeRemoteCdpBrowser sends Browser.close to the browser-level /json/version WebSocket target', async () => {
    const receivedMethods: string[] = []
    let sawBrowserPath = false
    const mockCdp = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req, server) {
        const u = new URL(req.url)
        if (u.pathname === '/json/version') {
          return Response.json({
            webSocketDebuggerUrl: `ws://127.0.0.1:${mockCdp.port}/devtools/browser/test-id`,
          })
        }
        if (u.pathname === '/devtools/browser/test-id') {
          sawBrowserPath = true
          if (server.upgrade(req)) return
          return new Response('upgrade failed', { status: 400 })
        }
        return new Response('not found', { status: 404 })
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as { id?: number; method?: string }
          if (msg.method) receivedMethods.push(msg.method)
          ws.send(JSON.stringify({ id: msg.id, result: {} }))
        },
      },
    })
    try {
      const ok = await closeRemoteCdpBrowser(mockCdp.port!, 1500)
      expect(ok).toBe(true)
      expect(sawBrowserPath).toBe(true)
      expect(receivedMethods).toEqual(['Browser.close'])
    } finally {
      mockCdp.stop(true)
    }
  })
})
