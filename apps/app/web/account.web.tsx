import { usePageParams } from '@disposabl/kit/client/auth/web'
import { SeoHead } from '@disposabl/kit/client/seo'
import { usePathname } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AuthPage, sanitizeReturnTo } from '../components/auth/AuthPage.web'
import { McpConsentPage } from '../components/auth/McpConsentPage.web'
import { authenticationEnabled, features, project } from '../lib/features'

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
      <SeoHead
        title={label ? `${label} · ${project.name}` : `Sign in · ${project.name}`}
        description={`Sign in or manage your ${project.name} account.`}
        path={path}
        siteUrl={features.siteUrl}
        siteName={project.name}
        noindex
      />
      {path === '/connect' ? (
        <McpConsentPage api={api.platformKeys} />
      ) : (
        <AuthPage key={path} returnTo={sanitizeReturnTo(redirect)} getFile={api.files.getFile} />
      )}
    </>
  )
}
