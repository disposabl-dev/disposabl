import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runNotificationsCommand } from '../packages/cli/notifications.mjs'

describe('CLI notifications command', () => {
  const appsList = [
    { app: { appId: 'app_1', slug: 'orbit', name: 'Orbit', packageName: 'com.acme.orbit' } },
  ]
  const tempDirs: string[] = []

  afterEach(() => {
    process.exitCode = 0
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  test('enable reads explicit --manifest disposabl.json, prints both errors + OAuth link, and sets non-zero exitCode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'disposabl-notif-'))
    tempDirs.push(dir)
    const manifestPath = join(dir, 'disposabl.json')
    writeFileSync(
      manifestPath,
      JSON.stringify({ name: 'Orbit', scheme: 'orbit', platforms: ['web', 'android', 'ios'] }),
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
                cliCommand: 'disposabl auth connect-apns --team <TEAM_ID> --key <AuthKey_*.p8>',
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
    })
    const errText = errLines.join('\n')
    expect(errText).toContain('https://accounts.google.com/o/oauth2/v2/auth?state=abc')
    expect(errText).toContain('disposabl auth connect-apns')
    expect((out as { status?: string })?.status).toBe('disabled')
  })

  test('enable succeeds with exitCode 0 for web-only app', async () => {
    let out: unknown = null
    await runNotificationsCommand({
      bin: 'disposabl',
      tail: ['enable', '--app', 'orbit'],
      showHelp: false,
      cwd: tmpdir(),
      output: (val: unknown) => {
        out = val
      },
      callApi: async (path: string) => {
        if (path === 'apps/list') return appsList
        if (path === 'notifications/enable') {
          return {
            appId: 'app_1',
            status: 'enabled',
            enabled: true,
            platforms: ['web'],
            errors: [],
          }
        }
        throw new Error(`Unexpected call ${path}`)
      },
    })

    expect(process.exitCode ?? 0).toBe(0)
    expect((out as { status?: string })?.status).toBe('enabled')
  })

  test('connect-google calls connections/startFlow with googleCloud provider', async () => {
    let out: unknown = null
    await runNotificationsCommand({
      bin: 'disposabl',
      tail: ['connect-google'],
      showHelp: false,
      output: (val: unknown) => {
        out = val
      },
      callApi: async (path: string, _method: string, body: unknown) => {
        expect(path).toBe('connections/startFlow')
        expect(body).toEqual({ provider: 'googleCloud' })
        return { url: 'https://accounts.google.com/o/oauth2/v2/auth?state=xyz' }
      },
    })
    expect((out as { url?: string })?.url).toContain('accounts.google.com')
  })
})
