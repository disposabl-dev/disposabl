import { describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectFrontendChanges,
  detectNativeChanges,
  NATIVE_BASELINE_REF_PREFIX,
  planRelease,
  type ProjectConfig,
} from '../scripts/plan-release'

const project: ProjectConfig = {
  name: 'Disposabl',
  id: 'dev.disposabl.app',
  androidId: 'com.yastai.disposabl',
  macosId: 'dev.disposabl.mac',
  version: '1.2.0',
  scheme: 'disposabl',
  features: ['authentication', 'payments'],
  platforms: ['web', 'android', 'ios', 'macos'],
  updates: { runtimeVersion: '1.0.0' },
}

describe('plan-release surface & native change detection', () => {
  test('skips native and frontend for backend-only, docs, skills, scripts, CLI, and web-only files', () => {
    const nonMobileFiles = [
      'packages/backend/convex/schema.ts',
      'packages/backend/convex/apps/index.ts',
      'packages/disposabl-kit/server/feedback.ts',
      'packages/disposabl-kit/scripts/plan-release.ts',
      'packages/disposabl-kit/tests/ui-kit.test.ts',
      'packages/cli/index.mjs',
      '.agents/skills/disposabl-workflow/SKILL.md',
      'README.md',
      'CHANGELOG.md',
      'scripts/verify-proof.ts',
      'apps/app/components/Landing.web.tsx',
      'apps/app/components/Landing.web.css',
      'apps/app/public/docs/intro.md',
      'apps/app/tests/home.one.test.ts',
      '.github/workflows/pipeline.yml',
    ]
    const sameWorkflow = 'env:\n  ONE_VERSION: "3.17.0"\njobs:\n  native:\n    runs-on: blacksmith-8vcpu-ubuntu-2404\n'
    const prevWorkflow = 'env:\n  ONE_VERSION: "3.17.0"\njobs:\n  native:\n    runs-on: blacksmith-4vcpu-ubuntu-2404\n'

    for (const platform of ['android', 'ios', 'macos'] as const) {
      expect(
        detectNativeChanges({
          platform,
          changedFiles: nonMobileFiles,
          headProject: project,
          baseWorkflowText: prevWorkflow,
          headWorkflowText: sameWorkflow,
        }),
      ).toEqual([])
      expect(
        detectFrontendChanges({
          platform,
          changedFiles: nonMobileFiles,
          headProject: project,
        }),
      ).toEqual([])
    }
  })

  test('scopes PlayBilling.kt to Android only and macOS Swift package to macOS only', () => {
    const files = [
      'apps/app/native/PlayBilling.kt',
      'apps/app/native/PlayBilling.d.kt.ts',
      'apps/app/native/NearbyInstaller/NearbyInstaller.swift',
    ]
    const readFile = (p: string) =>
      p === 'apps/app/native/NearbyInstaller/Package.swift'
        ? 'let package = Package(name: "NearbyInstaller", platforms: [.macOS(.v26)])'
        : null

    expect(detectNativeChanges({ platform: 'android', changedFiles: files, headProject: project, readFile })).toEqual([
      'apps/app/native/PlayBilling.kt',
      'apps/app/native/PlayBilling.d.kt.ts',
    ])
    expect(detectNativeChanges({ platform: 'ios', changedFiles: files, headProject: project, readFile })).toEqual([])
    expect(detectNativeChanges({ platform: 'macos', changedFiles: files, headProject: project, readFile })).toEqual([
      'apps/app/native/NearbyInstaller/NearbyInstaller.swift',
    ])
  })

  test('scopes platform-specific UI files (.ios.tsx / .android.tsx / .macos.tsx) cleanly', () => {
    expect(
      detectFrontendChanges({
        platform: 'ios',
        changedFiles: ['apps/app/components/Tabs.ios.tsx'],
        headProject: project,
      }),
    ).toEqual(['apps/app/components/Tabs.ios.tsx'])
    expect(
      detectFrontendChanges({
        platform: 'android',
        changedFiles: ['apps/app/components/Tabs.ios.tsx'],
        headProject: project,
      }),
    ).toEqual([])
    expect(
      detectFrontendChanges({
        platform: 'macos',
        changedFiles: ['apps/app/components/Tabs.ios.tsx'],
        headProject: project,
      }),
    ).toEqual([])
    expect(
      detectFrontendChanges({
        platform: 'macos',
        changedFiles: ['apps/app/routes/_desktop.ts'],
        headProject: project,
      }),
    ).toEqual(['apps/app/routes/_desktop.ts'])
    expect(
      detectFrontendChanges({
        platform: 'ios',
        changedFiles: ['apps/app/routes/_desktop.ts'],
        headProject: project,
      }),
    ).toEqual([])
  })

  test('triggers native rebuild when ONE_VERSION changes in pipeline.yml', () => {
    const oldWf = 'env:\n  ONE_VERSION: "3.16.0"\n'
    const newWf = 'env:\n  ONE_VERSION: "3.17.0"\n'
    expect(
      detectNativeChanges({
        platform: 'android',
        changedFiles: ['.github/workflows/pipeline.yml'],
        headProject: project,
        baseWorkflowText: oldWf,
        headWorkflowText: newWf,
      }),
    ).toEqual(['.github/workflows/pipeline.yml (ONE_VERSION)'])
  })

  test('does not trigger native rebuild when package.json changes without a pinned one dependency', () => {
    const oldPkg = JSON.stringify({ devDependencies: { convex: '^1.51.1', turbo: '2.11.14' } })
    const newPkg = JSON.stringify({ devDependencies: { convex: '^1.51.2', turbo: '2.11.14' } })
    expect(
      detectNativeChanges({
        platform: 'ios',
        changedFiles: ['package.json'],
        headProject: project,
        basePackageText: oldPkg,
        headPackageText: newPkg,
      }),
    ).toEqual([])
  })

  test('triggers native rebuild when app-icon.svg or disposabl.json icon fields change', () => {
    const baseManifest = JSON.stringify(project)
    const headProject: ProjectConfig = {
      ...project,
      icon: './public/app-icon.svg',
      iconBackgroundColor: '#101A32',
    }
    for (const platform of ['android', 'ios', 'macos'] as const) {
      expect(
        detectNativeChanges({
          platform,
          changedFiles: ['apps/app/public/app-icon.svg', 'disposabl.json'],
          baseManifestText: baseManifest,
          headProject,
        }),
      ).toEqual([
        'apps/app/public/app-icon.svg',
        'disposabl.json (icon)',
        'disposabl.json (iconBackgroundColor)',
      ])
    }
  })

  test('end-to-end planRelease skips all native & OTA on backend-only commit, runs parallel OTA on native commit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-release-test-'))
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' })
      if (r.exitCode !== 0) throw new Error(r.stderr.toString())
      return r.stdout.toString().trim()
    }
    try {
      git('init', '-b', 'main')
      git('config', 'user.email', 'test@disposabl.dev')
      git('config', 'user.name', 'Test')
      mkdirSync(join(dir, 'packages/backend/convex'), { recursive: true })
      mkdirSync(join(dir, 'apps/app/components'), { recursive: true })
      mkdirSync(join(dir, 'apps/app/native'), { recursive: true })
      writeFileSync(join(dir, 'disposabl.json'), JSON.stringify(project, null, 2))
      writeFileSync(join(dir, 'packages/backend/convex/foo.ts'), 'export const a = 1\n')
      writeFileSync(join(dir, 'apps/app/components/Home.tsx'), 'export const Home = () => null\n')
      writeFileSync(join(dir, 'apps/app/native/PlayBilling.kt'), 'object PlayBilling {}\n')
      git('add', '-A')
      git('commit', '-m', 'init')
      const baseSha = git('rev-parse', 'HEAD')

      // Stamp per-platform native baselines
      for (const p of ['android', 'ios', 'macos'] as const) {
        git('update-ref', `${NATIVE_BASELINE_REF_PREFIX}${p}`, baseSha)
      }

      // Generate real Ed25519 key pair for OTA manifest probe
      const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
      const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))
      const publicKey = Buffer.from(pubRaw).toString('base64')

      const makeSignedFetch = (commit: string): typeof fetch =>
        (async (input: string | URL | Request) => {
          const url = String(input)
          if (url.endsWith('/updates/macos/release-meta.json')) {
            return new Response(JSON.stringify({ gitCommit: commit }), { status: 200 })
          }
          const m = /\/ota\/(ios|android)\/([^/]+)\/manifest\.json$/.exec(url)
          if (m) {
            const [, plat, rt] = m
            const body = JSON.stringify({
              runtimeVersion: rt,
              format: `one-${plat}-source-v1`,
              ...(plat === 'android' ? { applicationId: project.androidId } : { bundleIdentifier: project.id }),
              metadata: { gitCommit: commit },
            })
            return new Response(body, { status: 200 })
          }
          const s = /\/ota\/(ios|android)\/([^/]+)\/assets\/[^/]+\.sig$/.exec(url)
          if (s) {
            const [, plat, rt] = s
            const body = JSON.stringify({
              runtimeVersion: rt,
              format: `one-${plat}-source-v1`,
              ...(plat === 'android' ? { applicationId: project.androidId } : { bundleIdentifier: project.id }),
              metadata: { gitCommit: commit },
            })
            const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', kp.privateKey, Buffer.from(body)))
            return new Response(sig, { status: 200 })
          }
          return new Response('not found', { status: 404 })
        }) as typeof fetch

      // 1. Backend-only commit → ALL platforms skip (zero native builds, zero OTAs)
      writeFileSync(join(dir, 'packages/backend/convex/foo.ts'), 'export const a = 2\n')
      git('add', '-A')
      git('commit', '-m', 'backend change')
      const backendPlan = await planRelease({
        cwd: dir,
        project,
        siteUrl: 'https://example.convex.site',
        publicKey,
        signAndroid: true,
        fetchImpl: makeSignedFetch(baseSha),
      })
      expect(backendPlan.nativeRequired).toEqual([])
      expect(backendPlan.otaPlatforms).toEqual([])
      expect(backendPlan.skipped).toEqual(['android', 'ios', 'macos'])

      // 2. Shared frontend commit → iOS & Android OTA-only, macOS native-only
      writeFileSync(join(dir, 'apps/app/components/Home.tsx'), 'export const Home = () => "v2"\n')
      git('add', '-A')
      git('commit', '-m', 'shared ui change')
      const uiPlan = await planRelease({
        cwd: dir,
        project,
        siteUrl: 'https://example.convex.site',
        publicKey,
        signAndroid: true,
        fetchImpl: makeSignedFetch(baseSha),
      })
      expect(uiPlan.otaPlatforms).toEqual(['android', 'ios'])
      expect(uiPlan.nativeRequired).toEqual(['macos'])
      expect(uiPlan.nativeFallback).toEqual(['android', 'ios'])
      expect(uiPlan.otaPostNative).toEqual([])

      // 3. Android native change + OTA runs in parallel (never waits behind Android)
      const uiSha = git('rev-parse', 'HEAD')
      git('update-ref', `${NATIVE_BASELINE_REF_PREFIX}macos`, uiSha)
      writeFileSync(join(dir, 'apps/app/native/PlayBilling.kt'), 'object PlayBilling { val v = 2 }\n')
      git('add', '-A')
      git('commit', '-m', 'android billing change')
      const androidNativePlan = await planRelease({
        cwd: dir,
        project,
        siteUrl: 'https://example.convex.site',
        publicKey,
        signAndroid: true,
        fetchImpl: makeSignedFetch(uiSha),
      })
      expect(androidNativePlan.nativeRequired).toEqual(['android'])
      expect(androidNativePlan.otaPlatforms).toEqual(['android'])
      expect(androidNativePlan.skipped).toEqual(['ios', 'macos'])
      expect(androidNativePlan.otaPostNative).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
