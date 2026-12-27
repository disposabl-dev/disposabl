import { Head } from 'one'
import { PlatformIcon } from '../components/design/Icons'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_H1_CLASS,
  PUB_HERO_CLASS,
  PUB_SUBTITLE_CLASS,
  PublicPageShell,
} from '../components/home/PublicPageShell'
import { STORE_DOWNLOADS } from '../lib/storeDownloads'

export default function DownloadsPage() {
  return (
    <>
      <Head>
        <title>Downloads · Disposabl</title>
        <meta
          name="description"
          content="Install Disposabl on iPhone, Android, or Mac, or open the studio right in your browser."
        />
      </Head>
      <PublicPageShell activePage="downloads">
        <section className={PUB_HERO_CLASS}>
          <h1 className={PUB_H1_CLASS}>Disposabl on every device</h1>
          <p className={PUB_SUBTITLE_CLASS}>
            Install on iPhone, Android, or Mac, or open the studio in your browser
          </p>
          <div className="pt-2">
            <a href="/login" className={PUB_ACCENT_CTA_CLASS}>
              Sign in on web
            </a>
          </div>
        </section>

        <section
          className="w-full max-w-[640px] mx-auto border-t border-ds-border flex flex-col"
          aria-label="Native apps"
        >
          {STORE_DOWNLOADS.map((item) => (
            <a
              key={item.key}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3 py-5 px-2 border-b border-ds-border no-underline text-inherit transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
            >
              <div className="flex flex-row items-center gap-4 min-w-0">
                <PlatformIcon platform={item.key} size={24} monochrome />
                <div className="flex flex-col gap-1">
                  <span className="text-base font-medium text-ds-ink">{item.name}</span>
                  <span className="text-sm text-ds-ink-muted">{item.subtitle}</span>
                </div>
              </div>
              <span className="inline-flex items-center min-h-9 px-4 rounded-lg bg-ds-surface-2 border border-ds-border text-ds-ink text-sm font-medium">
                Get
              </span>
            </a>
          ))}
        </section>
      </PublicPageShell>
    </>
  )
}
