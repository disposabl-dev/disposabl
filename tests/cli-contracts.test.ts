import { describe, expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { findWhoamiOperation, runCli, WHOAMI_OPERATION_PATHS } from '@disposabl/kit/cli/commands'
import { findLocalKitCanvasEntry, runCanvasCommand } from '../packages/cli/canvas.mjs'
import {
  applySimCacheUpdates,
  buildChromiumLaunchArgs,
  formatMjpegChunk,
  isSoleThemeSetting,
  parseThemeArg,
  poolConcurrency,
  resolveSlotSelection,
  selectEvictionVictims,
  shouldSkipThemeSetting,
  SLOTS,
  validateSimArgs,
} from '../scripts/disposabl-canvas.ts'

const makeJwt = (exp: number) =>
  `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'u_123', exp })).toString('base64url')}.sig`

const makeManifest = (bin: string, path: string) => ({
  cli: { name: bin, bin, scheme: bin },
  operations: [{ path, method: 'GET', description: 'Profile', inputSchema: { type: 'object', properties: {} } }],
})

async function runWhoami(origin: string, env: Record<string, string>, manifest = makeManifest('disposabl', 'users/profile')) {
  const logs: string[] = []
  const origLog = console.log
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '))
  try {
    await runCli({ manifest, pkg: { version: '0.1.0' }, pkgDir: '/tmp', entryPath: '/tmp/index.mjs', argv: ['whoami', '--origin', origin, '--no-update'], env })
    return JSON.parse(logs[0] ?? '{}') as Record<string, unknown>
  } finally {
    console.log = origLog
  }
}

describe('CLI whoami and API key contracts', () => {
  test('resolves users/profile before users/me and ignores unrelated operations', () => {
    expect(WHOAMI_OPERATION_PATHS).toEqual(['users/profile', 'users/me'])
    expect(findWhoamiOperation([{ path: 'users/me', method: 'GET' }, { path: 'users/profile', method: 'GET' }])?.path).toBe('users/profile')
    expect(findWhoamiOperation([{ path: 'users/me', method: 'GET' }])?.path).toBe('users/me')
    expect(findWhoamiOperation([{ path: 'apps/list', method: 'GET' }])).toBeUndefined()
  })

  test('authenticates explicit keys, rotates revoked managed keys, and never falls back on explicit 401', async () => {
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsp-cli-whoami-'))
    const calls: Array<{ path: string; auth: string | null }> = []
    const validJwt = makeJwt(Math.floor(Date.now() / 1000) + 3600)
    const profile = { userId: 'u_123', username: 'alice', label: 'alice' }
    let minted = 0

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        const auth = req.headers.get('authorization')
        if (url.pathname === '/api/users/profile' || url.pathname === '/api/users/me') {
          calls.push({ path: url.pathname, auth })
          if (auth && ['Bearer dsp_test_key', 'Bearer starter_key', 'Bearer dsp_fresh_key'].includes(auth)) return Response.json(profile)
          return Response.json({ error: 'Invalid API key' }, { status: 401 })
        }
        if (url.pathname === '/api/action' || url.pathname === '/api/mutation') {
          const body = (await req.json()) as { path: string }
          if (body.path === 'platformKeys:createApiKey' && auth === `Bearer ${validJwt}`) {
            minted++
            return Response.json({ status: 'success', value: { id: 'key_new', apiKey: 'dsp_fresh_key' } })
          }
          if (body.path === 'platformKeys:revokeConnection') return Response.json({ status: 'success', value: null })
        }
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
      },
    })

    try {
      const origin = `http://127.0.0.1:${server.port}`
      expect(await runWhoami(origin, { DISPOSABL_API_KEY: 'dsp_test_key' })).toEqual(profile)
      expect(await runWhoami(origin, { STARTER_API_KEY: 'starter_key' }, makeManifest('starter', 'users/me'))).toEqual(profile)
      expect(calls).toEqual([
        { path: '/api/users/profile', auth: 'Bearer dsp_test_key' },
        { path: '/api/users/me', auth: 'Bearer starter_key' },
      ])

      const configDir = join(xdgDir, 'disposabl')
      mkdirSync(configDir, { recursive: true })
      const sessionPath = join(configDir, `session-${Buffer.from(origin).toString('hex')}.json`)
      writeFileSync(sessionPath, JSON.stringify({ userId: 'u_123', accessToken: validJwt, refreshToken: 'rt_1', keyId: 'key_old', apiKey: 'dsp_revoked' }))
      expect(await runWhoami(origin, { XDG_CONFIG_HOME: xdgDir })).toEqual(profile)
      expect(minted).toBe(1)
      expect(JSON.parse(readFileSync(sessionPath, 'utf8'))).toMatchObject({ apiKey: 'dsp_fresh_key', keyId: 'key_new' })

      calls.length = 0
      await expect(runWhoami(origin, { XDG_CONFIG_HOME: xdgDir, DISPOSABL_API_KEY: 'dsp_bad' })).rejects.toThrow('Invalid API key')
      expect(calls).toEqual([{ path: '/api/users/profile', auth: 'Bearer dsp_bad' }])
    } finally {
      server.stop(true)
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })

  test('login status --json reports signed-out and signed-in states with proper exit codes', async () => {
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsp-cli-login-status-'))
    const profile = { userId: 'u_123', username: 'alice', label: 'alice' }
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/api/users/profile' && req.headers.get('authorization') === 'Bearer dsp_ok') {
          return Response.json(profile)
        }
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
      },
    })
    const origExitCode = process.exitCode
    const origLog = console.log
    const logs: string[] = []
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '))
    try {
      const origin = `http://127.0.0.1:${server.port}`
      const manifest = makeManifest('disposabl', 'users/profile')

      // Signed out -> exits 1 with machine-readable JSON
      process.exitCode = 0
      logs.length = 0
      await runCli({
        manifest,
        pkg: { version: '6.0.0' },
        pkgDir: '/tmp',
        entryPath: '/tmp/index.mjs',
        argv: ['login', 'status', '--json', '--origin', origin, '--no-update'],
        env: { XDG_CONFIG_HOME: xdgDir },
      })
      expect(process.exitCode).toBe(1)
      expect(JSON.parse(logs.at(-1) ?? '{}')).toMatchObject({
        signedIn: false,
        origin,
        reason: 'not_signed_in',
      })

      // Signed in via API key -> exits 0 with account payload
      process.exitCode = 0
      logs.length = 0
      await runCli({
        manifest,
        pkg: { version: '6.0.0' },
        pkgDir: '/tmp',
        entryPath: '/tmp/index.mjs',
        argv: ['login', 'status', '--json', '--origin', origin, '--no-update'],
        env: { XDG_CONFIG_HOME: xdgDir, DISPOSABL_API_KEY: 'dsp_ok' },
      })
      expect(process.exitCode).toBe(0)
      expect(JSON.parse(logs.at(-1) ?? '{}')).toMatchObject({
        signedIn: true,
        origin,
        authMethod: 'apiKey',
        account: profile,
      })
    } finally {
      process.exitCode = origExitCode ?? 0
      console.log = origLog
      server.stop(true)
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })
})

