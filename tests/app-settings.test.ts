import { describe, expect, test } from 'bun:test'
import { classifyAppSecret } from '../apps/app/lib/settingsData'
import { runAuthSetupCommand } from '../packages/cli/auth-setup.mjs'

describe('classifyAppSecret', () => {
  test('separates managed deploy/OTA/store/auth secrets from custom user secrets', () => {
    expect(classifyAppSecret('CONVEX_DEPLOY_KEY')).toBe('system')
    expect(classifyAppSecret('CONVEX_DEPLOY_KEY_PREVIEW')).toBe('system')
    expect(classifyAppSecret('OTA_SIGNING_KEY_PEM')).toBe('system')
    expect(classifyAppSecret('ANDROID_KEYSTORE_BASE64')).toBe('system')
    expect(classifyAppSecret('APP_STORE_CONNECT_PRIVATE_KEY')).toBe('system')
    expect(classifyAppSecret('GOOGLE_PLAY_SERVICE_ACCOUNT')).toBe('system')
    expect(classifyAppSecret('AUTH_GOOGLE_CLIENT_SECRET')).toBe('auth')
    expect(classifyAppSecret('AUTH_APPLE_PRIVATE_KEY')).toBe('auth')
    expect(classifyAppSecret('AUTH_WEBHOOK_SECRET')).toBe('custom')
    expect(classifyAppSecret('AUTH_SECRET')).toBe('custom')
    expect(classifyAppSecret('OPENAI_API_KEY')).toBe('custom')
    expect(classifyAppSecret('STRIPE_SECRET_KEY')).toBe('custom')
  })
})

