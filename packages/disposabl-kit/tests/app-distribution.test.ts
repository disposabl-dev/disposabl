import { describe, expect, test } from 'bun:test'
import {
  browserInstallUrl,
  devSurfaceCommand,
  isOfficialStoreUrl,
  orderedAppPlatforms,
  resolveBinaryArtifactUrl,
  resolveStoreUrl,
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
    expect(isOfficialStoreUrl('android', 'https://play.google.com/store/apps/details?id=x')).toBe(
      true,
    )
    expect(resolveStoreUrl(sampleApp, 'ios')).toBe('https://testflight.apple.com/join/abc123')
    expect(resolveStoreUrl(sampleApp, 'android')).toBeNull()
    expect(resolveBinaryArtifactUrl(sampleApp, 'ios')).toBe(
      'https://cdn.example.com/PocketChef.ipa',
    )
    expect(resolveBinaryArtifactUrl(sampleApp, 'android')).toBe(
      'https://cdn.example.com/PocketChef.apk',
    )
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
