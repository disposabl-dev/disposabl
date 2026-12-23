import { plans, topups } from '@disposabl/legacy-ui/payments'
import { Head } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { PublicPageShell } from '../components/home/PublicPageShell'

export default function PricingPage() {
  const topup = topups[0]

  return (
    <>
      <Head>
        <title>Pricing · Disposabl</title>
        <meta
          name="description"
          content="Simple credit plans for Disposabl: $5 per month for 750 credits, $49 per month for 10,000 credits, or $5 once for 500 extra credits across iPhone, Android, Mac, and the web."
        />
      </Head>
      <PublicPageShell activePage="pricing">
        <section className="ds-pub-hero">
          <h1 className="ds-pub-h1">Simple credit plans</h1>
          <p className="ds-pub-subtitle">One balance across iPhone, Android, Mac, and the web</p>
        </section>

        <section className="ds-pub-pricing-grid" aria-label="Monthly plans">
          {plans.map((plan) => {
            const isPro = plan.id === 'disposabl_factory'
            return (
              <div key={plan.id} className={`ds-pub-plan${isPro ? ' is-recommended' : ''}`}>
                <div className="ds-pub-plan-head">
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                    <DisposablMark size={20} />
                    <h2 className="ds-pub-plan-name">{plan.name}</h2>
                  </div>
                  {isPro ? <span className="ds-pub-plan-tag">Recommended</span> : null}
                </div>

                <div className="ds-pub-plan-price">
                  <span className="ds-pub-plan-amount">${plan.dollars}</span>
                  <span className="ds-pub-plan-cadence">/ month</span>
                </div>

                <p className="ds-pub-plan-detail">
                  {plan.credits.toLocaleString()} credits every month for building, previewing, and
                  shipping apps
                </p>

                <a href="/login" className={isPro ? 'ds-pub-accent-cta' : 'ds-pub-secondary-cta'}>
                  Choose {plan.name}
                </a>
              </div>
            )
          })}
        </section>

        {topup ? (
          <section className="ds-pub-topup-row" aria-label="One-time credit pack">
            <div className="ds-pub-topup-copy">
              <span className="ds-pub-topup-title">Need extra credits?</span>
              <span className="ds-pub-topup-sub">
                Add {topup.credits.toLocaleString()} non-expiring credits once for ${topup.dollars}
              </span>
            </div>
            <a href="/login" className="ds-pub-secondary-cta">
              Buy {topup.credits.toLocaleString()} credits
            </a>
          </section>
        ) : null}

        <p className="ds-pub-pricing-note">
          Credits pay for AI builds, live previews, and instant updates on every device. Cancel or
          switch plans anytime.
        </p>
      </PublicPageShell>
    </>
  )
}
