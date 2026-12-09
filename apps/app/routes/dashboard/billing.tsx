// Billing return route (S9). Exact lands Stripe redirects here
// (successUrl /dashboard/billing) and immediately routes into the
// onboarding sheet at the `prompt` entry, which derives the stage from
// billing status: ready -> connections, subscribed-but-low -> topup,
// otherwise plans. The root shell only wraps this route (no workspace
// frame), so the overlay renders full-screen.
//
// WIRING: detect a checkout-return search param (e.g. Stripe session
// params) once the backend checkout lands and render
// <Onboarding entry="return" /> for it; until then every landing is
// `prompt` and deriveStage does the work off live status.

import { Onboarding } from '../../components/onboarding/Onboarding'

export default function BillingReturn() {
  return <Onboarding entry="prompt" />
}
