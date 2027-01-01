import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { canUseLiveConvex, useCanUseLiveConvex } from '../apps/app/lib/liveConvex'
import { isEmbeddedFrame } from '../apps/app/lib/urlSync.web'

const appRequire = createRequire(resolve(import.meta.dir, '../apps/app/package.json'))
const { createElement } = appRequire('react') as typeof import('../apps/app/node_modules/react')
const { renderToStaticMarkup } = appRequire(
  'react-dom/server',
) as typeof import('../apps/app/node_modules/react-dom/server')
const { ConvexAvailableContext } = appRequire(
  '@disposabl/kit/client/auth',
) as typeof import('../node_modules/@disposabl/kit/client/auth/client')
import {
  applyCanvasAuthHandoff,
  applySimCacheUpdates,
  buildChromiumLaunchArgs,
  CanvasHandoffStore,
  CdpConnection,
  type CdpTransport,
  createCdpBrowser,
  discoverChromiumBinary,
  isLoopbackAddress,
  launchCdpBrowser,
  navigateViaCanvasBridge,
  pushMjpegChunk,
  SLOTS,
} from '../scripts/disposabl-canvas'

function createMockCdpTransport(
  onCommand: (
    msg: { id: number; method: string; params?: Record<string, unknown>; sessionId?: string },
    emit: (payload: Record<string, unknown>) => void,
  ) => void,
) {
  let msgHandler: ((data: string) => void) | null = null
  let closeHandler: ((reason?: string) => void) | null = null
  let closed = false
  const sent: Array<{ id: number; method: string; params?: Record<string, unknown>; sessionId?: string }> = []

  const emit = (payload: Record<string, unknown>) => {
    if (!closed) msgHandler?.(JSON.stringify(payload))
  }

  const transport: CdpTransport = {
    send(raw: string) {
      if (closed) throw new Error('transport closed')
      const parsed = JSON.parse(raw) as {
        id: number
        method: string
        params?: Record<string, unknown>
        sessionId?: string
      }
      sent.push(parsed)
      queueMicrotask(() => onCommand(parsed, emit))
    },
    close() {
      if (closed) return
      closed = true
      closeHandler?.('mock closed')
    },
    onMessage(handler) {
      msgHandler = handler
    },
    onClose(handler) {
      closeHandler = handler
    },
  }

  return {
    transport,
    sent,
    emit,
    simulateDrop(reason = 'socket dropped') {
      if (closed) return
      closed = true
      closeHandler?.(reason)
    },
  }
}

