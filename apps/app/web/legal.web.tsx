import { PrivacyPolicy, TermsOfUse } from '@disposabl/kit/client/legal'
import { project } from '@disposabl/kit/features'
import { Head, usePathname } from 'one'

export const hydrate = 'intent' as const

export default function LegalRoute() {
  const terms = usePathname() === '/legal/terms-of-use'
  return (
    <>
      <Head>
        <title>{`${terms ? 'Terms of Use' : 'Privacy Policy'} · ${project.name}`}</title>
      </Head>
      {terms ? <TermsOfUse /> : <PrivacyPolicy />}
    </>
  )
}
