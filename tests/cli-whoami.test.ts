import { describe, expect, test } from 'bun:test'
import { findWhoamiOperation, runCli, WHOAMI_OPERATION_PATHS } from '../packages/cli/commands.mjs'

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
})
