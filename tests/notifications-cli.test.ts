import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAuthSetupCommand } from '../packages/cli/auth-setup.mjs'
import { runNotificationsCommand } from '../packages/cli/notifications.mjs'

describe('CLI notifications & APNs commands', () => {
  const appsList = [
    { app: { appId: 'app_1', slug: 'orbit', name: 'Orbit', packageName: 'com.acme.orbit' } },
    { app: { appId: 'app_2', slug: 'orbit-2', name: 'Orbit', packageName: 'com.acme.orbit2' } },
  ]
  const tempDirs: string[] = []

  afterEach(() => {
    process.exitCode = 0
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  test('enable reads explicit --manifest, prints both errors + OAuth link, and sets non-zero exitCode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'disposabl-notif-'))
    tempDirs.push(dir)
    const manifestPath = join(dir, 'disposabl.json')
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'Orbit',
        scheme: 'orbit',
        id: 'com.acme.orbit.ios',
        androidId: 'com.acme.orbit.and',
        platforms: ['web', 'android', 'ios'],
      }),
    )

    const calls: Array<{ path: string; body: unknown }> = []
    const errLines: string[] = []
    let out: unknown = null

    await runNotificationsCommand({
      bin: 'disposabl',
      tail: ['enable', '--app', 'orbit', '--manifest', manifestPath],
      showHelp: false,
      cwd: dir,
      logError: (msg: string) => errLines.push(msg),
      output: (val: unknown) => {
        out = val
      },
      callApi: async (path: string, _method: string, body: unknown) => {
        calls.push({ path, body })
        if (path === 'apps/list') return appsList
        if (path === 'notifications/enable') {
          return {
            appId: 'app_1',
            status: 'disabled',
            enabled: false,
            platforms: ['web', 'android', 'ios'],
            errors: [
              {
                code: 'google_cloud_not_connected',
                platform: 'android',
                title: 'Google Cloud OAuth required for Android',
                message: 'Connect Google Cloud.',
                action: 'connect_google_cloud',
                connectUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
                cliCommand: 'disposabl notifications connect-google',
              },
              {
                code: 'apns_not_connected',
                platform: 'ios',
                title: 'Apple Push Notifications (APNs) credentials required for iOS',
                message: 'Save APNs securely.',
                action: 'configure_apns',
                cliCommand: 'disposabl notifications connect-apns --team <TEAM_ID> --key <AuthKey_*.p8>',
              },
            ],
          }
        }
        throw new Error(`Unexpected call ${path}`)
      },
    })

    expect(process.exitCode).toBe(1)
    expect(calls.find((c) => c.path === 'notifications/enable')?.body).toEqual({
      appId: 'app_1',
      manifestPlatforms: ['web', 'android', 'ios'],
      bundleId: 'com.acme.orbit.ios',
      packageName: 'com.acme.orbit.and',
    })
    const errText = errLines.join('\n')
    expect(errText).toContain('https://accounts.google.com/o/oauth2/v2/auth?state=abc')
    expect(errText).toContain('disposabl notifications connect-apns')
    expect((out as { status?: string })?.status).toBe('disabled')
  })

  test('auto-discovered local disposabl.json requires unique scheme/id match and never matches by display name alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'disposabl-notif-'))
    tempDirs.push(dir)
    writeFileSync(
      join(dir, 'disposabl.json'),
      JSON.stringify({ name: 'Orbit', scheme: 'orbit', platforms: ['web'] }),
    )

    const calls: Array<{ path: string; body: unknown }> = []
    await runNotificationsCommand({
      bin: 'disposabl',
      tail: ['enable', '--app', 'orbit-2'],
      showHelp: false,
      cwd: dir,
      output: () => {},
      callApi: async (path: string, _method: string, body: unknown) => {
        calls.push({ path, body })
        if (path === 'apps/list') return appsList
        return { appId: 'app_2', status: 'enabled', enabled: true, errors: [] }
      },
    })
    // Must NOT attach orbit's local manifest to orbit-2 even though both share display name "Orbit".
    expect(calls.find((c) => c.path === 'notifications/enable')?.body).toEqual({ appId: 'app_2' })
  })

  test('connect-google and connect-apns (via notifications & auth) call expected backend endpoints', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'disposabl-apns-'))
    tempDirs.push(dir)
    const p8Path = join(dir, 'AuthKey_AB12CD34EF.p8')
    writeFileSync(p8Path, '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n')

    const seen: Array<{ path: string; body: unknown }> = []
    await runNotificationsCommand({
      bin: 'disposabl',
      tail: ['connect-google'],
      showHelp: false,
      output: () => {},
      callApi: async (path: string, _method: string, body: unknown) => {
        seen.push({ path, body })
        return { url: 'https://accounts.google.com/o/oauth2/v2/auth?state=xyz' }
      },
    })
    await runNotificationsCommand({
      bin: 'disposabl',
      tail: ['connect-apns', '--team', 'TEAM123456', '--key', p8Path, '--env', 'production'],
      showHelp: false,
      output: () => {},
      callApi: async (path: string, _method: string, body: unknown) => {
        seen.push({ path, body })
        return { apns: { teamId: 'TEAM123456', production: { keyId: 'AB12CD34EF' } } }
      },
    })
    await runAuthSetupCommand({
      bin: 'disposabl',
      tail: ['connect-apns', '--team', 'TEAM123456', '--key', p8Path],
      showHelp: false,
      output: () => {},
      callApi: async (path: string, _method: string, body: unknown) => {
        seen.push({ path, body })
        return { apns: { teamId: 'TEAM123456' } }
      },
    })

    expect(seen[0]).toEqual({ path: 'connections/startFlow', body: { provider: 'googleCloud' } })
    expect(seen[1]).toEqual({
      path: 'connections/save',
      body: {
        apns: {
          teamId: 'TEAM123456',
          privateKey: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n',
          fileName: 'AuthKey_AB12CD34EF.p8',
          environment: 'production',
        },
      },
    })
    expect(seen[2]?.path).toBe('connections/save')
  })
})
