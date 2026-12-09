// Onboarding overlay, ported from Exact's Onboarding
// (apps/apps/onboarding.contract): full-screen plans / topup /
// connections / local / return stages. Copy is hardcoded English from
// apps/apps/strings/en.json (onboarding.*, agentPrompt.*, connections.*);
// localization skipped per port plan.
//
// Stub boundaries (backend billing/connections do not exist yet):
// - status is the FREE_STATUS const. WIRING: replace with
//   normalizeStatus(useQuery(statusRef, {})) once billing:status lands
//   (S10 lib); the pay button then enables in test mode per Exact gating.
// - checkout/portal taps are inert. WIRING: checkoutRef mutation with
//   newRequestId(), isAllowedBillingUrl(url, 'checkout') check, then
//   One.Linking.open(url) guarded; on success panel -> 'return'.
// - connections are local all-disconnected state. WIRING: statusRef
//   query + per-provider connect/disconnect refs from lib/connections
//   (open returned OAuth url via guarded One.Linking.open), then
//   refresh status. Continue gate already uses requiredConnected.
//
// TODO(S4 follow-up): public-string paths are not copied to dist on web
// and likely blank on native (native only bundles asset imports). Switch
// to `?imagedata` imports (guides-images.md: `import img from
// '/showcase/pocket-chef.jpg?imagedata'`, then <img src={img.src}>) once
// `sharp` is added — it is not installed today, so ?imagedata would
// resolve with zero dimensions and an empty blur placeholder.

import { useState } from 'react'
import type { ReactNode } from 'react'
import { useRouter, useWindowValues } from 'one'
import * as UI from 'one/ui'
import { useCurrent, useDerive } from 'one/values'
import {
  FREE_STATUS,
  PLANS,
  TOPUP,
  billingErrorMessage,
  formatMoney,
  isValidTopupCents,
  type BillingStatus,
  type PlanId,
} from '../../lib/billing'
import {
  disconnectedConnections,
  requiredConnected,
  type ConnectionProvider,
  type ConnectionState,
} from '../../lib/connections'
import { deriveStage, parseTopupInput, type OnboardingEntry, type PanelOverride } from '../../lib/onboarding'
import { pulse } from '../../lib/prefsStorage'
import { RADII, TOKENS } from '../../lib/tokens'
import { AgentPromptCard } from './AgentPromptCard'

const ONE_PLATFORM = process.env.ONE_PLATFORM
const IS_NATIVE_MOBILE = ONE_PLATFORM === 'ios' || ONE_PLATFORM === 'android'

const WIDE_MIN_WIDTH = 900

// Exact en.json strings (apps/apps/strings/en.json).
const COPY = {
  title: "Let's make it real",
  topup: 'Top up credits',
  noExpiry: 'Credits never expire',
  connections: 'Connections',
  last: 'One last thing…',
  connectionCopy:
    'Connect GitHub and Convex to stay in control of your code and data. Completely free.',
  connectionUnavailable: 'Couldn’t connect. Try again.',
  liteCredits: '500 monthly credits',
  factoryCredits: '10,000 monthly credits · Always-on agents',
  payLite: 'Continue with Lite',
  payFactory: 'Continue with Factory',
  addCredits: 'Add credits',
  local: 'Start locally',
  free: 'Free',
  sandbox: 'Stripe test checkout',
  mobileUnavailable: 'In-app purchases are currently unavailable',
  storeAmount: 'Choose an amount available in the store',
  minAmount: 'Minimum $5',
  buildLocal: 'Build on your computer',
  agentSubtitle: 'Paste this into your coding agent to get started locally for free.',
  back: '← Back to plans',
  paymentReturn: 'Payment return',
  paymentReturnBody: 'Confirming your payment. This only takes a moment.',
  checkPaymentStatus: 'Check payment status',
} as const

const CONNECTION_ROWS: { provider: ConnectionProvider; name: string; body: string }[] = [
  { provider: 'github', name: 'GitHub', body: '' },
  { provider: 'convex', name: 'Convex', body: '' },
  { provider: 'apple', name: 'App Store Connect', body: 'Send iOS builds to internal TestFlight.' },
  {
    provider: 'play',
    name: 'Google Play',
    body: 'Send Android builds to internal testing on Google Play.',
  },
]

