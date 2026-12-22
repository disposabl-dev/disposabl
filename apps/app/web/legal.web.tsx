import {
  DeleteAccountPage,
  PrivacyPolicy,
  SupportPage,
  TermsOfUse,
} from '@disposabl/kit/client/legal'
import { project } from '@disposabl/kit/features'
import { resolveLegalPage } from '@disposabl/kit/routes'
import { Head, usePathname } from 'one'
import { PublicPageShell } from '../components/home/PublicPageShell'

export const hydrate = 'intent' as const

export default function LegalRoute() {
  const page = resolveLegalPage(usePathname()) ?? {
    id: 'privacy' as const,
    title: 'Privacy Policy',
    description: 'How data is collected, stored, used, and protected.',
  }

  return (
    <>
      <Head>
        <title>{`${page.title} · ${project.name}`}</title>
        <meta name="description" content={page.description} />
      </Head>
      <PublicPageShell activePage="legal">
        {page.id === 'terms' ? (
          <TermsOfUse embedded />
        ) : page.id === 'delete-account' ? (
          <DeleteAccountPage embedded />
        ) : page.id === 'support' ? (
          <SupportPage embedded />
        ) : (
          <PrivacyPolicy embedded />
        )}
      </PublicPageShell>
    </>
  )
}
