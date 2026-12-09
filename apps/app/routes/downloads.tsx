// Downloads page, ported from Exact's public downloads branch
// (apps/apps/app.contract: downloads-content) + StoreLinks (app.contract:1644-1650).
// Store/desktop URLs are Exact's own hrefs, found in the contract:
//   App Store:  https://apps.apple.com/app/disposabl-build-apps-agents/id6805446871
//   Google Play: https://play.google.com/store/apps/details?id=com.yastai.disposabl
//   Mac (appdrop file): https://appdrop.app/api/drops/qiu6ermhsp/file
// QR codes are generated locally with lib/qr (qrSvgPath/qrMatrix), matching
// Exact's qrSvgDataUri colors (white bg, #101a32 modules).

import { qrMatrix, qrSvgPath } from '../lib/qr'
import { RADII, TOKENS } from '../lib/tokens'

const APPLE_STORE_URL = 'https://apps.apple.com/app/disposabl-build-apps-agents/id6805446871'
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.yastai.disposabl'
const MAC_DOWNLOAD_URL = 'https://appdrop.app/api/drops/qiu6ermhsp/file'

const rootStyle = {
  width: '100%',
  maxWidth: '820px',
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 20,
  paddingRight: 20,
  paddingTop: 40,
  paddingBottom: 'calc(56px + env(safe-area-inset-bottom, 0px))',
  color: TOKENS.ink,
} satisfies One.CSSProperties

const titleStyle = {
  fontSize: 36,
  fontWeight: 700,
  lineHeight: '42px',
  letterSpacing: '-0.03em',
  textAlign: 'center',
  marginTop: 0,
  marginBottom: 28,
} satisfies One.CSSProperties

const groupsStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  gap: 26,
  alignItems: 'flex-start',
} satisfies One.CSSProperties

const columnStyle = {
  flexGrow: 1,
  flexBasis: '280px',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 9,
} satisfies One.CSSProperties

const groupHeadingStyle = {
  fontSize: 14,
  fontWeight: 650,
  lineHeight: '20px',
  marginTop: 0,
  marginBottom: 4,
} satisfies One.CSSProperties

const downloadRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 10,
  minHeight: 50,
  boxSizing: 'border-box',
  paddingLeft: 14,
  paddingRight: 14,
  borderRadius: 11,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 14,
  fontWeight: 550,
  textDecoration: 'none',
} satisfies One.CSSProperties

const unavailableTextStyle = {
  color: TOKENS.muted,
  fontSize: 12,
  marginLeft: 'auto',
} satisfies One.CSSProperties

const qrCardStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  minHeight: 168,
  boxSizing: 'border-box',
  paddingTop: 12,
  paddingBottom: 12,
  paddingLeft: 12,
  paddingRight: 12,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  fontSize: 14,
  fontWeight: 550,
  flexGrow: 1,
  flexBasis: '140px',
  minWidth: 0,
} satisfies One.CSSProperties

const storeLinkStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 38,
  paddingLeft: 14,
  paddingRight: 14,
  borderRadius: RADII.pill,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 13,
  fontWeight: 600,
  textDecoration: 'none',
} satisfies One.CSSProperties

function QrCard({ url, label, ariaLabel }: { url: string; label: string; ariaLabel: string }) {
  const size = qrMatrix(url).length
  const dim = size + 4
  return (
    <div style={qrCardStyle}>
      <svg
        viewBox={`0 0 ${dim} ${dim}`}
        width={112}
        height={112}
        role="img"
        aria-label={ariaLabel}
        style={{ display: 'block', flexShrink: 0 }}
      >
        <rect width={dim} height={dim} fill="#ffffff" />
        <path d={qrSvgPath(url)} fill="#101a32" />
      </svg>
      <span>{label}</span>
    </div>
  )
}

export default function Downloads() {
  return (
    <section data-testid="public-downloads" style={rootStyle}>
      <h1 style={titleStyle}>Download Disposabl</h1>
      <div style={groupsStyle}>
        <div style={columnStyle}>
          <h2 style={groupHeadingStyle}>Desktop</h2>
          <a href={MAC_DOWNLOAD_URL} aria-label="Download for Mac" style={downloadRowStyle}>
            <span>Mac</span>
            <span style={{ marginLeft: 'auto', color: TOKENS.muted, fontSize: 12 }}>Download</span>
          </a>
          <div aria-disabled="true" style={downloadRowStyle}>
            <span>Windows</span>
            <span style={unavailableTextStyle}>Unavailable</span>
          </div>
          <div aria-disabled="true" style={downloadRowStyle}>
            <span>Linux</span>
            <span style={unavailableTextStyle}>Unavailable</span>
          </div>
        </div>
        <div style={columnStyle}>
          <h2 style={groupHeadingStyle}>Mobile</h2>
          <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 9 }}>
            <QrCard url={APPLE_STORE_URL} label="iOS" ariaLabel="Scan for Disposabl on the App Store" />
            <QrCard url={GOOGLE_PLAY_URL} label="Android" ariaLabel="Scan for Disposabl on Google Play" />
          </div>
          <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
            <a href={APPLE_STORE_URL} style={storeLinkStyle}>
              Download on the App Store
            </a>
            <a href={GOOGLE_PLAY_URL} style={storeLinkStyle}>
              Get it on Google Play
            </a>
          </div>
        </div>
      </div>
    </section>
  )
}
