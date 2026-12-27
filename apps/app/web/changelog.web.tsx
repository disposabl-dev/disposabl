import { ChangelogRoute } from '@disposabl/kit/client/content/ChangelogRoute'
import { loadChangelogRoute } from '@disposabl/kit/client/content/load-changelog'
import { useLoader, type LoaderProps } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { project } from '../lib/features'

export const hydrate = 'intent' as const

export async function loader({ path }: LoaderProps) {
  return loadChangelogRoute(path)
}

export default function Route() {
  return (
    <ChangelogRoute
      data={useLoader(loader)}
      appName={project.name}
      logo={<DisposablMark size={26} />}
    />
  )
}
