import { plans, topups } from '@disposabl/kit/payments'
import { Head, Link } from 'one'
import { Glyph, PlatformIcon } from '../components/design/Icons'
import { PublicPageShell } from '../components/home/PublicPageShell'

export default function PricingPage() {
  return (
    <>
      <Head>
        <title>Pricing — Simple Credits &amp; Plans · Disposabl</title>
        <meta
          name="description"
          content="Simple, transparent pricing for Disposabl: $5/month for 750 credits, $49/month for 10,000 credits, or $5 one-time 500-credit top-up across Web, iPhone, iPhone Duo, Android, and macOS."
        />
      </Head>
      <PublicPageShell activePage="pricing">
        <section className="ds-pub-hero">
          <h1 className="ds-pub-h1">Simple credits. Every platform.</h1>
          <div
            aria-label="Web, iOS, Android, and macOS"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 14,
              opacity: 0.78,
            }}
          >
            <PlatformIcon platform="web" size={18} />
            <PlatformIcon platform="ios" size={18} />
            <PlatformIcon platform="android" size={18} />
            <PlatformIcon platform="macos" size={18} />
          </div>
        </section>

        <section
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
            gap: 14,
          }}
        >
          {plans.map((plan) => {
            const isPro = plan.id === 'disposabl_factory'
            return (
              <div
                key={plan.id}
                className="ds-pub-card"
                style={{
                  padding: 24,
                  borderRadius: 20,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 18,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <strong style={{ fontSize: 17, letterSpacing: '-0.015em' }}>{plan.name}</strong>
                  {isPro ? (
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 650,
                        padding: '3px 9px',
                        borderRadius: 999,
                        backgroundColor: 'light-dark(#f2f2f4, #18181c)',
                        color: 'light-dark(#3f3f46, #d4d4d8)',
                      }}
                    >
                      13× cr
                    </span>
                  ) : null}
                </div>

                <div
                  style={{ display: 'flex', flexDirection: 'row', alignItems: 'baseline', gap: 3 }}
                >
                  <span
                    style={{
                      fontSize: 42,
                      fontWeight: 750,
                      letterSpacing: '-0.035em',
                      lineHeight: 1,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    ${plan.dollars}
                  </span>
                  <span style={{ fontSize: 14, color: 'light-dark(#71717a, #a1a1aa)' }}>/mo</span>
                </div>

                <div
                  style={{
                    display: 'inline-flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 14.5,
                    fontWeight: 650,
                    fontVariantNumeric: 'tabular-nums',
                    color: 'light-dark(#52525b, #a1a1aa)',
                    flex: 1,
                  }}
                >
                  <Glyph name="credit" size={15} />
                  <span>{plan.credits.toLocaleString()} cr/mo</span>
                </div>

                <Link
                  href="/sign-in"
                  className="ds-pub-pill-primary"
                  style={{
                    minHeight: 44,
                    borderRadius: 14,
                    fontSize: 14,
                  }}
                >
                  Get {plan.name}
                </Link>
              </div>
            )
          })}

          {topups.map((pack) => (
            <div
              key={pack.id}
              className="ds-pub-card"
              style={{
                padding: 24,
                borderRadius: 20,
                display: 'flex',
                flexDirection: 'column',
                gap: 18,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <strong style={{ fontSize: 17, letterSpacing: '-0.015em' }}>Top-Up</strong>
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 650,
                    padding: '3px 9px',
                    borderRadius: 999,
                    backgroundColor: 'light-dark(#f2f2f4, #18181c)',
                    color: 'light-dark(#3f3f46, #d4d4d8)',
                  }}
                >
                  Once
                </span>
              </div>

              <div
                style={{ display: 'flex', flexDirection: 'row', alignItems: 'baseline', gap: 3 }}
              >
                <span
                  style={{
                    fontSize: 42,
                    fontWeight: 750,
                    letterSpacing: '-0.035em',
                    lineHeight: 1,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  ${pack.dollars}
                </span>
              </div>

              <div
                style={{
                  display: 'inline-flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 7,
                  fontSize: 14.5,
                  fontWeight: 650,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'light-dark(#52525b, #a1a1aa)',
                  flex: 1,
                }}
              >
                <Glyph name="credit" size={15} />
                <span>{pack.credits.toLocaleString()} cr</span>
              </div>

              <Link
                href="/sign-in"
                className="ds-pub-pill-secondary"
                style={{
                  minHeight: 44,
                  borderRadius: 14,
                  fontSize: 14,
                }}
              >
                Buy 500 cr
              </Link>
            </div>
          ))}
        </section>
      </PublicPageShell>
    </>
  )
}
