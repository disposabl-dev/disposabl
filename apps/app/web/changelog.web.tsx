import { ChangelogRoute } from '@disposabl/kit/client/content/ChangelogRoute'
import { loadChangelogRoute } from '@disposabl/kit/client/content/load-changelog'
import { useLoader, type LoaderProps } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { project } from '../lib/features'

export const hydrate = 'intent' as const
export const loader = ({ path }: LoaderProps) => loadChangelogRoute(path)
export default () => (
  <ChangelogRoute
    data={useLoader(loader)}
    appName={project.name}
    logo={<DisposablMark size={26} />}
  />
)
