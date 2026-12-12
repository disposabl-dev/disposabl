import appStore from '../assets/app-store.png'
import googlePlay from '../assets/google-play.png'
import { ExternalLink } from '../components/ExternalLink'
import { Link, One } from 'one'
import { Footer } from '../components/Footer'
import { Icon, Mark } from '../components/Icon'
import { platformNames } from '../lib/projects'

const clients = [
  {
    platform: 'macos',
    action: 'Download for Mac',
    href: 'https://appdrop.app/api/drops/qiu6ermhsp/file',
  },
  {
    platform: 'ios',
    action: 'App Store',
    href: 'https://apps.apple.com/app/disposabl-build-apps-agents/id6805446871',
  },
  {
    platform: 'android',
    action: 'Google Play',
    href: 'https://play.google.com/store/apps/details?id=com.yastai.disposabl',
  },
] as const

export default function Downloads() {
  return (
    <div className="scroll public-page">
      <div className="page downloads">
        <div className="app-badge">
          <Mark size={48} />
        </div>
        <h1>Download Disposabl</h1>
        <p className="muted">Build on your Mac, iPhone or Android device.</p>
        <section className="surface" aria-label="Downloads">
          {clients.map(({ platform, action, href }) => (
            <ExternalLink key={platform} href={href} label={action} className="download-row">
              <Icon name={platform} size={26} />
              <span className="grow emphasis">{platformNames[platform]}</span>
              <span className="download-action">
                {platform === 'macos' ? (
                  <span className="mac-badge">
                    <Icon name="ios" size={24} />
                    <span className="mac-label">
                      <span>Download for</span>macOS
                    </span>
                  </span>
                ) : (
                  <img
                    src={platform === 'ios' ? appStore : googlePlay}
                    width={platform === 'ios' ? 120 : 135}
                    height={40}
                    alt={action}
                  />
                )}
              </span>
            </ExternalLink>
          ))}
        </section>
        {One.platform === 'web' ? (
          <Link className="quiet" href="/" aria-label="Continue in browser">
            <Icon name="web" />
            Continue in browser
            <Icon name="right" size={15} />
          </Link>
        ) : (
          <Link className="quiet" href="/">
            <Icon name="back" />
            Back to Disposabl
          </Link>
        )}
      </div>
      <Footer />
    </div>
  )
}
