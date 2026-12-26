import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
          if (path === 'apps/list') return appsList
          if (path === 'connections/get') return { googleAuth: null, appleAuth: null }
          throw new Error(`Unexpected call ${path}`)
        },
        output: () => {},
      }),
    ).rejects.toThrow(/No account-level Google OAuth client saved/)
    expect(calls.some((c) => c.path === 'connections/setApp')).toBe(false)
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
        if (path === 'apps/list') return appsList
        if (path === 'connections/getApp') {
          return {
            appId: 'app_1',
            googleAuth: { ready: true, source: 'app', clientId: 'custom-client' },
            appleAuth: { ready: false, source: null },
          }
        }
        if (path === 'connections/get') return { googleAuth: null, appleAuth: null }
        if (path === 'connections/setApp') return { appId: 'app_1' }
        throw new Error(`Unexpected call ${path}`)
      },
      output: (v: unknown) => {
        out = v
      },
    })
    const setCall = calls.find((c) => c.path === 'connections/setApp')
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
          if (path === 'apps/list') return appsList
          if (path === 'connections/getApp') {
            return { appId: 'app_1', appleAuth: { ready: false, source: null }, googleAuth: { ready: false, source: null } }
          }
          if (path === 'connections/get') return { appleAuth: null, googleAuth: null }
          throw new Error(`Unexpected call ${path}`)
        },
        output: () => {},
      }),
    ).rejects.toThrow(/No Sign in with Apple key saved/)
    expect(calls.some((c) => c.path === 'connections/setApp')).toBe(false)
  })

  test('auth enable apple allows updating Services ID when app has its own Apple credentials', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    await runAuthSetupCommand({
      bin: 'disposabl',
      tail: ['enable', 'apple', '--app', 'orbit', '--services-id', 'dev.orbit.web'],
      showHelp: false,
      callApi: async (path: string, _method: string, body: unknown) => {
        calls.push({ path, body })
        if (path === 'apps/list') return appsList
        if (path === 'connections/getApp') {
          return {
            appId: 'app_1',
            appleAuth: { ready: true, source: 'app', servicesId: 'dev.orbit.web' },
            googleAuth: { ready: false, source: null },
          }
        }
        if (path === 'connections/get') return { appleAuth: null, googleAuth: null }
        if (path === 'connections/setApp') return { appId: 'app_1' }
        throw new Error(`Unexpected call ${path}`)
      },
      output: () => {},
    })
    const setCall = calls.find((c) => c.path === 'connections/setApp')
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
        if (path === 'apps/list') return appsList
        if (path === 'connections/setApp') return { appId: 'app_1' }
        if (path === 'connections/getApp') {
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
    expect(appleCalls.find((c) => c.path === 'connections/setApp')?.body).toEqual({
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
        if (path === 'apps/list') return appsList
        if (path === 'connections/setApp') return { appId: 'app_1' }
        if (path === 'connections/getApp') {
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
    expect(googleCalls.find((c) => c.path === 'connections/setApp')?.body).toEqual({
      appId: 'app_1',
      googleAuthDisabled: true,
      sync: true,
    })
  })

  test('auth connect-apns reads local .p8 key file and saves APNs without leaking private key in output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'disposabl-apns-test-'))
    const keyPath = join(dir, 'AuthKey_APNS123456.p8')
    const fakePem = '-----BEGIN PRIVATE KEY-----\nSECRET_APNS_KEY_MATERIAL\n-----END PRIVATE KEY-----'
    writeFileSync(keyPath, fakePem, 'utf8')

    try {
      const calls: Array<{ path: string; method: string; body: unknown }> = []
      let printed: unknown = null
      await runAuthSetupCommand({
        bin: 'disposabl',
        tail: ['connect-apns', '--key', keyPath, '--team', 'XP9JVYA69J', '--env', 'production'],
        showHelp: false,
        callApi: async (path: string, method: string, body: unknown) => {
          calls.push({ path, method, body })
          return {
            apns: { teamId: 'XP9JVYA69J', production: { keyId: 'APNS123456' } },
          }
        },
        output: (v: unknown) => {
          printed = v
        },
      })

      expect(calls).toEqual([
        {
          path: 'connections/save',
          method: 'POST',
          body: {
            apns: {
              teamId: 'XP9JVYA69J',
              privateKey: fakePem,
              fileName: 'AuthKey_APNS123456.p8',
              environment: 'production',
            },
          },
        },
      ])
      expect(printed).toEqual({
        apns: { teamId: 'XP9JVYA69J', production: { keyId: 'APNS123456' } },
      })
      expect(JSON.stringify(printed)).not.toContain('SECRET_APNS_KEY_MATERIAL')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('auth connect-apns rejects invalid --env without calling API', async () => {
    const calls: Array<{ path: string }> = []
    await expect(
      runAuthSetupCommand({
        bin: 'disposabl',
        tail: ['connect-apns', '--team', 'XP9JVYA69J', '--env', 'staging'],
        showHelp: false,
        callApi: async (path: string) => {
          calls.push({ path })
          return {}
        },
        output: () => {},
      }),
    ).rejects.toThrow(/Invalid APNs environment/)
    expect(calls).toHaveLength(0)
  })
})
