// Legal document page, ported from Exact's kit LegalPage
// (packages/disposabl-kit/legal/index.contract:12-40) over the verbatim
// copy in lib/legalContent.ts. Localization skipped (plain English).

import { Link } from 'one'
import { LEGAL_DOCS } from '../../lib/legalContent'
import { CONTENT_WIDTHS, TOKENS } from '../../lib/tokens'

const sectionStyle = {
  width: '100%',
  maxWidth: CONTENT_WIDTHS.legal,
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 24,
  paddingRight: 24,
  paddingTop: 32,
  paddingBottom: 'calc(56px + env(safe-area-inset-bottom, 0px))',
  color: TOKENS.ink,
} satisfies One.CSSProperties

const homeLinkStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  fontWeight: 600,
  textDecoration: 'none',
} satisfies One.CSSProperties

const titleStyle = {
  fontSize: 36,
  fontWeight: 700,
  lineHeight: '42px',
  letterSpacing: '-0.03em',
  marginTop: 20,
  marginBottom: 8,
} satisfies One.CSSProperties

const descriptionStyle = {
  color: TOKENS.muted,
  fontSize: 15,
  lineHeight: '23px',
  margin: 0,
} satisfies One.CSSProperties

const effectiveStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
  marginTop: 10,
  marginBottom: 0,
} satisfies One.CSSProperties

const headingStyle = {
  fontSize: 20,
  fontWeight: 650,
  lineHeight: '27px',
  marginTop: 28,
  marginBottom: 8,
} satisfies One.CSSProperties

const paragraphStyle = {
  color: TOKENS.muted,
  fontSize: 15,
  lineHeight: '25px',
  marginTop: 0,
  marginBottom: 10,
} satisfies One.CSSProperties

const contactLinkStyle = {
  color: TOKENS.ink,
  fontSize: 15,
  fontWeight: 600,
} satisfies One.CSSProperties

const crossLinkStyle = {
  color: TOKENS.ink,
  fontSize: 14,
  fontWeight: 600,
  textDecoration: 'none',
} satisfies One.CSSProperties

export function LegalPage({ doc }: { doc: 'privacy' | 'terms' }) {
  const document = LEGAL_DOCS[doc]
  const other: { href: '/legal/terms-of-use' | '/legal/privacy'; label: string } =
    doc === 'privacy'
      ? { href: '/legal/terms-of-use', label: 'Terms of use' }
      : { href: '/legal/privacy', label: 'Privacy policy' }

  return (
    <section data-testid="public-legal" style={sectionStyle}>
      <Link href="/" style={homeLinkStyle}>
        Disposabl
      </Link>
      <h1 style={titleStyle}>{document.title}</h1>
      <p style={descriptionStyle}>{document.description}</p>
      <p style={effectiveStyle}>Effective {document.effectiveDate}</p>
      {document.sections.map((section) => (
        <div key={section.heading}>
          <h2 style={headingStyle}>{section.heading}</h2>
          {section.paragraphs.map((paragraph, i) => (
            <p key={i} style={paragraphStyle}>
              {paragraph}
            </p>
          ))}
        </div>
      ))}
      <p style={paragraphStyle}>
        <a href={`mailto:${document.contactEmail}`} style={contactLinkStyle}>
          {document.contactEmail}
        </a>
      </p>
      <nav aria-label="Legal documents" style={{ display: 'flex', gap: 16, marginTop: 24 }}>
        <Link href={other.href} style={crossLinkStyle}>
          {other.label}
        </Link>
      </nav>
    </section>
  )
}
