#!/usr/bin/env bun
import { existsSync, statSync } from 'node:fs'
import { join, posix, resolve, sep } from 'node:path'
import { resolveStartRouteTarget } from '../packages/backend/convex/lib/startRoute'

const portFlagIdx = process.argv.indexOf('--port')
if (portFlagIdx >= 0 && (portFlagIdx + 1 >= process.argv.length || process.argv[portFlagIdx + 1].startsWith('-'))) {
  console.error('Missing value for --port')
  process.exit(1)
}
const rawPort = portFlagIdx >= 0 ? process.argv[portFlagIdx + 1] : process.env.PORT
const port = Number(rawPort ?? 4173)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`Invalid --port value: ${rawPort}`)
  process.exit(1)
}

const distDir = resolve(import.meta.dir, '../apps/app/dist/static')
const distPrefix = `${distDir}${sep}`
if (!existsSync(distDir)) {
  console.error(`Missing static build at ${distDir}. Run \`bun run build\` first.`)
  process.exit(1)
}

function resolveStaticFile(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const normalized = posix.normalize(decoded.replace(/\\/g, '/'))
  const trimmed = normalized.replace(/^(\.\.(\/|$))+/, '').replace(/^\/+|\/+$/g, '')
  const candidates = trimmed
    ? [
        join(distDir, trimmed),
        join(distDir, `${trimmed}.html`),
        join(distDir, trimmed, 'index.html'),
      ]
    : [join(distDir, 'index.html')]

  if (trimmed === 'apps' || trimmed.startsWith('apps/')) {
    candidates.push(join(distDir, 'apps.html'))
  }

  for (const candidate of candidates) {
    const resolved = resolve(candidate)
    if (resolved !== distDir && !resolved.startsWith(distPrefix)) continue
    if (existsSync(resolved) && statSync(resolved).isFile()) return resolved
  }
  return null
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  fetch(req) {
    const url = new URL(req.url)
    const cleanPath = url.pathname.replace(/\/+$/, '') || '/'
    if (cleanPath === '/start' || cleanPath === '/start.md' || cleanPath === '/start.html') {
      const target = resolveStartRouteTarget(cleanPath, req.headers.get('Accept'))
      const file = resolveStaticFile(target.assetPath)
      if (!file) return new Response('Not found', { status: 404 })
      const headers: Record<string, string> = {
        'Content-Type': target.contentType,
        'X-Content-Type-Options': 'nosniff',
        ...(target.varyAccept ? { Vary: 'Accept' } : {}),
        ...(target.cors ? { 'Access-Control-Allow-Origin': '*' } : {}),
      }
      return new Response(Bun.file(file), { status: 200, headers })
    }
    const file = resolveStaticFile(url.pathname)
    if (!file) return new Response('Not found', { status: 404 })
    return new Response(Bun.file(file))
  },
})

console.log(`Serving ${distDir} on http://127.0.0.1:${server.port}`)

const shutdown = () => {
  server.stop(true)
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
