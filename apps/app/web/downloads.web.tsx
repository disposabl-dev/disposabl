import { Head, Link } from 'one'
import { PlatformIcon } from '../components/design/Icons'
import { PublicPageShell } from '../components/home/PublicPageShell'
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
        <section className="ds-pub-hero">
          <h1 className="ds-pub-h1">Disposabl on every device</h1>
          <p className="ds-pub-subtitle">
            Install on iPhone, Android, or Mac, or open the studio in your browser
          </p>
          <div className="ds-pub-hero-cta">
            <Link href="/?tab=chat" className="ds-pub-accent-cta">
              Open in browser
            </Link>
          </div>
        </section>

        <section className="ds-pub-downloads-list" aria-label="Native apps">
          {STORE_DOWNLOADS.map((item) => (
            <a
              key={item.key}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className="ds-pub-download-row"
            >
              <div className="ds-pub-download-info">
                <PlatformIcon platform={item.key} size={24} monochrome />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="ds-pub-download-title">{item.name}</span>
                  <span className="ds-pub-download-sub">{item.subtitle}</span>
                </div>
              </div>
              <span className="ds-pub-download-action">Get</span>
            </a>
          ))}
        </section>
      </PublicPageShell>
    </>
  )
}
