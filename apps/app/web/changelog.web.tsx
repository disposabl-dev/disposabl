import { ChangelogPage } from '@disposabl/kit/client/changelog'
import { usePathname } from 'one'

export default function ChangelogRoute() {
  const path = usePathname()
  return (
    <ChangelogPage
      defaultTechnical={path === '/changelog-full' || path.startsWith('/changelog-full/')}
    />
  )
}
