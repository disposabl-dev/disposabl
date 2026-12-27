import { usePageParams } from '@disposabl/kit/client/auth/web'
import { Head, usePathname } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AuthPage, sanitizeReturnTo } from '../components/auth/AuthPage.web'
import { McpConsentPage } from '../components/auth/McpConsentPage.web'
import { authenticationEnabled, project } from '../lib/features'

const TITLES: Record<string, string> = {
  '/connect': 'Connect an agent',
  '/download': 'Download build',
}

export default function AccountRoute() {
  const path = usePathname()
  const redirect = usePageParams()?.get('redirectTo')
  if (!authenticationEnabled) return null
  const label = TITLES[path]
  return (
    <>
      <Head>
        <title>{label ? `${label} · ${project.name}` : project.name}</title>
      </Head>
      {path === '/connect' ? (
        <McpConsentPage api={api.platformKeys} />
      ) : (
        <AuthPage key={path} returnTo={sanitizeReturnTo(redirect)} getFile={api.files.getFile} />
      )}
    </>
  )
}
