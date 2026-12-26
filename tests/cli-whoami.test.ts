import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findWhoamiOperation, runCli, WHOAMI_OPERATION_PATHS } from '../packages/cli/commands.mjs'

function makeJwt(expSeconds: number) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ sub: 'u_123', exp: expSeconds })).toString('base64url')
  return `${header}.${payload}.sig`
}

describe('CLI whoami resolution and API-key execution', () => {
  test('findWhoamiOperation resolves v2/users/profile, users/profile, and starter users/me in priority order', () => {
    expect(WHOAMI_OPERATION_PATHS).toEqual(['v2/users/profile', 'users/profile', 'users/me'])
    expect(
      findWhoamiOperation([
        { path: 'users/me', method: 'GET' },
        { path: 'v2/users/profile', method: 'GET' },
      ])?.path,
    ).toBe('v2/users/profile')
    expect(findWhoamiOperation([{ path: 'users/profile', method: 'GET' }])?.path).toBe(
      'users/profile',
    )
    expect(findWhoamiOperation([{ path: 'users/me', method: 'GET' }])?.path).toBe('users/me')
    expect(findWhoamiOperation([{ path: 'v2/apps/list', method: 'GET' }])).toBeUndefined()
  })

  test('disposabl whoami calls /api/v2/users/profile with DISPOSABL_API_KEY without needing a browser session', async () => {
    const requests: Array<{ path: string; method: string; auth: string | null }> = []
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        requests.push({
          path: url.pathname,
          method: req.method,
          auth: req.headers.get('authorization'),
        })
        if (url.pathname === '/api/v2/users/profile' || url.pathname === '/api/users/me') {
          return Response.json({ userId: 'u_123', username: 'alice', label: 'alice' })
        }
        return Response.json({ error: 'Not found' }, { status: 404 })
      },
    })

    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '))
    try {
      const origin = `http://127.0.0.1:${server.port}`
      const manifest = {
        cli: { name: 'Disposabl', bin: 'disposabl', scheme: 'disposabl' },
        operations: [
          {
            path: 'v2/users/profile',
            method: 'GET',
            description: 'View your profile.',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      }

      await runCli({
        manifest,
        pkg: { version: '0.1.0' },
        pkgDir: '/tmp',
        entryPath: '/tmp/index.mjs',
        argv: ['whoami', '--origin', origin, '--no-update'],
        env: { DISPOSABL_API_KEY: 'dsp_test_key_123' },
      })

      expect(requests).toEqual([
        { path: '/api/v2/users/profile', method: 'GET', auth: 'Bearer dsp_test_key_123' },
      ])
      expect(JSON.parse(logs[0] ?? '{}')).toEqual({
        userId: 'u_123',
        username: 'alice',
        label: 'alice',
      })

      // Also verify starter-app manifests exposing users/me continue to work identically.
      logs.length = 0
      requests.length = 0
      await runCli({
        manifest: {
          cli: { name: 'Starter', bin: 'starter', scheme: 'starter' },
          operations: [
            {
              path: 'users/me',
              method: 'GET',
              description: 'Read your user profile.',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        },
        pkg: { version: '0.1.0' },
        pkgDir: '/tmp',
        entryPath: '/tmp/index.mjs',
        argv: ['whoami', '--origin', origin, '--no-update'],
        env: { STARTER_API_KEY: 'starter_key_456' },
      })

      expect(requests).toEqual([
        { path: '/api/users/me', method: 'GET', auth: 'Bearer starter_key_456' },
      ])
      expect(JSON.parse(logs[0] ?? '{}')).toEqual({
        userId: 'u_123',
        username: 'alice',
        label: 'alice',
      })
    } finally {
      console.log = origLog
      server.stop(true)
    }
  })

  test('rotates a revoked managed CLI key on 401 via valid session, while explicit DISPOSABL_API_KEY never falls back to session', async () => {
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsp-cli-whoami-'))
    const calls: Array<{ path: string; rpc?: string; auth: string | null }> = []
    const validJwt = makeJwt(Math.floor(Date.now() / 1000) + 3600)
    let mintedCount = 0

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        const auth = req.headers.get('authorization')
        if (url.pathname === '/api/v2/users/profile') {
          calls.push({ path: url.pathname, auth })
          if (auth === 'Bearer dsp_fresh_key') {
            return Response.json({ userId: 'u_123', username: 'alice', label: 'alice' })
          }
          return Response.json({ error: 'Invalid API key' }, { status: 401 })
        }
        if (url.pathname === '/api/action' || url.pathname === '/api/mutation') {
          const body = (await req.json()) as { path: string }
          calls.push({ path: url.pathname, rpc: body.path, auth })
          if (body.path === 'platformKeys:createApiKey' && auth === `Bearer ${validJwt}`) {
            mintedCount++
            return Response.json({
              status: 'success',
              value: { id: 'key_new', apiKey: 'dsp_fresh_key' },
            })
          }
          if (body.path === 'platformKeys:revokeConnection') {
            return Response.json({ status: 'success', value: null })
          }
        }
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
      },
    })

    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '))
    try {
      const origin = `http://127.0.0.1:${server.port}`
      const configDir = join(xdgDir, 'disposabl')
      mkdirSync(configDir, { recursive: true })
      const sessionPath = join(configDir, `session-${Buffer.from(origin).toString('hex')}.json`)
      writeFileSync(
        sessionPath,
        JSON.stringify({
          userId: 'u_123',
          accessToken: validJwt,
          refreshToken: 'rt_1',
          keyId: 'key_old',
          apiKey: 'dsp_revoked_managed_key',
        }),
      )

      const manifest = {
        cli: { name: 'Disposabl', bin: 'disposabl', scheme: 'disposabl' },
        operations: [
          {
            path: 'v2/users/profile',
            method: 'GET',
            description: 'View your profile.',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      }

      // 1. Revoked managed key rotates transparently via valid session token and retries.
      await runCli({
        manifest,
        pkg: { version: '0.1.0' },
        pkgDir: '/tmp',
        entryPath: '/tmp/index.mjs',
        argv: ['whoami', '--origin', origin, '--no-update'],
        env: { XDG_CONFIG_HOME: xdgDir },
      })

      expect(mintedCount).toBe(1)
      expect(JSON.parse(logs[0] ?? '{}')).toEqual({
        userId: 'u_123',
        username: 'alice',
        label: 'alice',
      })
      const persisted = JSON.parse(readFileSync(sessionPath, 'utf8')) as { apiKey: string; keyId: string }
      expect(persisted.apiKey).toBe('dsp_fresh_key')
      expect(persisted.keyId).toBe('key_new')

      // 2. Explicit DISPOSABL_API_KEY that returns 401 MUST fail without rotating or using the saved session.
      calls.length = 0
      await expect(
        runCli({
          manifest,
          pkg: { version: '0.1.0' },
          pkgDir: '/tmp',
          entryPath: '/tmp/index.mjs',
          argv: ['whoami', '--origin', origin, '--no-update'],
          env: { XDG_CONFIG_HOME: xdgDir, DISPOSABL_API_KEY: 'dsp_bad_explicit_key' },
        }),
      ).rejects.toThrow('Invalid API key')
      expect(calls).toEqual([
        { path: '/api/v2/users/profile', auth: 'Bearer dsp_bad_explicit_key' },
      ])
    } finally {
      console.log = origLog
      server.stop(true)
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })
})
