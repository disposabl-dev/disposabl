import {
  DeleteAccountPage,
  PrivacyPolicy,
  SupportPage,
  TermsOfUse,
} from '@disposabl/legacy-ui/client/legal'
import { project } from '@disposabl/legacy-ui/features'
import { resolveLegalPage } from '@disposabl/kit/routes'
import { Head, usePathname } from 'one'
import { PublicPageShell } from '../components/home/PublicPageShell'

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
          <TermsOfUse embedded />
        ) : page.id === 'delete-account' ? (
          <DeleteAccountPage embedded dataRequest={dataRequest} />
        ) : page.id === 'support' ? (
          <SupportPage embedded />
        ) : (
          <PrivacyPolicy embedded />
        )}
      </PublicPageShell>
    </>
  )
}
