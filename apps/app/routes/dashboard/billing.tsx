// Billing return route (S9, entry param added S11). Exact lands Stripe
// redirects here (successUrl /dashboard/billing) and immediately routes
// into the onboarding sheet, which derives the stage from billing
// status: ready -> connections, subscribed-but-low -> topup, otherwise
// plans. Settings deep-links use explicit entries:
//   /dashboard/billing?entry=topup        (subscription row)
//   /dashboard/billing?entry=connections  (connections row)
// Anything else (including the bare Stripe return) is `prompt` and
// deriveStage does the work off live status. The root shell only wraps
// this route (no workspace frame), so the overlay renders full-screen.
//
// WIRING: detect a checkout-return search param (e.g. Stripe session
// params) once the backend checkout lands and render
// <Onboarding entry="return" /> for it.

import { useSearchParams } from 'one'
import { Onboarding } from '../../components/onboarding/Onboarding'
import type { OnboardingEntry } from '../../lib/onboarding'

export default function BillingReturn() {
  const searchParams = useSearchParams()
  const entryParam = searchParams.get('entry')
  const entry: OnboardingEntry =
    entryParam === 'topup' ? 'topup' : entryParam === 'connections' ? 'connections' : 'prompt'
  return <Onboarding entry={entry} />
}
