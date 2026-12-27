import { OpenApiRoute } from '@disposabl/kit/client/content/OpenApiRoute'
import { loadOpenApiRoute } from '@disposabl/kit/client/content/load-openapi'
import { collectDocs } from '@disposabl/kit/scripts/docs-build'
import { useLoader } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { project } from '../lib/features'

export const hydrate = 'intent' as const

export async function loader() {
  return loadOpenApiRoute(collectDocs('../..').hasDocs)
}

export default function Route() {
  return (
    <OpenApiRoute
      data={useLoader(loader)}
      appName={project.name}
      logo={<DisposablMark size={24} />}
    />
  )
}
