// Settings sheet content, ported from Exact's mobile settings sheet
// (apps/apps/app.contract:984-1079) with hardcoded English copy from
// apps/apps/strings/en.json (settings.* / theme.* / billing.*). Rendered
// full-page by routes/settings.tsx for now (modal presentation deferred
// to the settings/auth-gating slice).
//
// Auth/backend absent: signed-out stub state like pricing. signedIn
// defaults false; the signed-in branches (account identity, sign-out,
// delete-account menu item) are implemented but hidden until real auth
// wires them.
//
// WIRING:
// - signedIn/accountName/accountEmail <- Convex auth session
// - billingStatus <- billing:status query (lib/billing.ts statusRef);
//   subscription tap on mobile+active+webManaged opens the
//   cross-platform billing dialog instead of onboarding topup (below)
// - restore purchases -> billing status refresh (statusRef re-read)
// - Report app issue -> feedback sheet (S12, local state below)
// - sign out / delete account confirm -> auth actions

import { useEffect, useRef, useState } from 'react'
import { One, useRouter } from 'one'
import * as UI from 'one/ui'
import { FREE_STATUS, PLANS, type BillingStatus } from '../../lib/billing'
import { ACCENTS, TOKENS, type AccentKey } from '../../lib/tokens'
import type { Appearance, Prefs } from '../../lib/prefs'
import { loadPrefs, pulse, savePrefs } from '../../lib/prefsStorage'
import { DeleteAccountDialog } from './DeleteAccountDialog'
import { CrossPlatformDialog } from '../billing/CrossPlatformDialog'
import { FeedbackSheet } from '../feedback/FeedbackSheet'

const IS_NATIVE_MOBILE =
  process.env.ONE_PLATFORM === 'ios' || process.env.ONE_PLATFORM === 'android'

const APP_VERSION = '1.0'

const APPEARANCE_ITEMS = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const

const ACCENT_KEYS = Object.keys(ACCENTS) as AccentKey[]

const ACCENT_ITEMS = ACCENT_KEYS.map((key) => ({
  value: key,
  label: key.charAt(0).toUpperCase() + key.slice(1),
}))

function planLabel(status: BillingStatus): string {
  if (!status.monthlyActive || !status.planId) return 'Free'
  return PLANS[status.planId].label ?? 'Free'
}

function initialsOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '?'
  return trimmed.slice(0, 2).toUpperCase()
}

// --- Styles -----------------------------------------------------------------

const rootStyle = {
  width: '100%',
  maxWidth: '30rem',
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 16,
  paddingBottom: 'calc(32px + env(safe-area-inset-bottom, 0px))',
} satisfies One.CSSProperties

const headerStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 12,
  marginBottom: 16,
} satisfies One.CSSProperties

const circleButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 36,
  height: 36,
  flexShrink: 0,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 15,
  fontWeight: 600,
  lineHeight: '20px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const titleStyle = {
  flex: 1,
  color: TOKENS.ink,
  fontSize: 17,
  fontWeight: 700,
  lineHeight: '24px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const menuPopupStyle = {
  boxSizing: 'border-box',
  paddingTop: 6,
  paddingBottom: 6,
  paddingLeft: 6,
  paddingRight: 6,
  borderRadius: 12,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  minWidth: 220,
} satisfies One.CSSProperties

const sectionLabelStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  fontWeight: 600,
  lineHeight: '18px',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  marginTop: 20,
  marginBottom: 8,
  marginLeft: 4,
} satisfies One.CSSProperties

const cardStyle = {
  backgroundColor: TOKENS.surface,
  border: `1px solid ${TOKENS.line}`,
  borderRadius: 14,
  overflow: 'hidden',
} satisfies One.CSSProperties

const rowButtonStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 12,
  width: '100%',
  boxSizing: 'border-box',
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 12,
  paddingBottom: 12,
  border: 0,
  backgroundColor: 'transparent',
  color: TOKENS.ink,
  fontFamily: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
} satisfies One.CSSProperties

const staticRowStyle = {
  ...rowButtonStyle,
  cursor: 'default',
} satisfies One.CSSProperties

const dividerStyle = {
  height: 1,
  backgroundColor: TOKENS.line,
  marginLeft: 16,
} satisfies One.CSSProperties

const tileStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 48,
  height: 48,
  flexShrink: 0,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontSize: 20,
  fontWeight: 700,
  lineHeight: '24px',
} satisfies One.CSSProperties

const rowTextColumnStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  flex: 1,
  minWidth: 0,
  alignItems: 'flex-start',
} satisfies One.CSSProperties

const rowTitleStyle = {
  color: TOKENS.ink,
  fontSize: 16,
  fontWeight: 650,
  lineHeight: '22px',
} satisfies One.CSSProperties

const rowSubtitleStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
} satisfies One.CSSProperties

const signInPillStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  borderRadius: 999,
  backgroundColor: TOKENS.primaryCtaBg,
  color: TOKENS.primaryCtaText,
  fontSize: 13,
  fontWeight: 600,
  lineHeight: '18px',
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 6,
  paddingBottom: 6,
} satisfies One.CSSProperties

const chevronStyle = {
  color: TOKENS.muted,
  fontSize: 18,
  lineHeight: '22px',
  flexShrink: 0,
} satisfies One.CSSProperties

const valueTextStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  lineHeight: '20px',
  flexShrink: 0,
} satisfies One.CSSProperties

const selectTriggerStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  height: 38,
  paddingLeft: 10,
  paddingRight: 10,
  boxSizing: 'border-box',
  borderRadius: 12,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontSize: 13,
  fontWeight: 550,
  cursor: 'pointer',
  flexShrink: 0,
} satisfies One.CSSProperties

const versionToastStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
  textAlign: 'center',
  marginTop: 12,
  marginBottom: 0,
} satisfies One.CSSProperties

// --- Component ---------------------------------------------------------------

export interface SettingsProps {
  onClose?: () => void
  onSignOut?: () => void
  /** Stubbed signed-out until the auth slice wires the session. */
  signedIn?: boolean
  accountName?: string
  accountEmail?: string
}

