import '../components/design/tokens.css'
import { version as kitVersion } from '../../../node_modules/@disposabl/kit/package.json'
import { DocsPage } from '@disposabl/legacy-ui/client/docs'
import { docsMarkdownComponents } from '@disposabl/legacy-ui/client/docs/components'
import { apiEnabled, project } from '@disposabl/legacy-ui/features'
import { Head, useLoader, watchFile, type LoaderProps } from 'one'
import { renderMarkdown } from 'one/markdown'
import { collectDocs, resolveDocByPath } from '@disposabl/kit/scripts/docs-build'
import { rewriteAgentDocLinks } from '../lib/agentDocs'

export const hydrate = 'intent' as const

export async function loader({ path }: LoaderProps) {
  watchFile('../../docs')
  const docs = collectDocs('../..')
  const { page, prev, next } = resolveDocByPath(docs, path)
  if (!page) {
    throw new Response('Not Found', { status: 404 })
  }
  const isAgentDoc = page.relPath.startsWith('agent/')
  const body = rewriteAgentDocLinks(page.body, page.relPath, docs.pages, 'href')
  const markdown = rewriteAgentDocLinks(page.markdown, page.relPath, docs.pages, 'mdHref')
  const rendered = await renderMarkdown(body, {
    components: docsMarkdownComponents,
  })
  return {
    site: {
      appName: docs.appName,
      sections: docs.sections,
      hasOpenApi: apiEnabled,
      totalPages: docs.pages.length,
    },
    page: {
      slug: page.slug,
      href: page.href,
      mdHref: page.mdHref,
      title: page.title,
      description: page.description,
      section: isAgentDoc ? `${page.sectionTitle} · Kit ${kitVersion}` : page.sectionTitle,
      badge: page.badge,
      headings:
        rendered.headings.length > 0
          ? rendered.headings.map((h) => ({ id: h.id, title: h.title, depth: h.level }))
          : page.headings,
      content: rendered.content,
      markdown,
      prev,
      next,
    },
    searchIndex: docs.searchIndex,
  }
}

export default function DocsRoute() {
  const { site, page, searchIndex } = useLoader(loader)
  const title = `${page.title} · Docs · ${project.name}`
  const description = page.description || `${page.title} documentation for ${project.name}.`
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} />
        <link rel="alternate" type="text/markdown" href={page.mdHref} />
        <link rel="alternate" type="text/plain" href="/llms.txt" />
      </Head>
      <DocsPage site={site} page={page} initialSearchIndex={searchIndex} />
    </>
  )
}
