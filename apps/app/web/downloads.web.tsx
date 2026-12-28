import { SeoHead } from '@disposabl/kit/client/seo'
import { buildBreadcrumbLd, buildWebPageLd, toAbsoluteUrl } from '@disposabl/kit/client/seo/schema'
import { PlatformIcon } from '../components/design/Icons'
import {
  PUB_ACCENT_CTA_CLASS,
  PublicHero,
  PublicPageShell,
} from '../components/home/PublicPageShell'
import { features, project } from '../lib/features'
import { STORE_DOWNLOADS } from '../lib/storeDownloads'

const DOWNLOADS_DESCRIPTION =
  'Install Disposabl on iPhone, Android, or Mac, or open the studio right in your browser.'

const ROW =
  'flex flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-ds-border px-2 py-5 text-inherit no-underline transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

export default function DownloadsPage() {
  const siteUrl = features.siteUrl
  return (
    <>
      <SeoHead
        title={`Downloads · ${project.name}`}
        description={DOWNLOADS_DESCRIPTION}
        path="/downloads"
        siteUrl={siteUrl}
        siteName={project.name}
        jsonLd={[
          buildWebPageLd({
            name: `Downloads · ${project.name}`,
            description: DOWNLOADS_DESCRIPTION,
            url: toAbsoluteUrl('/downloads', siteUrl),
            image: toAbsoluteUrl('/og/downloads.png', siteUrl),
          }),
          buildBreadcrumbLd(
            [
              { name: project.name, path: '/' },
              { name: 'Downloads', path: '/downloads' },
            ],
            siteUrl,
          ),
        ]}
      />
      <PublicPageShell activePage="downloads">
        <PublicHero
          title="Disposabl on every device"
          subtitle="Install on iPhone, Android, or Mac, or open the studio in your browser"
        >
          <div className="pt-2">
            <a href="/login" className={PUB_ACCENT_CTA_CLASS}>
              Sign in on web
            </a>
          </div>
        </PublicHero>
        <section
          className="mx-auto flex w-full max-w-[640px] flex-col border-t border-ds-border"
          aria-label="Native apps"
        >
          {STORE_DOWNLOADS.map((item) => (
            <a
              key={item.key}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className={ROW}
            >
              <div className="flex min-w-0 flex-row items-center gap-4">
                <PlatformIcon platform={item.key} size={24} />
                <div className="flex flex-col gap-1">
                  <span className="text-base font-medium text-ds-ink">{item.name}</span>
                  <span className="text-sm text-ds-ink-muted">{item.subtitle}</span>
                </div>
              </div>
              <span className="inline-flex min-h-9 items-center rounded-lg border border-ds-border bg-ds-surface-2 px-4 text-sm font-medium text-ds-ink">
                Get
              </span>
            </a>
          ))}
        </section>
      </PublicPageShell>
    </>
  )
}
