import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCanvasCommand, validateSlotSelector } from '../packages/cli/canvas.mjs'
import { findWhoamiOperation, runCli, WHOAMI_OPERATION_PATHS } from '../packages/cli/commands.mjs'
import { resolveSlotSelection, SLOTS, validateSimArgs } from '../scripts/disposabl-canvas'

const makeJwt = (exp: number) =>
  `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'u_123', exp })).toString('base64url')}.sig`

const makeManifest = (bin: string, path: string) => ({
  cli: { name: bin, bin, scheme: bin },
  operations: [{ path, method: 'GET', description: 'Profile', inputSchema: { type: 'object', properties: {} } }],
})

async function runWhoami(origin: string, env: Record<string, string>, manifest = makeManifest('disposabl', 'users/profile')) {
  const logs: string[] = []
  const origLog = console.log
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '))
  try {
    await runCli({ manifest, pkg: { version: '0.1.0' }, pkgDir: '/tmp', entryPath: '/tmp/index.mjs', argv: ['whoami', '--origin', origin, '--no-update'], env })
    return JSON.parse(logs[0] ?? '{}') as Record<string, unknown>
  } finally {
    console.log = origLog
  }
}

describe('CLI whoami and API key contracts', () => {
  test('resolves users/profile before users/me and ignores unrelated operations', () => {
    expect(WHOAMI_OPERATION_PATHS).toEqual(['users/profile', 'users/me'])
    expect(findWhoamiOperation([{ path: 'users/me', method: 'GET' }, { path: 'users/profile', method: 'GET' }])?.path).toBe('users/profile')
    expect(findWhoamiOperation([{ path: 'users/me', method: 'GET' }])?.path).toBe('users/me')
    expect(findWhoamiOperation([{ path: 'apps/list', method: 'GET' }])).toBeUndefined()
  })

  test('authenticates explicit keys, rotates revoked managed keys, and never falls back on explicit 401', async () => {
    const xdgDir = mkdtempSync(join(tmpdir(), 'dsp-cli-whoami-'))
    const calls: Array<{ path: string; auth: string | null }> = []
    const validJwt = makeJwt(Math.floor(Date.now() / 1000) + 3600)
    const profile = { userId: 'u_123', username: 'alice', label: 'alice' }
    let minted = 0

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        const auth = req.headers.get('authorization')
        if (url.pathname === '/api/users/profile' || url.pathname === '/api/users/me') {
          calls.push({ path: url.pathname, auth })
          if (auth && ['Bearer dsp_test_key', 'Bearer starter_key', 'Bearer dsp_fresh_key'].includes(auth)) return Response.json(profile)
          return Response.json({ error: 'Invalid API key' }, { status: 401 })
        }
        if (url.pathname === '/api/action' || url.pathname === '/api/mutation') {
          const body = (await req.json()) as { path: string }
          if (body.path === 'platformKeys:createApiKey' && auth === `Bearer ${validJwt}`) {
            minted++
            return Response.json({ status: 'success', value: { id: 'key_new', apiKey: 'dsp_fresh_key' } })
          }
          if (body.path === 'platformKeys:revokeConnection') return Response.json({ status: 'success', value: null })
        }
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
      },
    })

    try {
      const origin = `http://127.0.0.1:${server.port}`
      expect(await runWhoami(origin, { DISPOSABL_API_KEY: 'dsp_test_key' })).toEqual(profile)
      expect(await runWhoami(origin, { STARTER_API_KEY: 'starter_key' }, makeManifest('starter', 'users/me'))).toEqual(profile)
      expect(calls).toEqual([
        { path: '/api/users/profile', auth: 'Bearer dsp_test_key' },
        { path: '/api/users/me', auth: 'Bearer starter_key' },
      ])

      const configDir = join(xdgDir, 'disposabl')
      mkdirSync(configDir, { recursive: true })
      const sessionPath = join(configDir, `session-${Buffer.from(origin).toString('hex')}.json`)
      writeFileSync(sessionPath, JSON.stringify({ userId: 'u_123', accessToken: validJwt, refreshToken: 'rt_1', keyId: 'key_old', apiKey: 'dsp_revoked' }))
      expect(await runWhoami(origin, { XDG_CONFIG_HOME: xdgDir })).toEqual(profile)
      expect(minted).toBe(1)
      expect(JSON.parse(readFileSync(sessionPath, 'utf8'))).toMatchObject({ apiKey: 'dsp_fresh_key', keyId: 'key_new' })

      calls.length = 0
      await expect(runWhoami(origin, { XDG_CONFIG_HOME: xdgDir, DISPOSABL_API_KEY: 'dsp_bad' })).rejects.toThrow('Invalid API key')
      expect(calls).toEqual([{ path: '/api/users/profile', auth: 'Bearer dsp_bad' }])
    } finally {
      server.stop(true)
      rmSync(xdgDir, { recursive: true, force: true })
    }
  })
})

describe('Canvas slot and simulator argument guards', () => {
  test('validates slot selection and blocks managed simulator flags', () => {
    expect(resolveSlotSelection(SLOTS, undefined).map((s) => s.id)).toEqual(SLOTS.map((s) => s.id))
    expect(resolveSlotSelection(SLOTS, 'ios-17-pro, and-pixel-10').map((s) => s.id)).toEqual(['ios-17-pro', 'and-pixel-10'])
    expect(resolveSlotSelection(SLOTS, 'bogus')).toEqual([])
    expect(validateSimArgs(['get', 'errors', '5'])).toEqual({ ok: true, args: ['get', 'errors', '5'] })
    expect(validateSimArgs(['do', '--port=1234']).ok).toBe(false)
    expect(validateSimArgs(['rm']).ok).toBe(false)
    expect(validateSlotSelector(' ios-17-pro , and-pixel-10 ')).toBe('ios-17-pro,and-pixel-10')
    expect(() => validateSlotSelector('bogus')).toThrow(/Invalid --slots selector/)
  })

  test('rejects invalid --slots in all flag forms before making any API call', async () => {
    const invalidTails = [['clear', '--slots='], ['clear', '--slots', ''], ['clear', '--slots'], ['capture', '--slots', '--fresh'], ['load', '3100', '--slots', 'bogus'], ['--slots', '', 'get', 'errors', '5'], ['--slots=', 'get', 'errors', '5'], ['--slots']]
    for (const tail of invalidTails) {
      let apiCalls = 0
      await expect(runCanvasCommand({ bin: 'disposabl', tail, showHelp: false, callCanvasApi: async () => (++apiCalls, {}) })).rejects.toThrow(/Invalid --slots selector/)
      expect(apiCalls).toBe(0)
    }
  })
})
