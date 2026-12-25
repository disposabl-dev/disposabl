import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { collectDocs, findRepoRoot } from '@disposabl/kit/scripts/docs-build'
import { rewriteAgentDocLinks } from '../apps/app/lib/agentDocs'

const rootDir = findRepoRoot(resolve(import.meta.dir, '..'))
const distDir = resolve(rootDir, 'apps/app/dist/static')

if (!existsSync(distDir)) process.exit(0)

const docs = collectDocs(rootDir)
if (!docs.hasDocs) process.exit(0)

const indexPage = docs.pages.find((page) => page.slug === '') ?? docs.pages[0]
const llmsFullPath = join(distDir, 'llms-full.txt')
let llmsFull = existsSync(llmsFullPath) ? readFileSync(llmsFullPath, 'utf8') : null

for (const page of docs.pages) {
  if (!page.relPath.startsWith('agent/')) continue
  const rewritten = rewriteAgentDocLinks(page.markdown, page.relPath, docs.pages, 'mdHref')
  if (rewritten === page.markdown) continue

  if (page.slug) {
    const outPath = join(distDir, `docs/${page.slug}.md`)
    if (existsSync(outPath)) writeFileSync(outPath, rewritten)
  }
  if (indexPage && page.relPath === indexPage.relPath) {
    const docsMdPath = join(distDir, 'docs.md')
    if (existsSync(docsMdPath)) writeFileSync(docsMdPath, rewritten)
  }
  if (llmsFull !== null) {
    llmsFull = llmsFull.replaceAll(page.markdown.trimEnd(), rewritten.trimEnd())
  }
}

if (llmsFull !== null) {
  writeFileSync(llmsFullPath, llmsFull)
}
