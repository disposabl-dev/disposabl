import { Head, Link } from 'one'
import { DisposablMark } from '../components/design/Brand'
import { Glyph, PlatformIcon } from '../components/design/Icons'

const PLATFORMS = [
  {
    key: 'ios' as const,
    name: 'iOS & iPadOS',
    subtitle: 'iPhone · iPad · Duo',
    cta: 'App Store',
    href: 'https://apps.apple.com/app/disposabl-build-apps-agents/id6805446871',
  },
  {
    key: 'android' as const,
    name: 'Android',
    subtitle: 'Phones · Foldables',
    cta: 'Google Play',
    href: 'https://play.google.com/store/apps/details?id=com.yastai.disposabl',
  },
  {
    key: 'macos' as const,
    name: 'macOS',
    subtitle: 'Apple Silicon',
    cta: 'Download',
    href: 'https://appdrop.app/d/gfreugzvhb',
  },
]

export default function DownloadsPage() {
  return (
    <>
      <Head>
        <title>Download Disposabl for iPhone, iPhone Duo, Android &amp; Mac</title>
        <meta
          name="description"
          content="Install Disposabl on iPhone, iPhone Duo, Android, and macOS — or open the web studio instantly to build native apps and holiday games."
        />
      </Head>
      <main
        style={{
          minHeight: '100vh',
          backgroundColor: 'light-dark(#f7f7f8, #1b1b1d)',
          color: 'light-dark(#111113, #f4f4f6)',
          fontFamily: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
          padding: '28px 20px 64px',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            maxWidth: 560,
            marginInline: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 36,
          }}
        >
          <header
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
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
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14 }}>
              <Link
                href="/changelog"
                style={{
                  textDecoration: 'none',
                  color: 'light-dark(#42524b, #b0b7b3)',
                  fontSize: 13.5,
                  fontWeight: 600,
                }}
              >
                Changelog
              </Link>
              <Link
                href="/pricing"
                style={{
                  textDecoration: 'none',
                  color: 'light-dark(#42524b, #b0b7b3)',
                  fontSize: 13.5,
                  fontWeight: 600,
                }}
              >
                Pricing
              </Link>
            </div>
          </header>

          <section style={{ textAlign: 'center' }}>
            <h1
              style={{
                margin: 0,
                fontSize: 'clamp(30px, 5vw, 40px)',
                fontWeight: 750,
                letterSpacing: '-0.035em',
                lineHeight: 1.1,
              }}
            >
              Build on every screen.
            </h1>
          </section>

          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {PLATFORMS.map((item) => (
              <a
                key={item.key}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 14,
                  padding: '16px 18px',
                  borderRadius: 20,
                  textDecoration: 'none',
                  color: 'inherit',
                  backgroundColor: 'light-dark(#ffffff, #101312)',
                  border: '1px solid light-dark(rgba(21,37,32,0.1), rgba(242,240,234,0.12))',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
                  <PlatformIcon platform={item.key} size={26} />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <strong style={{ fontSize: 15.5, letterSpacing: '-0.015em' }}>
                      {item.name}
                    </strong>
                    <span style={{ fontSize: 12.5, color: 'light-dark(#5b6575, #848b99)' }}>
                      {item.subtitle}
                    </span>
                  </div>
                </div>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '8px 14px',
                    borderRadius: 999,
                    backgroundColor: 'light-dark(#152520, #f3f1ec)',
                    color: 'light-dark(#ffffff, #0c1411)',
                    fontSize: 13,
                    fontWeight: 650,
                    flexShrink: 0,
                  }}
                >
                  <span>{item.cta}</span>
                  <Glyph name="external" size={13} />
                </span>
              </a>
            ))}
          </section>

          <div style={{ textAlign: 'center' }}>
            <Link
              href="/"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                textDecoration: 'none',
                color: 'inherit',
                fontWeight: 650,
                fontSize: 14,
              }}
            >
              <PlatformIcon platform="web" size={15} />
              <span>Web Studio</span>
              <Glyph name="chevron-right" size={14} />
            </Link>
          </div>

          <footer
            style={{
              display: 'flex',
              justifyContent: 'center',
              flexWrap: 'wrap',
              gap: 18,
              fontSize: 13,
              color: 'light-dark(#6b7973, #7c8580)',
              paddingTop: 12,
              borderTop: '1px solid light-dark(rgba(21,37,32,0.085), rgba(242,240,234,0.1))',
            }}
          >
            <Link href="/pricing" style={{ color: 'inherit', textDecoration: 'none' }}>
              Pricing
            </Link>
            <Link href="/changelog" style={{ color: 'inherit', textDecoration: 'none' }}>
              Changelog
            </Link>
            <Link href="/legal/privacy" style={{ color: 'inherit', textDecoration: 'none' }}>
              Privacy
            </Link>
            <Link href="/legal/terms-of-use" style={{ color: 'inherit', textDecoration: 'none' }}>
              Terms
            </Link>
          </footer>
        </div>
      </main>
    </>
  )
}
