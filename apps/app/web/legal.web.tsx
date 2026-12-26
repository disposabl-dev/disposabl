import {
  DeleteAccountPage,
  PrivacyPolicy,
  SupportPage,
  TermsOfUse,
} from '@disposabl/kit/client/legal'
import { resolveLegalPage } from '@disposabl/kit/routes'
import { Head, usePathname } from 'one'
import { PublicPageShell } from '../components/home/PublicPageShell'
import { developerName, project, supportEmail } from '../lib/features'

export const hydrate = 'intent' as const

export default function LegalRoute() {
  const pathname = usePathname()
  const page = resolveLegalPage(pathname) ?? {
    id: 'privacy' as const,
    title: 'Privacy Policy',
    description: 'How data is collected, stored, used, and protected.',
  }
  const dataRequest = pathname.includes('privacy-request') || pathname.includes('data-deletion')
  const title = page.id === 'delete-account' && dataRequest ? 'Data & Account Deletion' : page.title

  return (
    <>
      <Head>
        <title>{`${title} · ${project.name}`}</title>
        <meta name="description" content={page.description} />
      </Head>
      <PublicPageShell activePage="legal">
        {page.id === 'terms' ? (
          <TermsOfUse
            appName={project.name}
            developerName={developerName}
            supportEmail={supportEmail}
            embedded
          />
        ) : page.id === 'delete-account' ? (
          <DeleteAccountPage
            appName={project.name}
            developerName={developerName}
            supportEmail={supportEmail}
            embedded
            dataRequest={dataRequest}
          />
        ) : page.id === 'support' ? (
          <SupportPage
            appName={project.name}
            developerName={developerName}
            supportEmail={supportEmail}
            embedded
          />
        ) : (
          <PrivacyPolicy
            appName={project.name}
            developerName={developerName}
            supportEmail={supportEmail}
            embedded
          />
        )}
      </PublicPageShell>
    </>
  )
}
