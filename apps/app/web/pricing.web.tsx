import { plans, topups } from '../../../payments'
import { Head } from 'one'
import { DisposablMark } from '../components/design/Brand'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_H1_CLASS,
  PUB_HERO_CLASS,
  PUB_SECONDARY_CTA_CLASS,
  PUB_SUBTITLE_CLASS,
  PublicPageShell,
} from '../components/home/PublicPageShell'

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
        <section className={PUB_HERO_CLASS}>
          <h1 className={PUB_H1_CLASS}>Simple credit plans</h1>
          <p className={PUB_SUBTITLE_CLASS}>One balance across iPhone, Android, Mac, and the web</p>
        </section>

        <section
          className="w-full max-w-[760px] mx-auto grid grid-cols-[repeat(auto-fit,minmax(min(290px,100%),1fr))] gap-5"
          aria-label="Monthly plans"
        >
          {plans.map((plan) => {
            const isPro = plan.id === 'disposabl_factory'
            return (
              <div
                key={plan.id}
                className={`p-6 rounded-2xl bg-ds-surface border flex flex-col gap-5 ${
                  isPro ? 'border-ds-border-strong' : 'border-ds-border'
                }`}
              >
                <div className="flex flex-row items-baseline justify-between gap-3">
                  <div className="inline-flex items-center gap-[9px]">
                    <DisposablMark size={20} />
                    <h2 className="m-0 font-display text-xl font-medium text-ds-ink">
                      {plan.name}
                    </h2>
                  </div>
                  {isPro ? (
                    <span className="text-xs font-medium text-ds-accent">Recommended</span>
                  ) : null}
                </div>

                <div className="flex flex-row items-baseline gap-1">
                  <span className="font-display text-5xl font-medium tracking-[-0.025em] leading-none tabular-nums text-ds-ink">
                    ${plan.dollars}
                  </span>
                  <span className="text-sm text-ds-ink-muted">/ month</span>
                </div>

                <p className="m-0 text-sm leading-[1.55] text-ds-ink-secondary tabular-nums flex-1">
                  {plan.credits.toLocaleString()} credits every month for building, previewing, and
                  shipping apps
                </p>

                <a href="/login" className={isPro ? PUB_ACCENT_CTA_CLASS : PUB_SECONDARY_CTA_CLASS}>
                  Choose {plan.name}
                </a>
              </div>
            )
          })}
        </section>

        {topup ? (
          <section
            className="w-full max-w-[760px] mx-auto py-5 border-y border-ds-border flex flex-row flex-wrap items-center justify-between gap-x-5 gap-y-3"
            aria-label="One-time credit pack"
          >
            <div className="flex flex-col gap-1">
              <span className="text-base font-medium text-ds-ink">Need extra credits?</span>
              <span className="text-sm text-ds-ink-secondary tabular-nums">
                Add {topup.credits.toLocaleString()} non-expiring credits once for ${topup.dollars}
              </span>
            </div>
            <a href="/login" className={PUB_SECONDARY_CTA_CLASS}>
              Buy {topup.credits.toLocaleString()} credits
            </a>
          </section>
        ) : null}

        <p className="mx-auto my-0 max-w-[560px] text-center text-sm leading-[1.55] text-ds-ink-muted">
          Credits pay for AI builds, live previews, and instant updates on every device. Cancel or
          switch plans anytime.
        </p>
      </PublicPageShell>
    </>
  )
}
