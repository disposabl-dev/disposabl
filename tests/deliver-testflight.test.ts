import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  buildEntitlements,
  discoverAppExtensions,
  DT_METADATA_KEYS,
  findEmbeddedFrameworks,
  parseExtensionProfilesJson,
  readBundleIdentifier,
  readPlistFile,
  resolveAppStoreProfile,
  serializeXmlPlist,
  stampAndPrepareBundles,
  stampBundleInfoPlist,
  validateExtensionBundleId,
  validateProvisioningProfile,
} from '../.github/scripts/deliver-testflight.mjs'

const HAS_PYTHON3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeProfile(overrides: Record<string, unknown> = {}, entitlementsOverrides: Record<string, unknown> = {}) {
  return {
    Name: 'Disposabl AppStore Profile',
    TeamIdentifier: ['TEAM123456'],
    ExpirationDate: '2030-01-01T00:00:00Z',
    Entitlements: {
      'application-identifier': 'TEAM123456.com.example.app',
      'com.apple.developer.team-identifier': 'TEAM123456',
      'get-task-allow': false,
      'beta-reports-active': true,
      'keychain-access-groups': ['TEAM123456.*'],
      ...entitlementsOverrides,
    },
    ...overrides,
  }
}

describe('PlugIns/*.appex discovery and framework ordering', () => {
  test('returns empty array when PlugIns/ is absent, not a directory, or has no .appex directories', () => {
    const dir = makeTempDir('tf-discover-')
    try {
      const noPlugInsApp = join(dir, 'NoPlugIns.app')
      mkdirSync(noPlugInsApp, { recursive: true })
      expect(discoverAppExtensions(noPlugInsApp)).toEqual([])

      const filePlugInsApp = join(dir, 'FilePlugIns.app')
      mkdirSync(filePlugInsApp, { recursive: true })
      writeFileSync(join(filePlugInsApp, 'PlugIns'), 'not a directory')
      expect(discoverAppExtensions(filePlugInsApp)).toEqual([])

      const emptyPlugInsApp = join(dir, 'EmptyPlugIns.app')
      mkdirSync(join(emptyPlugInsApp, 'PlugIns'), { recursive: true })
      expect(discoverAppExtensions(emptyPlugInsApp)).toEqual([])

      // Ignore regular files (even ending in .appex) and non-.appex directories
      writeFileSync(join(emptyPlugInsApp, 'PlugIns', 'Fake.appex'), 'file, not dir')
      writeFileSync(join(emptyPlugInsApp, 'PlugIns', 'README.txt'), 'notes')
      mkdirSync(join(emptyPlugInsApp, 'PlugIns', 'Helper.bundle'))
      expect(discoverAppExtensions(emptyPlugInsApp)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('discovers multiple .appex directories in deterministic sorted order', () => {
    const dir = makeTempDir('tf-discover-multi-')
    try {
      const appDir = join(dir, 'MyApp.app')
      const plugInsDir = join(appDir, 'PlugIns')
      mkdirSync(join(plugInsDir, 'Widget.appex'), { recursive: true })
      mkdirSync(join(plugInsDir, 'ActionExtension.appex'), { recursive: true })
      mkdirSync(join(plugInsDir, 'NotificationService.appex'), { recursive: true })
      mkdirSync(join(plugInsDir, 'Other.bundle'), { recursive: true })
      writeFileSync(join(plugInsDir, 'NotADir.appex'), 'plain file')

      expect(discoverAppExtensions(appDir)).toEqual([
        join(plugInsDir, 'ActionExtension.appex'),
        join(plugInsDir, 'NotificationService.appex'),
        join(plugInsDir, 'Widget.appex'),
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('finds embedded Frameworks/*.dylib and *.framework depth-first', () => {
    const dir = makeTempDir('tf-frameworks-')
    try {
      const bundleDir = join(dir, 'Widget.appex')
      mkdirSync(join(bundleDir, 'Frameworks', 'Outer.framework', 'Frameworks', 'Inner.framework'), {
        recursive: true,
      })
      writeFileSync(join(bundleDir, 'Frameworks', 'Outer.framework', 'libhelper.dylib'), 'bin')
      writeFileSync(join(bundleDir, 'Frameworks', 'libroot.dylib'), 'bin')

      const items = findEmbeddedFrameworks(bundleDir)
      const innerIdx = items.indexOf(join(bundleDir, 'Frameworks', 'Outer.framework', 'Frameworks', 'Inner.framework'))
      const nestedDylibIdx = items.indexOf(join(bundleDir, 'Frameworks', 'Outer.framework', 'libhelper.dylib'))
      const outerIdx = items.indexOf(join(bundleDir, 'Frameworks', 'Outer.framework'))
      const rootDylibIdx = items.indexOf(join(bundleDir, 'Frameworks', 'libroot.dylib'))

      expect(innerIdx).toBeGreaterThanOrEqual(0)
      expect(nestedDylibIdx).toBeGreaterThanOrEqual(0)
      expect(outerIdx).toBeGreaterThan(innerIdx)
      expect(outerIdx).toBeGreaterThan(nestedDylibIdx)
      expect(rootDylibIdx).toBeGreaterThanOrEqual(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Extension CFBundleIdentifier prefix validation', () => {
  test('accepts valid extension bundle IDs starting with <appBundleId>.', () => {
    expect(validateExtensionBundleId('com.example.app.widget', 'com.example.app', 'Widget.appex')).toBe(
      'com.example.app.widget',
    )
    expect(validateExtensionBundleId('com.example.app.sub.nse', 'com.example.app')).toBe('com.example.app.sub.nse')
  })

  test('rejects mismatched, missing, or malformed extension bundle IDs', () => {
    const invalidIds = [
      '',
      '   ',
      null,
      undefined,
      'com.other.widget',
      'com.example.app',
      'com.example.app.',
      'com.example.app2.widget',
      'com.example.app..widget',
      'com.example.app.widget.',
      ' com.example.app.widget',
      'com.example.app.my widget',
    ]
    for (const candidate of invalidIds) {
      expect(() => validateExtensionBundleId(candidate as string, 'com.example.app', 'Widget.appex')).toThrow()
    }
  })
})

describe('IOS_EXTENSION_PROFILES_JSON parsing', () => {
  test('returns empty object when unset or blank', () => {
    expect(parseExtensionProfilesJson(undefined)).toEqual({})
    expect(parseExtensionProfilesJson(null)).toEqual({})
    expect(parseExtensionProfilesJson('')).toEqual({})
    expect(parseExtensionProfilesJson('   ')).toEqual({})
    expect(parseExtensionProfilesJson('{}')).toEqual({})
  })

  test('parses valid extension profile mappings including multiline base64', () => {
    const widgetB64 = Buffer.from('widget-profile-bytes').toString('base64')
    const nseB64 = `${Buffer.from('nse-profile-bytes-long-content').toString('base64').slice(0, 12)}\n${Buffer.from('nse-profile-bytes-long-content').toString('base64').slice(12)}`
    const parsed = parseExtensionProfilesJson(
      JSON.stringify({
        'com.example.app.widget': widgetB64,
        'com.example.app.nse': nseB64,
      }),
    )
    expect(parsed).toEqual({
      'com.example.app.widget': widgetB64,
      'com.example.app.nse': nseB64,
    })
    expect(Buffer.from(parsed['com.example.app.nse'], 'base64').toString('utf8')).toBe('nse-profile-bytes-long-content')
  })

  test('rejects malformed JSON, non-objects, non-string values, bad base64, and reserved keys', () => {
    expect(() => parseExtensionProfilesJson('{bad json')).toThrow(/Invalid IOS_EXTENSION_PROFILES_JSON/)
    expect(() => parseExtensionProfilesJson('[]')).toThrow(/JSON object/)
    expect(() => parseExtensionProfilesJson('"hello"')).toThrow(/JSON object/)
    expect(() => parseExtensionProfilesJson('123')).toThrow(/JSON object/)
    expect(() => parseExtensionProfilesJson('null')).toThrow(/JSON object/)
    expect(() => parseExtensionProfilesJson(JSON.stringify({ 'com.example.app.widget': '' }))).toThrow(
      /non-empty base64 string/,
    )
    expect(() => parseExtensionProfilesJson(JSON.stringify({ 'com.example.app.widget': 42 }))).toThrow(
      /non-empty base64 string/,
    )
    expect(() => parseExtensionProfilesJson(JSON.stringify({ 'com.example.app.widget': 'not!base64' }))).toThrow(
      /not valid base64/,
    )
    expect(() => parseExtensionProfilesJson('{"__proto__":"AAAA"}')).toThrow(/Invalid extension bundle ID key/)
  })
})

describe('Provisioning profile validation and entitlement intersection', () => {
  const fixedNow = new Date('2026-06-01T00:00:00Z')

  test('builds intersected extension entitlements cleanly', () => {
    const extProfile = makeProfile(
      {},
      {
        'application-identifier': 'TEAM123456.com.example.app.widget',
        'com.apple.security.application-groups': ['group.com.example.app', 'group.com.example.unused'],
        'com.apple.developer.associated-domains': '*',
        'aps-environment': 'production',
      },
    )
    const orig = {
      'application-identifier': 'OLDTEAM999.com.example.app.widget',
      'com.apple.developer.team-identifier': 'OLDTEAM999',
      'get-task-allow': true,
      'keychain-access-groups': ['TEAM123456.com.example.shared', 'OLDTEAM999.stale'],
      'com.apple.security.application-groups': ['group.com.example.app', 'group.com.disallowed.other'],
      'com.apple.developer.associated-domains': ['applinks:example.com'],
      'aps-environment': 'development',
      'com.apple.developer.unprovisioned-capability': true,
    }

    const ent = buildEntitlements(extProfile, orig, {
      expectedBundleId: 'com.example.app.widget',
      expectedTeamId: 'TEAM123456',
      isExtension: true,
      now: fixedNow,
    })

    expect(ent).toEqual({
      'application-identifier': 'TEAM123456.com.example.app.widget',
      'com.apple.developer.team-identifier': 'TEAM123456',
      'get-task-allow': false,
      'beta-reports-active': true,
      'keychain-access-groups': ['TEAM123456.com.example.shared'],
      'com.apple.security.application-groups': ['group.com.example.app'],
      'com.apple.developer.associated-domains': ['applinks:example.com'],
      'aps-environment': 'production',
    })
  })

  test('defaults keychain-access-groups to [appId] when stale and does not inject keys absent from profile', () => {
    const extProfileWithKeychain = makeProfile(
      {},
      {
        'application-identifier': 'TEAM123456.com.example.app.widget',
      },
    )
    const entWithFallback = buildEntitlements(
      extProfileWithKeychain,
      { 'keychain-access-groups': ['DEVTEAM000.com.example.app.widget'] },
      { expectedBundleId: 'com.example.app.widget', expectedTeamId: 'TEAM123456', isExtension: true, now: fixedNow },
    )
    expect(entWithFallback['keychain-access-groups']).toEqual(['TEAM123456.com.example.app.widget'])

    // Extension profile without beta-reports-active or keychain-access-groups must NOT have those keys injected
    const minimalExtProfile = {
      TeamIdentifier: ['TEAM123456'],
      ExpirationDate: '2030-01-01T00:00:00Z',
      Entitlements: {
        'application-identifier': 'TEAM123456.com.example.app.nse',
        'com.apple.developer.team-identifier': 'TEAM123456',
        'get-task-allow': false,
      },
    }
    const entMinimal = buildEntitlements(
      minimalExtProfile,
      { 'beta-reports-active': true, 'keychain-access-groups': ['TEAM123456.com.example.app.nse'] },
      { expectedBundleId: 'com.example.app.nse', expectedTeamId: 'TEAM123456', isExtension: true, now: fixedNow },
    )
    expect(entMinimal).toEqual({
      'application-identifier': 'TEAM123456.com.example.app.nse',
      'com.apple.developer.team-identifier': 'TEAM123456',
      'get-task-allow': false,
    })
    expect('beta-reports-active' in entMinimal).toBe(false)
    expect('keychain-access-groups' in entMinimal).toBe(false)
  })

  test('rejects team mismatch, expired profile, wrong bundle ID, and non-App-Store profiles', () => {
    const validExt = makeProfile({}, { 'application-identifier': 'TEAM123456.com.example.app.widget' })

    // Team mismatch
    expect(() =>
      validateProvisioningProfile(validExt, {
        expectedBundleId: 'com.example.app.widget',
        expectedTeamId: 'OTHERTEAM9',
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/does not match main app team/)

    // Wrong bundle ID
    expect(() =>
      validateProvisioningProfile(validExt, {
        expectedBundleId: 'com.example.app.share',
        expectedTeamId: 'TEAM123456',
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/App Store profile is for/)

    // Expired profile
    const expiredExt = makeProfile(
      { ExpirationDate: '2026-01-01T00:00:00Z' },
      { 'application-identifier': 'TEAM123456.com.example.app.widget' },
    )
    expect(() =>
      validateProvisioningProfile(expiredExt, {
        expectedBundleId: 'com.example.app.widget',
        expectedTeamId: 'TEAM123456',
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/has expired/)

    // Ad-hoc / Development profile with ProvisionedDevices
    const devExt = makeProfile(
      { ProvisionedDevices: ['00008120-0011223344556677'] },
      { 'application-identifier': 'TEAM123456.com.example.app.widget' },
    )
    expect(() =>
      validateProvisioningProfile(devExt, {
        expectedBundleId: 'com.example.app.widget',
        expectedTeamId: 'TEAM123456',
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/ProvisionedDevices/)

    // Enterprise profile with ProvisionsAllDevices
    const enterpriseExt = makeProfile(
      { ProvisionsAllDevices: true },
      { 'application-identifier': 'TEAM123456.com.example.app.widget' },
    )
    expect(() =>
      validateProvisioningProfile(enterpriseExt, {
        expectedBundleId: 'com.example.app.widget',
        expectedTeamId: 'TEAM123456',
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/ProvisionsAllDevices/)

    // Development get-task-allow=true
    const debugExt = makeProfile(
      {},
      { 'application-identifier': 'TEAM123456.com.example.app.widget', 'get-task-allow': true },
    )
    expect(() =>
      validateProvisioningProfile(debugExt, {
        expectedBundleId: 'com.example.app.widget',
        expectedTeamId: 'TEAM123456',
        isExtension: true,
        now: fixedNow,
      }),
    ).toThrow(/get-task-allow=true/)

    // Main app still requires beta-reports-active=true
    const mainMissingBeta = makeProfile({}, { 'beta-reports-active': false })
    expect(() =>
      validateProvisioningProfile(mainMissingBeta, {
        expectedBundleId: 'com.example.app',
        isExtension: false,
        now: fixedNow,
      }),
    ).toThrow(/beta-reports-active=true/)
  })
})

describe('resolveAppStoreProfile explicit override, ASC auto-resolution, and caching', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const creds = {
    issuerId: 'issuer-test',
    keyId: 'KEYID12345',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }

  test('uses explicitBase64 without hitting ASC and ignores main app env var', async () => {
    const prevEnv = process.env.IOS_APP_STORE_PROFILE_BASE64
    process.env.IOS_APP_STORE_PROFILE_BASE64 = Buffer.from('wrong-main-app-profile').toString('base64')
    let fetchCalls = 0
    const cache = new Map<string, Buffer>()
    try {
      const explicitBytes = Buffer.from('explicit-widget-profile')
      const resolved = await resolveAppStoreProfile(creds, 'com.example.app.widget', 'a'.repeat(40), {
        explicitBase64: explicitBytes.toString('base64'),
        cache,
        fetchImpl: async () => {
          fetchCalls++
          return new Response('{}', { status: 500 })
        },
      })
      expect(resolved.equals(explicitBytes)).toBe(true)
      expect(fetchCalls).toBe(0)
      expect(cache.get('com.example.app.widget')?.equals(explicitBytes)).toBe(true)
    } finally {
      if (prevEnv === undefined) delete process.env.IOS_APP_STORE_PROFILE_BASE64
      else process.env.IOS_APP_STORE_PROFILE_BASE64 = prevEnv
    }
  })

  test('resolves active extension profile from ASC and caches across retries', async () => {
    const certDer = Buffer.from('fake-dist-cert-der')
    const certSha1 = createHash('sha1').update(certDer).digest('hex')
    const profileBytes = Buffer.from('asc-widget-profile-content')
    let fetchCalls = 0

    const fetchImpl = (async (input: string | URL) => {
      fetchCalls++
      const url = new URL(String(input))
      if (url.pathname === '/v1/bundleIds') {
        return Response.json({
          data: [
            { id: 'bid_main', attributes: { identifier: 'com.example.app' } },
            { id: 'bid_widget', attributes: { identifier: 'com.example.app.widget' } },
          ],
        })
      }
      if (url.pathname === '/v1/bundleIds/bid_widget/profiles') {
        return Response.json({
          data: [
            {
              id: 'prof_widget_1',
              attributes: {
                profileType: 'IOS_APP_STORE',
                profileState: 'ACTIVE',
                expirationDate: '2030-01-01T00:00:00Z',
                profileContent: profileBytes.toString('base64'),
              },
            },
          ],
        })
      }
      if (url.pathname === '/v1/certificates') {
        return Response.json({
          data: [{ id: 'cert_dist', attributes: { certificateContent: certDer.toString('base64') } }],
        })
      }
      if (url.pathname === '/v1/profiles/prof_widget_1/certificates') {
        return Response.json({ data: [{ id: 'cert_dist' }] })
      }
      return Response.json({ errors: [{ detail: `Unexpected ${url.pathname}` }] }, { status: 404 })
    }) as typeof fetch

    const cache = new Map<string, Buffer>()
    const first = await resolveAppStoreProfile(creds, 'com.example.app.widget', certSha1, {
      explicitBase64: undefined,
      fetchImpl,
      cache,
    })
    expect(first.equals(profileBytes)).toBe(true)
    const callsAfterFirst = fetchCalls
    expect(callsAfterFirst).toBe(4)

    // Subsequent retry call must use cached profile with zero ASC requests
    const second = await resolveAppStoreProfile(creds, 'com.example.app.widget', certSha1, {
      explicitBase64: undefined,
      fetchImpl,
      cache,
    })
    expect(second.equals(profileBytes)).toBe(true)
    expect(fetchCalls).toBe(callsAfterFirst)
  })

  test('auto-creates IOS_APP_STORE profile when none matches in ASC', async () => {
    const certDer = Buffer.from('fake-dist-cert-der-2')
    const certSha1 = createHash('sha1').update(certDer).digest('hex')
    const createdProfileBytes = Buffer.from('newly-created-nse-profile')
    let createdBody: unknown = null

    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/v1/bundleIds') {
        return Response.json({
          data: [{ id: 'bid_nse', attributes: { identifier: 'com.example.app.nse' } }],
        })
      }
      if (url.pathname === '/v1/bundleIds/bid_nse/profiles') {
        return Response.json({ data: [] })
      }
      if (url.pathname === '/v1/certificates') {
        return Response.json({
          data: [{ id: 'cert_dist_2', attributes: { certificateContent: certDer.toString('base64') } }],
        })
      }
      if (url.pathname === '/v1/profiles' && init?.method === 'POST') {
        createdBody = JSON.parse(String(init.body))
        return Response.json({
          data: {
            id: 'prof_new',
            attributes: { profileContent: createdProfileBytes.toString('base64') },
          },
        })
      }
      return Response.json({}, { status: 404 })
    }) as typeof fetch

    const resolved = await resolveAppStoreProfile(creds, 'com.example.app.nse', certSha1, {
      fetchImpl,
      cache: new Map(),
    })
    expect(resolved.equals(createdProfileBytes)).toBe(true)
    expect(createdBody).toMatchObject({
      data: {
        type: 'profiles',
        attributes: { profileType: 'IOS_APP_STORE' },
        relationships: {
          bundleId: { data: { type: 'bundleIds', id: 'bid_nse' } },
          certificates: { data: [{ type: 'certificates', id: 'cert_dist_2' }] },
        },
      },
    })
  })
})

describe.if(HAS_PYTHON3)('Info.plist stamping and entitlements generation (python3 fixture)', () => {
  test('stamps matching version, build, DT* metadata, and generates intersected entitlements for .app + PlugIns/*.appex', () => {
    const dir = makeTempDir('tf-stamp-')
    try {
      const appDir = join(dir, 'Sample.app')
      const widgetDir = join(appDir, 'PlugIns', 'Widget.appex')
      const nseDir = join(appDir, 'PlugIns', 'NotificationService.appex')
      mkdirSync(widgetDir, { recursive: true })
      mkdirSync(nseDir, { recursive: true })

      writeFileSync(
        join(appDir, 'Info.plist'),
        serializeXmlPlist({
          CFBundleIdentifier: 'com.example.app',
          CFBundleName: 'Sample',
          CFBundleShortVersionString: '1.0.0',
          CFBundleVersion: '1',
        }),
      )
      writeFileSync(
        join(widgetDir, 'Info.plist'),
        serializeXmlPlist({
          CFBundleIdentifier: 'com.example.app.widget',
          CFBundleDisplayName: 'Sample Widget',
          CFBundleShortVersionString: '1.0.0',
          CFBundleVersion: '1',
          NSExtension: {
            NSExtensionPointIdentifier: 'com.apple.widgetkit-extension',
          },
        }),
      )
      writeFileSync(
        join(nseDir, 'Info.plist'),
        serializeXmlPlist({
          CFBundleIdentifier: 'com.example.app.nse',
          CFBundleShortVersionString: '0.9.0',
          CFBundleVersion: '9',
          NSExtension: {
            NSExtensionPointIdentifier: 'com.apple.usernotifications.service',
          },
        }),
      )

      expect(discoverAppExtensions(appDir)).toEqual([nseDir, widgetDir])
      expect(readBundleIdentifier(appDir)).toBe('com.example.app')
      expect(readBundleIdentifier(widgetDir)).toBe('com.example.app.widget')

      const dtMetadata: Record<string, string> = {
        DTPlatformName: 'iphoneos',
        DTPlatformVersion: '18.2',
        DTPlatformBuild: '22C146',
        DTSDKName: 'iphoneos18.2',
        DTSDKBuild: '22C146',
        DTXcode: '1620',
        DTXcodeBuild: '16C5032a',
        DTCompiler: 'com.apple.compilers.llvm.clang.1_0',
        BuildMachineOSBuild: '24C101',
      }

      const mainProfile = makeProfile(
        {},
        {
          'application-identifier': 'TEAM123456.com.example.app',
          'com.apple.security.application-groups': ['group.com.example.app'],
        },
      )
      const widgetProfile = makeProfile(
        {},
        {
          'application-identifier': 'TEAM123456.com.example.app.widget',
          'com.apple.security.application-groups': ['group.com.example.app'],
        },
      )
      const nseProfile = {
        TeamIdentifier: ['TEAM123456'],
        ExpirationDate: '2030-01-01T00:00:00Z',
        Entitlements: {
          'application-identifier': 'TEAM123456.com.example.app.nse',
          'com.apple.developer.team-identifier': 'TEAM123456',
          'get-task-allow': false,
        },
      }

      const mainEntPath = join(dir, 'main.entitlements.plist')
      const widgetEntPath = join(dir, 'widget.entitlements.plist')
      const nseEntPath = join(dir, 'nse.entitlements.plist')

      stampAndPrepareBundles({
        appDir,
        bundleId: 'com.example.app',
        version: '2.4.1',
        buildNumber: '30042',
        dtMetadata,
        mainProfile,
        mainOriginalEntitlements: {
          'get-task-allow': true,
          'com.apple.security.application-groups': ['group.com.example.app', 'group.com.other.blocked'],
        },
        mainEntitlementsPath: mainEntPath,
        extensions: [
          {
            appexDir: widgetDir,
            extBundleId: 'com.example.app.widget',
            profile: widgetProfile,
            originalEntitlements: {
              'get-task-allow': true,
              'com.apple.security.application-groups': ['group.com.example.app', 'group.com.disallowed'],
              'com.apple.developer.blocked': true,
            },
            entitlementsPath: widgetEntPath,
          },
          {
            appexDir: nseDir,
            extBundleId: 'com.example.app.nse',
            profile: nseProfile,
            originalEntitlements: { 'get-task-allow': true },
            entitlementsPath: nseEntPath,
          },
        ],
        now: new Date('2026-06-01T00:00:00Z'),
      })

      expect(readFileSync(join(appDir, 'Info.plist')).subarray(0, 6).toString('ascii')).toBe('bplist')
      expect(readFileSync(join(widgetDir, 'Info.plist')).subarray(0, 6).toString('ascii')).toBe('bplist')
      expect(readFileSync(join(nseDir, 'Info.plist')).subarray(0, 6).toString('ascii')).toBe('bplist')

      const mainInfo = readPlistFile(join(appDir, 'Info.plist'))
      const widgetInfo = readPlistFile(join(widgetDir, 'Info.plist'))
      const nseInfo = readPlistFile(join(nseDir, 'Info.plist'))

      expect(mainInfo.CFBundleShortVersionString).toBe('2.4.1')
      expect(mainInfo.CFBundleVersion).toBe('30042')
      expect(mainInfo.ITSAppUsesNonExemptEncryption).toBe(false)

      expect(widgetInfo.CFBundleShortVersionString).toBe('2.4.1')
      expect(widgetInfo.CFBundleVersion).toBe('30042')
      expect(widgetInfo.NSExtension).toEqual({ NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' })
      expect('ITSAppUsesNonExemptEncryption' in widgetInfo).toBe(false)

      expect(nseInfo.CFBundleShortVersionString).toBe('2.4.1')
      expect(nseInfo.CFBundleVersion).toBe('30042')
      expect(nseInfo.NSExtension).toEqual({ NSExtensionPointIdentifier: 'com.apple.usernotifications.service' })

      for (const key of DT_METADATA_KEYS) {
        expect(mainInfo[key]).toBe(dtMetadata[key])
        expect(widgetInfo[key]).toBe(dtMetadata[key])
        expect(nseInfo[key]).toBe(dtMetadata[key])
      }

      expect(readPlistFile(mainEntPath)).toEqual({
        'application-identifier': 'TEAM123456.com.example.app',
        'com.apple.developer.team-identifier': 'TEAM123456',
        'get-task-allow': false,
        'beta-reports-active': true,
        'keychain-access-groups': ['TEAM123456.com.example.app'],
        'com.apple.security.application-groups': ['group.com.example.app'],
      })
      expect(readPlistFile(widgetEntPath)).toEqual({
        'application-identifier': 'TEAM123456.com.example.app.widget',
        'com.apple.developer.team-identifier': 'TEAM123456',
        'get-task-allow': false,
        'beta-reports-active': true,
        'keychain-access-groups': ['TEAM123456.com.example.app.widget'],
        'com.apple.security.application-groups': ['group.com.example.app'],
      })
      expect(readPlistFile(nseEntPath)).toEqual({
        'application-identifier': 'TEAM123456.com.example.app.nse',
        'com.apple.developer.team-identifier': 'TEAM123456',
        'get-task-allow': false,
      })

      // Re-stamping for a 90062/90186 version retry updates both main app and extensions consistently
      stampBundleInfoPlist(appDir, {
        expectedBundleId: 'com.example.app',
        version: '2.4.2',
        buildNumber: '30042',
        dtMetadata,
        setNonExemptEncryption: true,
      })
      stampBundleInfoPlist(widgetDir, {
        expectedBundleId: 'com.example.app.widget',
        version: '2.4.2',
        buildNumber: '30042',
        dtMetadata,
      })
      expect(readPlistFile(join(appDir, 'Info.plist')).CFBundleShortVersionString).toBe('2.4.2')
      expect(readPlistFile(join(widgetDir, 'Info.plist')).CFBundleShortVersionString).toBe('2.4.2')

      // Mismatched expectedBundleId fails loudly
      expect(() =>
        stampBundleInfoPlist(widgetDir, {
          expectedBundleId: 'com.example.app.wrong',
          version: '2.4.2',
          buildNumber: '30042',
        }),
      ).toThrow(/Bundle ID/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('CLI entrypoint guard', () => {
  test('executes main() when invoked directly via bun and requires an IPA path', () => {
    const scriptPath = resolve('.github/scripts/deliver-testflight.mjs')
    const res = spawnSync('bun', [scriptPath], { encoding: 'utf8' })
    expect(res.status).not.toBe(0)
    expect(`${res.stdout}\n${res.stderr}`).toContain('Usage: deliver-testflight.mjs <path-to-ipa>')
  })
})