export function Settings({
  onClose,
  onSignOut,
  signedIn = false,
  accountName = '',
  accountEmail = '',
}: SettingsProps) {
  const router = useRouter()

  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs())
  const [revealed, setRevealed] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [crossPlatformOpen, setCrossPlatformOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [versionCopied, setVersionCopied] = useState(false)
  const [restoring, setRestoring] = useState(false)

  const versionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (versionTimer.current !== undefined) clearTimeout(versionTimer.current)
      if (restoreTimer.current !== undefined) clearTimeout(restoreTimer.current)
    }
  }, [])

  // WIRING: billing:status query; stub renders the free plan.
  const billingStatus: BillingStatus = FREE_STATUS

  function handleClose() {
    if (onClose) {
      onClose()
      return
    }
    if (router.canGoBack()) {
      router.back()
    } else {
      void router.push('/')
    }
  }

  function updatePrefs(next: Prefs) {
    setPrefs(next)
    savePrefs(next)
    pulse('selection', next)
  }

  async function copyVersion() {
    try {
      await One.Clipboard.setString(APP_VERSION)
    } catch {
      pulse('error')
      return
    }
    pulse('success')
    setVersionCopied(true)
    if (versionTimer.current !== undefined) clearTimeout(versionTimer.current)
    versionTimer.current = setTimeout(() => setVersionCopied(false), 2200)
  }

  function handleRestorePurchases() {
    if (restoring) return
    pulse('selection')
    setRestoring(true)
    // WIRING: refresh billing status (statusRef); stub just settles.
    restoreTimer.current = setTimeout(() => setRestoring(false), 1200)
  }

  function openSubscription() {
    pulse('selection')
    // Web-managed subscription tapped on native mobile: explain instead
    // of pushing billing (Exact cross-platform guard). WIRING: host comes
    // from site info once loaded; constant until then.
    if (billingStatus.monthlyActive && billingStatus.managedOnWeb && IS_NATIVE_MOBILE) {
      setCrossPlatformOpen(true)
      return
    }
    void router.push('/dashboard/billing?entry=topup')
  }

  const displayName = accountName.trim() !== '' ? accountName.trim() : 'Account'
  const displayEmail =
    accountEmail.trim() !== ''
      ? accountEmail.trim()
      : accountName.trim() !== ''
        ? accountName.trim()
        : 'Email / username'

  return (
    <section data-testid="settings" style={rootStyle}>
      <div style={headerStyle}>
        <button
          type="button"
          aria-label="Close"
          data-testid="settings-close"
          style={circleButtonStyle}
          onClick={handleClose}
        >
          <span aria-hidden="true">✕</span>
        </button>
        <h1 style={titleStyle}>Settings</h1>
        <UI.Menu.Root>
          <UI.Menu.Trigger aria-label="Settings options" style={circleButtonStyle}>
            <span aria-hidden="true">ⓘ</span>
          </UI.Menu.Trigger>
          <UI.Menu.Popup side="bottom" align="end" style={menuPopupStyle}>
            <UI.Menu.Item
              onClick={() => {
                pulse('selection')
                void router.push('/legal/terms')
              }}
            >
              Terms of use
            </UI.Menu.Item>
            <UI.Menu.Item
              onClick={() => {
                pulse('selection')
                void router.push('/legal/privacy')
              }}
            >
              Privacy policy
            </UI.Menu.Item>
            <UI.Menu.Item
              onClick={() => {
                pulse('selection')
                setFeedbackOpen(true)
              }}
            >
              Report app issue
            </UI.Menu.Item>
            {signedIn ? (
              <>
                <UI.Menu.Separator />
                <UI.Menu.Item
                  onClick={() => {
                    pulse('selection')
                    setDeleteOpen(true)
                  }}
                >
                  <span style={{ color: TOKENS.dangerText }}>Delete account</span>
                </UI.Menu.Item>
              </>
            ) : null}
            <UI.Menu.Separator />
            <UI.Menu.Item onClick={() => void copyVersion()}>
              Version {APP_VERSION}
            </UI.Menu.Item>
          </UI.Menu.Popup>
        </UI.Menu.Root>
      </div>

      <div style={cardStyle}>
        {signedIn ? (
          <button
            type="button"
            data-testid="account-card"
            aria-label={
              revealed
                ? `Account email ${displayEmail}`
                : 'Tap to show or hide account details'
            }
            style={rowButtonStyle}
            onClick={() => {
              pulse('selection')
              setRevealed((current) => !current)
            }}
          >
            <span style={tileStyle}>{initialsOf(displayName)}</span>
            <span style={rowTextColumnStyle}>
              <span data-testid="account-name" style={rowTitleStyle}>
                {displayName}
              </span>
              <span data-testid="account-email" style={rowSubtitleStyle}>
                {revealed ? displayEmail : '••••••••'}
              </span>
            </span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="settings-sign-in"
            style={rowButtonStyle}
            onClick={() => {
              pulse('selection')
              void router.push('/sign-in')
            }}
          >
            <span style={tileStyle} aria-hidden="true">
              ?
            </span>
            <span style={rowTextColumnStyle}>
              <span style={rowTitleStyle}>Sign in to Disposabl</span>
              <span style={rowSubtitleStyle}>
                Sync your account, apps, and subscription
              </span>
            </span>
            <span style={signInPillStyle}>Sign in</span>
          </button>
        )}
      </div>

      <div style={{ ...sectionLabelStyle, marginTop: 20 }}>Subscription</div>
      <div style={cardStyle}>
        <button
          type="button"
          data-testid="settings-subscription"
          style={rowButtonStyle}
          onClick={openSubscription}
        >
          <span style={{ flex: 1, color: TOKENS.ink, fontSize: 15, lineHeight: '22px' }}>
            Subscription
          </span>
          <span style={valueTextStyle}>{planLabel(billingStatus)}</span>
          <span aria-hidden="true" style={chevronStyle}>
            ›
          </span>
        </button>
        {IS_NATIVE_MOBILE ? (
          <>
            <div style={dividerStyle} />
            <button
              type="button"
              data-testid="settings-restore-purchases"
              disabled={restoring}
              style={rowButtonStyle}
              onClick={handleRestorePurchases}
            >
              <span style={{ flex: 1, color: TOKENS.ink, fontSize: 15, lineHeight: '22px' }}>
                {restoring ? 'Restoring purchases…' : 'Restore purchases'}
              </span>
            </button>
          </>
        ) : null}
      </div>

      <div style={{ ...cardStyle, marginTop: 16 }}>
        <button
          type="button"
          data-testid="connections-entry"
          style={rowButtonStyle}
          onClick={() => {
            pulse('selection')
            void router.push('/dashboard/billing?entry=connections')
          }}
        >
          <span style={{ flex: 1, color: TOKENS.ink, fontSize: 15, lineHeight: '22px' }}>
            Connections
          </span>
          <span aria-hidden="true" style={chevronStyle}>
            ›
          </span>
        </button>
      </div>

      <div style={sectionLabelStyle}>Preferences</div>
      <div style={cardStyle}>
        <div style={staticRowStyle}>
          <span style={{ flex: 1, color: TOKENS.ink, fontSize: 15, lineHeight: '22px' }}>
            Appearance
          </span>
          <UI.Select.Root
            items={APPEARANCE_ITEMS}
            value={prefs.appearance}
            onValueChange={(value) => {
              if (value === 'system' || value === 'light' || value === 'dark') {
                updatePrefs({ ...prefs, appearance: value as Appearance })
              }
            }}
          >
            <UI.Select.Trigger
              aria-label="Appearance"
              data-testid="settings-appearance"
              style={selectTriggerStyle}
            >
              <UI.Select.Value />
            </UI.Select.Trigger>
            <UI.Select.Popup>
              {APPEARANCE_ITEMS.map((item) => (
                <UI.Select.Item key={item.value} value={item.value} label={item.label}>
                  {item.label}
                </UI.Select.Item>
              ))}
            </UI.Select.Popup>
          </UI.Select.Root>
        </div>
        <div style={dividerStyle} />
        <div style={staticRowStyle}>
          <span style={{ flex: 1, color: TOKENS.ink, fontSize: 15, lineHeight: '22px' }}>
            Accent color
          </span>
          <UI.Select.Root
            items={ACCENT_ITEMS}
            value={prefs.accent}
            onValueChange={(value) => {
              if (value !== null && (ACCENT_KEYS as string[]).includes(value)) {
                updatePrefs({ ...prefs, accent: value })
              }
            }}
          >
            <UI.Select.Trigger
              aria-label="Accent color"
              data-testid="settings-accent"
              style={selectTriggerStyle}
            >
              <UI.Select.Value />
            </UI.Select.Trigger>
            <UI.Select.Popup>
              {ACCENT_ITEMS.map((item) => (
                <UI.Select.Item key={item.value} value={item.value} label={item.label}>
                  {item.label}
                </UI.Select.Item>
              ))}
            </UI.Select.Popup>
          </UI.Select.Root>
        </div>
        {IS_NATIVE_MOBILE ? (
          <>
            <div style={dividerStyle} />
            <div style={staticRowStyle}>
              <span style={{ flex: 1, color: TOKENS.ink, fontSize: 15, lineHeight: '22px' }}>
                Haptic feedback
              </span>
              <UI.Switch.Root
                aria-label="Haptic feedback"
                data-testid="settings-haptics"
                checked={prefs.haptics}
                onCheckedChange={(checked) => updatePrefs({ ...prefs, haptics: checked })}
              >
                <UI.Switch.Thumb />
              </UI.Switch.Root>
            </div>
          </>
        ) : null}
      </div>

      {versionCopied ? (
        <p role="status" data-testid="settings-version-toast" style={versionToastStyle}>
          Version copied
        </p>
      ) : null}

      {signedIn ? (
        <div style={{ ...cardStyle, marginTop: 20 }}>
          <button
            type="button"
            data-testid="logout"
            style={{ ...rowButtonStyle, justifyContent: 'center' }}
            onClick={() => {
              // WIRING: Convex auth signOut in the auth slice.
              pulse('selection')
              onSignOut?.()
            }}
          >
            <span style={{ color: TOKENS.dangerText, fontSize: 15, fontWeight: 600 }}>
              Sign out
            </span>
          </button>
        </div>
      ) : null}

      <DeleteAccountDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={() => {
          // WIRING: Convex auth deleteAccount in the auth slice.
        }}
      />
      <CrossPlatformDialog
        open={crossPlatformOpen}
        onOpenChange={setCrossPlatformOpen}
        host="www.disposabl.dev"
      />
      <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
    </section>
  )
}
