// Pricing page content, ported from Exact's PricingContent
// (apps/apps/pricing.contract:38-127). Billing state is a local
// FREE_STATUS placeholder — no Convex calls yet (no provider in One yet).
//
// Later wiring (S10 backend/auth): replace the useState below with
// `normalizeStatus(useQuery(statusRef))` and signedIn from auth; ctaFor
// already returns checkout/portal/current actions for the signed-in
// branches, and the active-plan banner + top-up CTA render from status.

import { useState, type ReactNode } from 'react'
import { Link } from 'one'
import { One } from 'one'
import {
  FREE_STATUS,
  PLANS,
  TOPUP,
  ctaFor,
  formatMoney,
  type BillingOffer,
  type BillingStatus,
} from '../../lib/billing'
import { pulse } from '../../lib/prefsStorage'
import { RADII, TOKENS } from '../../lib/tokens'

const AGENT_PROMPT_TEXT =
  'Help me understand what Disposabl (bunx create-disposabl-app@latest) offers and ask me what I want to build.'

const FEATURES = {
  local: ['Use your own coding agent', 'Web, mobile, desktop & AI agents', 'Your own GitHub & Convex'],
  lite: ['Hosted cloud coding agents', 'Live preview & production deploys', 'Top up anytime from $5'],
  factory: ['Always-on cloud agents', 'Live preview & production deploys', 'Top up anytime from $5'],
} as const

const FAQ = [
  {
    q: 'How do credits work?',
    a: 'Cloud agents use credits based on active run time. Monthly credits refresh each cycle, and top-ups never expire.',
  },
  {
    q: 'Who owns my code and data?',
    a: 'You do. Disposabl connects directly to your GitHub and Convex accounts.',
  },
  {
    q: 'Can I build locally for free?',
    a: 'Yes. Copy the prompt above into Claude Code, Codex, Antigravity, Cursor, or any coding agent to build locally for free.',
  },
] as const

const rootStyle = {
  width: '100%',
  maxWidth: '1120px',
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 20,
  paddingRight: 20,
  paddingTop: 40,
  paddingBottom: 'calc(64px + env(safe-area-inset-bottom, 0px))',
  color: TOKENS.ink,
} satisfies One.CSSProperties

const heroStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  gap: 12,
  maxWidth: '42rem',
  marginLeft: 'auto',
  marginRight: 'auto',
} satisfies One.CSSProperties

const titleStyle = {
  fontSize: 38,
  fontWeight: 700,
  lineHeight: '44px',
  letterSpacing: '-0.03em',
  margin: 0,
} satisfies One.CSSProperties

const subtitleStyle = {
  color: TOKENS.muted,
  fontSize: 16,
  lineHeight: '24px',
  margin: 0,
} satisfies One.CSSProperties

const gridStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  gap: 20,
  alignItems: 'stretch',
  marginTop: 36,
} satisfies One.CSSProperties

const cardStyle = {
  flexGrow: 1,
  flexBasis: '260px',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  boxSizing: 'border-box',
  paddingTop: 24,
  paddingBottom: 24,
  paddingLeft: 22,
  paddingRight: 22,
  borderRadius: 20,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
} satisfies One.CSSProperties

const popularCardStyle = {
  ...cardStyle,
  border: `1px solid ${TOKENS.ink}`,
  boxShadow: '0 18px 44px light-dark(#101a3212, #00000080)',
} satisfies One.CSSProperties

const tierNameStyle = {
  fontSize: 19,
  fontWeight: 700,
  lineHeight: '25px',
  margin: 0,
} satisfies One.CSSProperties

const badgeStyle = {
  fontSize: 12,
  fontWeight: 650,
  color: TOKENS.coral,
  paddingTop: 3,
  paddingBottom: 3,
  paddingLeft: 9,
  paddingRight: 9,
  borderRadius: RADII.pill,
  backgroundColor: TOKENS.surfaceSubtle,
  flexShrink: 0,
} satisfies One.CSSProperties

const priceStyle = {
  fontSize: 36,
  fontWeight: 750,
  lineHeight: '40px',
  letterSpacing: '-0.03em',
} satisfies One.CSSProperties

const periodStyle = {
  color: TOKENS.muted,
  fontSize: 14,
} satisfies One.CSSProperties

const sublineStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
} satisfies One.CSSProperties

const featureRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'flex-start',
  gap: 9,
} satisfies One.CSSProperties

const featureTextStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  lineHeight: '20px',
  flex: 1,
  minWidth: 0,
} satisfies One.CSSProperties

const ctaPrimaryStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  minHeight: 44,
  boxSizing: 'border-box',
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.ink}`,
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  fontSize: 14,
  fontWeight: 600,
  textDecoration: 'none',
  marginTop: 'auto',
} satisfies One.CSSProperties

const ctaSecondaryStyle = {
  ...ctaPrimaryStyle,
  backgroundColor: 'transparent',
  color: TOKENS.ink,
} satisfies One.CSSProperties

const noticeStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
  textAlign: 'center',
  marginTop: 20,
  marginBottom: 0,
} satisfies One.CSSProperties

const topupBandStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 16,
  width: '100%',
  boxSizing: 'border-box',
  paddingTop: 18,
  paddingBottom: 18,
  paddingLeft: 22,
  paddingRight: 22,
  marginTop: 28,
  borderRadius: 16,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
} satisfies One.CSSProperties

const ratePillStyle = {
  fontSize: 12.5,
  fontWeight: 600,
  color: TOKENS.ink,
  paddingTop: 7,
  paddingBottom: 7,
  paddingLeft: 13,
  paddingRight: 13,
  borderRadius: RADII.pill,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  flexShrink: 1,
  minWidth: 0,
  textAlign: 'center',
} satisfies One.CSSProperties

const faqItemStyle = {
  borderBottom: `1px solid ${TOKENS.lineSubtle}`,
} satisfies One.CSSProperties

const faqButtonStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  minHeight: 48,
  paddingTop: 10,
  paddingBottom: 10,
  paddingLeft: 2,
  paddingRight: 2,
  backgroundColor: 'transparent',
  border: 'none',
  color: TOKENS.ink,
  fontSize: 15,
  fontWeight: 600,
  textAlign: 'start',
  cursor: 'pointer',
} satisfies One.CSSProperties

const faqAnswerStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  lineHeight: '22px',
  marginTop: 0,
  marginBottom: 14,
} satisfies One.CSSProperties

export function PricingTierCard({
  name,
  badge,
  price,
  period,
  subline,
  features,
  popular = false,
  children,
}: {
  name: string
  badge?: string
  price: string
  period: string
  subline: string
  features: readonly string[]
  popular?: boolean
  children?: ReactNode
}) {
  return (
    <div style={popular ? popularCardStyle : cardStyle}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <h2 style={tierNameStyle}>{name}</h2>
        {badge ? <span style={badgeStyle}>{badge}</span> : null}
      </div>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
        <span style={priceStyle}>{price}</span>
        <span style={periodStyle}>{period}</span>
      </div>
      <p style={{ ...sublineStyle, margin: 0 }}>{subline}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, flex: 1 }}>
        {features.map((feature) => (
          <div key={feature} style={featureRowStyle}>
            <svg
              width={15}
              height={15}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ flexShrink: 0, marginTop: 2, color: popular ? TOKENS.coral : TOKENS.ink }}
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
            <span style={featureTextStyle}>{feature}</span>
          </div>
        ))}
      </div>
      {children}
    </div>
  )
}

function AgentPromptCopyButton() {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await One.Clipboard.setString(AGENT_PROMPT_TEXT)
    } catch {
      // Clipboard unavailable — nothing to do (button still reads as a copy affordance).
    }
    setCopied(true)
    pulse('success')
    setTimeout(() => setCopied(false), 2000)
  }
  return (
    <button
      type="button"
      onClick={copy}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        minHeight: 44,
        boxSizing: 'border-box',
        paddingLeft: 16,
        paddingRight: 16,
        borderRadius: RADII.control,
        border: `1px solid ${TOKENS.line}`,
        backgroundColor: TOKENS.surfaceSubtle,
        color: TOKENS.ink,
        fontSize: 14,
        fontWeight: 600,
        cursor: 'pointer',
        marginTop: 'auto',
      }}
    >
      {copied ? 'Copied' : 'Copy agent prompt'}
    </button>
  )
}

export function Pricing() {
  // S2 state: no auth/billing backend wired yet (see header note).
  const [status] = useState<BillingStatus>(FREE_STATUS)
  const signedIn = false
  const paymentsEnabled = false
  const [openFaq, setOpenFaq] = useState(0)

  const planCta = (offer: BillingOffer) => ctaFor(status, offer, signedIn, paymentsEnabled)
  const topupCta = ctaFor(status, { kind: 'topup', amountCents: TOPUP.minCents }, signedIn, paymentsEnabled)
  const activePlan = status.monthlyActive ? status.planId : null

  return (
    <section data-testid="public-pricing" style={rootStyle}>
      <div style={heroStyle}>
        <h1 style={titleStyle}>Simple pricing</h1>
        <p style={subtitleStyle}>Free locally. Pay only when you run cloud agents.</p>
        {status.monthlyActive ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              marginTop: 6,
              paddingTop: 7,
              paddingBottom: 7,
              paddingLeft: 14,
              paddingRight: 14,
              borderRadius: RADII.pill,
              border: `1px solid ${TOKENS.line}`,
              backgroundColor: TOKENS.surface,
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 600 }}>
              {activePlan === 'factory' ? 'Active plan: Factory' : 'Active plan: Lite'}
            </span>
          </div>
        ) : null}
      </div>

      <div style={gridStyle}>
        <PricingTierCard
          name="Local"
          badge="Free"
          price="$0"
          period="/ forever"
          subline="Unlimited local builds"
          features={FEATURES.local}
        >
          <AgentPromptCopyButton />
        </PricingTierCard>

        {(['lite', 'factory'] as const).map((plan) => {
          const cta = planCta({ kind: 'plan', plan })
          const label = cta.label
          return (
            <PricingTierCard
              key={plan}
              name={PLANS[plan].label}
              badge={activePlan === plan ? 'Current plan' : plan === 'lite' ? 'Popular' : undefined}
              price={formatMoney(PLANS[plan].priceCents)}
              period="/ mo"
              subline={`${PLANS[plan].credits.toLocaleString('en-US')} monthly credits`}
              features={FEATURES[plan]}
              popular={plan === 'lite'}
            >
              {cta.action === 'sign-in' ? (
                <Link href="/sign-in" style={plan === 'lite' ? ctaPrimaryStyle : ctaSecondaryStyle}>
                  {label}
                </Link>
              ) : (
                <button
                  type="button"
                  disabled={cta.action === 'disabled' || cta.action === 'current'}
                  style={plan === 'lite' ? ctaPrimaryStyle : ctaSecondaryStyle}
                >
                  {label}
                </button>
              )}
            </PricingTierCard>
          )
        })}
      </div>

      <p role="status" data-testid="pricing-notice" style={noticeStyle}>
        Billing is currently disabled.
      </p>

      <div style={topupBandStyle}>
        <div style={{ minWidth: 0, flex: 1, flexBasis: '240px' }}>
          <h2 style={{ fontSize: 15, fontWeight: 650, margin: 0 }}>Top-up credits</h2>
          <p style={{ color: TOKENS.muted, fontSize: 13.5, lineHeight: '20px', marginTop: 4, marginBottom: 0 }}>
            Add non-expiring credits anytime on Lite or Factory.
          </p>
        </div>
        {status.monthlyActive ? (
          topupCta.action === 'sign-in' ? (
            <Link href="/sign-in" style={ctaPrimaryStyle}>
              {topupCta.label}
            </Link>
          ) : (
            <button type="button" disabled={topupCta.action === 'disabled'} style={ctaPrimaryStyle}>
              {topupCta.label}
            </button>
          )
        ) : (
          <span style={ratePillStyle}>$5 = 500 credits · Never expire</span>
        )}
      </div>

      <div style={{ width: '100%', maxWidth: '44rem', marginLeft: 'auto', marginRight: 'auto', marginTop: 44 }}>
        <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>FAQ</h2>
        <div style={{ marginTop: 12 }}>
          {FAQ.map((item, i) => {
            const index = i + 1
            const open = openFaq === index
            return (
              <div key={item.q} style={faqItemStyle}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenFaq(open ? 0 : index)}
                  style={faqButtonStyle}
                >
                  <span style={{ flex: 1, minWidth: 0 }}>{item.q}</span>
                  <svg
                    width={16}
                    height={16}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    style={{
                      flexShrink: 0,
                      transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
                      transition: 'transform 180ms ease',
                    }}
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
                {open ? <p style={faqAnswerStyle}>{item.a}</p> : null}
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
