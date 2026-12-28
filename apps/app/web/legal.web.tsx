import {
  DeleteAccountPage,
  PrivacyPolicy,
  SupportPage,
  TermsOfUse,
} from '@disposabl/kit/client/legal'
import { SeoHead } from '@disposabl/kit/client/seo'
import { buildBreadcrumbLd, buildWebPageLd, toAbsoluteUrl } from '@disposabl/kit/client/seo/schema'
import { resolveLegalPage } from '@disposabl/kit/routes'
import { usePathname } from 'one'
import { PublicPageShell } from '../components/home/PublicPageShell'
import { developerName, features, project, supportEmail } from '../lib/features'

export const hydrate = 'intent' as const

export default function LegalRoute() {
  const pathname = usePathname()
  const page = resolveLegalPage(pathname) ?? {
    id: 'privacy' as const,
    title: 'Privacy Policy',
    description: 'How data is collected, stored, used, and protected.',
    canonicalPath: '/legal/privacy',
  }
  const dataRequest = pathname.includes('privacy-request') || pathname.includes('data-deletion')
  const title = page.id === 'delete-account' && dataRequest ? 'Data & Account Deletion' : page.title
  const fullTitle = `${title} · ${project.name}`
  const siteUrl = features.siteUrl
  const props = { appName: project.name, developerName, supportEmail, embedded: true }

  return (
    <>
      <SeoHead
        title={fullTitle}
        description={page.description}
        path={page.canonicalPath}
        siteUrl={siteUrl}
        siteName={project.name}
        jsonLd={[
          buildWebPageLd({
            name: fullTitle,
            description: page.description,
            url: toAbsoluteUrl(page.canonicalPath, siteUrl),
          }),
          buildBreadcrumbLd(
            [
              { name: project.name, path: '/' },
              { name: title, path: page.canonicalPath },
            ],
            siteUrl,
          ),
        ]}
      />
      <PublicPageShell activePage="legal">
        {page.id === 'terms' ? (
          <TermsOfUse {...props} />
        ) : page.id === 'delete-account' ? (
          <DeleteAccountPage {...props} dataRequest={dataRequest} />
        ) : page.id === 'support' ? (
          <SupportPage {...props} />
        ) : (
          <PrivacyPolicy {...props} />
        )}
      </PublicPageShell>
    </>
  )
}
