import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyAppSecret } from '../apps/app/lib/settingsData'
import { runAnalyticsCommand } from '../packages/cli/analytics.mjs'
import {
  createCliTelemetry,
  fetchRemoteAnalyticsConfig,
  getCliTelemetryStatus,
  isCliTelemetryOptedOut,
  runTelemetryCommand,
} from '../packages/cli/telemetry.mjs'

describe('disposabl analytics CLI command', () => {
  const appsList = [
    { app: { appId: 'app_123', slug: 'habit-loop', name: 'Habit Loop' } },
  ]

  test('connect-posthog starts PostHog OAuth flow', async () => {
    const calls: Array<{ path: string; method: string; args: unknown }> = []
    const outputs: unknown[] = []
    await runAnalyticsCommand({
      bin: 'disposabl',
      tail: ['connect-posthog'],
      showHelp: false,
      callApi: async (path, method, args) => {
        calls.push({ path, method, args })
        return { url: 'https://oauth.posthog.com/oauth/authorize/?code_challenge=abc' }
      },
      output: (v) => outputs.push(v),
    })
    expect(calls).toEqual([
      { path: 'connections/startFlow', method: 'POST', args: { provider: 'posthog' } },
    ])
    expect(outputs[0]).toEqual({
      url: 'https://oauth.posthog.com/oauth/authorize/?code_challenge=abc',
    })
  })

  test('status, disable, sync, projects resolve app by slug and call expected routes', async () => {
    const calls: Array<{ path: string; method: string; args: unknown }> = []
    const callApi = async (path: string, method: string, args: unknown) => {
      calls.push({ path, method, args })
      if (path === 'apps/list') return appsList
      return { ok: true }
    }
    const output = () => {}

    await runAnalyticsCommand({ bin: 'disposabl', tail: ['status', '--app', 'habit-loop'], showHelp: false, callApi, output })
    await runAnalyticsCommand({ bin: 'disposabl', tail: ['disable', '--app', 'habit-loop'], showHelp: false, callApi, output })
    await runAnalyticsCommand({ bin: 'disposabl', tail: ['sync', '--app', 'habit-loop'], showHelp: false, callApi, output })
    await runAnalyticsCommand({ bin: 'disposabl', tail: ['projects', '--app', 'habit-loop'], showHelp: false, callApi, output })

    expect(calls.filter((c) => c.path !== 'apps/list')).toEqual([
      { path: 'analytics/status', method: 'GET', args: { appId: 'app_123' } },
      { path: 'analytics/disable', method: 'POST', args: { appId: 'app_123' } },
      { path: 'analytics/syncIntegrations', method: 'POST', args: { appId: 'app_123' } },
      { path: 'analytics/listProjects', method: 'POST', args: { appId: 'app_123' } },
    ])
  })

  test('enable surfaces project-limit error with billing URL & existing project choices and sets exitCode 1', async () => {
    const origExit = process.exitCode
    const errors: string[] = []
    const outputs: unknown[] = []
    try {
      process.exitCode = 0
      await runAnalyticsCommand({
        bin: 'disposabl',
        tail: ['enable', '--app', 'habit-loop'],
        showHelp: false,
        callApi: async (path) => {
          if (path === 'apps/list') return appsList
          return {
            appId: 'app_123',
            status: 'needs_attention',
            enabled: false,
            error: {
              code: 'posthog_project_limit',
              title: 'PostHog Free plan limit (1 project)',
              message: 'Your PostHog Free organization allows up to 1 project.',
              billingUrl: 'https://us.posthog.com/organization/billing',
              existingProjects: [{ id: 42, name: 'Main Project' }],
              cliCommand: 'disposabl analytics enable --app habit-loop --project-id <id>',
            },
          }
        },
        output: (v) => outputs.push(v),
        logError: (m) => errors.push(m),
      })

      expect(process.exitCode).toBe(1)
      expect(errors[0]).toContain('PostHog Free plan limit (1 project)')
      expect(errors[0]).toContain('https://us.posthog.com/organization/billing')
      expect(errors[0]).toContain('#42: Main Project')
      expect(errors[0]).toContain('--project-id <id>')
    } finally {
      process.exitCode = origExit ?? 0
    }
  })

  test('enable supports --project-id, --personal-api-key, and --clear-personal-api-key', async () => {
    const sent: unknown[] = []
    const callApi = async (path: string, _m: string, args: unknown) => {
      if (path === 'apps/list') return appsList
      sent.push(args)
      return { status: 'enabled', enabled: true }
    }

    await runAnalyticsCommand({
      bin: 'disposabl',
      tail: ['enable', '--app', 'habit-loop', '--project-id', '77', '--personal-api-key', 'phx_test'],
      showHelp: false,
      callApi,
      output: () => {},
    })
    await runAnalyticsCommand({
      bin: 'disposabl',
      tail: ['enable', '--app', 'habit-loop', '--clear-personal-api-key'],
      showHelp: false,
      callApi,
      output: () => {},
    })

    expect(sent).toEqual([
      { appId: 'app_123', projectId: 77, personalApiKey: 'phx_test' },
      { appId: 'app_123', personalApiKey: null },
    ])

    await expect(
      runAnalyticsCommand({
        bin: 'disposabl',
        tail: ['enable', '--app', 'habit-loop', '--project-id', 'abc'],
        showHelp: false,
        callApi,
        output: () => {},
      }),
    ).rejects.toThrow(/Invalid --project-id/)
  })

  test('enable treats result.error as failure even when status remains enabled, and disable surfaces cleanup_failed', async () => {
    const origExit = process.exitCode
    const errors: string[] = []
    try {
      process.exitCode = 0
      await runAnalyticsCommand({
        bin: 'disposabl',
        tail: ['enable', '--app', 'habit-loop', '--personal-api-key', 'phx_new'],
        showHelp: false,
        callApi: async (path) => {
          if (path === 'apps/list') return appsList
          return {
            appId: 'app_123',
            status: 'enabled',
            enabled: true,
            error: {
              code: 'posthog_auth_revoked',
              title: 'PostHog connection expired',
              message: 'Reconnect PostHog and retry.',
              connectUrl: 'https://oauth.posthog.com/oauth/authorize/?state=xyz',
            },
          }
        },
        output: () => {},
        logError: (m) => errors.push(m),
      })
      expect(process.exitCode).toBe(1)
      expect(errors[0]).toContain('PostHog connection expired')
      expect(errors[0]).toContain('https://oauth.posthog.com/oauth/authorize/?state=xyz')

      process.exitCode = 0
      errors.length = 0
      await runAnalyticsCommand({
        bin: 'disposabl',
        tail: ['disable', '--app', 'habit-loop'],
        showHelp: false,
        callApi: async (path) => {
          if (path === 'apps/list') return appsList
          return {
            appId: 'app_123',
            status: 'disabled',
            enabled: false,
            error: {
              code: 'cleanup_failed',
              title: 'Analytics disabled, but remote cleanup needs retry',
              message: 'Convex Pro stream removal failed.',
            },
          }
        },
        output: () => {},
        logError: (m) => errors.push(m),
      })
      expect(process.exitCode).toBe(1)
      expect(errors[0]).toContain('Analytics disabled, but remote cleanup needs retry')

      process.exitCode = 0
      errors.length = 0
      await runAnalyticsCommand({
        bin: 'disposabl',
        tail: ['sync', '--app', 'habit-loop'],
        showHelp: false,
        callApi: async (path) => {
          if (path === 'apps/list') return appsList
          return {
            appId: 'app_123',
            status: 'enabled',
            enabled: true,
            convexIntegrations: {
              status: 'failed',
              note: 'Convex deployment API returned HTTP 503.',
            },
          }
        },
        output: () => {},
        logError: (m) => errors.push(m),
      })
      expect(process.exitCode).toBe(1)
      expect(errors[0]).toContain('Convex deployment API returned HTTP 503.')
    } finally {
      process.exitCode = origExit ?? 0
    }
  })

  test('help output documents --clear-personal-api-key', async () => {
    const logged: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logged.push(args.join(' '))
    try {
      await runAnalyticsCommand({
        bin: 'disposabl',
        tail: [],
        showHelp: true,
        callApi: async () => null,
        output: () => {},
      })
      expect(logged.join('\n')).toContain('--clear-personal-api-key')
    } finally {
      console.log = origLog
    }
  })

  test('classifyAppSecret keeps manual PostHog secret overrides removable as custom secrets', () => {
    expect(classifyAppSecret('POSTHOG_PROJECT_TOKEN')).toBe('custom')
    expect(classifyAppSecret('POSTHOG_HOST')).toBe('custom')
    expect(classifyAppSecret('POSTHOG_PERSONAL_API_KEY')).toBe('custom')
    expect(classifyAppSecret('ONE_PUBLIC_POSTHOG_KEY')).toBe('custom')
    expect(classifyAppSecret('ONE_PUBLIC_POSTHOG_HOST')).toBe('custom')
    expect(classifyAppSecret('OPENAI_API_KEY')).toBe('custom')
    expect(classifyAppSecret('CONVEX_DEPLOY_KEY')).toBe('system')
  })

  test('disposabl telemetry command toggles persistent opt-out and discovers live analytics/index:config', async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), 'disposabl-cli-telemetry-'))
    try {
      const env = { XDG_CONFIG_HOME: tmpHome }
      const out: unknown[] = []

      expect(isCliTelemetryOptedOut({ DO_NOT_TRACK: '1' })).toBe(true)
      expect(isCliTelemetryOptedOut({ DISPOSABL_TELEMETRY_DISABLED: 'true' })).toBe(true)

      await runTelemetryCommand({
        bin: 'disposabl',
        scheme: 'disposabl',
        tail: ['off'],
        showHelp: false,
        output: (v) => out.push(v),
        env,
      })
      expect(getCliTelemetryStatus({ scheme: 'disposabl', bin: 'disposabl', env })).toMatchObject({
        enabled: false,
        optedOut: true,
        optedOutBy: 'config',
      })

      await runTelemetryCommand({
        bin: 'disposabl',
        scheme: 'disposabl',
        tail: ['on'],
        showHelp: false,
        output: (v) => out.push(v),
        env,
      })
      expect(isCliTelemetryOptedOut(env, null, 'disposabl')).toBe(false)

      const mockFetch = (async () =>
        new Response(
          JSON.stringify({
            status: 'success',
            value: {
              enabled: true,
              projectToken: 'phc_disposabl_live',
              host: 'https://us.i.posthog.com',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch

      const remote = await fetchRemoteAnalyticsConfig(
        'https://patient-giraffe-483.convex.cloud',
        mockFetch,
      )
      expect(remote).toMatchObject({
        enabled: true,
        projectToken: 'phc_disposabl_live',
        host: 'https://us.i.posthog.com',
      })

      const tel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        cloudOrigin: 'https://patient-giraffe-483.convex.cloud',
        env,
        fetchImpl: mockFetch,
      })
      expect(tel.enabled).toBe(true)
      await tel.shutdown(100)
      expect(
        getCliTelemetryStatus({
          scheme: 'disposabl',
          bin: 'disposabl',
          cloudOrigin: 'https://patient-giraffe-483.convex.cloud',
          env,
        }),
      ).toMatchObject({
        enabled: true,
        configured: true,
        host: 'https://us.i.posthog.com',
      })
      expect(
        getCliTelemetryStatus({
          scheme: 'disposabl',
          bin: 'disposabl',
          cloudOrigin: 'https://other-deployment.convex.cloud',
          env,
        }),
      ).toMatchObject({
        enabled: false,
        configured: false,
      })

      // Rotating cached token/host must NOT persist opted_out: true into sdkState
      const { readFileSync, writeFileSync } = await import('node:fs')
      const { join } = await import('node:path')
      const statePath = join(tmpHome, 'disposabl', 'analytics.json')
      writeFileSync(
        statePath,
        JSON.stringify({
          telemetryDisabled: false,
          deployments: {
            'https://rotate.convex.cloud': {
              remoteConfig: {
                enabled: true,
                projectToken: 'phc_old',
                host: 'https://us.i.posthog.com',
                fetchedAt: 1,
              },
              sdkState: {},
            },
          },
        }),
      )
      const rotated = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        cloudOrigin: 'https://rotate.convex.cloud',
        env,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              status: 'success',
              value: {
                enabled: true,
                projectToken: 'phc_rotated_new',
                host: 'https://eu.i.posthog.com',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )) as unknown as typeof fetch,
      })
      await rotated.shutdown(200)
      const saved = JSON.parse(readFileSync(statePath, 'utf8')) as {
        deployments?: Record<
          string,
          { remoteConfig?: { projectToken?: string }; sdkState?: Record<string, unknown> }
        >
      }
      expect(saved.deployments?.['https://rotate.convex.cloud']?.remoteConfig?.projectToken).toBe(
        'phc_rotated_new',
      )
      expect(saved.deployments?.['https://rotate.convex.cloud']?.sdkState?.opted_out).toBeUndefined()

      // Concurrent telemetry off is never clobbered by an in-flight config refresh
      let resolveDelayed!: (res: Response) => void
      const delayedFetch = (() =>
        new Promise<Response>((r) => {
          resolveDelayed = r
        })) as unknown as typeof fetch
      const raceTel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        cloudOrigin: 'https://race.convex.cloud',
        env,
        fetchImpl: delayedFetch,
      })
      await runTelemetryCommand({
        bin: 'disposabl',
        scheme: 'disposabl',
        tail: ['off'],
        showHelp: false,
        output: () => {},
        env,
      })
      resolveDelayed(
        new Response(
          JSON.stringify({
            status: 'success',
            value: { enabled: true, projectToken: 'phc_race', host: 'https://us.i.posthog.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      await raceTel.shutdown(100)
      expect(isCliTelemetryOptedOut(env, null, 'disposabl')).toBe(true)

      // Blackhole host: shutdown aborts in-flight sockets promptly with zero stderr noise and deduplicates concurrent shutdown calls
      await runTelemetryCommand({
        bin: 'disposabl',
        scheme: 'disposabl',
        tail: ['on'],
        showHelp: false,
        output: () => {},
        env,
      })
      const { createServer } = await import('node:http')
      const sockets = new Set<import('node:net').Socket>()
      const blackhole = createServer((_req, _res) => {
        // Intentionally never respond
      })
      blackhole.on('connection', (socket) => {
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
      })
      await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', resolve))
      const port = (blackhole.address() as import('node:net').AddressInfo).port
      const stderrErrors: string[] = []
      const origErr = console.error
      const origWarn = console.warn
      console.error = (...args: unknown[]) => stderrErrors.push(args.join(' '))
      console.warn = (...args: unknown[]) => stderrErrors.push(args.join(' '))
      try {
        const blackholeTel = createCliTelemetry({
          scheme: 'disposabl',
          bin: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_blackhole_test',
          host: `http://127.0.0.1:${port}`,
          skipRemoteDiscovery: true,
          env,
        })
        blackholeTel.capture('cli_command', { command: 'blackhole_test' })
        const startedAt = Date.now()
        await Promise.all([blackholeTel.shutdown(200), blackholeTel.shutdown(200)])
        const elapsedMs = Date.now() - startedAt
        await new Promise((r) => setTimeout(r, 40))
        expect(elapsedMs).toBeLessThan(1_000)
        expect(stderrErrors).toEqual([])
      } finally {
        console.error = origErr
        console.warn = origWarn
        for (const s of sockets) s.destroy()
        await new Promise<void>((resolve) => blackhole.close(() => resolve()))
      }

      // Signed-out sessions reset persisted identity without churning anonymous IDs or leaking previous user IDs
      const { gunzipSync } = await import('node:zlib')
      const capturedEvents: Array<{ event?: string; distinct_id?: string }> = []
      const ingestServer = createServer(async (req, res) => {
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(Buffer.from(c))
        const rawBuf = Buffer.concat(chunks)
        const body =
          req.headers['content-encoding'] === 'gzip'
            ? gunzipSync(rawBuf).toString('utf8')
            : rawBuf.toString('utf8')
        if (req.url?.startsWith('/batch')) {
          try {
            const parsed = JSON.parse(body) as {
              batch?: Array<{ event?: string; distinct_id?: string }>
            }
            if (Array.isArray(parsed.batch)) capturedEvents.push(...parsed.batch)
          } catch {}
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 1 }))
      })
      await new Promise<void>((resolve) => ingestServer.listen(0, '127.0.0.1', resolve))
      const ingestPort = (ingestServer.address() as import('node:net').AddressInfo).port
      const ingestHost = `http://127.0.0.1:${ingestPort}`
      const idCloudOrigin = 'https://identity-reset.convex.cloud'
      try {
        const signedIn = createCliTelemetry({
          scheme: 'disposabl',
          bin: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_id_reset',
          host: ingestHost,
          cloudOrigin: idCloudOrigin,
          skipRemoteDiscovery: true,
          env,
        })
        signedIn.identify('user_123')
        signedIn.capture('cli_command_succeeded', { cli_command: 'whoami' })
        await signedIn.shutdown(400)

        const signedOut1 = createCliTelemetry({
          scheme: 'disposabl',
          bin: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_id_reset',
          host: ingestHost,
          cloudOrigin: idCloudOrigin,
          skipRemoteDiscovery: true,
          env,
        })
        signedOut1.resetIdentity()
        signedOut1.capture('cli_command_succeeded', { cli_command: 'status_1' })
        await signedOut1.shutdown(400)

        const signedOut2 = createCliTelemetry({
          scheme: 'disposabl',
          bin: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_id_reset',
          host: ingestHost,
          cloudOrigin: idCloudOrigin,
          skipRemoteDiscovery: true,
          env,
        })
        signedOut2.resetIdentity()
        signedOut2.capture('cli_command_succeeded', { cli_command: 'status_2' })
        await signedOut2.shutdown(400)

        const cmdEvents = capturedEvents.filter((e) => e.event === 'cli_command_succeeded')
        expect(cmdEvents).toHaveLength(3)
        expect(cmdEvents[0]?.distinct_id).toBe('user_123')
        expect(cmdEvents[1]?.distinct_id).toBeTruthy()
        expect(cmdEvents[1]?.distinct_id).not.toBe('user_123')
        // Already-anonymous runs preserve the same anonymous ID instead of churning
        expect(cmdEvents[2]?.distinct_id).toBe(cmdEvents[1]?.distinct_id)

        // Direct user_A -> user_B account switch resets first so user_A never leaks into anonymous_id / $anon_distinct_id
        const switchOrigin = 'https://switch-account.convex.cloud'
        const userA = createCliTelemetry({
          scheme: 'disposabl',
          bin: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_switch_acct',
          host: ingestHost,
          cloudOrigin: switchOrigin,
          skipRemoteDiscovery: true,
          env,
        })
        userA.identify('user_A')
        userA.capture('cli_switch_event', { who: 'A' })
        await userA.shutdown(400)

        const userB = createCliTelemetry({
          scheme: 'disposabl',
          bin: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_switch_acct',
          host: ingestHost,
          cloudOrigin: switchOrigin,
          skipRemoteDiscovery: true,
          env,
        })
        userB.identify('user_B')
        userB.capture('cli_switch_event', { who: 'B' })
        await userB.shutdown(400)

        const switchState = JSON.parse(readFileSync(statePath, 'utf8')) as {
          deployments?: Record<string, { sdkState?: Record<string, unknown> }>
        }
        const switchSdk = switchState.deployments?.[switchOrigin]?.sdkState
        expect(switchSdk?.distinct_id).toBe('user_B')
        expect(switchSdk?.anonymous_id).not.toBe('user_A')
        const identifyB = capturedEvents.find(
          (e) => e.event === '$identify' && e.distinct_id === 'user_B',
        ) as { properties?: { $anon_distinct_id?: string } } | undefined
        expect(identifyB?.properties?.$anon_distinct_id).not.toBe('user_A')

        // Cold-cache resetIdentity scrubs stale identified sdkState on disk before remote discovery resolves
        const coldOrigin = 'https://cold-reset.convex.cloud'
        const coldState = JSON.parse(readFileSync(statePath, 'utf8')) as {
          deployments?: Record<string, { remoteConfig?: unknown; sdkState?: Record<string, unknown> }>
        }
        coldState.deployments = {
          ...(coldState.deployments || {}),
          [coldOrigin]: {
            sdkState: {
              distinct_id: 'user_stale',
              anonymous_id: 'anon_old',
              person_mode: 'identified',
            },
          },
        }
        writeFileSync(statePath, JSON.stringify(coldState))
        const coldTel = createCliTelemetry({
          scheme: 'disposabl',
          bin: 'disposabl',
          version: '6.0.0',
          cloudOrigin: coldOrigin,
          env,
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                status: 'success',
                value: {
                  enabled: true,
                  projectToken: 'phc_cold_reset',
                  host: ingestHost,
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )) as unknown as typeof fetch,
        })
        coldTel.resetIdentity()
        coldTel.capture('cli_cold_after_reset', {})
        await coldTel.shutdown(500)
        const coldEvent = capturedEvents.find((e) => e.event === 'cli_cold_after_reset')
        expect(coldEvent?.distinct_id).toBeTruthy()
        expect(coldEvent?.distinct_id).not.toBe('user_stale')
      } finally {
        await new Promise<void>((resolve) => ingestServer.close(() => resolve()))
      }
    } finally {
      rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  test('chatGate detects PostHog connect and reconnect markers without interfering with GitHub, Convex, or billing gates', async () => {
    const {
      parseChatGate,
      POSTHOG_GATE_MARKER,
      POSTHOG_RECONNECT_MARKER,
      stripPostHogGateMarker,
    } = await import('../apps/app/lib/chatGate.ts')
    expect(parseChatGate('Built your app cleanly with no analytics.')).toEqual({
      kind: null,
      checkoutUrls: {},
    })
    expect(parseChatGate('[[disposabl:connections]]\n\nConnect GitHub to continue.')).toEqual({
      kind: 'connections',
      checkoutUrls: {},
    })
    expect(parseChatGate('Reconnect Convex to continue.')).toEqual({
      kind: 'connections',
      checkoutUrls: {},
      reconnectProvider: 'convex',
    })
    expect(parseChatGate(`Your app is ready.\n\n${POSTHOG_GATE_MARKER}`)).toEqual({
      kind: 'posthog',
      checkoutUrls: {},
    })
    expect(parseChatGate(`Your app is ready.\n\n${POSTHOG_RECONNECT_MARKER}`)).toEqual({
      kind: 'posthog',
      checkoutUrls: {},
      reconnectProvider: 'posthog',
    })
    expect(parseChatGate('Reconnect PostHog to continue.')).toEqual({
      kind: 'posthog',
      checkoutUrls: {},
      reconnectProvider: 'posthog',
    })
    expect(
      stripPostHogGateMarker(`Your app is ready!\n\n${POSTHOG_GATE_MARKER}\n\nNext steps.`),
    ).toBe('Your app is ready!\n\nNext steps.')
    expect(
      stripPostHogGateMarker(`Your app is ready!\n\n${POSTHOG_RECONNECT_MARKER}\n\nNext steps.`),
    ).toBe('Your app is ready!\n\nNext steps.')
  })

  test('CLI respects signed-in account analyticsOptOut preference and fails closed if preference lookup fails', async () => {
    const { createCliTelemetry, getCliTelemetryStatus, runTelemetryCommand } = await import(
      '../packages/cli/telemetry.mjs'
    )
    const { createServer } = await import('node:http')
    const { gunzipSync } = await import('node:zlib')
    const tmpHome = mkdtempSync(join(tmpdir(), 'disposabl-cli-acct-pref-'))
    const env = { XDG_CONFIG_HOME: tmpHome }
    const capturedEvents: Array<{ event?: string; distinct_id?: string }> = []
    const prefHeaders: Array<string | undefined> = []
    let prefMode: 'opted_out' | 'opted_in' | 'error' | 'fallback_query' = 'opted_out'

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const rawBuf = Buffer.concat(chunks)
      const body =
        req.headers['content-encoding'] === 'gzip'
          ? gunzipSync(rawBuf).toString('utf8')
          : rawBuf.toString('utf8')
      if (req.url === '/api/analytics/preference') {
        prefHeaders.push(req.headers['x-disposabl-telemetry'] as string | undefined)
        if (prefMode === 'error') {
          res.writeHead(500)
          res.end('Internal Error')
          return
        }
        if (prefMode === 'fallback_query') {
          res.writeHead(404)
          res.end('Not Found')
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ optedOut: prefMode === 'opted_out' }))
        return
      }
      if (req.url === '/api/query') {
        const parsed = JSON.parse(body || '{}') as { path?: string }
        if (parsed.path === 'analytics/index:preference') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ status: 'success', value: { optedOut: true } }))
          return
        }
      }
      if (req.url?.startsWith('/batch')) {
        try {
          const parsed = JSON.parse(body) as {
            batch?: Array<{ event?: string; distinct_id?: string }>
          }
          if (Array.isArray(parsed.batch)) capturedEvents.push(...parsed.batch)
        } catch {}
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 1 }))
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as import('node:net').AddressInfo).port
    const baseUrl = `http://127.0.0.1:${port}`
    try {
      // 1. Account opted out via /api/analytics/preference -> 0 events, 0 identify, sends X-Disposabl-Telemetry: off
      prefMode = 'opted_out'
      const optedOutTel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        userId: 'user_opted_out',
        apiKey: 'dsk_live_test_1',
        env,
      })
      optedOutTel.identify('user_opted_out')
      optedOutTel.capture('cli_command_succeeded', { cli_command: 'apps list' })
      await optedOutTel.shutdown(500)
      expect(capturedEvents).toHaveLength(0)
      expect(prefHeaders[0]).toBe('off')
      expect(
        getCliTelemetryStatus({
          scheme: 'disposabl',
          bin: 'disposabl',
          projectToken: 'phc_acct_pref_test',
          host: baseUrl,
          origin: baseUrl,
          cloudOrigin: baseUrl,
          userId: 'user_opted_out',
          apiKey: 'dsk_live_test_1',
          env,
        }),
      ).toMatchObject({ enabled: false, optedOut: true, optedOutBy: 'account' })

      // 2. Fallback to Convex /api/query (analytics/index:preference) when /api/analytics/preference returns 404
      prefMode = 'fallback_query'
      const fallbackTel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        userId: 'user_fallback',
        apiKey: 'dsk_live_test_fb',
        accessToken: 'jwt_access_tok',
        env,
      })
      fallbackTel.identify('user_fallback')
      fallbackTel.capture('cli_command_succeeded', { cli_command: 'apps list' })
      await fallbackTel.shutdown(500)
      expect(capturedEvents).toHaveLength(0)

      // 3. Preference lookup error fails closed (0 events / 0 identify for signed-in user)
      prefMode = 'error'
      const failedPrefTel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        userId: 'user_err',
        apiKey: 'dsk_live_test_err',
        env,
      })
      failedPrefTel.identify('user_err')
      failedPrefTel.capture('cli_command_succeeded', { cli_command: 'apps list' })
      await failedPrefTel.shutdown(500)
      expect(capturedEvents).toHaveLength(0)

      // 4. Account explicitly opted in -> releases queued identify + capture cleanly
      prefMode = 'opted_in'
      const optedInTel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        userId: 'user_opted_in',
        apiKey: 'dsk_live_test_ok',
        env,
      })
      optedInTel.identify('user_opted_in')
      optedInTel.capture('cli_command_succeeded', { cli_command: 'apps list' })
      await optedInTel.shutdown(500)
      expect(capturedEvents.some((e) => e.event === 'cli_command_succeeded' && e.distinct_id === 'user_opted_in')).toBe(true)

      // 5. Account B using DISPOSABL_API_KEY (userId: null) NEVER inherits Account A's persisted sdkState
      prefMode = 'opted_in'
      const aliceTel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        userId: 'user_alice',
        apiKey: 'dsk_live_alice',
        env,
      })
      aliceTel.identify('user_alice')
      aliceTel.capture('cli_alice_evt', {})
      await aliceTel.shutdown(500)

      // Account B with API key only (userId: null) and preference response without userId -> scrubbed to anonymous (never user_alice!)
      const bobApiKeyTel = createCliTelemetry({
        scheme: 'disposabl',
        bin: 'disposabl',
        version: '6.0.0',
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        userId: null,
        apiKey: 'dsk_live_bob_env',
        env,
      })
      bobApiKeyTel.resetIdentity()
      bobApiKeyTel.capture('cli_bob_apikey_evt', {})
      await bobApiKeyTel.shutdown(500)
      const bobEvt = capturedEvents.find((e) => e.event === 'cli_bob_apikey_evt')
      expect(bobEvt?.distinct_id).toBeTruthy()
      expect(bobEvt?.distinct_id).not.toBe('user_alice')

      // 6. `telemetry status` refreshes and reports account opt-out and unverified fail-closed state accurately
      prefMode = 'opted_out'
      const statusOut: unknown[] = []
      await runTelemetryCommand({
        bin: 'disposabl',
        scheme: 'disposabl',
        tail: ['status', '--json'],
        output: (v) => statusOut.push(v),
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        env: { ...env, DISPOSABL_API_KEY: 'dsk_live_status_check' },
      })
      expect(statusOut[0]).toMatchObject({ enabled: false, optedOut: true, optedOutBy: 'account' })

      prefMode = 'error'
      const unverifiedOut: unknown[] = []
      await runTelemetryCommand({
        bin: 'disposabl',
        scheme: 'disposabl',
        tail: ['status', '--json'],
        output: (v) => unverifiedOut.push(v),
        projectToken: 'phc_acct_pref_test',
        host: baseUrl,
        origin: baseUrl,
        cloudOrigin: baseUrl,
        env: { ...env, DISPOSABL_API_KEY: 'dsk_live_unverified_key' },
      })
      expect(unverifiedOut[0]).toMatchObject({
        enabled: false,
        optedOut: true,
        optedOutBy: 'account_unverified',
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  test('app analytics privacy helpers suppress auth routes, scrub OAuth query params, and redact secrets before truncation', async () => {
    const {
      isSensitiveAnalyticsPath,
      redactAnalyticsSecrets,
      sanitizeAnalyticsUrl,
      sanitizePostHogEvent,
    } = await import('../apps/app/lib/analytics/privacy.ts')
    expect(isSensitiveAnalyticsPath('/device?request=r1&code=ABCD-1234')).toBe(true)
    expect(isSensitiveAnalyticsPath('/connect?request=mcp_1')).toBe(true)
    expect(isSensitiveAnalyticsPath('/login?redirectTo=%2Fconnect%3Frequest%3D1')).toBe(true)
    expect(isSensitiveAnalyticsPath('/validate-email')).toBe(true)
    expect(isSensitiveAnalyticsPath('/')).toBe(false)
    expect(isSensitiveAnalyticsPath('/apps')).toBe(false)

    expect(sanitizeAnalyticsUrl('$direct')).toBe('$direct')
    expect(
      sanitizeAnalyticsUrl(
        'https://www.disposabl.dev/?code=OAUTH_SECRET&state=CSRF&tab=apps&utm_source=x#access_token=tok',
      ),
    ).toBe('https://www.disposabl.dev/?tab=apps&utm_source=x')
    expect(sanitizeAnalyticsUrl('https://www.disposabl.dev/device?request=r1&code=ABCD')).toBe(
      'https://www.disposabl.dev/device',
    )

    const { redactCliSecrets } = await import('../packages/cli/telemetry.mjs')
    const cliRedacted = redactCliSecrets(
      'Failed login alice@example.com Bearer cli_tok_12345678 {"password":"pw_secret"} mcp_sk_secret12345678 /Users/alice/app',
    )
    expect(cliRedacted).not.toContain('alice@example.com')
    expect(cliRedacted).not.toContain('cli_tok_12345678')
    expect(cliRedacted).not.toContain('pw_secret')
    expect(cliRedacted).not.toContain('mcp_sk_secret12345678')
    expect(cliRedacted).not.toContain('/Users/alice')

    const longLog = `${'x'.repeat(480)} Authorization: Bearer super_secret_tok_999 phx_personal_key_123456789012 mcp_sk_secret12345678 mcp_at_token12345678 dsp_baresecret12345 dsk_baresecret12345 {"token":"json_tok_99","password":"json_pw_88"}`
    const scrubbed = redactAnalyticsSecrets(longLog)
    expect(scrubbed).not.toContain('super_secret_tok_999')
    expect(scrubbed).not.toContain('phx_personal_key_123456789012')
    expect(scrubbed).not.toContain('mcp_sk_secret12345678')
    expect(scrubbed).not.toContain('mcp_at_token12345678')
    expect(scrubbed).not.toContain('dsp_baresecret12345')
    expect(scrubbed).not.toContain('dsk_baresecret12345')
    expect(scrubbed).not.toContain('json_tok_99')
    expect(scrubbed).not.toContain('json_pw_88')
    expect(scrubbed).toContain('Bearer [redacted]')

    const cleanedEv = sanitizePostHogEvent(
      {
        uuid: '2',
        event: '$pageview',
        properties: {
          $current_url: 'https://www.disposabl.dev/?code=SECRET&tab=apps',
          $session_entry_referrer: 'https://www.disposabl.dev/device?request=r1&code=ABCD',
          $session_entry_url: 'https://www.disposabl.dev/?state=XYZ&tab=apps',
          $exception_list: [
            {
              type: 'Error',
              value: 'err',
              stacktrace: {
                frames: [
                  {
                    filename: '/Users/alice/app.ts',
                    abs_path: 'https://www.disposabl.dev/device?code=9999',
                  },
                ],
              },
            },
          ],
        },
      },
      '/',
    )
    expect(cleanedEv?.properties.$session_entry_referrer).toBe('https://www.disposabl.dev/device')
    expect(cleanedEv?.properties.$session_entry_url).toBe('https://www.disposabl.dev/?tab=apps')
    const frame = (
      cleanedEv?.properties.$exception_list as Array<{
        stacktrace: { frames: Array<{ filename: string; abs_path: string }> }
      }>
    )[0]?.stacktrace.frames[0]
    expect(frame?.filename).not.toContain('/Users/alice')
    expect(frame?.abs_path).toBe('https://www.disposabl.dev/device')

    expect(
      sanitizePostHogEvent(
        {
          uuid: '1',
          event: '$pageleave',
          properties: { $current_url: 'https://www.disposabl.dev/device?code=1234' },
        },
        '/device',
      ),
    ).toBeNull()
  })

  test('CLI traces redact secrets/PII via beforeSpanSend and web adapter reconciles stale identity & preserves super props', async () => {
    const { createServer } = await import('node:http')
    const { gunzipSync } = await import('node:zlib')
    const ROOT = join(import.meta.dir, '..')
    const tmpHome = mkdtempSync(join(tmpdir(), 'disposabl-cli-trace-redact-'))
    const tracePayloads: string[] = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const raw = Buffer.concat(chunks)
        const text =
          req.headers['content-encoding'] === 'gzip'
            ? gunzipSync(raw).toString('utf8')
            : raw.toString('utf8')
        if (req.url?.includes('/i/v1/traces')) tracePayloads.push(text)
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.end('{}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as import('node:net').AddressInfo
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      const tel = createCliTelemetry({
        bin: 'disposabl',
        scheme: 'disposabl',
        version: '1.2.3',
        projectToken: 'phc_trace_redact_test',
        host: baseUrl,
        env: { XDG_CONFIG_HOME: tmpHome },
      })
      const span = tel.startSpan('cli.secret.cmd?code=SPAN_SECRET_999', {
        attributes: { detail: 'alice@example.com Bearer tok_trace_1234567890' },
      })
      const err = new Error(
        'Trace boom alice@example.com Bearer tok_err_9876543210 phx_personal_99999999999999 mcp_sk_secret1234567890 dsk_secret1234567890 {"password":"pw_trace_secret"} https://www.disposabl.dev/device?code=CODE_TRACE_777 /Users/alice/dev/app.ts',
      )
      span.recordException(err)
      span.end()
      await tel.shutdown(800)

      expect(tracePayloads.length).toBeGreaterThan(0)
      const joinedTraces = tracePayloads.join('\n')
      expect(joinedTraces).toContain('"detail"')
      expect(joinedTraces).toContain('[redacted]')
      for (const secret of [
        'alice@example.com',
        'tok_trace_1234567890',
        'tok_err_9876543210',
        'phx_personal_99999999999999',
        'mcp_sk_secret1234567890',
        'dsk_secret1234567890',
        'pw_trace_secret',
        'CODE_TRACE_777',
        'SPAN_SECRET_999',
        '/Users/alice',
      ]) {
        expect(joinedTraces).not.toContain(secret)
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(tmpHome, { recursive: true, force: true })
    }

    // Live posthog-js subprocess probe: verify signed-out relaunch after persisted "user_alice"
    // emits 0 requests/events under "user_alice", and reset/account-switch keep app_name/platform/app_version.
    const probeScript = `
      import { Window } from 'happy-dom';
      const win = new Window({ url: 'https://www.disposabl.dev/' });
      Object.defineProperty(win.navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        configurable: true,
      });
      Object.defineProperty(win.navigator, 'webdriver', { value: false, configurable: true });
      const sent = [];
      const mockFetch = async (url, init) => {
        let bodyText = '';
        if (typeof init?.body === 'string') bodyText = init.body;
        else if (init?.body instanceof Uint8Array) bodyText = Buffer.from(init.body).toString('utf8');
        else if (init?.body instanceof ArrayBuffer) bodyText = Buffer.from(init.body).toString('utf8');
        else if (init?.body && typeof init.body.arrayBuffer === 'function') {
          bodyText = Buffer.from(await init.body.arrayBuffer()).toString('utf8');
        }
        sent.push({ url: String(url), body: bodyText });
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}), headers: new Headers() };
      };
      win.fetch = mockFetch;
      globalThis.window = win;
      globalThis.document = win.document;
      globalThis.navigator = win.navigator;
      globalThis.location = win.location;
      globalThis.localStorage = win.localStorage;
      globalThis.sessionStorage = win.sessionStorage;
      globalThis.fetch = mockFetch;
      globalThis.navigator.sendBeacon = (url, data) => {
        sent.push({ url: String(url), body: typeof data === 'string' ? data : '' });
        return true;
      };

      const posthog = (await import('posthog-js')).default;
      const origInit = posthog.init.bind(posthog);
      posthog.init = (token, config, name) =>
        origInit(token, { ...config, request_batching: false, disable_compression: true }, name);

      Bun.plugin({
        name: 'one-stub',
        setup(build) {
          build.onResolve({ filter: /^one$/ }, () => ({ path: 'one', namespace: 'one-stub' }));
          build.onLoad({ filter: /.*/, namespace: 'one-stub' }, () => ({
            contents: 'export const One = { Platform: { OS: "web" }, Storage: { getItem: (k) => globalThis.localStorage.getItem(k), setItem: (k, v) => globalThis.localStorage.setItem(k, v), removeItem: (k) => globalThis.localStorage.removeItem(k) } };',
            loader: 'js',
          }));
        },
      });

      const { createAnalyticsAdapter } = await import(${JSON.stringify(join(ROOT, 'apps/app/lib/analytics/adapter.web.ts'))});
      const { persistCrashMarker } = await import(${JSON.stringify(join(ROOT, 'apps/app/lib/analytics/breadcrumbs.ts'))});

      // Seed prior identified session ("user_alice") + pending crash marker
      const session1 = createAnalyticsAdapter({
        projectToken: 'phc_relaunch_test',
        host: 'https://us.i.posthog.com',
        appName: 'Disposabl',
        appVersion: '1.2.3',
        optedOut: false,
        enableSessionReplay: false,
        enableConsoleLogs: false,
      });
      session1.identify('user_alice');
      session1.destroy();
      sent.length = 0;

      persistCrashMarker({
        timestamp: Date.now(),
        route: '/chat',
        appVersion: '1.2.3',
        platform: 'web',
        errorName: 'Error',
        errorMessage: 'prior crash',
        breadcrumbs: [],
      });

      // Signed-out relaunch (initialDistinctId: null) must reset "user_alice" BEFORE /flags or $app_crash_recovery
      const session2 = createAnalyticsAdapter({
        projectToken: 'phc_relaunch_test',
        host: 'https://us.i.posthog.com',
        appName: 'Disposabl',
        appVersion: '1.2.3',
        optedOut: false,
        initialDistinctId: null,
        enableSessionReplay: false,
        enableConsoleLogs: false,
      });
      session2.capture('after_signed_out_relaunch');
      const anonAfterRelaunch = session2.getDistinctId();
      // Calling resetIfIdentified() again on a post-reset anonymous session must NOT churn the anonymous ID.
      session2.resetIfIdentified();
      const anonAfterSecondCheck = session2.getDistinctId();
      await new Promise((r) => setTimeout(r, 80));
      session2.destroy();

      // Reload 3 while still signed out must preserve the exact anonymous ID without churning,
      // and subsequent first login ("user_bob") must alias the anonymous ID rather than resetting before login.
      const session3 = createAnalyticsAdapter({
        projectToken: 'phc_relaunch_test',
        host: 'https://us.i.posthog.com',
        appName: 'Disposabl',
        appVersion: '1.2.3',
        optedOut: false,
        initialDistinctId: null,
        enableSessionReplay: false,
        enableConsoleLogs: false,
      });
      const anonAfterReload3 = session3.getDistinctId();
      session3.identify('user_bob');
      session3.identify('user_carol');
      session3.capture('after_account_switch');
      session3.reset();
      session3.capture('after_explicit_reset');
      await new Promise((r) => setTimeout(r, 80));
      session3.destroy();

      const parsedEvents = [];
      for (const req of sent) {
        if (!req.url.includes('/e/')) continue;
        try {
          const obj = JSON.parse(req.body);
          if (Array.isArray(obj)) parsedEvents.push(...obj);
          else if (Array.isArray(obj?.batch)) parsedEvents.push(...obj.batch);
          else if (obj && typeof obj === 'object') parsedEvents.push(obj);
        } catch {}
      }
      const aliceLeaks = sent.filter((r) => r.body.includes('user_alice'));
      const crashEv = parsedEvents.find((e) => e.event === '$app_crash_recovery');
      const relaunchEv = parsedEvents.find((e) => e.event === 'after_signed_out_relaunch');
      const bobIdentifyEv = parsedEvents.find((e) => e.event === '$identify' && (e.properties?.distinct_id === 'user_bob' || e.distinct_id === 'user_bob'));
      const switchEv = parsedEvents.find((e) => e.event === 'after_account_switch');
      const resetEv = parsedEvents.find((e) => e.event === 'after_explicit_reset');
      console.log(JSON.stringify({
        aliceLeakCount: aliceLeaks.length,
        anonAfterRelaunch,
        anonAfterSecondCheck,
        anonAfterReload3,
        bobAliasedAnonId: bobIdentifyEv?.properties?.$anon_distinct_id,
        crashDistinctId: crashEv?.properties?.distinct_id ?? crashEv?.distinct_id,
        relaunchProps: {
          app_name: relaunchEv?.properties?.app_name,
          platform: relaunchEv?.properties?.platform,
          app_version: relaunchEv?.properties?.app_version,
        },
        switchProps: {
          distinct_id: switchEv?.properties?.distinct_id ?? switchEv?.distinct_id,
          app_name: switchEv?.properties?.app_name,
          platform: switchEv?.properties?.platform,
          app_version: switchEv?.properties?.app_version,
        },
        resetProps: {
          app_name: resetEv?.properties?.app_name,
          platform: resetEv?.properties?.platform,
          app_version: resetEv?.properties?.app_version,
        },
      }));
      process.exit(0);
    `
    const proc = Bun.spawnSync({
      cmd: ['bun', '-e', probeScript],
      cwd: join(ROOT, 'apps/app'),
      env: process.env,
      timeout: 15_000,
    })
    if (proc.exitCode !== 0) {
      throw new Error(proc.stderr.toString('utf8') || `probe exited ${proc.exitCode}`)
    }
    const wire = JSON.parse(proc.stdout.toString('utf8').trim().split('\n').pop() || '{}')
    expect(wire.aliceLeakCount).toBe(0)
    expect(wire.anonAfterRelaunch).toBeTruthy()
    expect(wire.anonAfterRelaunch).not.toBe('user_alice')
    expect(wire.anonAfterSecondCheck).toBe(wire.anonAfterRelaunch)
    expect(wire.anonAfterReload3).toBe(wire.anonAfterRelaunch)
    expect(wire.bobAliasedAnonId).toBe(wire.anonAfterRelaunch)
    expect(wire.crashDistinctId).toBe(wire.anonAfterRelaunch)
    expect(wire.relaunchProps).toEqual({
      app_name: 'Disposabl',
      platform: 'web',
      app_version: '1.2.3',
    })
    expect(wire.switchProps).toEqual({
      distinct_id: 'user_carol',
      app_name: 'Disposabl',
      platform: 'web',
      app_version: '1.2.3',
    })
    expect(wire.resetProps).toEqual({
      app_name: 'Disposabl',
      platform: 'web',
      app_version: '1.2.3',
    })
  })

  test('PostHog is strictly production-only across Disposabl CLI, client, and backend runtime', async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), 'disposabl-prod-only-'))
    try {
      const baseEnv = { XDG_CONFIG_HOME: tmpHome }
      expect(
        createCliTelemetry({
          bin: 'disposabl',
          scheme: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_prod_only',
          host: 'https://us.i.posthog.com',
          env: { ...baseEnv, NODE_ENV: 'development' },
        }).enabled,
      ).toBe(false)
      expect(
        createCliTelemetry({
          bin: 'disposabl',
          scheme: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_prod_only',
          host: 'https://us.i.posthog.com',
          env: { ...baseEnv, CONVEX_PREVIEW_NAME: 'pr-238' },
        }).enabled,
      ).toBe(false)
      expect(
        createCliTelemetry({
          bin: 'disposabl',
          scheme: 'disposabl',
          version: '6.0.0',
          projectToken: 'phc_prod_only',
          host: 'https://us.i.posthog.com',
          origin: 'http://localhost:8081',
          env: baseEnv,
        }).enabled,
      ).toBe(false)
      expect(
        getCliTelemetryStatus({
          bin: 'disposabl',
          scheme: 'disposabl',
          projectToken: 'phc_prod_only',
          host: 'https://us.i.posthog.com',
          origin: 'http://localhost:8081',
          env: baseEnv,
        }),
      ).toMatchObject({ enabled: false, optedOut: true, optedOutBy: 'environment' })
    } finally {
      rmSync(tmpHome, { recursive: true, force: true })
    }

    const { resolveAnalyticsPublicConfig, isAnalyticsServerDisabled } = await import(
      '../packages/backend/convex/analytics/runtime.ts'
    )
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: 'phc_prod_only',
        NODE_ENV: 'development',
      }).enabled,
    ).toBe(false)
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: 'phc_prod_only',
        CONVEX_PREVIEW_NAME: 'pr-238',
      }).enabled,
    ).toBe(false)
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: 'phc_prod_only',
        CONVEX_SITE_URL: 'http://127.0.0.1:3211',
      }).enabled,
    ).toBe(false)
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: 'phc_prod_only',
        DISPOSABL_ENV: 'development',
      }).enabled,
    ).toBe(false)
    expect(
      isAnalyticsServerDisabled({
        NODE_ENV: 'production',
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
      }),
    ).toBe(false)

    // Verify apps/app/one.config.ts propagates non-production environments via app.meta.environment
    // and nativeCompiler.define without any PostHog-specific disable env var, while keeping
    // production builds clean (even when One loads one.config.ts with NODE_ENV=development).
    const { spawnSync } = await import('node:child_process')
    const configPath = join(import.meta.dir, '..', 'apps', 'app', 'one.config.ts')
    const evalOneConfig = (envOverrides: Record<string, string | undefined>, extraArgv: string[] = []) => {
      const cleanEnv: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) {
        if (
          v === undefined ||
          [
            'CONVEX_PREVIEW_NAME',
            'DISPOSABL_ENV',
            'CONVEX_DEPLOYMENT',
            'NODE_ENV',
            'GITHUB_ACTIONS',
            'GITHUB_REF',
            'ONE_PLATFORM',
            'ONE_PUBLIC_DISPOSABL_CANVAS_DEV',
            'ONE_PUBLIC_DEV_CANVAS_PREVIEW',
          ].includes(k)
        ) {
          continue
        }
        cleanEnv[k] = v
      }
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v === undefined) delete cleanEnv[k]
        else cleanEnv[k] = v
      }
      const res = spawnSync(
        process.execPath,
        [
          '-e',
          `import cfg from ${JSON.stringify(configPath)}; console.log(JSON.stringify({ meta: cfg.app?.meta ?? null, define: cfg.nativeCompiler?.define ?? {} }));`,
          ...extraArgv,
        ],
        { env: cleanEnv, encoding: 'utf8' },
      )
      expect(res.status).toBe(0)
      return JSON.parse(res.stdout.trim()) as {
        meta: Record<string, string> | null
        define: Record<string, string>
      }
    }

    const prod = evalOneConfig({ NODE_ENV: 'development' }, ['export'])
    expect(prod.meta).toBeNull()
    expect(prod.define['process.env.DISPOSABL_ENV']).toBeUndefined()
    expect(Object.keys(prod.define).some((k) => /posthog/i.test(k))).toBe(false)

    expect(
      evalOneConfig({ GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main' }, ['export']).meta,
    ).toBeNull()
    expect(
      evalOneConfig({ GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/tags/macos-v1.0.0' }, ['export'])
        .meta,
    ).toBeNull()
    expect(
      evalOneConfig({ GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/pull/250/merge' }, ['export']),
    ).toMatchObject({
      meta: { environment: 'preview' },
      define: { 'process.env.DISPOSABL_ENV': '"preview"' },
    })
    expect(evalOneConfig({ CONVEX_PREVIEW_NAME: 'pr-250' }, ['export'])).toMatchObject({
      meta: { environment: 'preview' },
      define: { 'process.env.DISPOSABL_ENV': '"preview"' },
    })
    expect(evalOneConfig({ DISPOSABL_ENV: 'staging' }, ['export'])).toMatchObject({
      meta: { environment: 'staging' },
      define: { 'process.env.DISPOSABL_ENV': '"staging"' },
    })
    expect(
      evalOneConfig({ CONVEX_DEPLOYMENT: 'dev:happy-otter-123' }, ['build', '--target', 'ios']),
    ).toMatchObject({
      meta: { environment: 'development' },
      define: { 'process.env.DISPOSABL_ENV': '"development"' },
    })
    expect(evalOneConfig({}, ['build', '--target', 'ios-simulator'])).toMatchObject({
      meta: { environment: 'development' },
      define: { 'process.env.DISPOSABL_ENV': '"development"' },
    })
  })
})
