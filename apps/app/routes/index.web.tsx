// Public landing (web) / welcome entry, ported from Exact's public-landing
// branch (apps/apps/app.contract: landing-content/composer) with copy from
// apps/apps/strings/en.json landing.* (hardcoded English; localization skipped).
// Store URLs are Exact's StoreLinks (app.contract:1647-1650).

import { useEffect, useState } from 'react'
import { useRouter } from 'one'
import * as UI from 'one/ui'
import { pulse } from '../lib/prefsStorage'
import { RADII, TOKENS } from '../lib/tokens'

const APPLE_STORE_URL = 'https://apps.apple.com/app/disposabl-build-apps-agents/id6805446871'
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.yastai.disposabl'

// Exact rotating composer hints (landing.placeholder + example*).
const HINTS = [
  'Describe what you want to build…',
  'Make a meal planner',
  'Build a word game',
  'Create an inbox assistant',
] as const

const HUMAN_PLATFORMS = ['Web', 'iOS', 'Android', 'macOS', 'Windows', 'Linux'] as const
const AGENT_PLATFORMS = ['API', 'MCP', 'CLI', 'Claude Code plugin', 'Codex plugin'] as const

const rootStyle = {
  width: '100%',
  maxWidth: '1180px',
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 20,
  paddingRight: 20,
  paddingTop: 40,
  paddingBottom: 'calc(48px + env(safe-area-inset-bottom, 0px))',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  color: TOKENS.ink,
} satisfies One.CSSProperties

const titleStyle = {
  fontSize: 'clamp(30px, 7vw, 54px)',
  fontWeight: 700,
  lineHeight: '1.08',
  letterSpacing: '-0.03em',
  margin: 0,
  maxWidth: '20ch',
} satisfies One.CSSProperties

const subtitleStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  color: TOKENS.muted,
  fontSize: 16,
  lineHeight: '26px',
  marginTop: 16,
  marginBottom: 0,
  maxWidth: '36rem',
} satisfies One.CSSProperties

const platformButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 32,
  paddingLeft: 10,
  paddingRight: 10,
  borderRadius: RADII.pill,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

const popupStyle = {
  boxSizing: 'border-box',
  paddingTop: 8,
  paddingBottom: 8,
  paddingLeft: 8,
  paddingRight: 8,
  borderRadius: 14,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  minWidth: 180,
} satisfies One.CSSProperties

const popupRowStyle = {
  display: 'flex',
  alignItems: 'center',
  minHeight: 36,
  paddingLeft: 10,
  paddingRight: 10,
  fontSize: 14,
  fontWeight: 550,
} satisfies One.CSSProperties

const composerStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'flex-end',
  gap: 8,
  width: '100%',
  maxWidth: '626px',
  boxSizing: 'border-box',
  marginTop: 32,
  paddingTop: 10,
  paddingBottom: 10,
  paddingLeft: 12,
  paddingRight: 10,
  borderRadius: 18,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  boxShadow: '0 6px 20px light-dark(#101a3210, #00000055)',
  textAlign: 'start',
} satisfies One.CSSProperties

const sendButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 38,
  height: 38,
  flexShrink: 0,
  borderRadius: RADII.pill,
  border: 'none',
  backgroundColor: TOKENS.coral,
  color: '#ffffff',
  cursor: 'pointer',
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

function PlatformPopover({ label, platforms }: { label: string; platforms: readonly string[] }) {
  const [open, setOpen] = useState(false)
  return (
    <UI.Popover.Root open={open} onOpenChange={(next) => setOpen(next)}>
      <UI.Popover.Trigger style={platformButtonStyle}>{label}</UI.Popover.Trigger>
      <UI.Popover.Popup side="bottom" align="center" style={popupStyle}>
        <div>
          {platforms.map((platform) => (
            <div key={platform} style={popupRowStyle}>
              {platform}
            </div>
          ))}
        </div>
      </UI.Popover.Popup>
    </UI.Popover.Root>
  )
}

export default function Index() {
  const router = useRouter()
  const [draft, setDraft] = useState('')
  const [hintIndex, setHintIndex] = useState(0)

  useEffect(() => {
    const id = setInterval(() => setHintIndex((i) => (i + 1) % HINTS.length), 3000)
    return () => clearInterval(id)
  }, [])

  const send = () => {
    pulse('selection')
    void router.push('/sign-in')
  }

  return (
    <section data-testid="public-landing" style={rootStyle}>
      <h1 style={titleStyle}>Make your own software</h1>
      <p style={subtitleStyle}>
        <span>Build</span>
        <PlatformPopover label="For individuals" platforms={HUMAN_PLATFORMS} />
        <span>{`,`}</span>
        <PlatformPopover label="For games" platforms={HUMAN_PLATFORMS} />
        <span>, and AI</span>
        <PlatformPopover label="For agents" platforms={AGENT_PLATFORMS} />
      </p>

      <div style={composerStyle}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <UI.TextArea
            aria-label="Message Disposabl"
            value={draft}
            onValueChange={(value) => setDraft(value)}
            placeholder={HINTS[hintIndex]}
            rows={3}
            maxLength={32000}
          />
        </div>
        <button type="button" aria-label="Send" onClick={send} style={sendButtonStyle}>
          <svg
            width={17}
            height={17}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 19V5" />
            <path d="m5 12 7-7 7 7" />
          </svg>
        </button>
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 12,
          marginTop: 28,
        }}
      >
        <a href={APPLE_STORE_URL} style={storeLinkStyle}>
          Download on the App Store
        </a>
        <a href={GOOGLE_PLAY_URL} style={storeLinkStyle}>
          Get it on Google Play
        </a>
      </div>
    </section>
  )
}