describe('disposabl-canvas direct CDP & binary discovery', () => {
  test('scripts/disposabl-canvas.ts has zero playwright-core or createRequire references', () => {
    const src = readFileSync(resolve(import.meta.dir, '../scripts/disposabl-canvas.ts'), 'utf8')
    expect(src).not.toContain('playwright-core')
    expect(src).not.toContain('createRequire')
  })

  test('discoverChromiumBinary prefers cached chrome-headless-shell with numeric version sort, then system Chrome, and respects DISPOSABL_CHROME_BIN', () => {
    const macFiles = new Set([
      '/Users/dev/Library/Caches/e2e/browsers',
      '/Users/dev/Library/Caches/e2e/browsers/chromium-headless-shell-140.0.1.0/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      '/Users/dev/Library/Caches/e2e/browsers/chromium-headless-shell-161.0.8219.4/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      '/Users/dev/Library/Caches/ms-playwright',
      '/Users/dev/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ])
    const macDirs: Record<string, string[]> = {
      '/Users/dev/Library/Caches/e2e/browsers': [
        'chromium-headless-shell-140.0.1.0',
        'chromium-headless-shell-161.0.8219.4',
      ],
      '/Users/dev/Library/Caches/ms-playwright': ['chromium_headless_shell-1255'],
    }
    const foundMac = discoverChromiumBinary({
      env: {},
      platform: 'darwin',
      arch: 'arm64',
      homeDir: '/Users/dev',
      exists: (p) => macFiles.has(p),
      readDir: (p) => macDirs[p] ?? [],
    })
    expect(foundMac).toEqual({
      executable:
        '/Users/dev/Library/Caches/e2e/browsers/chromium-headless-shell-161.0.8219.4/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      isHeadlessShell: true,
    })

    // Numeric sort picks 1000 over 999 in ms-playwright cache on Linux
    const linuxFiles = new Set([
      '/home/sb/.cache/ms-playwright',
      '/home/sb/.cache/ms-playwright/chromium_headless_shell-999/chrome-headless-shell-linux64/chrome-headless-shell',
      '/home/sb/.cache/ms-playwright/chromium_headless_shell-1000/chrome-headless-shell-linux64/chrome-headless-shell',
      '/usr/bin/google-chrome',
    ])
    const foundLinux = discoverChromiumBinary({
      env: {},
      platform: 'linux',
      arch: 'x64',
      homeDir: '/home/sb',
      exists: (p) => linuxFiles.has(p),
      readDir: (p) =>
        p === '/home/sb/.cache/ms-playwright'
          ? ['chromium_headless_shell-999', 'chromium_headless_shell-1000']
          : [],
    })
    expect(foundLinux).toEqual({
      executable:
        '/home/sb/.cache/ms-playwright/chromium_headless_shell-1000/chrome-headless-shell-linux64/chrome-headless-shell',
      isHeadlessShell: true,
    })

    // Falls back to system Chrome when no cached headless-shell exists
    const sysOnly = discoverChromiumBinary({
      env: {},
      platform: 'linux',
      arch: 'x64',
      homeDir: '/home/sb',
      exists: (p) => p === '/usr/bin/google-chrome',
      readDir: () => [],
    })
    expect(sysOnly).toEqual({
      executable: '/usr/bin/google-chrome',
      isHeadlessShell: false,
    })

    // Respects explicit DISPOSABL_CHROME_BIN override
    const override = discoverChromiumBinary({
      env: { DISPOSABL_CHROME_BIN: '/opt/custom/chrome' },
      platform: 'darwin',
      arch: 'arm64',
      homeDir: '/Users/dev',
      exists: (p) => p === '/opt/custom/chrome' || macFiles.has(p),
      readDir: (p) => macDirs[p] ?? [],
    })
    expect(override).toEqual({
      executable: '/opt/custom/chrome',
      isHeadlessShell: false,
    })

    expect(
      discoverChromiumBinary({
        env: {},
        platform: 'linux',
        arch: 'x64',
        homeDir: '/empty',
        exists: () => false,
        readDir: () => [],
      }),
    ).toBeNull()
  })

  test('buildChromiumLaunchArgs preserves ANGLE+Metal on macOS, SwiftShader on Linux, CDPScreenshotNewSurface, and SPKI', () => {
    const macArgs = buildChromiumLaunchArgs('darwin', 'abcSPKI=', {
      isHeadlessShell: true,
      userDataDir: '/tmp/profile-1',
    })
    expect(macArgs).toContain('--headless')
    expect(macArgs).toContain('--remote-debugging-port=0')
    expect(macArgs).toContain('--use-gl=angle')
    expect(macArgs).toContain('--use-angle=metal')
    expect(macArgs).toContain('--enable-features=CDPScreenshotNewSurface')
    expect(macArgs).toContain('--ignore-certificate-errors-spki-list=abcSPKI=')
    expect(macArgs).toContain('--user-data-dir=/tmp/profile-1')
    expect(macArgs.filter((a) => a.startsWith('--enable-features='))).toHaveLength(1)

    const linuxArgs = buildChromiumLaunchArgs('linux', undefined, { isHeadlessShell: false })
    expect(linuxArgs).toContain('--headless=new')
    expect(linuxArgs).toContain('--use-gl=angle')
    expect(linuxArgs).toContain('--use-angle=swiftshader')
    expect(linuxArgs).toContain('--use-vulkan=swiftshader')
    expect(linuxArgs).toContain('--enable-features=CDPScreenshotNewSurface,Vulkan')
    expect(linuxArgs.filter((a) => a.startsWith('--enable-features='))).toHaveLength(1)
  })

  test('CdpConnection and createCdpBrowser multiplex contexts, targets, screencast sessions, and clean up on detach/close', async () => {
    let ctxSeq = 0
    let targetSeq = 0
    let sessionSeq = 0
    const mock = createMockCdpTransport((msg, emit) => {
      if (msg.method === 'Target.createBrowserContext') {
        emit({ id: msg.id, result: { browserContextId: `ctx-${++ctxSeq}` } })
      } else if (msg.method === 'Target.createTarget') {
        emit({ id: msg.id, result: { targetId: `tgt-${++targetSeq}` } })
      } else if (msg.method === 'Target.attachToTarget') {
        emit({ id: msg.id, result: { sessionId: `sid-${++sessionSeq}` } })
      } else if (msg.method === 'Page.navigate') {
        const url = String(msg.params?.url ?? '')
        if (url.includes('fail-nav')) {
          emit({ id: msg.id, result: { errorText: 'net::ERR_CONNECTION_REFUSED' } })
          return
        }
        emit({ id: msg.id, result: { frameId: 'f1', loaderId: 'l1' } })
        queueMicrotask(() => {
          emit({ method: 'Page.domContentEventFired', sessionId: msg.sessionId, params: { timestamp: 1 } })
        })
      } else if (msg.method === 'Runtime.evaluate') {
        emit({
          id: msg.id,
          result: {
            result: {
              value:
                msg.sessionId === 'sid-1'
                  ? 'Sim [11111111-1111-1111-1111-111111111111]'
                  : 'Other',
            },
          },
        })
      } else if (msg.method === 'Page.captureScreenshot') {
        emit({ id: msg.id, result: { data: Buffer.from(`img-${msg.sessionId}`).toString('base64') } })
      } else {
        emit({ id: msg.id, result: {} })
      }
    })

    let closeHookCalls = 0
    const conn = new CdpConnection(mock.transport)
    const browser = createCdpBrowser(conn, {
      onClose: () => {
        closeHookCalls += 1
      },
    })

    const ctx1 = await browser.newContext({
      viewport: { width: 520, height: 960 },
      ignoreHTTPSErrors: true,
      deviceScaleFactor: 2,
    })
    const ctx2 = await browser.newContext({
      viewport: { width: 1120, height: 900 },
      ignoreHTTPSErrors: true,
      deviceScaleFactor: 1,
    })
    const page1 = await ctx1.newPage()
    const page2 = await ctx2.newPage()

    expect(
      mock.sent.some(
        (m) => m.method === 'Security.setIgnoreCertificateErrors' && m.sessionId === page1.sessionId,
      ),
    ).toBe(true)

    await page1.goto('http://127.0.0.1:7668/?device=iphone-17-pro')
    await expect(page2.goto('http://127.0.0.1:7668/fail-nav')).rejects.toThrow(
      'net::ERR_CONNECTION_REFUSED',
    )

    expect(await page1.title()).toContain('11111111-1111-1111-1111-111111111111')
    expect((await page1.screenshot({ type: 'png' })).toString('utf8')).toBe('img-sid-1')
    expect((await page2.screenshot({ type: 'jpeg', quality: 80 })).toString('utf8')).toBe('img-sid-2')

    await page1.setViewportSize({ width: 1120, height: 900 })
    const cdpSession = await ctx1.newCDPSession(page1)
    const receivedFrames: string[] = []
    cdpSession.on('Page.screencastFrame', (payload) => {
      receivedFrames.push(String(payload.data))
    })
    // Event for another session must not leak into cdpSession
    mock.emit({ method: 'Page.screencastFrame', sessionId: page2.sessionId, params: { data: 'wrong' } })
    mock.emit({ method: 'Page.screencastFrame', sessionId: cdpSession.sessionId, params: { data: 'right' } })
    expect(receivedFrames).toEqual(['right'])

    await cdpSession.detach()
    expect(
      mock.sent.some(
        (m) => m.method === 'Target.detachFromTarget' && m.params?.sessionId === cdpSession.sessionId,
      ),
    ).toBe(true)

    // Idempotent close cleans up contexts and triggers onClose exactly once
    await Promise.all([browser.close(), browser.close()])
    expect(browser.isConnected()).toBe(false)
    expect(closeHookCalls).toBe(1)
    expect(mock.sent.some((m) => m.method === 'Target.disposeBrowserContext')).toBe(true)
    expect(mock.sent.some((m) => m.method === 'Browser.close')).toBe(true)
  })

  test('CdpConnection rejects pending commands on Target.detachedFromTarget and socket drop, and CdpBrowser runs onClose cleanup on unexpected drop', async () => {
    const mock = createMockCdpTransport(() => {
      // Intentionally never respond
    })
    const conn = new CdpConnection(mock.transport)
    let onCloseCalls = 0
    const browser = createCdpBrowser(conn, {
      onClose: () => {
        onCloseCalls += 1
      },
    })
    const p1 = conn.send('Page.captureScreenshot', undefined, 'sid-a', 5_000)
    const p2 = conn.send('Page.captureScreenshot', undefined, 'sid-b', 5_000)
    mock.emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'sid-a' } })
    await expect(p1).rejects.toThrow('detached')
    mock.simulateDrop('browser crashed')
    await expect(p2).rejects.toThrow('browser crashed')
    await Bun.sleep(10)
    expect(conn.isClosed()).toBe(true)
    expect(browser.isConnected()).toBe(false)
    expect(onCloseCalls).toBe(1)
    // Subsequent explicit close remains idempotent
    await browser.close()
    expect(onCloseCalls).toBe(1)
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

  test('launchCdpBrowser launches real headless Chromium over CDP and cleans up profile & process on close', async () => {
    const found = discoverChromiumBinary()
    if (!found) return
    const browser = await launchCdpBrowser({
      executable: found.executable,
      isHeadlessShell: found.isHeadlessShell,
    })
    const profileDir = browser.userDataDir
    try {
      expect(browser.isConnected()).toBe(true)
      expect(existsSync(profileDir)).toBe(true)
      const ctx = await browser.newContext({
        viewport: { width: 402, height: 874 },
        ignoreHTTPSErrors: true,
        deviceScaleFactor: 1,
      })
      const page = await ctx.newPage()
      await page.goto(
        'data:text/html,' +
          encodeURIComponent(
            '<!doctype html><title>Canvas [12345678-1234-1234-1234-1234567890ab]</title><body style="background:#111;color:#fff">ok</body>',
          ),
      )
      expect(await page.title()).toContain('12345678-1234-1234-1234-1234567890ab')
      const png = await page.screenshot({ type: 'png' })
      expect(png.byteLength).toBeGreaterThan(100)
      expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      const cdp = await ctx.newCDPSession(page)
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
        capabilities: {
          canvasRoute: true,
          canvasAuth: true,
          batch: true,
          stream: true,
          skipCapture: true,
        },
      })
      const items = health?.items as Array<Record<string, unknown>>
      expect(items).toHaveLength(SLOTS.length)
      for (const item of items) {
        expect(item).toHaveProperty('currentSessionId', null)
        expect(item).toHaveProperty('currentSessionTag', null)
      }

      // /api/sim/batch works with { steps }
      const stepsRes = await fetch(`${base}/api/sim/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot: 'ios-17-pro', steps: [['get', 'errors', '5']] }),
      })
      expect(stepsRes.status).toBe(200)
      expect(await stepsRes.json()).toMatchObject({
        ok: true,
        results: [{ id: 'ios-17-pro', ok: true }],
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
          expect(canUseLiveConvex(isEmbeddedFrame)).toBe(true)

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
