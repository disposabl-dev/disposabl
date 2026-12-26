import '../components/design/tokens.css'
import { OpenApiPage } from '@disposabl/kit/client/openapi'
import { parseOpenApiSpec } from '@disposabl/kit/client/openapi/helpers'
import { collectDocs } from '@disposabl/kit/scripts/docs-build'
import { collectOpenApiSpec } from '@disposabl/kit/scripts/openapi-build'
import { Head, useLoader, watchFile } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { project } from '../lib/features'

export const hydrate = 'intent' as const

export async function loader() {
  watchFile('../../packages/backend/platforms.generated.json')
  watchFile('../../disposabl.json')
  const spec = collectOpenApiSpec('../..')
  const document = parseOpenApiSpec(spec)
  const hasDocs = collectDocs('../..').hasDocs
  return { document, hasDocs }
}

export default function OpenApiRoute() {
  const { document, hasDocs } = useLoader(loader)
  const title = `API Reference · ${project.name}`
  const description = document.description || `OpenAPI 3.1 HTTP API reference for ${project.name}.`
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} />
        <link rel="alternate" type="application/json" href="/openapi.json" />
        <link rel="alternate" type="text/markdown" href="/openapi.md" />
        <link rel="alternate" type="text/plain" href="/llms.txt" />
      </Head>
      <OpenApiPage document={document} logo={<DisposablMark size={24} />} hasDocs={hasDocs} />
    </>
  )
}
