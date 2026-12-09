// Patches installed dependencies so One's production native/OTA bundler
// can bundle them. Web bundling tolerates all of this; native does not.
//
// 1. Source maps (convex, convex-helpers, @convex-dev/agent): the native
//    bundler follows each dist file's source map back to its TypeScript
//    source. Inside src/, ESM `./x.js` specifiers do not resolve, so
//    bundling fails with "cannot resolve ./x.js ...". Deleting dist
//    source maps after install keeps resolution on the compiled files.
//
// 2. `@convex-dev/agent` react entry pulls the `ai` package at runtime
//    (vercel/UIMessages.js imports convertToModelMessages; several files
//    carry type-only `import {} from "ai"` leftovers). The `ai` index
//    drags in @vercel/oidc, a Node module the native bundler rejects
//    ("native code cannot import a Node module"). The client hooks this
//    app uses (useUIMessages, optimisticallySendMessage) never call the
//    server-only conversion helpers, so in the installed dist copies we
//    strip the empty ai imports and stub the two runtime imports with
//    local equivalents. This only patches apps/app/node_modules; the
//    backend's own copy under packages/backend is untouched.
//
// Runs on every `bun install` (postinstall). All steps are idempotent
// string operations that no-op when the expected text is absent.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()

function stripSourceMaps(distRel) {
  const dist = join(root, 'node_modules', distRel)
  if (!existsSync(dist)) return
  for (const entry of readdirSync(dist, { recursive: true })) {
    const rel = String(entry)
    if (rel.endsWith('.map')) rmSync(join(dist, rel))
  }
}

stripSourceMaps('convex/dist')
stripSourceMaps('convex-helpers/dist')
stripSourceMaps('@convex-dev/agent/dist')

const agentDist = join(root, 'node_modules/@convex-dev/agent/dist')
if (existsSync(agentDist)) {
  const stubBase64 =
    'const convertUint8ArrayToBase64 = (bytes) => { let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };\n'

  const replaceIn = (rel, needle, replacement) => {
    const file = join(agentDist, rel)
    if (!existsSync(file)) return
    const source = readFileSync(file, 'utf8')
    if (source.includes(needle)) writeFileSync(file, source.replace(needle, replacement))
  }

  replaceIn(
    'vercel/UIMessages.js',
    'import { convertToModelMessages, } from "ai";\n',
    'const convertToModelMessages = async () => { throw new Error("convertToModelMessages is server-only and unavailable in the native bundle"); };\n',
  )
  replaceIn(
    'vercel/UIMessages.js',
    'import { convertUint8ArrayToBase64, } from "@ai-sdk/provider-utils";\n',
    stubBase64,
  )
  replaceIn(
    'vercel/mapping.js',
    'import { convertUint8ArrayToBase64, } from "@ai-sdk/provider-utils";\n',
    stubBase64,
  )

  // Strip type-only `import {} from "ai"` leftovers from the client
  // reachable dist files (vercel/, vercel/react/, react/, shared.js).
  const stripEmptyAiImports = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { recursive: true })) {
      const rel = String(entry)
      if (!rel.endsWith('.js')) continue
      const file = join(dir, rel)
      const source = readFileSync(file, 'utf8')
      const needle = 'import {} from "ai";\n'
      if (source.includes(needle)) writeFileSync(file, source.replaceAll(needle, ''))
    }
  }
  stripEmptyAiImports(join(agentDist, 'vercel'))
  stripEmptyAiImports(join(agentDist, 'react'))
  replaceIn('shared.js', 'import {} from "ai";\n', '')
}
