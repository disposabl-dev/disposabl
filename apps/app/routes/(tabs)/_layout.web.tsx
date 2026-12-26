import '../../components/studio.web.css'
import { useWebAuth } from '@disposabl/kit/client/auth/web'
import { useConvexAuth } from 'convex/react'
import { Head, Link } from 'one'
import { DesktopSidebarLayoutShell } from '../../components/shell/WorkspaceShell'
import { buttonVariants } from '../../components/ui/button'
import { authenticationEnabled, project } from '../../lib/features'

const SEO_TITLE = `${project.name} — Describe it. Build it everywhere.`

function ConnectedWebAuthMenu() {
  const { isAuthenticated } = useConvexAuth()
  return (
    <div className="flex items-center gap-2">
      {isAuthenticated ? (
        <Link href="/sign-in" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          Account
        </Link>
      ) : (
        <>
          <Link href="/sign-in" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            Sign in
          </Link>
          <Link href="/get-started" className={buttonVariants({ variant: 'default', size: 'sm' })}>
            Get started
          </Link>
        </>
      )}
    </div>
  )
}

function WebAuthActions() {
  const connection = useWebAuth()
  if (!authenticationEnabled || !connection) return null
  return <ConnectedWebAuthMenu />
}

export default function WebTabsLayout() {
  return (
    <>
      <Head>
        <title>{SEO_TITLE}</title>
      </Head>
      <DesktopSidebarLayoutShell actions={authenticationEnabled ? <WebAuthActions /> : undefined} />
    </>
  )
}
