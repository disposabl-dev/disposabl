import { SeoHead } from '@disposabl/kit/client/seo'
import {
  buildBreadcrumbLd,
  buildSoftwareApplicationLd,
  buildWebPageLd,
  toAbsoluteUrl,
} from '@disposabl/kit/client/seo/schema'
import { plans, topups } from '../../../payments'
import { DisposablMark } from '../components/design/Brand'
import { Glyph } from '../components/design/Icons'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_SECONDARY_CTA_CLASS,
  PublicHero,
  PublicPageShell,
} from '../components/home/PublicPageShell'
import {
  LOCAL_DEV_GUIDE_PATH,
  LOCAL_DEV_PROMPT,
  useCopyLocalPrompt,
} from '../components/payments/LocalFreeCallout'
import { app, features } from '../lib/features'

const PRICING_DESCRIPTION =
  'Free local development with your own coding agent, or cloud credit plans: $5/mo for 750 credits, $49/mo for 10,000 credits, or $5 once for 500 extra credits.'

export default function PricingPage() {
  const { copyState, copyPrompt } = useCopyLocalPrompt()
  const topup = topups[0]
  const siteUrl = features.siteUrl
  const pricingUrl = toAbsoluteUrl('/pricing', siteUrl)
  const startUrl = toAbsoluteUrl(LOCAL_DEV_GUIDE_PATH, siteUrl)
  const offers = [
    {
      name: 'Free (Local development)',
      price: 0,
      description:
        'Free local development with Claude Code, Codex, Cursor, or Antigravity via https://disposabl.dev/start',
      url: startUrl,
    },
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

  const copyLabel =
    copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy prompt'

  return (
    <>
      <SeoHead
        title={`Pricing · ${app.name}`}
        description={PRICING_DESCRIPTION}
        keywords={[
          'Disposabl pricing',
          'Disposabl free tier',
          'local development',
          'AI app builder plans',
          ...features.seo.keywords,
        ]}
        path="/pricing"
        siteUrl={siteUrl}
        siteName={app.name}
        jsonLd={[
          buildWebPageLd({
            name: `Pricing · ${app.name}`,
            description: PRICING_DESCRIPTION,
            url: pricingUrl,
            image: toAbsoluteUrl('/og/pricing.png', siteUrl),
          }),
          buildBreadcrumbLd(
            [
              { name: app.name, path: '/' },
              { name: 'Pricing', path: '/pricing' },
            ],
            siteUrl,
          ),
          buildSoftwareApplicationLd({
            name: app.name,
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
          subtitle="Free for local development with your own coding agent, or cloud credits across iPhone, Android, Mac, and web"
        />
        <section
          className="mx-auto grid w-full max-w-[1040px] grid-cols-1 gap-5 min-[900px]:grid-cols-3"
          aria-label="Plans"
        >
          <div className="flex min-w-0 flex-col gap-5 rounded-2xl border border-ds-border bg-ds-surface p-6">
            <div className="flex flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="inline-flex items-center gap-[9px]">
                <Glyph name="terminal" size={20} color="var(--ds-ink)" />
                <h2 className="m-0 font-display text-xl font-medium text-ds-ink">Free</h2>
              </div>
              <span className="text-xs font-medium text-ds-ink-muted">Local development</span>
            </div>
            <div className="flex flex-row items-baseline gap-1">
              <span className="font-display text-5xl leading-none font-medium tracking-[-0.025em] text-ds-ink tabular-nums">
                $0
              </span>
              <span className="text-sm text-ds-ink-muted">forever</span>
            </div>
            <div className="flex flex-1 flex-col gap-3">
              <p className="m-0 text-sm leading-[1.55] text-ds-ink-secondary">
                Build locally for free with your own coding agent — Claude Code, Codex, Cursor, or
                Antigravity.
              </p>
              <div className="min-w-0 rounded-xl border border-ds-border bg-ds-surface-2 px-3 py-2.5 font-mono text-xs leading-[1.5] text-ds-ink wrap-anywhere select-all">
                {LOCAL_DEV_PROMPT}
              </div>
              {copyState === 'failed' ? (
                <p className="m-0 text-xs leading-snug text-ds-error">
                  Couldn’t copy automatically. Select the prompt above to copy.
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={copyPrompt}
                aria-label={
                  copyState === 'copied'
                    ? 'Copied local development prompt'
                    : copyState === 'failed'
                      ? 'Copy failed — select prompt manually'
                      : 'Copy local development prompt'
                }
                className="inline-flex min-h-11 flex-1 cursor-pointer flex-row items-center justify-center gap-2 rounded-[10px] border border-ds-border-strong bg-transparent px-3.5 font-sans text-sm font-medium whitespace-nowrap text-ds-ink no-underline transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              >
                <Glyph
                  name={
                    copyState === 'copied' ? 'check' : copyState === 'failed' ? 'alert' : 'copy'
                  }
                  size={15}
                />
                <span>{copyLabel}</span>
              </button>
              <a
                href={LOCAL_DEV_GUIDE_PATH}
                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-[10px] px-2.5 font-sans text-sm font-medium whitespace-nowrap text-ds-ink-secondary no-underline transition-colors duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              >
                Setup guide
              </a>
              <span className="sr-only" role="status" aria-live="polite">
                {copyState === 'copied'
                  ? 'Prompt copied to clipboard'
                  : copyState === 'failed'
                    ? 'Copy failed. Select the prompt text above to copy manually.'
                    : ''}
              </span>
            </div>
          </div>

          {plans.map((plan) => {
            const isPro = plan.id === 'disposabl_factory'
            return (
              <div
                key={plan.id}
                className={`flex min-w-0 flex-col gap-5 rounded-2xl border bg-ds-surface p-6 ${isPro ? 'border-ds-border-strong' : 'border-ds-border'}`}
              >
                <div className="flex flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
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
                <a
                  href="/login?billing=1"
                  className={isPro ? PUB_ACCENT_CTA_CLASS : PUB_SECONDARY_CTA_CLASS}
                >
                  Choose {plan.name}
                </a>
              </div>
            )
          })}
        </section>
        {topup ? (
          <section
            className="mx-auto flex w-full max-w-[1040px] flex-row flex-wrap items-center justify-between gap-x-5 gap-y-3 border-y border-ds-border py-5"
            aria-label="One-time credit pack"
          >
            <div className="flex flex-col gap-1">
              <span className="text-base font-medium text-ds-ink">Need extra credits?</span>
              <span className="text-sm text-ds-ink-secondary tabular-nums">
                Add {topup.credits.toLocaleString()} non-expiring credits once for ${topup.dollars}
              </span>
            </div>
            <a href="/login?billing=1" className={PUB_SECONDARY_CTA_CLASS}>
              Buy {topup.credits.toLocaleString()} credits
            </a>
          </section>
        ) : null}
        <p className="mx-auto my-0 max-w-[580px] text-center text-sm leading-[1.55] text-ds-ink-muted">
          Local development is free with your own coding agent. Cloud credits pay for AI builds,
          live previews, and instant updates on every device. Cancel or switch plans anytime.
        </p>
      </PublicPageShell>
    </>
  )
}
