import { PrivacyPolicy, TermsOfUse } from '@disposabl/kit/client/legal'
import { project } from '@disposabl/kit/features'
import { Head, usePathname } from 'one'
import { PublicPageShell } from '../components/home/PublicPageShell'

export const hydrate = 'intent' as const

export default function LegalRoute() {
  const terms = usePathname() === '/legal/terms-of-use'
  return (
    <>
      <Head>
        <title>{`${terms ? 'Terms of Use' : 'Privacy Policy'} · ${project.name}`}</title>
      </Head>
      <PublicPageShell activePage="legal">
        {terms ? <TermsOfUse embedded /> : <PrivacyPolicy embedded />}
      </PublicPageShell>
    </>
  )
}