describe('Retained cloud simulator and Canvas sandbox CLI contracts', () => {
  test('validates slot selection and blocks managed simulator flags', () => {
    expect(resolveSlotSelection(SLOTS, undefined).map((s) => s.id)).toEqual(SLOTS.map((s) => s.id))
    expect(resolveSlotSelection(SLOTS, 'ios-17-pro, and-pixel-10').map((s) => s.id)).toEqual(['ios-17-pro', 'and-pixel-10'])
    expect(resolveSlotSelection(SLOTS, 'bogus')).toEqual([])
    expect(validateSimArgs(['get', 'errors', '5'])).toEqual({ ok: true, args: ['get', 'errors', '5'] })
    expect(validateSimArgs(['do', '--port=1234']).ok).toBe(false)
    expect(validateSimArgs(['rm']).ok).toBe(false)
  })

  test('bounds pool concurrency under maxActive and never evicts booting slots', () => {
    expect(poolConcurrency(4, 10, 10)).toBe(2)
    expect(poolConcurrency(2, 10, 10)).toBe(1)
    expect(poolConcurrency(1, 10, 10)).toBe(1)
    expect(poolConcurrency(10, 10, 10)).toBe(4)
    expect(poolConcurrency(4, 10, 0)).toBe(0)

    const slots = [
      { slot: { id: 'ios-16' }, context: {}, status: 'booting', appTarget: null, lastUsedAt: 1 },
      { slot: { id: 'ios-se' }, context: {}, status: 'ready', appTarget: null, lastUsedAt: 2 },
      { slot: { id: 'ios-ipad-11' }, context: {}, status: 'ready', appTarget: '3100', lastUsedAt: 3 },
      { slot: { id: 'and-pixel-10' }, context: {}, status: 'ready', appTarget: '3100', lastUsedAt: 4 },
      { slot: { id: 'ios-17-pro' }, context: undefined, status: 'booting', appTarget: '3100', lastUsedAt: 5 },
    ]
    expect(selectEvictionVictims(slots, 'ios-17-pro', 4).map((s) => s.slot.id)).toEqual(['ios-se'])
    expect(selectEvictionVictims(slots, 'ios-17-pro', 5)).toEqual([])
    const allBooting = slots.slice(0, 4).map((s) => ({ ...s, status: 'booting' }))
    expect(selectEvictionVictims(allBooting, 'ios-17-pro', 4)).toEqual([])
  })

  test('enables SwiftShader WebGPU on Linux without --disable-gpu and preserves Metal on macOS', () => {
    const linuxArgs = buildChromiumLaunchArgs('linux', 'test-spki-pin')
    expect(linuxArgs).not.toContain('--disable-gpu')
    expect(linuxArgs).toEqual(
      expect.arrayContaining([
        '--enable-unsafe-webgpu',
        '--enable-unsafe-swiftshader',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-features=CDPScreenshotNewSurface,Vulkan',
        '--use-vulkan=swiftshader',
        '--use-webgpu-adapter=swiftshader',
        '--disable-vulkan-surface',
        '--ignore-gpu-blocklist',
        '--ignore-certificate-errors-spki-list=test-spki-pin',
      ]),
    )

    const darwinArgs = buildChromiumLaunchArgs('darwin')
    expect(darwinArgs).toEqual(
      expect.arrayContaining(['--use-angle=metal', '--enable-gpu', '--enable-unsafe-webgpu']),
    )
    expect(darwinArgs).not.toContain('--use-vulkan=swiftshader')
    expect(darwinArgs).not.toContain('--use-webgpu-adapter=swiftshader')
    expect(darwinArgs.some((a) => a.startsWith('--ignore-certificate-errors-spki-list='))).toBe(false)
  })

  test('preserves 240s start timeout, non-zero refused stop exit, --port recovery, and rejects retired commands', async () => {
    const calls: Array<{ path: string; args: Record<string, unknown>; timeoutMs: number }> = []
    const origExitCode = process.exitCode
    const origLog = console.log
    const origErr = console.error
    const logs: string[] = []
    const errs: string[] = []
    console.log = (...a: unknown[]) => logs.push(a.map(String).join(' '))
    console.error = (...a: unknown[]) => errs.push(a.map(String).join(' '))
    try {
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['start', '--ttl', '600', '--json'],
        showHelp: false,
        callCanvasApi: async (path, args, timeoutMs) => {
          calls.push({ path, args, timeoutMs })
          return { provider: 'cubicle', sandboxId: 'sb_1', canvasUrl: 'https://sb.test', browserUrl: 'https://sb.test' }
        },
      })
      expect(calls[0]).toEqual({ path: 'canvas/start', args: { ttlSeconds: 600 }, timeoutMs: 240_000 })

      // Refused stop returns ok: false -> must set non-zero exitCode even with --json
      process.exitCode = 0
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['stop', '--port', '4355', '--json'],
        showHelp: false,
        callCanvasApi: async (path, args, timeoutMs) => {
          calls.push({ path, args, timeoutMs })
          return { ok: false, stopped: false, reason: 'Active tunnel on port 4355' }
        },
      })
      expect(calls[1]).toEqual({ path: 'canvas/stop', args: { port: 4355, keepSlots: false }, timeoutMs: 60_000 })
      expect(process.exitCode).toBe(1)
      process.exitCode = 0

      // Explicit blank --port must throw rather than stopping the whole sandbox
      await expect(
        runCanvasCommand({
          bin: 'disposabl',
          tail: ['stop', '--port='],
          showHelp: false,
          callCanvasApi: async () => ({ ok: true }),
        }),
      ).rejects.toThrow(/Invalid port/)

      // Repeated value flags must be rejected before making any API call
      let dupCalls = 0
      await expect(
        runCanvasCommand({
          bin: 'disposabl',
          tail: ['stop', '--port', '4355', '--port='],
          showHelp: false,
          callCanvasApi: async () => (++dupCalls, { ok: true }),
        }),
      ).rejects.toThrow(/Duplicate option "--port"/)
      expect(dupCalls).toBe(0)

      // Failed plain heartbeat reports failure on stderr and sets exitCode 1
      errs.length = 0
      logs.length = 0
      process.exitCode = 0
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['heartbeat'],
        showHelp: false,
        callCanvasApi: async () => ({ ok: false, ttlSeconds: 0 }),
      })
      expect(process.exitCode).toBe(1)
      expect(errs.at(-1)).toContain('No running Canvas sandbox')
      expect(logs).toEqual([])
      process.exitCode = 0

      // --json error paths emit valid JSON on stdout and set exitCode 1
      logs.length = 0
      process.exitCode = 0
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['stop', '--port=', '--json'],
        showHelp: false,
        callCanvasApi: async () => ({ ok: true }),
      })
      expect(process.exitCode).toBe(1)
      expect(JSON.parse(logs.at(-1) ?? '{}')).toMatchObject({ ok: false, error: expect.stringContaining('Invalid port') })
      process.exitCode = 0

      // Retired simulator/tunnel invocations must fail non-zero rather than silently printing help
      for (const retired of [['--slots', 'all', 'get', 'errors', '5'], ['load', '3100'], ['capture'], ['record']]) {
        await expect(
          runCanvasCommand({
            bin: 'disposabl',
            tail: retired,
            showHelp: false,
            callCanvasApi: async () => ({ ok: true }),
          }),
        ).rejects.toThrow(/Legacy CLI simulator\/tunnel commands were removed/)
      }
    } finally {
      process.exitCode = origExitCode ?? 0
      console.log = origLog
      console.error = origErr
    }
  })

  test('delegates local Canvas commands to repo @disposabl/kit while preserving cloud commands', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'dsp-cli-local-canvas-'))
    const nested = join(tmp, 'apps', 'app')
    const realKitDir = join(tmp, 'node_modules', '.bun', '@disposabl+kit', 'node_modules', '@disposabl', 'kit')
    const realKitEntry = join(realKitDir, 'canvas', 'index.mjs')
    mkdirSync(nested, { recursive: true })
    mkdirSync(join(realKitDir, 'canvas'), { recursive: true })
    writeFileSync(realKitEntry, '// stub with --detach support')
    mkdirSync(join(tmp, 'node_modules', '@disposabl'), { recursive: true })
    symlinkSync(realKitDir, join(tmp, 'node_modules', '@disposabl', 'kit'), 'dir')
    const kitEntry = realpathSync(realKitEntry)

    const origExitCode = process.exitCode
    const origLog = console.log
    const logs: string[] = []
    console.log = (...a: unknown[]) => logs.push(a.map(String).join(' '))
    try {
      expect(findLocalKitCanvasEntry(nested)).toBe(kitEntry)

      const localCalls: Array<{ entry: string; args: string[]; cwd: string }> = []
      const cloudCalls: string[] = []

      // Bare `disposabl canvas` inside a repo with @disposabl/kit launches local board (`open`)
      await runCanvasCommand({
        bin: 'disposabl',
        tail: [],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async (path) => {
          cloudCalls.push(path)
          return { ok: true }
        },
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(cloudCalls).toEqual([])
      expect(localCalls.at(-1)).toEqual({ entry: kitEntry, args: ['open'], cwd: nested })

      // Local flags with `=` normalize to separate tokens, --detach/-d routes locally, and non-zero exit codes propagate
      process.exitCode = 0
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['open', '--dev-port=3000', '--no-open', '--detach'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 2
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['open', '--dev-port', '3000', '--no-open', '--detach'],
        cwd: nested,
      })
      expect(process.exitCode).toBe(2)
      process.exitCode = 0

      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['-d', '--no-open'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['open', '-d', '--no-open'],
        cwd: nested,
      })

      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['--auto-mobile', '--rebuild', '--no-open'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['open', '--auto-mobile', '--rebuild', '--no-open'],
        cwd: nested,
      })

      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['--connect', '--no-open'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['open', '--connect', '--no-open'],
        cwd: nested,
      })

      // Older @disposabl/kit without --detach fails fast instead of hanging silently in foreground
      const legacyDir = mkdtempSync(join(tmpdir(), 'dsp-cli-legacy-canvas-'))
      try {
        const legacyEntry = join(legacyDir, 'node_modules', '@disposabl', 'kit', 'canvas', 'index.mjs')
        mkdirSync(join(legacyDir, 'node_modules', '@disposabl', 'kit', 'canvas'), { recursive: true })
        writeFileSync(legacyEntry, '// legacy kit without detach flag')
        await expect(
          runCanvasCommand({
            bin: 'disposabl',
            tail: ['open', '--no-open', '--detach'],
            showHelp: false,
            cwd: legacyDir,
            callCanvasApi: async () => ({ ok: true }),
            runLocalCanvas: async () => 0,
          }),
        ).rejects.toThrow(/does not support `--detach`/)
        process.exitCode = 0
        logs.length = 0
        await runCanvasCommand({
          bin: 'disposabl',
          tail: ['-d', '--no-open', '--json'],
          showHelp: false,
          cwd: legacyDir,
          callCanvasApi: async () => ({ ok: true }),
          runLocalCanvas: async () => 0,
        })
        expect(process.exitCode).toBe(1)
        expect(JSON.parse(logs.at(-1) ?? '{}')).toMatchObject({
          ok: false,
          error: expect.stringContaining('--detach'),
        })
        process.exitCode = 0
      } finally {
        rmSync(legacyDir, { recursive: true, force: true })
      }

      // `stop --local` delegates to local `stop`; rejects cloud-only `--port`
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['stop', '--local', '--app=demo'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['stop', '--app', 'demo'],
        cwd: nested,
      })

      await expect(
        runCanvasCommand({
          bin: 'disposabl',
          tail: ['stop', '--local', '--port', '4355'],
          showHelp: false,
          cwd: nested,
          callCanvasApi: async () => ({ ok: true }),
        }),
      ).rejects.toThrow(/Unsupported argument "--port"/)

      // `status --local`, `view`, `interact`, and pinned `comments add` delegate cleanly to local kit
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['status', '--local', '--app=demo', '--json'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['status', '--app', 'demo', '--json'],
        cwd: nested,
      })

      await expect(
        runCanvasCommand({
          bin: 'disposabl',
          tail: ['status', '--local', '--port', '4355'],
          showHelp: false,
          cwd: nested,
          callCanvasApi: async () => ({ ok: true }),
        }),
      ).rejects.toThrow(/Unsupported argument "--port"/)

      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['view', '--route=/pricing', '--target=web-mobile', '--theme=dark', '--live'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['view', '--route', '/pricing', '--target', 'web-mobile', '--theme', 'dark', '--live'],
        cwd: nested,
      })

      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['interact', '--route=/', '--steps=[{"action":"scroll","y":100}]', '--json'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['interact', '--route', '/', '--steps', '[{"action":"scroll","y":100}]', '--json'],
        cwd: nested,
      })

      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['comments', 'add', '--route=/', '--x=0.25', '--y=0.75', '--session=signed-in', '--state=Dropdown open', '--body=Fix'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async () => ({ ok: true }),
        runLocalCanvas: async (entry, args, cwd) => {
          localCalls.push({ entry, args, cwd })
          return 0
        },
      })
      expect(localCalls.at(-1)).toEqual({
        entry: kitEntry,
        args: ['comments', 'add', '--route', '/', '--x', '0.25', '--y', '0.75', '--session', 'signed-in', '--state', 'Dropdown open', '--body', 'Fix'],
        cwd: nested,
      })

      // Explicit cloud commands still hit cloud API even inside a repo with @disposabl/kit
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['--ttl=300', '--json'],
        showHelp: false,
        cwd: nested,
        callCanvasApi: async (path) => {
          cloudCalls.push(path)
          return { provider: 'cubicle', sandboxId: 'sb_2', browserUrl: 'https://sb.test' }
        },
      })
      expect(cloudCalls).toEqual(['canvas/start'])

      // Bare `disposabl canvas` outside any repo falls back to cloud `start`
      cloudCalls.length = 0
      await runCanvasCommand({
        bin: 'disposabl',
        tail: [],
        showHelp: false,
        findLocalEntry: () => null,
        callCanvasApi: async (path) => {
          cloudCalls.push(path)
          return { provider: 'cubicle', sandboxId: 'sb_3', browserUrl: 'https://sb.test' }
        },
      })
      expect(cloudCalls).toEqual(['canvas/start'])

      // Explicit local subcommand outside any repo fails cleanly (and outputs JSON with --json)
      logs.length = 0
      process.exitCode = 0
      await runCanvasCommand({
        bin: 'disposabl',
        tail: ['comments', '--json'],
        showHelp: false,
        findLocalEntry: () => null,
        callCanvasApi: async () => ({ ok: true }),
      })
      expect(process.exitCode).toBe(1)
      expect(JSON.parse(logs.at(-1) ?? '{}')).toMatchObject({
        ok: false,
        error: expect.stringContaining('@disposabl/kit'),
      })
      process.exitCode = 0
    } finally {
      process.exitCode = origExitCode ?? 0
      console.log = origLog
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('process-group SIGINT lets local Canvas child complete once("SIGINT") cleanup without double-signal kill', async () => {
    if (process.platform === 'win32') return
    const tmp = mkdtempSync(join(tmpdir(), 'dsp-cli-sigint-'))
    const marker = join(tmp, 'cleaned.txt')
    const readyFile = join(tmp, 'ready.txt')
    const kitDir = join(tmp, 'node_modules', '@disposabl', 'kit', 'canvas')
    mkdirSync(kitDir, { recursive: true })
    // Simulates kit/canvas/index.mjs: active HTTP server + process.once("SIGINT") + async board.close()
    writeFileSync(
      join(kitDir, 'index.mjs'),
      `import { writeFileSync } from "node:fs";
const keepAlive = setInterval(() => {}, 10_000);
const done = new Promise((resolve) => {
  process.once("SIGINT", () => {
    setTimeout(() => {
      writeFileSync(${JSON.stringify(marker)}, "cleaned");
      clearInterval(keepAlive);
      resolve();
    }, 150);
  });
});
writeFileSync(${JSON.stringify(readyFile)}, "ready");
await done;
process.exit(0);
`,
    )
    const runner = join(tmp, 'runner.mjs')
    writeFileSync(
      runner,
      `import { runCanvasCommand } from ${JSON.stringify(resolve(import.meta.dir, '../packages/cli/canvas.mjs'))};
await runCanvasCommand({ bin: "disposabl", tail: ["open"], showHelp: false, cwd: ${JSON.stringify(tmp)}, callCanvasApi: async () => ({}) });
`,
    )
    let parent: ReturnType<typeof spawn> | undefined
    let exited: Promise<number> | undefined
    try {
      parent = spawn('node', [runner], {
        cwd: tmp,
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      exited = new Promise<number>((res) => {
        parent!.once('exit', (code, sig) => res(sig ? 1 : (code ?? 0)))
      })
      const deadline = Date.now() + 5000
      while (Date.now() < deadline && !readdirSync(tmp).includes('ready.txt')) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(readdirSync(tmp)).toContain('ready.txt')
      // Send SIGINT to the entire process group (simulating terminal Ctrl+C)
      process.kill(-parent.pid!, 'SIGINT')
      const exitCode = await Promise.race([
        exited,
        new Promise<number>((r) => setTimeout(() => r(-1), 5000)),
      ])
      expect(exitCode).toBe(0)
      expect(readFileSync(marker, 'utf8')).toBe('cleaned')
    } finally {
      if (parent?.pid && parent.exitCode === null && parent.signalCode === null) {
        try {
          process.kill(-parent.pid, 'SIGKILL')
        } catch {
          /* already exited */
        }
        if (exited) {
          await Promise.race([exited, new Promise((r) => setTimeout(r, 1000))])
        }
      }
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('Bundled CLI startup and self-update contracts', () => {
  test('bundled dist/index.mjs runs cleanly from an empty dir and re-execs itself on auto-update', async () => {
    const repoRoot = resolve(import.meta.dir, '..')
    const cliDir = join(repoRoot, 'packages/cli')
    const distPath = join(cliDir, 'dist/index.mjs')
    const cliPkg = JSON.parse(readFileSync(join(cliDir, 'package.json'), 'utf8')) as { version: string }

    const build = spawnSync('bun', ['run', '--cwd', cliDir, 'build'], { encoding: 'utf8' })
    expect(build.status).toBe(0)

    const bundled = readFileSync(distPath, 'utf8')
    expect(bundled).not.toMatch(/\breadFileSync\d*\(\s*0\b/)
    expect(bundled).not.toMatch(/\bwriteFileSync\d*\(\s*["']package\.json["']/)

    const emptyDir = mkdtempSync(join(tmpdir(), 'dsp-cli-bundle-'))
    const profile = { userId: 'u_123', username: 'alice', label: 'alice' }
    let latestVersion = '99.0.0'
    let latestHits = 0
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/%40disposabl%2Fcli/latest' || url.pathname === '/@disposabl/cli/latest') {
          latestHits += 1
          return Response.json({ version: latestVersion })
        }
        if (url.pathname === '/api/users/profile' && req.headers.get('authorization') === 'Bearer dsp_test_key') {
          return Response.json(profile)
        }
        return Response.json({ error: 'Not found' }, { status: 404 })
      },
    })

    const runNode = async (args: string[], envOverrides?: Record<string, string>) => {
      const proc = Bun.spawn(['node', distPath, ...args], {
        cwd: emptyDir,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, ...envOverrides },
      })
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      return { exitCode, stdout, stderr }
    }

    try {
      const origin = `http://127.0.0.1:${server.port}`
      const versionRun = await runNode(['--version'], {
        CI: '',
        DISPOSABL_NO_AUTO_UPDATE: '',
        DISPOSABL_UPDATED: '',
        DISPOSABL_FORCE_AUTO_UPDATE: '1',
        DISPOSABL_UPDATE_REGISTRY: origin,
      })
      expect(versionRun.exitCode).toBe(0)
      expect(versionRun.stdout.trim()).toBe(cliPkg.version)
      expect(versionRun.stderr).toBe('')
      expect(latestHits).toBe(0)
      expect(readdirSync(emptyDir)).toEqual([])

      const helpRun = await runNode(['--help'])
      expect(helpRun.exitCode).toBe(0)
      expect(helpRun.stdout).toContain('Disposabl CLI')
      expect(readdirSync(emptyDir)).toEqual([])

      const bgCacheHome = mkdtempSync(join(tmpdir(), 'dsp-cli-bg-cache-'))
      const ttlCacheHome = mkdtempSync(join(tmpdir(), 'dsp-cli-ttl-cache-'))
      const markerFile = join(bgCacheHome, 'updated.txt')
      const regHash = createHash('sha256').update(origin).digest('hex').slice(0, 12)
      const bgLockPath = join(bgCacheHome, 'disposabl/cli', `_disposabl_cli-${regHash}`, 'update.lock')
      const ttlStatePath = join(ttlCacheHome, 'disposabl/cli', `_disposabl_cli-${regHash}`, 'update-state.json')
      const ttlLockPath = join(ttlCacheHome, 'disposabl/cli', `_disposabl_cli-${regHash}`, 'update.lock')
      try {
        const bgEnv = {
          CI: '',
          XDG_CACHE_HOME: bgCacheHome,
          DISPOSABL_NO_AUTO_UPDATE: '',
          DISPOSABL_UPDATED: '',
          DISPOSABL_API_KEY: 'dsp_test_key',
          DISPOSABL_FORCE_AUTO_UPDATE: '1',
          DISPOSABL_UPDATE_REGISTRY: origin,
          DISPOSABL_UPDATE_COMMAND: JSON.stringify([
            'node',
            '-e',
            `require("node:fs").writeFileSync(${JSON.stringify(markerFile)}, process.argv[1] || "ok")`,
          ]),
        }
        // Foreground CLI command returns immediately with zero stderr noise and runs update check in background
        const updateRun = await runNode(['whoami', '--origin', origin], bgEnv)
        expect(updateRun.exitCode).toBe(0)
        expect(updateRun.stderr).toBe('')
        expect(JSON.parse(updateRun.stdout)).toEqual(profile)

        const bgDeadline = Date.now() + 5000
        while ((!existsSync(markerFile) || existsSync(bgLockPath)) && Date.now() < bgDeadline) {
          await Bun.sleep(40)
        }
        expect(existsSync(markerFile)).toBe(true)
        expect(readFileSync(markerFile, 'utf8')).toBe('@disposabl/cli@99.0.0')
        expect(latestHits).toBe(1)

        // When already up to date, Run 1 records fresh state in background and Run 2 within TTL makes 0 extra requests
        latestVersion = cliPkg.version
        const ttlEnv = {
          CI: '',
          XDG_CACHE_HOME: ttlCacheHome,
          DISPOSABL_NO_AUTO_UPDATE: '',
          DISPOSABL_UPDATED: '',
          DISPOSABL_UPDATE_CHECK_INTERVAL_MS: '',
          DISPOSABL_API_KEY: 'dsp_test_key',
          DISPOSABL_FORCE_AUTO_UPDATE: '1',
          DISPOSABL_UPDATE_REGISTRY: origin,
        }
        const currentRun1 = await runNode(['whoami', '--origin', origin], ttlEnv)
        expect(currentRun1.exitCode).toBe(0)
        expect(currentRun1.stderr).toBe('')
        expect(JSON.parse(currentRun1.stdout)).toEqual(profile)

        const ttlDeadline = Date.now() + 5000
        while ((!existsSync(ttlStatePath) || existsSync(ttlLockPath)) && Date.now() < ttlDeadline) {
          await Bun.sleep(40)
        }
        expect(existsSync(ttlStatePath)).toBe(true)
        expect(latestHits).toBe(2)

        const currentRun2 = await runNode(['whoami', '--origin', origin], ttlEnv)
        expect(currentRun2.exitCode).toBe(0)
        expect(currentRun2.stderr).toBe('')
        expect(JSON.parse(currentRun2.stdout)).toEqual(profile)
        await Bun.sleep(150)
        expect(latestHits).toBe(2)
        expect(readdirSync(emptyDir)).toEqual([])
      } finally {
        rmSync(bgCacheHome, { recursive: true, force: true })
        rmSync(ttlCacheHome, { recursive: true, force: true })
      }

      // Project-local node_modules/@disposabl/cli delegates --version, --help, and help
      // to a newer managed-cache version via cacheOnly with zero registry requests.
      const localAppDir = mkdtempSync(join(tmpdir(), 'dsp-local-cache-'))
      try {
        const cacheHome = join(localAppDir, 'cache')
        const appRoot = join(localAppDir, 'app')
        const localPkg = join(appRoot, 'node_modules/@disposabl/cli')
        mkdirSync(join(localPkg, 'dist'), { recursive: true })
        writeFileSync(join(appRoot, 'package.json'), JSON.stringify({ name: 'demo-app', private: true }))
        writeFileSync(join(appRoot, 'disposabl.json'), JSON.stringify({ name: 'Demo App' }))
        copyFileSync(join(cliDir, 'package.json'), join(localPkg, 'package.json'))
        copyFileSync(join(repoRoot, 'packages/backend/platforms.generated.json'), join(localPkg, 'platforms.generated.json'))
        copyFileSync(distPath, join(localPkg, 'dist/index.mjs'))

        const regHash = createHash('sha256').update(origin).digest('hex').slice(0, 12)
        const cachedPkg = join(cacheHome, 'disposabl/cli', `_disposabl_cli-${regHash}`, 'v/99.0.0/node_modules/@disposabl/cli')
        mkdirSync(join(cachedPkg, 'dist'), { recursive: true })
        writeFileSync(
          join(cachedPkg, 'package.json'),
          JSON.stringify({ name: '@disposabl/cli', version: '99.0.0', bin: { disposabl: './dist/index.mjs' } }),
        )
        writeFileSync(
          join(cachedPkg, 'dist/index.mjs'),
          '#!/usr/bin/env node\nconsole.log(`CACHED-99.0.0:${process.argv.slice(2).join(" ")}`);\n',
        )

        const runLocal = async (args: string[]) => {
          const proc = Bun.spawn(['node', join(localPkg, 'dist/index.mjs'), ...args], {
            cwd: appRoot,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            env: {
              PATH: process.env.PATH || '',
              HOME: localAppDir,
              XDG_CACHE_HOME: cacheHome,
              DISPOSABL_UPDATE_REGISTRY: origin,
            },
          })
          const [exitCode, stdout, stderr] = await Promise.all([
            proc.exited,
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
          ])
          return { exitCode, stdout, stderr }
        }

        const hitsBefore = latestHits
        for (const args of [['--version'], ['--help'], ['help']]) {
          const r = await runLocal(args)
          expect(r.exitCode).toBe(0)
          expect(r.stderr).toBe('')
          expect(r.stdout.trim()).toBe(`CACHED-99.0.0:${args.join(' ')}`)
        }
        expect(latestHits).toBe(hitsBefore)

        const bypassed = await runLocal(['--no-update', '--version'])
        expect(bypassed.exitCode).toBe(0)
        expect(bypassed.stdout.trim()).toBe(cliPkg.version)
        expect(latestHits).toBe(hitsBefore)
      } finally {
        rmSync(localAppDir, { recursive: true, force: true })
      }
    } finally {
      server.stop(true)
      rmSync(emptyDir, { recursive: true, force: true })
    }
  }, 15_000)
})

test('Canvas accepts only a relative native route and keeps the debug console private', () => {
  expect(validateSimArgs(['canvas-route', '/rooms?code=ABC123']).ok).toBe(true)
  for (const args of [['debug', 'js', '1'], ['canvas-route', '/a', '/b'], ['canvas-route', '//host'], ['canvas-route', 'https://host'], ['canvas-route', '/\\host']]) {
    expect(validateSimArgs(args).ok).toBe(false)
  }
})

test('disposabl-canvas helpers parse themes and frame MJPEG chunks accurately', () => {
  expect(parseThemeArg(['settings', '--theme', 'dark'])).toBe('dark')
  expect(parseThemeArg(['settings', '--theme=light'])).toBe('light')
  expect(parseThemeArg(['settings', '--theme', 'auto'])).toBeNull()
  expect(parseThemeArg(['settings', '--theme', 'dark', '--theme', 'auto'])).toBeNull()
  expect(parseThemeArg(['device', 'posture', 'book'])).toBeNull()

  expect(isSoleThemeSetting(['settings', '--theme', 'dark'])).toBe(true)
  expect(isSoleThemeSetting(['settings', '--theme=light'])).toBe(true)
  expect(isSoleThemeSetting(['settings', '--theme', 'dark', '--font-scale', '1.2'])).toBe(false)
  expect(isSoleThemeSetting(['settings', '--theme=dark', '--font-scale=1.2'])).toBe(false)
  expect(isSoleThemeSetting(['settings', '--font-scale', '1.2', '--theme', 'dark'])).toBe(false)

  expect(shouldSkipThemeSetting(['settings', '--theme', 'dark'], 'dark')).toBe(true)
  expect(shouldSkipThemeSetting(['settings', '--theme=light'], 'light')).toBe(true)
  expect(shouldSkipThemeSetting(['settings', '--theme', 'dark'], 'light')).toBe(false)
  expect(shouldSkipThemeSetting(['settings', '--theme', 'dark'], 'dark', true)).toBe(false)
  expect(shouldSkipThemeSetting(['settings', '--theme', 'dark', '--font-scale', '1.2'], 'dark')).toBe(false)
  expect(shouldSkipThemeSetting(['settings', '--theme=dark', '--locale', 'en-US'], 'dark')).toBe(false)
  expect(shouldSkipThemeSetting(['settings', '--theme', 'auto'], 'dark')).toBe(false)

  const state: { currentRoute: string | null; currentTheme: 'light' | 'dark' | null; currentPosture: string | null } = {
    currentRoute: '/rooms',
    currentTheme: 'dark',
    currentPosture: 'closed',
  }
  for (const args of [['do', 'tap', 'Sign In'], ['reset'], ['defaults'], ['shell', 'ls'], ['storage', 'clear'], ['mode', 'demo']]) {
    state.currentRoute = '/rooms'
    state.currentTheme = 'dark'
    applySimCacheUpdates(state, args)
    expect(state.currentRoute).toBeNull()
    if (args[0] === 'reset' || args[0] === 'defaults') {
      expect(state.currentTheme).toBeNull()
    } else {
      expect(state.currentTheme).toBe('dark')
    }
  }

  state.currentRoute = '/rooms'
  state.currentTheme = 'dark'
  applySimCacheUpdates(state, ['settings', '--theme', 'auto'])
  expect(state.currentTheme).toBeNull()
  expect(state.currentRoute).toBe('/rooms')

  applySimCacheUpdates(state, ['settings', '--theme', 'light', '--font-scale', '1.2'])
  expect(state.currentTheme).toBe('light')
  applySimCacheUpdates(state, ['settings', '--theme=system'])
  expect(state.currentTheme).toBeNull()
  applySimCacheUpdates(state, ['settings', '--theme=dark'])
  expect(state.currentTheme).toBe('dark')
  applySimCacheUpdates(state, ['settings', '--theme', 'dark', '--theme', 'auto'])
  expect(state.currentTheme).toBeNull()
  applySimCacheUpdates(state, ['device', 'posture', 'book'])
  expect(state.currentPosture).toBe('book')

  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0xff, 0xd9])
  const chunk = Buffer.from(formatMjpegChunk(jpeg))
  const header = `--canvasframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.byteLength}\r\n\r\n`
  expect(chunk.subarray(0, header.length).toString('utf8')).toBe(header)
  expect(chunk.subarray(header.length, header.length + jpeg.byteLength)).toEqual(jpeg)
  expect(chunk.subarray(header.length + jpeg.byteLength).toString('utf8')).toBe('\r\n')
})

test('disposabl-canvas daemon exposes v2 capabilities, slot state fields, batch validation, and stream 404', async () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response('ok') })
  const port = probe.port!
  probe.stop(true)
  const scriptPath = resolve(import.meta.dir, '../scripts/disposabl-canvas.ts')
  const proc = spawn(process.execPath, [scriptPath, 'serve', '--port', String(port), '--host', '127.0.0.1'], {
    stdio: 'ignore',
  })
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
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(health).toMatchObject({
      ok: true,
      apiSim: true,
      canvasRoute: true,
      capabilities: {
        canvasRoute: true,
        batch: true,
        stream: true,
        skipCapture: true,
      },
      clients: 0,
    })
    const items = health?.items as Array<Record<string, unknown>>
    expect(items.length).toBe(SLOTS.length)
    for (const item of items) {
      expect(item).toHaveProperty('currentRoute', null)
      expect(item).toHaveProperty('currentTheme', null)
      expect(item).toHaveProperty('currentPosture')
    }

    const badSlotBatch = await fetch(`${base}/api/sim/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 'bogus', steps: [['get', 'errors', '5']] }),
    })
    expect(badSlotBatch.status).toBe(404)

    const badStepBatch = await fetch(`${base}/api/sim/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 'ios-17-pro', steps: [['debug', 'js', '1']] }),
    })
    expect(badStepBatch.status).toBe(400)

    const okBatch = await fetch(`${base}/api/sim/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 'ios-17-pro', steps: [['get', 'errors', '5']], includeErrors: true }),
    })
    expect(okBatch.status).toBe(200)
    expect(await okBatch.json()).toMatchObject({
      ok: true,
      results: [{ id: 'ios-17-pro', ok: true }],
      errors: expect.any(String),
    })

    const badStream = await fetch(`${base}/api/stream?slot=bogus`)
    expect(badStream.status).toBe(404)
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