const PLAN_CREDITS_COPY: Record<PlanId, string> = {
  lite: COPY.liteCredits,
  factory: COPY.factoryCredits,
}

export function Onboarding({
  entry,
  onDismiss,
}: {
  entry?: OnboardingEntry
  onDismiss?: () => void
  onOpenLocalExternal?: never
}) {
  const router = useRouter()
  const { width } = useWindowValues()
  const wide = useCurrent(useDerive(() => width.get() >= WIDE_MIN_WIDTH, [width]))

  const [panel, setPanel] = useState<PanelOverride | null>(null)
  const [selectedPlan, setSelectedPlan] = useState<PlanId>('lite')
  const [amount, setAmount] = useState('5')
  const [busy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connections] = useState<ConnectionState[]>(disconnectedConnections)
  const [connectionError, setConnectionError] = useState<string | null>(null)

  // WIRING: normalizeStatus(useQuery(statusRef, {})) once billing lands.
  const status: BillingStatus = FREE_STATUS

  const stage = deriveStage(entry, status.decision, status.monthlyActive, panel)
  const isTopup = stage === 'topup'
  const parsedCents = parseTopupInput(amount)
  const topupValid = parsedCents !== null && isValidTopupCents(parsedCents)

  // Exact pay gating (onboarding.contract:75,140): mobile never pays in
  // onboarding; only test mode is enabled there (pricing allows live).
  const payDisabled =
    busy || IS_NATIVE_MOBILE || status.mode !== 'test' || (isTopup && !topupValid)

  const close = () => {
    pulse('selection')
    if (onDismiss) onDismiss()
    else void router.push('/')
  }

  const pay = () => {
    pulse('selection')
    // WIRING: checkoutRef({offer, requestId: newRequestId(), amountCents?})
    // -> isAllowedBillingUrl(url, 'checkout') -> guarded Linking.open ->
    // setPanel('return'); on failure setError(billingErrorMessage(code)).
    // Stub (button is disabled at mode 'off', so this is unreachable
    // until billing:status lands): surface the unavailable message.
    setError(billingErrorMessage('BILLING_UNAVAILABLE'))
  }

  const headingStyle: One.CSSProperties = {
    color: TOKENS.ink,
    fontSize: wide ? 28 : 24,
    fontWeight: 700,
    lineHeight: '34px',
    margin: 0,
  } satisfies One.CSSProperties

  const mutedStyle: One.CSSProperties = {
    color: TOKENS.muted,
    fontSize: 15,
    lineHeight: '22px',
    margin: 0,
    whiteSpace: 'normal',
  } satisfies One.CSSProperties

  const payNotes = (
    <>
      {IS_NATIVE_MOBILE ? <p style={{ ...mutedStyle, fontSize: 13 }}>{COPY.mobileUnavailable}</p> : null}
      {!IS_NATIVE_MOBILE && status.mode === 'test' ? (
        <p style={{ ...mutedStyle, fontSize: 13 }}>{COPY.sandbox}</p>
      ) : null}
      {error ? (
        <p role="alert" style={{ ...mutedStyle, fontSize: 13, color: TOKENS.coral }}>
          {error}
        </p>
      ) : null}
    </>
  )

  const payButton = (label: string) => (
    <button
      type="button"
      onClick={pay}
      disabled={payDisabled}
      data-testid="onboarding-pay"
      style={{
        width: '100%',
        minHeight: 48,
        borderRadius: RADII.control,
        border: 0,
        backgroundColor: TOKENS.onboardingPayBg,
        color: TOKENS.onboardingPayText,
        fontSize: 16,
        fontWeight: 600,
        cursor: payDisabled ? 'not-allowed' : 'pointer',
        opacity: payDisabled ? 0.55 : 1,
        boxSizing: 'border-box',
      } satisfies One.CSSProperties}
    >
      {label}
    </button>
  )

  let stageContent: ReactNode

  if (stage === 'local') {
    stageContent = (
      <div
        data-testid="onboarding-local-stage"
        style={{
          width: '100%',
          maxWidth: '30rem',
          marginLeft: 'auto',
          marginRight: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          padding: 18,
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 style={headingStyle}>{COPY.buildLocal}</h1>
          <p style={mutedStyle}>{COPY.agentSubtitle}</p>
        </div>
        <AgentPromptCard variant="full" />
        <button
          type="button"
          aria-label="Back"
          onClick={() => {
            pulse('selection')
            setPanel('plans')
          }}
          style={{
            alignSelf: 'flex-start',
            backgroundColor: 'transparent',
            border: 0,
            color: TOKENS.ink,
            fontSize: 15,
            fontWeight: 600,
            cursor: 'pointer',
            padding: '6px 2px',
          }}
        >
          {COPY.back}
        </button>
      </div>
    )
  } else if (stage === 'return') {
    stageContent = (
      <div
        data-testid="onboarding-return"
        style={{
          width: '100%',
          maxWidth: '30rem',
          marginLeft: 'auto',
          marginRight: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          padding: 18,
          boxSizing: 'border-box',
        }}
      >
        <h1 style={headingStyle}>{COPY.paymentReturn}</h1>
        <p style={mutedStyle}>{COPY.paymentReturnBody}</p>
        <button
          type="button"
          onClick={() => {
            pulse('selection')
            // WIRING: refresh the billing status query (statusRef) and
            // re-derive the stage from the fresh decision.
          }}
          style={{
            width: '100%',
            minHeight: 48,
            borderRadius: RADII.control,
            border: 0,
            backgroundColor: TOKENS.primaryCtaBg,
            color: TOKENS.primaryCtaText,
            fontSize: 16,
            fontWeight: 600,
            cursor: 'pointer',
            boxSizing: 'border-box',
          } satisfies One.CSSProperties}
        >
          {COPY.checkPaymentStatus}
        </button>
      </div>
    )
  } else {
    const connectionsStage = stage === 'connections'
    const stageHeading = connectionsStage
      ? entry === 'connections'
        ? COPY.connections
        : COPY.last
      : isTopup
        ? COPY.topup
        : COPY.title

    stageContent = (
      <div
        style={{
          display: 'flex',
          flexDirection: wide ? 'row' : 'column',
          alignItems: wide ? 'flex-start' : 'stretch',
          gap: wide ? 32 : 16,
          width: '100%',
          maxWidth: '60rem',
          marginLeft: 'auto',
          marginRight: 'auto',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            flex: 1,
            minWidth: 0,
          }}
        >
          {wide ? (
            <img
              src={connectionsStage ? '/onboarding/connections.jpg' : '/onboarding/launch.jpg'}
              alt=""
              aria-hidden="true"
              style={{
                width: '100%',
                height: 280,
                maxWidth: 280,
                borderRadius: 18,
                objectFit: 'cover',
                display: 'block',
              } satisfies One.CSSProperties}
            />
          ) : null}
          <h1 style={headingStyle}>{stageHeading}</h1>
          {isTopup ? <p style={mutedStyle}>{COPY.noExpiry}</p> : null}
          {connectionsStage ? <p style={mutedStyle}>{COPY.connectionCopy}</p> : null}
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            flex: 1,
            minWidth: 0,
          }}
        >
          {connectionsStage ? (
            <>
              {CONNECTION_ROWS.map((row) => {
                const state = connections.find((c) => c.provider === row.provider)
                const connected = state?.connected === true
                return (
                  <div
                    key={row.provider}
                    data-testid={`connection-${row.provider}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 11,
                      padding: 12,
                      borderRadius: RADII.card,
                      border: `1px solid ${TOKENS.line}`,
                      backgroundColor: TOKENS.surface,
                      boxSizing: 'border-box',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
                      <span style={{ fontSize: 16, fontWeight: 600, color: TOKENS.ink }}>{row.name}</span>
                      {connected ? (
                        <span style={{ fontSize: 13, color: TOKENS.muted }}>{state?.accountLabel ?? 'Connected'}</span>
                      ) : row.body ? (
                        <span style={{ fontSize: 13, color: TOKENS.muted, whiteSpace: 'normal' }}>{row.body}</span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      aria-label={`${connected ? 'Disconnect' : 'Connect'} ${row.name}`}
                      onClick={() => {
                        pulse('selection')
                        setConnectionError(null)
                        // WIRING: per-provider connect/disconnect refs from
                        // lib/connections; open returned OAuth url via
                        // guarded One.Linking.open, then refresh status.
                      }}
                      style={{
                        minHeight: 36,
                        paddingLeft: 14,
                        paddingRight: 14,
                        borderRadius: RADII.control,
                        border: `1px solid ${TOKENS.line}`,
                        backgroundColor: TOKENS.surface,
                        color: TOKENS.ink,
                        fontSize: 14,
                        fontWeight: 600,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {connected ? 'Disconnect' : 'Connect'}
                    </button>
                  </div>
                )
              })}
              <button
                type="button"
                onClick={() => {
                  pulse('selection')
                  if (onDismiss) onDismiss()
                  else void router.push('/apps')
                }}
                disabled={!requiredConnected(connections)}
                data-testid="onboarding-connections-continue"
                style={{
                  width: '100%',
                  minHeight: 48,
                  borderRadius: RADII.control,
                  border: 0,
                  backgroundColor: TOKENS.primaryCtaBg,
                  color: TOKENS.primaryCtaText,
                  fontSize: 16,
                  fontWeight: 600,
                  cursor: requiredConnected(connections) ? 'pointer' : 'not-allowed',
                  opacity: requiredConnected(connections) ? 1 : 0.55,
                  boxSizing: 'border-box',
                } satisfies One.CSSProperties}
              >
                Continue
              </button>
              {connectionError ? (
                <p role="status" style={{ ...mutedStyle, fontSize: 13 }}>
                  {connectionError}
                </p>
              ) : null}
            </>
          ) : isTopup ? (
            <>
              <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {TOPUP.packs.map((cents) => {
                  const pressed = parsedCents === cents
                  return (
                    <button
                      key={cents}
                      type="button"
                      aria-pressed={pressed}
                      aria-label={formatMoney(cents)}
                      data-testid={`onboarding-topup-pack-${cents}`}
                      onClick={() => {
                        pulse('selection')
                        setAmount(formatMoney(cents).slice(1))
                      }}
                      style={{
                        minHeight: 38,
                        paddingLeft: 14,
                        paddingRight: 14,
                        borderRadius: RADII.pill,
                        border: `1px solid ${pressed ? TOKENS.coral : TOKENS.line}`,
                        backgroundColor: pressed ? TOKENS.surfaceSubtle : TOKENS.surface,
                        color: TOKENS.ink,
                        fontSize: 14,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {formatMoney(cents)}
                    </button>
                  )
                })}
              </div>
              {IS_NATIVE_MOBILE ? null : (
                <>
                  <label
                    htmlFor="onboarding-topup-amount"
                    style={{ fontSize: 13, fontWeight: 600, color: TOKENS.ink }}
                  >
                    Custom amount
                  </label>
                  <UI.Input
                    id="onboarding-topup-amount"
                    aria-label="Custom amount"
                    data-testid="onboarding-topup-input"
                    value={amount}
                    onValueChange={setAmount}
                    inputMode="decimal"
                    placeholder="5"
                    style={{
                      width: '100%',
                      minHeight: 42,
                      boxSizing: 'border-box',
                      borderRadius: RADII.field,
                      border: `1px solid ${TOKENS.line}`,
                      backgroundColor: TOKENS.surface,
                      color: TOKENS.ink,
                      paddingLeft: 12,
                      paddingRight: 12,
                      fontSize: 15,
                    } satisfies One.CSSProperties}
                  />
                </>
              )}
              <p style={{ ...mutedStyle, fontSize: 13 }}>
                {topupValid && parsedCents !== null
                  ? `${parsedCents} credits`
                  : IS_NATIVE_MOBILE && parsedCents !== null && parsedCents >= TOPUP.minCents
                    ? COPY.storeAmount
                    : COPY.minAmount}
              </p>
              {payButton(COPY.addCredits)}
              {payNotes}
            </>
          ) : (
            <>
              {(['lite', 'factory'] as PlanId[]).map((plan) => {
                const selected = selectedPlan === plan
                return (
                  <button
                    key={plan}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`onboarding-plan-${plan}`}
                    onClick={() => {
                      pulse('selection')
                      setSelectedPlan(plan)
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      textAlign: 'start' as const,
                      gap: 10,
                      width: '100%',
                      minHeight: 56,
                      padding: '14px 16px',
                      boxSizing: 'border-box',
                      borderRadius: RADII.card,
                      border: selected ? `2px solid ${TOKENS.coral}` : `1px solid ${TOKENS.line}`,
                      backgroundColor: selected ? TOKENS.surfaceSubtle : TOKENS.surface,
                      color: TOKENS.ink,
                      cursor: 'pointer',
                    } satisfies One.CSSProperties}
                  >
                    <span
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        flex: 1,
                        minWidth: 0,
                        alignItems: 'flex-start',
                      }}
                    >
                      <span style={{ fontSize: 16, fontWeight: 600, color: TOKENS.ink }}>
                        {PLANS[plan].label}
                      </span>
                      <span style={{ fontSize: 13, color: TOKENS.muted, whiteSpace: 'normal' }}>
                        {PLAN_CREDITS_COPY[plan]}
                      </span>
                    </span>
                    <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                      <span style={{ fontSize: 22, fontWeight: 700, color: TOKENS.ink }}>
                        {formatMoney(PLANS[plan].priceCents)}
                      </span>
                      <span style={{ fontSize: 13, color: TOKENS.muted }}>per month</span>
                    </span>
                  </button>
                )
              })}
              {payButton(selectedPlan === 'lite' ? COPY.payLite : COPY.payFactory)}
              {payNotes}
              <button
                type="button"
                data-testid="onboarding-local"
                onClick={() => {
                  pulse('selection')
                  setPanel('local')
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  width: '100%',
                  minHeight: 44,
                  borderRadius: RADII.control,
                  border: `1px solid ${TOKENS.line}`,
                  backgroundColor: TOKENS.surface,
                  color: TOKENS.ink,
                  fontSize: 15,
                  fontWeight: 600,
                  cursor: 'pointer',
                  boxSizing: 'border-box',
                }}
              >
                {COPY.local}
                <span style={{ color: TOKENS.muted, fontWeight: 400 }}>{COPY.free}</span>
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <section
      data-testid="onboarding"
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100dvh',
        width: '100%',
        boxSizing: 'border-box',
        backgroundColor: TOKENS.paper,
        color: TOKENS.ink,
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      } satisfies One.CSSProperties}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 58,
          paddingTop: 8,
          paddingBottom: 8,
          paddingLeft: 22,
          paddingRight: 22,
          boxSizing: 'border-box',
        }}
      >
        <span style={{ fontSize: 17, fontWeight: 700, color: TOKENS.ink }}>Disposabl</span>
        <button
          type="button"
          aria-label="Close"
          onClick={close}
          style={{
            width: 44,
            height: 44,
            minWidth: 44,
            minHeight: 44,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'transparent',
            border: 0,
            color: TOKENS.ink,
            fontSize: 15,
            fontWeight: 600,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          Close
        </button>
      </div>
      <div
        style={{
          width: '100%',
          maxWidth: '60rem',
          marginLeft: 'auto',
          marginRight: 'auto',
          boxSizing: 'border-box',
          paddingLeft: wide ? 28 : 20,
          paddingRight: wide ? 28 : 20,
          paddingTop: wide ? 40 : 12,
          paddingBottom: wide ? 28 : 92,
        } satisfies One.CSSProperties}
      >
        {stageContent}
      </div>
    </section>
  )
}
