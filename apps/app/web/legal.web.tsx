import { PrivacyPolicy, TermsOfUse } from '@disposabl/kit/client/legal'
import { usePathname } from 'one'

export const hydrate = 'intent' as const

export default function LegalRoute() {
  return usePathname() === '/legal/terms-of-use' ? <TermsOfUse /> : <PrivacyPolicy />
}
