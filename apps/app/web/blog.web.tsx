import { BlogRoute } from '@disposabl/kit/client/content/BlogRoute'
import { loadBlogRoute } from '@disposabl/kit/client/content/load-blog'
import { collectDocs } from '@disposabl/kit/scripts/docs-build'
import { useLoader, type LoaderProps } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { apiEnabled, project } from '../lib/features'

export const hydrate = 'intent' as const

export async function loader({ path }: LoaderProps) {
  return loadBlogRoute(path, apiEnabled, collectDocs('../..').hasDocs)
}

export default function Route() {
  return (
    <BlogRoute data={useLoader(loader)} appName={project.name} logo={<DisposablMark size={24} />} />
  )
}
