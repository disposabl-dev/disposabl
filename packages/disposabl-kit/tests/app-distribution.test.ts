import { describe, expect, test } from 'bun:test'
import {
  browserInstallUrl,
  devSurfaceCommand,
  isDirectMobileDownloadUrl,
  isOfficialStoreUrl,
  orderedAppPlatforms,
  resolveBinaryArtifactUrl,
  resolveStoreUrl,
  sanitizeMobileMarkdownLinks,
} from '../../../apps/app/lib/appDistribution'
import type { AppItem } from '../../../apps/app/lib/types'

const sampleApp: Pick<AppItem, 'slug' | 'deployments'> = {
  slug: 'pocket-chef',
  deployments: [
    {
      _id: 'd1',
      platform: 'ios',
      environment: 'production',
      status: 'success',
      type: 'native',
      commitSha: 'abc1234',
      url: 'https://testflight.apple.com/join/abc123',
      updatedAt: 1000,
      artifacts: [
        { fileId: 'f1', name: 'PocketChef.ipa', url: 'https://cdn.example.com/PocketChef.ipa' },
      ],
    },
    {
      _id: 'd2',
      platform: 'android',
      environment: 'production',
      status: 'success',
      type: 'native',
      commitSha: 'abc1234',
      url: 'https://cdn.example.com/PocketChef.apk',
      updatedAt: 1000,
    },
  ],
}

describe('appDistribution helpers', () => {
  test('orderedAppPlatforms merges declared platforms and deployments in canonical order', () => {
    expect(
      orderedAppPlatforms(['mcp', 'android', 'web'], [{ platform: 'ios' }, { platform: 'web' }]),
    ).toEqual(['web', 'ios', 'android', 'mcp'])
  })

  test('resolveStoreUrl and resolveBinaryArtifactUrl separate store links from direct IPA/APK files', () => {
    expect(isOfficialStoreUrl('ios', 'https://testflight.apple.com/join/abc123')).toBe(true)
    expect(isOfficialStoreUrl('ios', 'https://apps.apple.com/app/disposabl/id6805446871')).toBe(true)
    expect(isOfficialStoreUrl('ios', 'https://appdrop.app/d/abc')).toBe(false)
    expect(isOfficialStoreUrl('ios', 'https://www.disposabl.dev/download?file=123')).toBe(false)
    expect(isOfficialStoreUrl('android', 'https://play.google.com/store/apps/details?id=x')).toBe(
      true,
    )
    expect(isOfficialStoreUrl('android', 'https://cdn.example.com/app.apk')).toBe(false)
    expect(resolveStoreUrl(sampleApp, 'ios')).toBe('https://testflight.apple.com/join/abc123')
    expect(resolveStoreUrl(sampleApp, 'android')).toBeNull()
    expect(resolveBinaryArtifactUrl(sampleApp, 'ios')).toBe(
      'https://cdn.example.com/PocketChef.ipa',
    )
    expect(resolveBinaryArtifactUrl(sampleApp, 'android')).toBe(
      'https://cdn.example.com/PocketChef.apk',
    )
  })

  test('isDirectMobileDownloadUrl and sanitizeMobileMarkdownLinks block direct IPA/APK/AppDrop downloads while allowing official stores', () => {
    expect(isDirectMobileDownloadUrl('https://www.disposabl.dev/download?file=j57abc')).toBe(true)
    expect(isDirectMobileDownloadUrl('https://cdn.example.com/PocketChef.ipa')).toBe(true)
    expect(isDirectMobileDownloadUrl('https://cdn.example.com/PocketChef.apk')).toBe(true)
    expect(isDirectMobileDownloadUrl('https://appdrop.app/d/gfreugzvhb')).toBe(true)
    expect(
      isDirectMobileDownloadUrl('https://www.disposabl.dev/?tab=apps&app=x30&install=ios'),
    ).toBe(true)
    expect(isDirectMobileDownloadUrl('https://testflight.apple.com/join/abc123')).toBe(false)
    expect(
      isDirectMobileDownloadUrl('https://play.google.com/store/apps/details?id=com.yastai.disposabl'),
    ).toBe(false)
    expect(isDirectMobileDownloadUrl('https://pocket-chef.disposabl.dev')).toBe(false)

    const input = [
      'Try [Web Preview](https://pocket-chef.disposabl.dev),',
      '[TestFlight](https://testflight.apple.com/join/abc123),',
      '[Google Play](https://play.google.com/store/apps/details?id=com.yastai.disposabl),',
      '[Download IPA](https://www.disposabl.dev/download?file=abc),',
      '[Install via AppDrop](https://appdrop.app/d/xyz),',
      'or bare https://cdn.example.com/app.apk',
    ].join(' ')
    const sanitized = sanitizeMobileMarkdownLinks(input)
    expect(sanitized).toContain('[Web Preview](https://pocket-chef.disposabl.dev)')
    expect(sanitized).toContain('[TestFlight](https://testflight.apple.com/join/abc123)')
    expect(sanitized).toContain(
      '[Google Play](https://play.google.com/store/apps/details?id=com.yastai.disposabl)',
    )
    expect(sanitized).not.toContain('disposabl.dev/download')
    expect(sanitized).not.toContain('appdrop.app')
    expect(sanitized).not.toContain('.apk')
    expect(sanitized).toContain('Download IPA')
  })

  test('browserInstallUrl builds deep link for native mobile browser handoff', () => {
    expect(browserInstallUrl('pocket-chef', 'ios')).toBe(
      'https://www.disposabl.dev/?tab=apps&app=pocket-chef&install=ios',
    )
    expect(browserInstallUrl('pocket-chef', 'android')).toBe(
      'https://www.disposabl.dev/?tab=apps&app=pocket-chef&install=android',
    )
  })

  test('devSurfaceCommand formats ready-to-copy endpoints and CLI commands', () => {
    expect(devSurfaceCommand('pocket-chef', 'mcp')).toBe('https://pocket-chef.disposabl.dev/mcp')
    expect(devSurfaceCommand('pocket-chef', 'cli')).toBe('npx disposabl-cli pocket-chef')
  })
})
