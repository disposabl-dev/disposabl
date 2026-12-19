import { plans, topups } from '@disposabl/kit/payments'
import { Head, Link } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { Glyph, PlatformIcon } from '../components/design/Icons'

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
      <main
        style={{
          minHeight: '100vh',
          backgroundColor: 'light-dark(#f7f7f8, #000000)',
          color: 'light-dark(#111113, #f4f4f6)',
          fontFamily: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
          padding: '28px 20px 64px',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            maxWidth: 840,
            marginInline: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 40,
          }}
        >
          <header
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <Link
              href="/"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 9,
                textDecoration: 'none',
                color: 'inherit',
                fontWeight: 750,
                fontSize: 17,
              }}
            >
              <DisposablMark size={26} />
              <span>Disposabl</span>
            </Link>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <Link
                href="/downloads"
                style={{
                  textDecoration: 'none',
                  color: 'light-dark(#3b4658, #b2b7c3)',
                  fontSize: 13.5,
                  fontWeight: 600,
                }}
              >
                Downloads
              </Link>
              <Link
                href="/sign-in"
                style={{
                  textDecoration: 'none',
                  padding: '8px 16px',
                  borderRadius: 999,
                  backgroundColor: 'light-dark(#0f172a, #f5f3ee)',
                  color: 'light-dark(#ffffff, #0a0b0e)',
                  fontSize: 13.5,
                  fontWeight: 650,
                }}
              >
                Open Studio
              </Link>
            </div>
          </header>

          <section
            style={{
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 14,
            }}
          >
            <h1
              style={{
                margin: 0,
                fontSize: 'clamp(30px, 5vw, 44px)',
                fontWeight: 750,
                letterSpacing: '-0.035em',
                lineHeight: 1.1,
                textWrap: 'balance',
              }}
            >
              Simple credits. Every platform.
            </h1>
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
                  style={{
                    padding: 24,
                    borderRadius: 24,
                    backgroundColor: 'light-dark(#ffffff, #0b0b0c)',
                    border: isPro
                      ? '1px solid light-dark(rgba(201,51,34,0.42), rgba(255,107,87,0.48))'
                      : '1px solid light-dark(rgba(21,37,32,0.1), rgba(242,240,234,0.12))',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 18,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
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
                          fontWeight: 700,
                          padding: '3px 9px',
                          borderRadius: 999,
                          backgroundColor: 'light-dark(#ffede9, #2b1411)',
                          color: 'light-dark(#c93322, #ff6b57)',
                        }}
                      >
                        13× cr
                      </span>
                    ) : null}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 3 }}>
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
                    <span style={{ fontSize: 14, color: 'light-dark(#5b6575, #848b99)' }}>/mo</span>
                  </div>

                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      fontSize: 14.5,
                      fontWeight: 650,
                      fontVariantNumeric: 'tabular-nums',
                      color: 'light-dark(#3b4658, #b2b7c3)',
                      flex: 1,
                    }}
                  >
                    <Glyph name="credit" size={15} color="light-dark(#c93322, #ff6b57)" />
                    <span>{plan.credits.toLocaleString()} cr/mo</span>
                  </div>

                  <Link
                    href="/sign-in"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minHeight: 44,
                      borderRadius: 14,
                      textDecoration: 'none',
                      fontWeight: 650,
                      fontSize: 14,
                      backgroundColor: isPro
                        ? 'light-dark(#c93322, #d9412e)'
                        : 'light-dark(#152520, #f3f1ec)',
                      color: isPro ? '#ffffff' : 'light-dark(#ffffff, #0c1411)',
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
                style={{
                  padding: 24,
                  borderRadius: 24,
                  backgroundColor: 'light-dark(#ffffff, #0b0b0c)',
                  border: '1px solid light-dark(rgba(21,37,32,0.1), rgba(242,240,234,0.12))',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 18,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <strong style={{ fontSize: 17, letterSpacing: '-0.015em' }}>Top-Up</strong>
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      padding: '3px 9px',
                      borderRadius: 999,
                      backgroundColor: 'light-dark(#f0ede6, #1d1f26)',
                      color: 'light-dark(#3b4658, #b2b7c3)',
                    }}
                  >
                    Once
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'baseline', gap: 3 }}>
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
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 14.5,
                    fontWeight: 650,
                    fontVariantNumeric: 'tabular-nums',
                    color: 'light-dark(#3b4658, #b2b7c3)',
                    flex: 1,
                  }}
                >
                  <Glyph name="credit" size={15} color="light-dark(#c93322, #ff6b57)" />
                  <span>{pack.credits.toLocaleString()} cr</span>
                </div>

                <Link
                  href="/sign-in"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 44,
                    borderRadius: 14,
                    textDecoration: 'none',
                    fontWeight: 650,
                    fontSize: 14,
                    border: '1px solid light-dark(rgba(15,23,42,0.16), rgba(255,255,255,0.18))',
                    color: 'inherit',
                  }}
                >
                  Buy 500 cr
                </Link>
              </div>
            ))}
          </section>

          <footer
            style={{
              display: 'flex',
              justifyContent: 'center',
              flexWrap: 'wrap',
              gap: 18,
              fontSize: 13,
              color: 'light-dark(#5b6575, #848b99)',
              paddingTop: 4,
            }}
          >
            <Link href="/legal/terms-of-use" style={{ color: 'inherit' }}>
              Terms of Use
            </Link>
            <Link href="/legal/privacy" style={{ color: 'inherit' }}>
              Privacy Policy
            </Link>
            <Link href="/changelog" style={{ color: 'inherit' }}>
              Changelog
            </Link>
          </footer>
        </div>
      </main>
    </>
  )
}
