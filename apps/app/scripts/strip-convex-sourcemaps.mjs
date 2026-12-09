// One's production native bundler follows each dist file's source map
// back to its TypeScript source (convex ships dist/*.js.map pointing at
// src/*.ts). Inside src/, ESM `./x.js` specifiers do not resolve, so
// native and OTA bundling fails with "cannot resolve ./client.js ...".
// Deleting convex's dist source maps after install keeps resolution on
// the compiled files. Web bundling is unaffected either way.
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const dist = join(process.cwd(), 'node_modules/convex/dist')
if (!existsSync(dist)) process.exit(0)

for (const entry of readdirSync(dist, { recursive: true })) {
  const rel = String(entry)
  if (rel.endsWith('.map')) rmSync(join(dist, rel))
}
