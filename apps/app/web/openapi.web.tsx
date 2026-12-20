import '../components/design/tokens.css'
import { OpenApiPage } from '@disposabl/kit/client/openapi'
import { project } from '@disposabl/kit/features'
import { Head, useLoader, watchFile } from 'one'
import { parseOpenApiSpec } from '../../../packages/disposabl-kit/client/openapi/helpers'
import { collectDocs } from '../../../packages/disposabl-kit/scripts/docs-build'
import { collectOpenApiSpec } from '../../../packages/disposabl-kit/scripts/openapi-build'

export const hydrate = 'intent' as const

export async function loader() {
  watchFile('../../packages/backend/openapi.generated.json')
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
      <OpenApiPage document={document} hasDocs={hasDocs} />
    </>
  )
}
