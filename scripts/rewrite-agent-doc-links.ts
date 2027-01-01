import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { toAbsoluteUrl } from '@disposabl/kit/client/seo/schema'
import { resolveSiteUrl } from '@disposabl/kit/features'
import { readAppManifest } from '@disposabl/kit/scripts/_util'
import { collectDocs, findRepoRoot } from '@disposabl/kit/scripts/docs-build'
import { rewriteAgentDocLinks } from '../apps/app/lib/agentDocs'

const rootDir = findRepoRoot(resolve(import.meta.dir, '..'))
const distDir = resolve(rootDir, 'apps/app/dist/static')

if (!existsSync(distDir)) process.exit(0)

const startSourcePath = resolve(rootDir, 'apps/app/public/start.md')
if (existsSync(startSourcePath)) {
  copyFileSync(startSourcePath, join(distDir, 'start.md'))
}

const llmsPath = join(distDir, 'llms.txt')
if (existsSync(startSourcePath) && existsSync(llmsPath)) {
  const siteUrl = resolveSiteUrl(readAppManifest(rootDir))
  const startMdUrl = toAbsoluteUrl('/start.md', siteUrl)
  const llms = readFileSync(llmsPath, 'utf8')
  if (!llms.includes('## Start Here')) {
    const startBlock = [
      '## Start Here',
      '',
      `- [Start Building with a Coding Agent (Markdown)](${startMdUrl}): Quickstart instructions to scaffold, sign in, provision, and build a Disposabl app.`,
      '',
    ].join('\n')
    const nextLlms = llms.includes('\n## ')
      ? llms.replace('\n## ', `\n${startBlock}\n## `)
      : `${llms.trimEnd()}\n\n${startBlock}`
    writeFileSync(llmsPath, nextLlms)
  }
}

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
