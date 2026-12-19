import { Head, Link } from 'one'
import { Glyph, PlatformIcon } from '../components/design/Icons'
import { PublicPageShell } from '../components/home/PublicPageShell'
import { STORE_DOWNLOADS } from '../lib/storeDownloads'

export default function DownloadsPage() {
  return (
    <>
      <Head>
        <title>Download Disposabl for iPhone, iPhone Duo, Android &amp; Mac</title>
        <meta
          name="description"
          content="Install Disposabl on iPhone, iPhone Duo, Android, and macOS — or open the web studio instantly to build native apps and games."
        />
      </Head>
      <PublicPageShell activePage="downloads">
        <section className="ds-pub-hero">
          <h1 className="ds-pub-h1">Build on every screen.</h1>
          <p className="ds-pub-subtitle">
            Install Disposabl on iPhone, Android, or Mac — or start right in your browser.
          </p>
        </section>

        <section
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            width: '100%',
            maxWidth: 680,
            marginInline: 'auto',
          }}
        >
          {STORE_DOWNLOADS.map((item) => (
            <a
              key={item.key}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className="ds-pub-card ds-pub-download-row"
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 14,
                  minWidth: 0,
                }}
              >
                <PlatformIcon platform={item.key} size={26} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <strong style={{ fontSize: 15.5, letterSpacing: '-0.015em' }}>{item.name}</strong>
                  <span style={{ fontSize: 12.5, color: 'light-dark(#71717a, #a1a1aa)' }}>
                    {item.subtitle}
                  </span>
                </div>
              </div>
              <span className="ds-pub-pill-primary">
                <span>{item.cta}</span>
                <Glyph name="external" size={13} />
              </span>
            </a>
          ))}
        </section>

        <div style={{ textAlign: 'center' }}>
          <Link href="/?tab=chat" className="ds-pub-pill-secondary">
            <PlatformIcon platform="web" size={15} />
            <span>Open Web Studio</span>
            <Glyph name="chevron-right" size={14} />
          </Link>
        </div>
      </PublicPageShell>
    </>
  )
}
