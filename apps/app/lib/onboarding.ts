import type { BillingDecision } from './billing'

// Pure onboarding helpers (S9): stage derivation + top-up amount parsing.
// Kept out of components/onboarding/Onboarding.tsx so one/test can import
// them without pulling in the `one` runtime. Type-only billing import.

export type OnboardingEntry = 'prompt' | 'topup' | 'connections' | 'plans' | 'return'
export type OnboardingStage = 'plans' | 'topup' | 'connections' | 'local' | 'return'
export type PanelOverride = OnboardingStage

/**
 * Stage derivation mirroring Exact onboarding.contract:44, plus the One
 * `return` entry (Exact had no such entry; its post-checkout return
 * stage was panel-driven only):
 *
 *   panel override wins; entry 'connections' -> connections;
 *   decision 'topup', or entry 'topup' with an active subscription ->
 *   topup; entry 'prompt' with decision 'ready' -> connections;
 *   entry 'return' -> return; otherwise plans.
 *
 * Note: entry 'topup' for a user with no active subscription falls
 * through to 'plans' (they must subscribe before topping up), exactly
 * as Exact behaves.
 */
export function deriveStage(
  entry: OnboardingEntry | null | undefined,
  decision: BillingDecision | null | undefined,
  monthlyActive: boolean,
  panelOverride: PanelOverride | null = null,
): OnboardingStage {
  if (panelOverride) return panelOverride
  if (entry === 'connections') return 'connections'
  if (decision === 'topup' || (entry === 'topup' && monthlyActive)) return 'topup'
  if (entry === 'prompt' && decision === 'ready') return 'connections'
  if (entry === 'return') return 'return'
  return 'plans'
}

/**
 * Parse a dollar-string top-up input to exact integer cents.
 * Accepts digits with an optional 1-2 digit fraction ('5' -> 500,
 * '5.50' -> 550); rejects empty/garbage and >2 decimal places
 * ('5.005' -> null). A successful parse is NOT validity: '4.99' parses
 * to 499 and isValidTopupCents (lib/billing) rejects it separately.
 * Mirrors Exact onboarding.contract:46-49 (parseNumber + exact-cent
 * check) and cli/billing.mjs amount parsing.
 */
export function parseTopupInput(s: string): number | null {
  const trimmed = s.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null
  const [whole, fractional = ''] = trimmed.split('.')
  const cents = Number(whole) * 100 + Number(fractional.padEnd(2, '0'))
  return Number.isSafeInteger(cents) ? cents : null
}
