import { SeoHead } from '@disposabl/kit/client/seo'
import {
  buildBreadcrumbLd,
  buildSoftwareApplicationLd,
  buildWebPageLd,
  toAbsoluteUrl,
} from '@disposabl/kit/client/seo/schema'
import { plans, topups } from '../../../payments'
import { DisposablMark } from '../components/design/Brand'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_SECONDARY_CTA_CLASS,
  PublicHero,
  PublicPageShell,
} from '../components/home/PublicPageShell'
import { features, project } from '../lib/features'

const PRICING_DESCRIPTION =
  'Simple credit plans for Disposabl: $5/mo for 750 credits, $49/mo for 10,000 credits, or $5 once for 500 extra credits across iPhone, Android, Mac, and web.'

export default function PricingPage() {
  const topup = topups[0]
  const siteUrl = features.siteUrl
  const pricingUrl = toAbsoluteUrl('/pricing', siteUrl)
  const offers = [
    ...plans.map((p) => ({
      name: `${p.name} (monthly)`,
      price: p.dollars,
      description: p.tagline,
      url: pricingUrl,
    })),
    ...topups.map((t) => ({
      name: t.name,
      price: t.dollars,
      description: t.tagline,
      url: pricingUrl,
    })),
  ]

  return (
    <>
      <SeoHead
        title={`Pricing · ${project.name}`}
        description={PRICING_DESCRIPTION}
        keywords={['Disposabl pricing', 'AI app builder plans', ...features.seo.keywords]}
        path="/pricing"
        siteUrl={siteUrl}
        siteName={project.name}
        jsonLd={[
          buildWebPageLd({
            name: `Pricing · ${project.name}`,
            description: PRICING_DESCRIPTION,
            url: pricingUrl,
            image: toAbsoluteUrl('/og/pricing.png', siteUrl),
          }),
          buildBreadcrumbLd(
            [
              { name: project.name, path: '/' },
              { name: 'Pricing', path: '/pricing' },
            ],
            siteUrl,
          ),
          buildSoftwareApplicationLd({
            name: project.name,
            description: features.seo.description,
            url: siteUrl,
            applicationCategory: features.seo.applicationCategory,
            operatingSystem: 'iOS, Android, macOS, Web',
            offers,
          }),
        ]}
      />
      <PublicPageShell activePage="pricing">
        <PublicHero
          title="Simple credit plans"
          subtitle="One balance across iPhone, Android, Mac, and the web"
        />
        <section
          className="mx-auto grid w-full max-w-[760px] grid-cols-[repeat(auto-fit,minmax(min(290px,100%),1fr))] gap-5"
          aria-label="Monthly plans"
        >
          {plans.map((plan) => {
            const isPro = plan.id === 'disposabl_factory'
            return (
              <div
                key={plan.id}
                className={`flex flex-col gap-5 rounded-2xl border bg-ds-surface p-6 ${isPro ? 'border-ds-border-strong' : 'border-ds-border'}`}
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
                  <span className="font-display text-5xl leading-none font-medium tracking-[-0.025em] text-ds-ink tabular-nums">
                    ${plan.dollars}
                  </span>
                  <span className="text-sm text-ds-ink-muted">/ month</span>
                </div>
                <p className="m-0 flex-1 text-sm leading-[1.55] text-ds-ink-secondary tabular-nums">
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
            className="mx-auto flex w-full max-w-[760px] flex-row flex-wrap items-center justify-between gap-x-5 gap-y-3 border-y border-ds-border py-5"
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