describe('CLI auth-setup safety', () => {
  const appsList = [{ app: { appId: 'app_1', slug: 'orbit' }, deployments: [] }]

  test('auth enable google --account refuses to wipe custom credentials when account default is missing', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    await expect(
      runAuthSetupCommand({
        bin: 'disposabl',
        tail: ['enable', 'google', '--app', 'orbit', '--account'],
        showHelp: false,
        callApi: async (path: string, _method: string, body: unknown) => {
          calls.push({ path, body })
          if (path === 'v2/apps/list') return appsList
          if (path === 'v2/connections/get') return { googleAuth: null, appleAuth: null }
          throw new Error(`Unexpected call ${path}`)
        },
        output: () => {},
      }),
    ).rejects.toThrow(/No account-level Google OAuth client saved/)
    expect(calls.some((c) => c.path === 'v2/connections/setApp')).toBe(false)
  })

  test('auth enable google without flags preserves existing app-specific credentials', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    let out: unknown = null
    await runAuthSetupCommand({
      bin: 'disposabl',
      tail: ['enable', 'google', '--app', 'orbit'],
      showHelp: false,
      callApi: async (path: string, _method: string, body: unknown) => {
        calls.push({ path, body })
        if (path === 'v2/apps/list') return appsList
        if (path === 'v2/connections/getApp') {
          return {
            appId: 'app_1',
            googleAuth: { ready: true, source: 'app', clientId: 'custom-client' },
            appleAuth: { ready: false, source: null },
          }
        }
        if (path === 'v2/connections/get') return { googleAuth: null, appleAuth: null }
        if (path === 'v2/connections/setApp') return { appId: 'app_1' }
        throw new Error(`Unexpected call ${path}`)
      },
      output: (v: unknown) => {
        out = v
      },
    })
    const setCall = calls.find((c) => c.path === 'v2/connections/setApp')
    expect(setCall?.body).toEqual({ appId: 'app_1', googleAuthDisabled: false, sync: true })
    expect((out as { googleAuth?: { ready?: boolean } })?.googleAuth?.ready).toBe(true)
  })

  test('auth enable apple fails non-zero if neither app nor account appleAuth exists', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    await expect(
      runAuthSetupCommand({
        bin: 'disposabl',
        tail: ['enable', 'apple', '--app', 'orbit', '--services-id', 'dev.orbit.auth'],
        showHelp: false,
        callApi: async (path: string, _method: string, body: unknown) => {
          calls.push({ path, body })
          if (path === 'v2/apps/list') return appsList
          if (path === 'v2/connections/getApp') {
            return { appId: 'app_1', appleAuth: { ready: false, source: null }, googleAuth: { ready: false, source: null } }
          }
          if (path === 'v2/connections/get') return { appleAuth: null, googleAuth: null }
          throw new Error(`Unexpected call ${path}`)
        },
        output: () => {},
      }),
    ).rejects.toThrow(/No Sign in with Apple key saved/)
    expect(calls.some((c) => c.path === 'v2/connections/setApp')).toBe(false)
  })

  test('auth enable apple allows updating Services ID when app has its own Apple credentials', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    await runAuthSetupCommand({
      bin: 'disposabl',
      tail: ['enable', 'apple', '--app', 'orbit', '--services-id', 'dev.orbit.web'],
      showHelp: false,
      callApi: async (path: string, _method: string, body: unknown) => {
        calls.push({ path, body })
        if (path === 'v2/apps/list') return appsList
        if (path === 'v2/connections/getApp') {
          return {
            appId: 'app_1',
            appleAuth: { ready: true, source: 'app', servicesId: 'dev.orbit.web' },
            googleAuth: { ready: false, source: null },
          }
        }
        if (path === 'v2/connections/get') return { appleAuth: null, googleAuth: null }
        if (path === 'v2/connections/setApp') return { appId: 'app_1' }
        throw new Error(`Unexpected call ${path}`)
      },
      output: () => {},
    })
    const setCall = calls.find((c) => c.path === 'v2/connections/setApp')
    expect(setCall?.body).toEqual({
      appId: 'app_1',
      appleAuthDisabled: false,
      appleAuth: { servicesId: 'dev.orbit.web' },
      sync: true,
    })
  })

  test('auth disable apple and google preserve saved app credentials without wiping keys', async () => {
    const appleCalls: Array<{ path: string; body: unknown }> = []
    await runAuthSetupCommand({
      bin: 'disposabl',
      tail: ['disable', 'apple', '--app', 'orbit'],
      showHelp: false,
      callApi: async (path: string, _method: string, body: unknown) => {
        appleCalls.push({ path, body })
        if (path === 'v2/apps/list') return appsList
        if (path === 'v2/connections/setApp') return { appId: 'app_1' }
        if (path === 'v2/connections/getApp') {
          return {
            appId: 'app_1',
            appleAuth: { ready: false, source: 'app', servicesId: 'dev.orbit.web' },
            googleAuth: { ready: false, source: null },
          }
        }
        throw new Error(`Unexpected call ${path}`)
      },
      output: () => {},
    })
    expect(appleCalls.find((c) => c.path === 'v2/connections/setApp')?.body).toEqual({
      appId: 'app_1',
      appleAuthDisabled: true,
      sync: true,
    })

    const googleCalls: Array<{ path: string; body: unknown }> = []
    await runAuthSetupCommand({
      bin: 'disposabl',
      tail: ['disable', 'google', '--app', 'orbit'],
      showHelp: false,
      callApi: async (path: string, _method: string, body: unknown) => {
        googleCalls.push({ path, body })
        if (path === 'v2/apps/list') return appsList
        if (path === 'v2/connections/setApp') return { appId: 'app_1' }
        if (path === 'v2/connections/getApp') {
          return {
            appId: 'app_1',
            appleAuth: { ready: false, source: null },
            googleAuth: { ready: false, source: 'app', clientId: 'custom-client' },
          }
        }
        throw new Error(`Unexpected call ${path}`)
      },
      output: () => {},
    })
    expect(googleCalls.find((c) => c.path === 'v2/connections/setApp')?.body).toEqual({
      appId: 'app_1',
      googleAuthDisabled: true,
      sync: true,
    })
  })
})
