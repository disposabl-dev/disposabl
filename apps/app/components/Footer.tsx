import { Link } from 'one'
import { ExternalLink } from './ExternalLink'
import { Icon, Mark } from './Icon'
import { feedback } from '../lib/feedback'

export function Footer() {
  return (
    <footer className="public-footer">
      <div className="footer-inner">
        <Link href="/" aria-label="Disposabl home" className="footer-brand">
          <Mark size={20} />
          <span>© {new Date().getFullYear()} Disposabl</span>
        </Link>
        <Link
          href="/downloads"
          className="footer-download"
          aria-label="Downloads"
          onClick={() => feedback('selection')}
        >
          <Icon name="download" size={16} />
          Downloads
        </Link>
        <nav className="footer-links" aria-label="Resources">
          <ExternalLink label="Pricing" href="https://www.disposabl.dev/pricing">
            <Icon name="price" size={14} />
            Pricing
          </ExternalLink>
          <ExternalLink label="Changelog" href="https://www.disposabl.dev/changelog">
            <Icon name="history" size={14} />
            Changelog
          </ExternalLink>
          <ExternalLink label="Privacy policy" href="https://www.disposabl.dev/legal/privacy">
            <Icon name="privacy" size={14} />
            Privacy
          </ExternalLink>
          <ExternalLink label="Terms of use" href="https://www.disposabl.dev/legal/terms-of-use">
            <Icon name="terms" size={14} />
            Terms
          </ExternalLink>
        </nav>
      </div>
    </footer>
  )
}
